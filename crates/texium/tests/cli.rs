use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use texium_core::{Build, BuildError, Engine};

struct Project(PathBuf);

impl Project {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!("texium test {}-{id}", std::process::id()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn cli(&self) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_texium"));
        command.current_dir(&self.0).env("PATH", &self.0);
        command
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn init_preserves_user_edits() {
    let project = Project::new();
    let args = ["init", "paper"];
    assert!(project.cli().args(args).output().unwrap().status.success());
    let source = project.0.join("paper/main.tex");
    fs::write(&source, "my document").unwrap();
    assert!(!project.cli().args(args).output().unwrap().status.success());
    assert_eq!(fs::read_to_string(source).unwrap(), "my document");
}

#[test]
fn invalid_arguments_have_no_side_effects() {
    let project = Project::new();
    for args in [
        &["init", "--unknown"][..],
        &["build", "a.tex", "b.tex"],
        &["watch", "--engine"],
        &["build", "--engine", "unsupported"],
        &["build", "--engine", "xelatex", "--engine", "pdflatex"],
    ] {
        let output = project.cli().args(args).output().unwrap();
        assert!(!output.status.success());
        assert!(!output.stderr.is_empty());
    }
    assert_eq!(fs::read_dir(&project.0).unwrap().count(), 0);
}

#[test]
fn missing_toolchain_is_reported() {
    let project = Project::new();
    let output = project.cli().arg("doctor").output().unwrap();
    assert!(!output.status.success());
    let report = String::from_utf8(output.stdout).unwrap();
    assert!(report.contains("latexmk"));
    for engine in Engine::ALL {
        assert!(report.contains(engine.executable()));
    }
}

#[test]
fn build_rejects_non_files_and_retains_io_errors() {
    let project = Project::new();
    let source = project.0.join("chapter.tex");
    assert!(matches!(Build::new(&source, Engine::default()),
        Err(BuildError::ReadSource { source, .. }) if source.kind() == std::io::ErrorKind::NotFound));
    fs::create_dir(&source).unwrap();
    assert!(matches!(
        Build::new(&source, Engine::default()),
        Err(BuildError::InvalidSource(_))
    ));
}

#[test]
fn lock_excludes_other_builds_and_releases_after_failure() {
    let project = Project::new();
    let source = texium_core::init(&project.0).unwrap();
    let build = Build::new(&source, Engine::default()).unwrap();
    let output = build.pdf().parent().unwrap();
    fs::create_dir_all(output).unwrap();
    let lock = fs::File::create(output.join(".texium.lock")).unwrap();
    lock.try_lock().unwrap();
    let blocked = project.cli().arg("build").output().unwrap();
    assert!(!blocked.status.success());
    assert!(String::from_utf8_lossy(&blocked.stderr).contains("another Texium build"));
    drop(lock);
    for _ in 0..2 {
        let result = project.cli().arg("build").output().unwrap();
        assert!(!result.status.success());
        assert!(String::from_utf8_lossy(&result.stderr).contains("texium doctor"));
    }
}

#[cfg(unix)]
#[test]
fn subprocess_status_and_missing_output_propagate_to_the_cli() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new();
    texium_core::init(&project.0).unwrap();
    let driver = project.0.join("latexmk");
    fs::write(&driver, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&driver, fs::Permissions::from_mode(0o700)).unwrap();
    let missing = project.cli().arg("build").output().unwrap();
    assert!(!missing.status.success());
    assert!(String::from_utf8_lossy(&missing.stderr).contains("did not produce"));
    fs::write(driver, "#!/bin/sh\nexit 12\n").unwrap();
    let failed = project.cli().arg("build").output().unwrap();
    assert!(!failed.status.success());
    assert!(String::from_utf8_lossy(&failed.stderr).contains("latexmk failed"));
}
