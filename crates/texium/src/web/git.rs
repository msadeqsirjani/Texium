//! Git integration for local workspaces and authenticated server project owners.
use super::{error, files, live, read_source, Failure, Session, DEFAULT_SOURCE};
use axum::{
    http::{HeaderMap, StatusCode},
    Extension,
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Seek},
    path::{Path, PathBuf},
    process::{Command, ExitStatus, Stdio},
    sync::Arc,
    time::{Duration, Instant},
};

const TIMEOUT: Duration = Duration::from_secs(120);
const MAX_OUTPUT: u64 = 4 * 1024 * 1024;
const EXCLUDES: [&str; 5] = [
    ".",
    ":(top,exclude,icase).texium",
    ":(top,exclude,icase,glob)**/.texium",
    ":(top,exclude,icase,glob)**/.texium/**",
    ":(top,exclude,icase)Texium Projects",
];

fn bad(message: impl Into<String>) -> Failure {
    (StatusCode::BAD_REQUEST, message.into())
}
fn conflict(message: impl Into<String>) -> Failure {
    (StatusCode::CONFLICT, message.into())
}

struct Output {
    status: ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}
impl Output {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).trim().to_owned()
    }
}

/// Server repositories keep their Git database outside the editable tree.
/// Credentials belong to one request and are available only to network commands.
pub(super) struct ServerGit {
    pub directory: PathBuf,
    pub name: String,
    pub email: String,
    pub token: String,
}

struct Git<'a> {
    root: &'a Path,
    server: Option<&'a ServerGit>,
}

// Git invokes credential helpers with a get, store or erase action. Match the
// full credential context before returning the request's secret; ignore writes.
const HELPER: &str = r#"!f() {
    test "$1" = get || return 0
    protocol= host= path=
    while IFS= read -r line && test -n "$line"; do
        case "$line" in
            protocol=*) protocol=${line#protocol=} ;;
            host=*) host=${line#host=} ;;
            path=*) path=${line#path=} ;;
        esac
    done
    if test "$protocol" = https && test "$host" = github.com && test "$path" = "$TEXIUM_GIT_REPO"; then
        printf '%s\n' 'username=x-access-token' "password=$TEXIUM_GIT_TOKEN"
    fi
}; f"#;

impl Git<'_> {
    fn run(&self, args: &[&str]) -> Result<Output, Failure> {
        self.run_network(args, None)
    }

    fn run_network(&self, args: &[&str], url: Option<&str>) -> Result<Output, Failure> {
        let mut out = tempfile::tempfile().map_err(error)?;
        let mut err = tempfile::tempfile().map_err(error)?;
        let mut command = Command::new("git");
        let isolated = self
            .server
            .map(|_| tempfile::tempdir())
            .transpose()
            .map_err(error)?;
        if let (Some(server), Some(home)) = (self.server, &isolated) {
            // Only trusted executable search paths and essential OS settings survive.
            command.env_clear();
            if let Some(path) = std::env::var_os("PATH") {
                let absolute = std::env::split_paths(&path).filter(|p| p.is_absolute());
                command.env("PATH", std::env::join_paths(absolute).map_err(error)?);
            }
            for key in ["SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR"] {
                if let Some(value) = std::env::var_os(key) {
                    command.env(key, value);
                }
            }
            let config = home.path().join("config");
            fs::write(&config, "").map_err(error)?;
            let empty = home.path().join("empty");
            fs::create_dir(&empty).map_err(error)?;
            command
                .env("HOME", home.path())
                .env("USERPROFILE", home.path())
                .env("XDG_CONFIG_HOME", home.path())
                .env("GIT_CONFIG_GLOBAL", config)
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_ATTR_NOSYSTEM", "1")
                .args([
                    "-c",
                    "protocol.allow=never",
                    "-c",
                    "protocol.https.allow=always",
                    "-c",
                    "http.followRedirects=false",
                    "-c",
                    "http.sslVerify=true",
                    "-c",
                    "credential.helper=",
                    "-c",
                    "credential.useHttpPath=true",
                    "-c",
                    "commit.gpgSign=false",
                    "-c",
                    "gc.auto=0",
                    "-c",
                    "maintenance.auto=false",
                ])
                .arg("-c")
                .arg(format!("core.hooksPath={}", empty.display()))
                .arg("-c")
                .arg(format!("init.templateDir={}", empty.display()))
                .env("GIT_AUTHOR_NAME", &server.name)
                .env("GIT_AUTHOR_EMAIL", &server.email)
                .env("GIT_COMMITTER_NAME", &server.name)
                .env("GIT_COMMITTER_EMAIL", &server.email);
            if args.first() == Some(&"clone") {
                command.env(
                    "GIT_CEILING_DIRECTORIES",
                    self.root
                        .parent()
                        .ok_or_else(|| bad("Invalid project path."))?,
                );
            } else {
                command
                    .env("GIT_DIR", &server.directory)
                    .env("GIT_WORK_TREE", self.root);
            }
            if let Some(url) = url {
                let repo = github_url(url)?;
                if !server.token.is_empty() {
                    command
                        .arg("-c")
                        .arg(format!("credential.helper={HELPER}"))
                        .env("TEXIUM_GIT_REPO", repo)
                        .env("TEXIUM_GIT_TOKEN", &server.token);
                }
            }
        } else {
            for name in [
                "GIT_DIR",
                "GIT_WORK_TREE",
                "GIT_INDEX_FILE",
                "GIT_COMMON_DIR",
                "GIT_OBJECT_DIRECTORY",
                "GIT_ALTERNATE_OBJECT_DIRECTORIES",
            ] {
                command.env_remove(name);
            }
        }
        command
            .current_dir(self.root)
            .args([
                "-c",
                "protocol.ext.allow=never",
                "-c",
                "http.lowSpeedLimit=1024",
                "-c",
                "http.lowSpeedTime=30",
            ])
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "never")
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .stdout(out.try_clone().map_err(error)?)
            .stderr(err.try_clone().map_err(error)?);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let mut child = command.spawn().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                bad("Install Git and make it available on PATH.")
            } else {
                error(e)
            }
        })?;
        let started = Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait().map_err(error)? {
                break status;
            }
            if started.elapsed() >= TIMEOUT {
                #[cfg(unix)]
                // The command owns a separate process group, including remote helpers.
                unsafe {
                    libc::kill(-(child.id() as i32), libc::SIGKILL);
                }
                #[cfg(windows)]
                let _ = Command::new("taskkill")
                    .args(["/PID", &child.id().to_string(), "/T", "/F"])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
                let _ = child.kill();
                let _ = child.wait();
                return Err((
                    StatusCode::REQUEST_TIMEOUT,
                    "Git timed out. Check the repository and connection, then try again.".into(),
                ));
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        let take = |file: &mut fs::File| -> Result<Vec<u8>, Failure> {
            file.rewind().map_err(error)?;
            let mut bytes = Vec::new();
            file.take(MAX_OUTPUT + 1)
                .read_to_end(&mut bytes)
                .map_err(error)?;
            if bytes.len() as u64 > MAX_OUTPUT {
                return Err(bad("Git output exceeds the project operation limit."));
            }
            Ok(bytes)
        };
        Ok(Output {
            status,
            stdout: take(&mut out)?,
            stderr: take(&mut err)?,
        })
    }

    fn checked(&self, args: &[&str], message: &str) -> Result<Output, Failure> {
        let output = self.run(args)?;
        if output.status.success() {
            Ok(output)
        } else {
            Err(conflict(message))
        }
    }
}

// Local repositories and HTTPS Git remotes use the host account's existing
// credentials. Embedded passwords/tokens and remote-helper syntax are refused.
fn remote(value: &str) -> Result<(), Failure> {
    let value = value.trim();
    if value.len() > 2048 || value.is_empty() || value.chars().any(char::is_control) {
        return Err(bad("Enter a Git repository URL or absolute local path."));
    }
    if Path::new(value).is_absolute() {
        return Ok(());
    }
    if let Some(url) = value.strip_prefix("https://") {
        let (host, path) = url.split_once('/').unwrap_or(("", ""));
        if !host.is_empty()
            && !path.is_empty()
            && !host.contains('@')
            && !url.contains(['?', '#', '\\'])
            && !url.chars().any(char::is_whitespace)
        {
            return Ok(());
        }
    }
    Err(bad(
        "Use an HTTPS Git URL without embedded credentials, or an absolute local repository path.",
    ))
}

fn reserved(path: &str) -> bool {
    let mut parts = path.split('/');
    parts.next().is_some_and(|part| {
        part.eq_ignore_ascii_case(".texium") || part.eq_ignore_ascii_case(super::projects::FOLDER)
    }) || parts.any(|part| part.eq_ignore_ascii_case(".texium"))
}

impl Git<'_> {
    fn repository(&self) -> Result<(), Failure> {
        // Git searches ancestors by default. A nested project may never run
        // commands against its parent's repository.
        let top = self
            .checked(
                &["rev-parse", "--show-toplevel"],
                "This project is not a Git repository. Import a repository from the project list.",
            )?
            .text();
        if fs::canonicalize(&top).map_err(error)? != self.root.canonicalize().map_err(error)? {
            return Err(bad(
                "The project must be the root of its own Git repository.",
            ));
        }
        let index = self.checked(&["ls-files", "-z"], "Git could not read the index.")?;
        if index
            .stdout
            .split(|b| *b == 0)
            .any(|path| reserved(&String::from_utf8_lossy(path)))
        {
            return Err(bad("The repository tracks Texium's private workspace files. Remove them from the Git index before using this integration."));
        }
        Ok(())
    }

    /// Check an incoming tree before it can change the project. The repository may
    /// include ordinary non-LaTeX files, but must keep the editor's entry point and
    /// must not replace private project metadata, include links or submodules.
    fn check_tree(&self, reference: &str) -> Result<(), Failure> {
        let output = self.checked(
            &["ls-tree", "-r", "-z", reference],
            "Git could not inspect the selected revision.",
        )?;
        let mut main = false;
        for entry in output
            .stdout
            .split(|b| *b == 0)
            .filter(|entry| !entry.is_empty())
        {
            let text =
                std::str::from_utf8(entry).map_err(|_| bad("Repository paths must be UTF-8."))?;
            let (info, path) = text
                .split_once('\t')
                .ok_or_else(|| bad("Invalid Git tree entry."))?;
            let mode = info.split(' ').next().unwrap_or_default();
            if reserved(path) || !matches!(mode, "100644" | "100755") {
                return Err(bad("Repositories must not contain Texium workspace metadata, symbolic links or submodules."));
            }
            main |= path == DEFAULT_SOURCE;
        }
        if !main {
            return Err(bad("The Git repository must contain main.tex at its root."));
        }
        Ok(())
    }

    fn clone_project(&self, body: &[u8]) -> Result<(), Failure> {
        let value: Value =
            serde_json::from_slice(body).map_err(|_| bad("Invalid Git import request."))?;
        let url = value["remote"]
            .as_str()
            .ok_or_else(|| bad("Enter a Git repository URL."))?
            .trim();
        self.validate_remote(url)?;
        let mut args = vec![
            "clone",
            "--no-checkout",
            "--no-recurse-submodules",
            "--no-hardlinks",
        ];
        let directory;
        if let Some(server) = self.server {
            directory = server
                .directory
                .to_str()
                .ok_or_else(|| bad("Invalid Git storage path."))?;
            args.extend(["--separate-git-dir", directory]);
        }
        args.extend(["--", url, "."]);
        self.checked_network(
            &args,
            url,
            "Git clone failed. Check the repository URL and access credentials.",
        )?;
        if self.server.is_some() {
            fs::remove_file(self.root.join(".git")).map_err(error)?;
        }
        self.check_tree("HEAD")?;
        self.checked(
            &["checkout", "--quiet", "HEAD", "--", "."],
            "Git could not check out the project.",
        )?;
        read_source(self.root.join(DEFAULT_SOURCE)).map_err(error)?;
        let dir = self.root.join(".texium");
        fs::create_dir(&dir).map_err(error)?;
        fs::write(dir.join("editor.json"), r#"{"onOpen":false}"#).map_err(error)?;
        Ok(())
    }

    fn changes(&self) -> Result<Vec<Value>, Failure> {
        let mut args = vec![
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--",
        ];
        args.extend(EXCLUDES);
        let output = self.checked(&args, "Git could not determine the working tree status.")?;
        let mut entries = output
            .stdout
            .split(|b| *b == 0)
            .filter(|entry| !entry.is_empty());
        let mut list = Vec::new();
        while let Some(entry) = entries.next() {
            if entry.len() < 4 || entry[2] != b' ' {
                return Err(error("Invalid Git status."));
            }
            let code = String::from_utf8_lossy(&entry[..2]);
            let path = String::from_utf8_lossy(&entry[3..]);
            let mut item = json!({"code":code,"path":path});
            if code.contains(['R', 'C']) {
                item["from"] = String::from_utf8_lossy(
                    entries.next().ok_or_else(|| error("Invalid Git rename."))?,
                )
                .into_owned()
                .into();
            }
            list.push(item);
        }
        Ok(list)
    }
}

fn conflicts(list: &[Value]) -> Vec<String> {
    list.iter()
        .filter(|item| {
            matches!(
                item["code"].as_str(),
                Some("DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU")
            )
        })
        .filter_map(|item| item["path"].as_str().map(str::to_owned))
        .collect()
}

impl Git<'_> {
    fn merging(&self) -> Result<bool, Failure> {
        Ok(self
            .run(&["rev-parse", "--verify", "-q", "MERGE_HEAD"])?
            .status
            .success())
    }

    fn status(&self) -> Result<Value, Failure> {
        self.repository()?;
        let branch = self.run(&["symbolic-ref", "--short", "HEAD"])?;
        let upstream = self.run(&[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{upstream}",
        ])?;
        let list = self.changes()?;
        let mut value = json!({"branch":if branch.status.success() { branch.text() } else { "Detached HEAD".into() },
        "upstream":upstream.status.success().then(||upstream.text()),"changes":list,"conflicts":conflicts(&list),"merging":self.merging()?,"ahead":0,"behind":0});
        if upstream.status.success() {
            let counts = self
                .checked(
                    &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
                    "Git could not compare the branch with its upstream.",
                )?
                .text();
            let counts: Vec<u64> = counts
                .split_whitespace()
                .filter_map(|n| n.parse().ok())
                .collect();
            if counts.len() == 2 {
                value["ahead"] = counts[0].into();
                value["behind"] = counts[1].into();
            }
        }
        Ok(value)
    }

    /// Resolve the configured upstream to a single remote/branch. Push explicitly
    /// names that branch, regardless of a user's global push.default setting.
    fn upstream(&self, push: bool) -> Result<(String, String, String), Failure> {
        let branch = self
            .checked(
                &["symbolic-ref", "--short", "HEAD"],
                "Check out a branch before syncing.",
            )?
            .text();
        let name = self
            .checked(
                &["config", "--get", &format!("branch.{branch}.remote")],
                "Configure an upstream branch in Git first.",
            )?
            .text();
        let reference = self
            .checked(
                &["config", "--get", &format!("branch.{branch}.merge")],
                "Configure an upstream branch in Git first.",
            )?
            .text();
        if name.starts_with('-')
            || name == "."
            || name.is_empty()
            || !reference.starts_with("refs/heads/")
        {
            return Err(bad("Choose a remote tracking branch in Git first."));
        }
        let mut args = vec!["remote", "get-url", "--all"];
        if push {
            args.push("--push");
        }
        args.push(&name);
        let url = self
            .checked(&args, "Git could not find the upstream remote.")?
            .text();
        if url.lines().count() != 1 {
            return Err(bad(
                "Configure one URL for the upstream remote before syncing.",
            ));
        }
        self.validate_remote(&url)?;
        Ok((name, reference, url))
    }

    fn commit(&self, message: &str) -> Result<(), Failure> {
        if message.trim().is_empty() || message.len() > 1024 {
            return Err(bad("Enter a commit message up to 1,024 bytes."));
        }
        let list = self.changes()?;
        if list.is_empty() && !self.merging()? {
            return Err(conflict("There are no project changes to commit."));
        }
        if !conflicts(&list).is_empty() {
            return Err(conflict(if self.server.is_some() {
                "Resolve the conflicting files, then choose Stage resolved conflicts before committing."
            } else {
                "Resolve and stage the conflicting files in Git before committing."
            }));
        }
        let mut args = vec!["add", "-A", "--"];
        args.extend(EXCLUDES);
        self.checked(&args, "Git could not stage the project files.")?;
        self.repository()?;
        if self.server.is_some() {
            let tree = self
                .checked(&["write-tree"], "Git could not inspect the staged files.")?
                .text();
            self.check_tree(&tree)?;
        }
        let output = self.run(&["commit", "-m", message])?;
        if !output.status.success() {
            // Commit errors contain no remote credentials. Keep the details useful
            // for missing name/email configuration and hook failures.
            if self.server.is_some() {
                return Err(conflict("Git commit failed."));
            }
            let detail = String::from_utf8_lossy(&output.stderr);
            return Err(conflict(format!(
                "Git commit failed. {}",
                detail.chars().take(600).collect::<String>()
            )));
        }
        Ok(())
    }

    fn resolve(&self) -> Result<(), Failure> {
        let paths = conflicts(&self.changes()?);
        if paths.is_empty() {
            return Err(conflict("There are no unresolved merge conflicts."));
        }
        let literal: Vec<String> = paths
            .iter()
            .map(|path| format!(":(literal){path}"))
            .collect();
        let mut args = vec!["add", "-A", "--"];
        args.extend(literal.iter().map(String::as_str));
        self.checked(&args, "Git could not stage the resolved files.")?;
        Ok(())
    }

    fn pull(&self) -> Result<String, Failure> {
        if self.merging()? || !self.changes()?.is_empty() {
            return Err(conflict("Commit or resolve your local changes before pulling. Your working files were preserved."));
        }
        let (name, _, url) = self.upstream(false)?;
        self.checked_network(
            &["fetch", "--no-tags", "--no-recurse-submodules", &name],
            &url,
            "Git fetch failed. Check the remote, connection and configured credentials.",
        )?;
        self.check_tree("@{upstream}")?;
        if !self.changes()?.is_empty() {
            return Err(conflict(
                "Local files changed during the fetch. Commit them before pulling.",
            ));
        }
        let result = self.run(&["merge", "--no-edit", "@{upstream}"])?;
        if result.status.success() {
            return Ok("Pull completed.".into());
        }
        if !conflicts(&self.changes()?).is_empty() {
            return Ok(if self.server.is_some() { "Pull stopped at merge conflicts. Edit the conflicting files, then choose Stage resolved conflicts from the Git menu." } else { "Pull stopped at merge conflicts. Open the conflicting files, resolve them, and stage the resolutions in Git." }.into());
        }
        if self.merging()? {
            return Ok("Git prepared the merge but could not commit it. Review the changes and commit the merge.".into());
        }
        Err(conflict(
            "Git could not merge the upstream branch. Check the repository in Git.",
        ))
    }

    fn push(&self) -> Result<(), Failure> {
        let (name, branch, url) = self.upstream(true)?;
        if self.merging()? || !conflicts(&self.changes()?).is_empty() {
            return Err(conflict("Resolve the merge conflicts before pushing."));
        }
        self.checked_network(
            &[
                "push",
                "--porcelain",
                "--no-recurse-submodules",
                &name,
                &format!("HEAD:{branch}"),
            ],
            &url,
            "Git push was refused. Check your credentials and pull any upstream commits first.",
        )?;
        Ok(())
    }
}

/// Only canonical HTTPS GitHub repository paths are accepted on a server.
fn github_url(url: &str) -> Result<&str, Failure> {
    let invalid = || {
        bad("Enter https://github.com/OWNER/REPOSITORY.git without credentials or URL parameters.")
    };
    let path = url
        .strip_prefix("https://github.com/")
        .ok_or_else(invalid)?;
    let (owner, repo) = path.split_once('/').ok_or_else(invalid)?;
    let name = repo.strip_suffix(".git").ok_or_else(invalid)?;
    if owner.is_empty()
        || owner.len() > 39
        || name.is_empty()
        || name.len() > 100
        || !owner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        || matches!(name, "." | "..")
    {
        return Err(invalid());
    }
    Ok(path)
}

pub(super) fn token(value: &Value, required: bool) -> Result<String, Failure> {
    let token = value
        .get("token")
        .map(|v| v.as_str().ok_or_else(|| bad("Invalid GitHub token.")))
        .transpose()?
        .unwrap_or_default();
    if token.is_empty() && !required {
        return Ok(String::new());
    }
    if !token.starts_with("github_pat_")
        || token.len() <= 11
        || token.len() > 512
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(bad(
            "Enter a fine-grained GitHub personal access token for this repository.",
        ));
    }
    Ok(token.to_owned())
}

impl Git<'_> {
    fn validate_remote(&self, url: &str) -> Result<(), Failure> {
        if self.server.is_some() {
            github_url(url).map(|_| ())
        } else {
            remote(url)
        }
    }
    fn checked_network(&self, args: &[&str], url: &str, message: &str) -> Result<Output, Failure> {
        let output = self.run_network(args, Some(url))?;
        if output.status.success() {
            Ok(output)
        } else {
            Err(conflict(message))
        }
    }
}

pub(super) fn clone_project(root: &Path, body: &[u8]) -> Result<(), Failure> {
    Git { root, server: None }.clone_project(body)
}

pub(super) fn clone_server(root: &Path, body: &[u8], server: &ServerGit) -> Result<(), Failure> {
    Git {
        root,
        server: Some(server),
    }
    .clone_project(body)
}

pub(super) async fn info(Extension(session): Extension<Arc<Session>>) -> Result<String, Failure> {
    info_for(session, None).await
}

pub(super) async fn info_for(
    session: Arc<Session>,
    server: Option<ServerGit>,
) -> Result<String, Failure> {
    tokio::task::spawn_blocking(move || {
        let _writer = session
            .writer
            .try_lock()
            .map_err(|_| conflict("Wait for the current operation to finish."))?;
        let _git = session.git_operation.write().map_err(error)?;
        live::write_for_git(&session)?;
        Ok(Git {
            root: &session.root,
            server: server.as_ref(),
        }
        .status()?
        .to_string())
    })
    .await
    .map_err(error)?
}

pub(super) async fn operation(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
    body: String,
) -> Result<String, Failure> {
    operation_for(session, headers, body, None).await
}

pub(super) async fn operation_for(
    session: Arc<Session>,
    headers: HeaderMap,
    body: String,
    server: Option<ServerGit>,
) -> Result<String, Failure> {
    tokio::task::spawn_blocking(move || {
        let git = Git { root: &session.root, server: server.as_ref() };
        let value: Value = serde_json::from_str(&body).map_err(|_| bad("Invalid Git operation."))?;
        let writer = session.writer.try_lock().map_err(|_| conflict("Wait for the current operation to finish."))?;
        let gate = session.git_operation.write().map_err(error)?;
        session.tree.lock().map_err(error)?.check(&headers)?;
        if session.builds.lock().map_err(error)?.is_active() { return Err(conflict("Wait for the current build to finish.")); }
        git.repository()?;
        live::write_for_git(&session)?;
        let message = match value["action"].as_str() {
            Some("commit") => { git.commit(value["message"].as_str().unwrap_or_default())?; "Project changes committed.".into() }
            Some("resolve") if server.is_some() => { git.resolve()?; "Resolved files staged. Commit to finish the merge.".into() }
            Some("push") => { git.push()?; "Commits pushed.".into() }
            Some("pull") => git.pull()?,
            _ => return Err(bad("Unknown Git operation.")),
        };
        let mut result = json!({"message":message,"status":git.status()?});
        let mut generation = None;
        if value["action"] == "pull" {
            // Keep the file list and live epochs in step with Git's new working
            // tree, including a merge that stopped with conflict markers.
            let mut tree = session.tree.lock().map_err(error)?;
            let next = files::Tree::scan(&session.root, tree.generation + 1).map_err(error)?;
            result["tree"] = json!({"files":next.files,"folders":next.folders,"assets":next.assets,"generation":next.generation});
            generation = Some(next.generation);
            *tree = next;
            live::forget_all(&session)?;
            *session.preview.lock().map_err(error)? = None;
        }
        drop(gate);
        drop(writer);
        if let Some(generation) = generation {
            session.events.emit(json!({"type":"tree","generation":generation}), Some(&headers));
        }
        Ok(result.to_string())
    }).await.map_err(error)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_selection_refuses_credentials_and_transport_helpers() {
        assert!(remote("https://github.com/example/paper.git").is_ok());
        assert!(remote("https://git.example.org:8443/paper.git").is_ok());
        for url in [
            "https://user:token@example.org/paper.git",
            "https://token@example.org/paper",
            "https://example.org/paper?token=x",
            "ext::sh -c echo",
            "-C",
            "relative/path",
            "https://example.org/",
        ] {
            assert!(remote(url).is_err(), "{url}");
        }
    }

    #[test]
    fn keeps_workspace_metadata_out_of_git() {
        for path in [
            ".texium/editor.json",
            "sections/.texium/build/output.pdf",
            "Texium Projects/Other/main.tex",
            ".TEXIUM/private",
        ] {
            assert!(reserved(path), "{path}");
        }
        assert!(!reserved("sections/main.tex"));
        assert!(!reserved(".gitignore"));
    }
}
