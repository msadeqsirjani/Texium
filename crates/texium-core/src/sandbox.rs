//! Run TeX for people the machine does not trust. TeX can read any file that its
//! user can read, so a build sees only the system, its own project and the TeX
//! files it needs. It has no network. On Linux this uses bubblewrap; on macOS,
//! the built-in sandbox.
use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// A build may use this much memory and write files up to this size.
#[cfg(unix)]
const MEMORY: u64 = 4 << 30;
#[cfg(unix)]
const FILE_SIZE: u64 = 1 << 30;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Bubblewrap,
    MacOs,
}

#[derive(Clone, Debug)]
pub struct Sandbox {
    kind: Kind,
    /// Folders a build must not see, such as the server data and the home folder.
    hidden: Vec<PathBuf>,
}

impl Sandbox {
    /// The sandbox of this machine, if it works here. `hidden` lists folders that
    /// builds must not read, such as the server's data and home folders.
    pub fn detect(hidden: Vec<PathBuf>) -> Option<Self> {
        let kind = if cfg!(target_os = "linux") {
            Kind::Bubblewrap
        } else if cfg!(target_os = "macos") {
            Kind::MacOs
        } else {
            return None;
        };
        let hidden = hidden
            .into_iter()
            .filter_map(|path| path.canonicalize().ok())
            .collect();
        let sandbox = Self { kind, hidden };
        let mut probe = sandbox.wrap(Command::new("true"), Path::new("/")).ok()?;
        let works = probe
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success());
        works.then_some(sandbox)
    }

    /// Hide one more folder from builds.
    pub fn hide(mut self, path: &Path) -> Self {
        if let Ok(path) = path.canonicalize() {
            self.hidden.push(path);
        }
        self
    }

    pub fn kind(&self) -> Kind {
        self.kind
    }

    pub fn name(&self) -> &'static str {
        match self.kind {
            Kind::Bubblewrap => "bubblewrap",
            Kind::MacOs => "the macOS sandbox",
        }
    }

    /// Run `command` inside the sandbox, with read and write access to `project`.
    /// Folders named by its environment, such as package caches, stay readable.
    pub fn wrap(&self, command: Command, project: &Path) -> io::Result<Command> {
        let project = project.canonicalize()?;
        let readable = readable_paths(&command, &project);
        let mut wrapped = match self.kind {
            Kind::Bubblewrap => bubblewrap(&command, &project, &self.hidden, &readable),
            Kind::MacOs => macos(&command, &project, &self.hidden, &readable),
        };
        for (key, value) in command.get_envs() {
            match value {
                Some(value) => wrapped.env(key, value),
                None => wrapped.env_remove(key),
            };
        }
        if let Some(dir) = command.get_current_dir() {
            wrapped.current_dir(dir);
            // latexmk changes directory for bibliography and index tools. Its
            // Perl Cwd helper tracks PWD, so an inherited server directory can
            // send the next compiler outside the permitted working tree.
            wrapped.env("PWD", dir.canonicalize()?).env_remove("OLDPWD");
        }
        // TeX writes font and Lua caches. Keep them with the project.
        let cache = project.join(".texium/build/texmf-var");
        for variable in ["TEXMFVAR", "TEXMFCACHE"] {
            if !command.get_envs().any(|(key, _)| key == variable) {
                wrapped.env(variable, &cache);
            }
        }
        limit(&mut wrapped);
        Ok(wrapped)
    }
}

/// Absolute folders in the environment of a command, such as TEXINPUTS entries.
fn readable_paths(command: &Command, project: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = command
        .get_envs()
        .filter_map(|(_, value)| value)
        .flat_map(|value| {
            value
                .to_string_lossy()
                .split([':', ';'])
                .map(|part| PathBuf::from(part.trim_end_matches('/').trim_start_matches("!!")))
                .collect::<Vec<_>>()
        })
        .filter(|path| path.is_absolute())
        .filter_map(|path| path.canonicalize().ok())
        .filter(|path| path.is_dir() && !path.starts_with(project))
        .collect();
    found.sort();
    found.dedup();
    found
}

fn program_and_args(command: &Command) -> (OsString, Vec<OsString>) {
    (
        command.get_program().to_owned(),
        command.get_args().map(OsStr::to_owned).collect(),
    )
}

fn bubblewrap(
    command: &Command,
    project: &Path,
    hidden: &[PathBuf],
    readable: &[PathBuf],
) -> Command {
    let mut wrapped = Command::new("bwrap");
    // A new process namespace ends every TeX process when the build is stopped.
    wrapped.args(["--unshare-all", "--die-with-parent", "--new-session"]);
    wrapped.args([
        "--ro-bind",
        "/",
        "/",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
    ]);
    for path in hidden {
        wrapped.arg("--tmpfs").arg(path);
    }
    for path in readable {
        wrapped.arg("--ro-bind").arg(path).arg(path);
    }
    wrapped.arg("--bind").arg(project).arg(project);
    let (program, args) = program_and_args(command);
    wrapped.arg("--").arg(program).args(args);
    wrapped
}

// The last matching rule of a profile wins, so later rules open exceptions.
fn macos(command: &Command, project: &Path, hidden: &[PathBuf], readable: &[PathBuf]) -> Command {
    let quote = |path: &Path| {
        let text = path
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        format!("(subpath \"{text}\")")
    };
    let list = |paths: &[PathBuf]| {
        paths
            .iter()
            .map(|path| quote(path))
            .collect::<Vec<_>>()
            .join(" ")
    };
    let mut profile = String::from("(version 1)(allow default)(deny network*)");
    if !hidden.is_empty() {
        profile += &format!("(deny file-read* file-write* {})", list(hidden));
    }
    if !readable.is_empty() {
        profile += &format!("(allow file-read* {})", list(readable));
    }
    profile += &format!("(allow file-read* file-write* {})", quote(project));
    let mut wrapped = Command::new("sandbox-exec");
    let (program, args) = program_and_args(command);
    wrapped.arg("-p").arg(profile).arg(program).args(args);
    wrapped
}

#[cfg(unix)]
fn limit(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: setrlimit is async-signal-safe and touches no memory of the parent.
    unsafe {
        command.pre_exec(|| {
            for (resource, value) in [(libc::RLIMIT_AS, MEMORY), (libc::RLIMIT_FSIZE, FILE_SIZE)] {
                let limit = libc::rlimit {
                    rlim_cur: value as libc::rlim_t,
                    rlim_max: value as libc::rlim_t,
                };
                // macOS does not enforce RLIMIT_AS. Keep going if a limit is refused.
                libc::setrlimit(resource, &limit);
            }
            Ok(())
        });
    }
}

#[cfg(not(unix))]
fn limit(_: &mut Command) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(command: &Command) -> Vec<String> {
        command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect()
    }

    // Bubblewrap exists only on Linux, and its arguments use Unix paths.
    #[cfg(unix)]
    #[test]
    fn bubblewrap_hides_data_and_opens_the_project() {
        let project = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        let mut inner = Command::new("latexmk");
        inner.arg("main.tex").current_dir(project.path());
        inner.env("TEXINPUTS", format!(".:{}//:", cache.path().display()));
        let sandbox = Sandbox {
            kind: Kind::Bubblewrap,
            hidden: vec!["/srv/data".into()],
        };
        let wrapped = sandbox.wrap(inner, project.path()).unwrap();
        let list = args(&wrapped);
        let text = list.join(" ");
        let real = project.path().canonicalize().unwrap();
        let cache = cache.path().canonicalize().unwrap();
        assert_eq!(wrapped.get_program(), "bwrap");
        assert!(
            text.starts_with("--unshare-all --die-with-parent --new-session --ro-bind / /"),
            "{text}"
        );
        // Order matters: hide the data, then open the cache and the project.
        let position = |item: &str| list.iter().position(|arg| arg == item).unwrap();
        assert!(position("/srv/data") < position(&cache.to_string_lossy()));
        assert!(
            text.contains(&format!(
                "--bind {0} {0} -- latexmk main.tex",
                real.display()
            )),
            "{text}"
        );
        assert!(wrapped
            .get_envs()
            .any(|(key, value)| key == "PWD" && value == Some(real.as_os_str())));
        assert!(wrapped
            .get_envs()
            .any(|(key, value)| key == "OLDPWD" && value.is_none()));
        assert!(wrapped.get_envs().any(|(key, value)| key == "TEXMFVAR"
            && value.is_some_and(|v| Path::new(v).starts_with(&real))));
    }

    #[test]
    fn macos_profile_denies_then_allows() {
        let project = tempfile::tempdir().unwrap();
        let sandbox = Sandbox {
            kind: Kind::MacOs,
            hidden: vec![r#"/data/"quoted""#.into()],
        };
        let wrapped = sandbox
            .wrap(Command::new("latexmk"), project.path())
            .unwrap();
        let list = args(&wrapped);
        assert_eq!((list[0].as_str(), list[2].as_str()), ("-p", "latexmk"));
        let profile = &list[1];
        assert!(
            profile.contains(r#"(deny file-read* file-write* (subpath "/data/\"quoted\""))"#),
            "{profile}"
        );
        assert!(
            profile.find("(deny file-read*").unwrap()
                < profile.find("(allow file-read* file-write*").unwrap()
        );
        assert!(profile.contains("(deny network*)"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_sandbox_blocks_hidden_files() {
        let data = tempfile::tempdir().unwrap();
        let project = data.path().join("projects/mine");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(data.path().join("secret"), "x").unwrap();
        std::fs::write(project.join("own"), "x").unwrap();
        let sandbox = Sandbox::detect(vec![data.path().to_owned()]).expect("sandbox-exec works");
        let read = |file: &Path| {
            let mut cat = Command::new("cat");
            cat.arg(file);
            sandbox
                .wrap(cat, &project)
                .unwrap()
                .output()
                .unwrap()
                .status
                .success()
        };
        assert!(read(&project.join("own")));
        assert!(!read(&data.path().join("secret")));
    }
}
