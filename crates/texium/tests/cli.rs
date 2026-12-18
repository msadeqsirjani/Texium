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
        command
            .current_dir(&self.0)
            .env("PATH", &self.0)
            .env("TEXIUM_CACHE_DIR", self.0.join("cache"));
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

#[test]
fn package_pins_survive_offline_builds_and_reject_tampering() {
    let project = Project::new();
    let root = &project.0;
    let database = root.join("tlpkg/texlive.tlpdb");
    fs::create_dir(root.join("tlpkg")).unwrap();
    let files = root.join("texmf-dist/tex/latex/example");
    fs::create_dir_all(&files).unwrap();
    for package in ["example", "helper"] {
        fs::write(files.join(format!("{package}.sty")), package).unwrap();
    }
    let records = "name example
category Package
revision 10
depend helper
runfiles size=1
 texmf-dist/tex/latex/example/example.sty

name helper
category Package
revision 2
runfiles size=1
 texmf-dist/tex/latex/example/helper.sty";
    fs::write(&database, records).unwrap();
    let invoke = |args: &[&str]| {
        project
            .cli()
            .env("TEXIUM_TEXLIVE_ROOT", root)
            .args(args)
            .output()
            .unwrap()
    };
    let added = invoke(&["add", "example"]);
    assert!(
        added.status.success(),
        "{}",
        String::from_utf8_lossy(&added.stderr)
    );
    assert_eq!(
        String::from_utf8(added.stdout).unwrap(),
        "example r10\n  helper r2\n"
    );
    let manifest = root.join("Texium.toml");
    let lock = root.join("Texium.lock");
    let original = fs::read(&lock).unwrap();
    let requirements = fs::read(&manifest).unwrap();
    assert!(!invoke(&["add", "unknown"]).status.success());
    assert_eq!(fs::read(&manifest).unwrap(), requirements);
    assert_eq!(fs::read(&lock).unwrap(), original);
    fs::write(&database, records.replace("revision 10", "revision 11")).unwrap();
    assert!(invoke(&["add", "example"]).status.success());
    assert_eq!(fs::read(&lock).unwrap(), original);
    assert!(invoke(&["update"]).status.success());
    assert_ne!(fs::read(&lock).unwrap(), original);
    fs::remove_dir_all(root.join(".texium/packages")).unwrap();
    assert!(invoke(&["sync"]).status.success());
    fs::remove_file(database).unwrap();
    let second = Project::new();
    fs::copy(&manifest, second.0.join("Texium.toml")).unwrap();
    fs::copy(&lock, second.0.join("Texium.lock")).unwrap();
    let restored = second
        .cli()
        .env("TEXIUM_CACHE_DIR", root.join("cache"))
        .arg("sync")
        .output()
        .unwrap();
    assert!(
        restored.status.success(),
        "{}",
        String::from_utf8_lossy(&restored.stderr)
    );
    assert!(invoke(&["sync"]).status.success());
    fs::write(&manifest, "packages = []").unwrap();
    assert!(!invoke(&["tree"]).status.success());
    fs::write(manifest, requirements).unwrap();
    let package = fs::read_dir(root.join(".texium/packages"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    fs::write(package.join("unexpected.sty"), "new content").unwrap();
    assert!(!invoke(&["sync"]).status.success());
    texium_core::init(root).unwrap();
    let failure = invoke(&["build"]);
    assert!(String::from_utf8_lossy(&failure.stderr).contains("checksum mismatch"));
}

#[cfg(unix)]
#[test]
fn legacy_alias_forwards_arguments_and_status_without_host_inputs() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let project = Project::new();
    let root = &project.0;
    let shim = root.join("shims");
    fs::create_dir(&shim).unwrap();
    symlink(env!("CARGO_BIN_EXE_texium"), shim.join("pdflatex")).unwrap();
    fs::write(root.join("Texium.toml"), "isolated = true\npackages = []\n").unwrap();
    assert!(project
        .cli()
        .arg("update")
        .output()
        .unwrap()
        .status
        .success());
    let driver = root.join("pdflatex");
    fs::write(
        &driver,
        r#"#!/bin/sh
echo "$TEXINPUTS"
echo "$1"
echo "$2"
exit 17
"#,
    )
    .unwrap();
    fs::set_permissions(driver, fs::Permissions::from_mode(0o700)).unwrap();
    for mut command in [Command::new(shim.join("pdflatex")), {
        let mut cli = project.cli();
        cli.arg("pdflatex");
        cli
    }] {
        let result = command
            .current_dir(root)
            .env("PATH", std::env::join_paths([&shim, root]).unwrap())
            .env("TEXIUM_CACHE_DIR", root.join("cache"))
            .env("TEXINPUTS", "/outside:")
            .args(["-halt-on-error", "paper draft.tex"])
            .output()
            .unwrap();
        assert_eq!(result.status.code(), Some(17));
        assert_eq!(result.stdout, b".\n-halt-on-error\npaper draft.tex\n");
    }
}

#[test]
fn offline_update_preserves_pins_and_rejects_insecure_sources() {
    let project = Project::new();
    let manifest = project.0.join("Texium.toml");
    let lock = project.0.join("Texium.lock");
    fs::write(&manifest, "packages = []").unwrap();
    assert!(project
        .cli()
        .arg("update")
        .output()
        .unwrap()
        .status
        .success());
    let original = fs::read(&lock).unwrap();
    for (url, expected) in [
        ("http://example.invalid", "HTTPS"),
        ("https://example.invalid", "TEXIUM_OFFLINE"),
    ] {
        let document = format!("repository = {url:?}\npackages = [\"example\"]\n");
        fs::write(&manifest, &document).unwrap();
        let result = project
            .cli()
            .env("TEXIUM_OFFLINE", "1")
            .arg("update")
            .output()
            .unwrap();
        assert!(!result.status.success());
        assert!(String::from_utf8_lossy(&result.stderr).contains(expected));
        assert_eq!(fs::read(&lock).unwrap(), original);
        assert_eq!(fs::read_to_string(&manifest).unwrap(), document);
    }
}

#[cfg(unix)]
#[test]
fn auto_install_uses_file_owner_and_retries_only_when_enabled() {
    use std::os::unix::fs::PermissionsExt;
    let project = Project::new();
    let root = &project.0;
    texium_core::init(root).unwrap();
    fs::create_dir(root.join("tlpkg")).unwrap();
    let input = "texmf-dist/tex/latex/bundle/example.sty";
    fs::create_dir_all(root.join(input).parent().unwrap()).unwrap();
    fs::write(root.join(input), "example").unwrap();
    fs::write(
        root.join("tlpkg/texlive.tlpdb"),
        format!("name bundle\ncategory Package\nrevision 1\nrunfiles size=1\n {input}\n"),
    )
    .unwrap();
    let driver = root.join("latexmk");
    fs::write(
        &driver,
        r#"#!/bin/sh
out=.texium/build/pdflatex/main
case "$TEXINPUTS" in
  */texmf-dist/tex/latex//*) echo success > "$out.pdf" ;;
  *) echo "LaTeX Error: File \`example.sty' not found." > "$out.log"; exit 12 ;;
esac
"#,
    )
    .unwrap();
    fs::set_permissions(driver, fs::Permissions::from_mode(0o700)).unwrap();
    let invoke = |args: &[&str]| {
        project
            .cli()
            .env("TEXIUM_TEXLIVE_ROOT", root)
            .args(args)
            .output()
            .unwrap()
    };
    let build = || invoke(&["build"]);
    assert!(!build().status.success());
    assert!(!root.join("Texium.lock").exists());
    fs::write(root.join("Texium.toml"), "auto_install = true\n").unwrap();
    // Even with a known owner and auto-install enabled, locked builds must
    // propagate the driver failure without adding the missing package.
    assert!(invoke(&["update"]).status.success());
    let lock = root.join("Texium.lock");
    let original = fs::read(&lock).unwrap();
    for command in ["build", "watch"] {
        let failure = invoke(&[command, "--locked"]);
        assert!(!failure.status.success());
        assert!(String::from_utf8_lossy(&failure.stderr).contains("latexmk failed"));
        assert_eq!(fs::read(&lock).unwrap(), original);
        assert_eq!(
            fs::read_to_string(root.join("Texium.toml")).unwrap(),
            "auto_install = true\n"
        );
    }
    fs::remove_file(lock).unwrap();
    let result = build();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(fs::read_to_string(root.join("Texium.toml"))
        .unwrap()
        .contains("\"bundle\""));
    fs::remove_file(root.join("tlpkg/texlive.tlpdb")).unwrap();
    assert!(invoke(&["build", "--locked"]).status.success());
    assert!(build().status.success());
}

#[test]
fn resource_only_package_sets_bibliography_and_font_paths() {
    let project = Project::new();
    let root = &project.0;
    fs::create_dir(root.join("tlpkg")).unwrap();
    let mut record =
        String::from("name resources\ncategory Package\nrevision 1\nrunfiles size=1\n");
    let files = [
        ("BIBINPUTS", "bibtex/bib/example/test.bib"),
        ("BSTINPUTS", "bibtex/bst/example/test.bst"),
        ("TFMFONTS", "fonts/tfm/example/test.tfm"),
        ("AFMFONTS", "fonts/afm/example/test.afm"),
        ("CMAPFONTS", "fonts/cmap/example/test.cmap"),
        ("INDEXSTYLE", "makeindex/example/test.ist"),
        ("TEXFONTMAPS", "fonts/map/glyphlist/example/test.txt"),
        ("LUAINPUTS", "scripts/lua-alt-getopt/example/test.lua"),
    ];
    for (_, file) in files {
        let path = root.join("texmf-dist").join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, file).unwrap();
        record.push_str(&format!(" RELOC/{file}\n"));
    }
    // An executable sibling listed in the index must never be requested from the source.
    record.push_str(" RELOC/scripts/lua-alt-getopt/extra.sh\n");
    fs::write(root.join("tlpkg/texlive.tlpdb"), record).unwrap();
    let output = project
        .cli()
        .env("TEXIUM_TEXLIVE_ROOT", root)
        .args(["add", "resources"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    fs::remove_dir_all(root.join("texmf-dist")).unwrap();
    let mut command = Command::new("kpsewhich");
    texium_core::packages::Environment::load(root)
        .unwrap()
        .apply(&mut command)
        .unwrap();
    for (variable, file) in files {
        let (_, value) = command
            .get_envs()
            .find(|(key, _)| *key == variable)
            .unwrap();
        let directory = std::env::split_paths(value.unwrap()).nth(1).unwrap();
        assert!(directory.starts_with(root.join(".texium/packages")));
        assert_eq!(
            fs::read_to_string(directory.join(&file[file.find("example/").unwrap()..])).unwrap(),
            file
        );
    }
}

#[test]
fn legacy_pin_restores_only_original_inputs_until_update() {
    let project = Project::new();
    let root = &project.0;
    let db = root.join("tlpkg/texlive.tlpdb");
    fs::create_dir(root.join("tlpkg")).unwrap();
    let style = "texmf-dist/tex/latex/example/example.sty";
    let bib = "texmf-dist/bibtex/bib/example/example.bib";
    let plain = "texmf-dist/tex/plain/example/plain.tex";
    for file in [style, bib, plain] {
        fs::create_dir_all(root.join(file).parent().unwrap()).unwrap();
        fs::write(root.join(file), file).unwrap();
    }
    let record = format!("name example\ncategory Package\nrevision 1\nrunfiles size=1\n {style}\n");
    fs::write(&db, &record).unwrap();
    let invoke = |args: &[&str]| {
        let result = project
            .cli()
            .env("TEXIUM_TEXLIVE_ROOT", root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    };
    invoke(&["add", "example"]);
    let lock = root.join("Texium.lock");
    let original = fs::read_to_string(&lock).unwrap();
    let legacy = original.replace("\"resources\": true,", "");
    assert_ne!(legacy, original);
    fs::write(&lock, &legacy).unwrap();
    fs::write(db, format!("{record} {bib}\n {plain}\n")).unwrap();
    fs::remove_dir_all(root.join("cache")).unwrap();
    fs::remove_dir_all(root.join(".texium/packages")).unwrap();
    invoke(&["sync"]);
    assert_eq!(fs::read_to_string(&lock).unwrap(), legacy);
    invoke(&["update"]);
    assert_ne!(fs::read_to_string(lock).unwrap(), original);
}

#[test]
fn engine_specific_inputs_are_scoped_and_restorable() {
    use texium_core::packages::Environment;
    let project = Project::new();
    let root = &project.0;
    fs::create_dir(root.join("tlpkg")).unwrap();
    let mut record = String::from("name mixed\ncategory Package\nrevision 1\nrunfiles size=1\n");
    for tree in [
        "lualatex", "luatex", "xelatex", "xetex", "latex", "generic", "plain",
    ] {
        let file = format!("tex/{tree}/mixed/driver.sty");
        let path = root.join("texmf-dist").join(&file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, tree).unwrap();
        record.push_str(&format!(" RELOC/{file}\n"));
    }
    fs::write(root.join("tlpkg/texlive.tlpdb"), record).unwrap();
    fs::write(
        root.join("Texium.toml"),
        "isolated = true\npackages = [\"mixed\"]",
    )
    .unwrap();
    for action in ["update", "sync"] {
        if action == "sync" {
            fs::remove_dir_all(root.join("cache")).unwrap();
            fs::remove_dir_all(root.join(".texium/packages")).unwrap();
        }
        let result = project
            .cli()
            .env("TEXIUM_TEXLIVE_ROOT", root)
            .arg(action)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
    for engine in Engine::ALL {
        let mut command = Command::new(engine.executable());
        Environment::load_for_engine(root, Some(engine))
            .unwrap()
            .apply(&mut command)
            .unwrap();
        let paths = command
            .get_envs()
            .find(|(key, _)| *key == "TEXINPUTS")
            .unwrap()
            .1
            .unwrap();
        let trees: Vec<_> = std::env::split_paths(paths)
            .skip(1)
            .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        let expected = match engine {
            Engine::PdfLatex => vec!["latex", "generic", "plain"],
            Engine::LuaLatex => vec!["lualatex", "luatex", "latex", "generic", "plain"],
            Engine::XeLatex => vec!["xelatex", "xetex", "latex", "generic", "plain"],
        };
        assert_eq!(trees, expected);
        assert_eq!(
            command
                .get_envs()
                .any(|(key, value)| key == "LUAINPUTS" && value.is_some()),
            engine == Engine::LuaLatex
        );
    }
}

#[test]
fn failed_restores_never_publish_unverified_files() {
    let project = Project::new();
    let root = &project.0;
    fs::create_dir(root.join("tlpkg")).unwrap();
    let file = "texmf-dist/tex/latex/test/demo.sty";
    let input = root.join(file);
    fs::create_dir_all(input.parent().unwrap()).unwrap();
    fs::write(&input, "original").unwrap();
    fs::write(
        root.join("tlpkg/texlive.tlpdb"),
        format!("name demo\ncategory Package\nrevision 1\nrunfiles size=1\n {file}\n"),
    )
    .unwrap();
    let invoke = |args: &[&str]| {
        project
            .cli()
            .env("TEXIUM_TEXLIVE_ROOT", root)
            .args(args)
            .output()
            .unwrap()
    };
    assert!(invoke(&["add", "demo"]).status.success());
    let lock = fs::read(root.join("Texium.lock")).unwrap();
    let cache = root.join(".texium/packages");
    fs::remove_dir_all(&cache).unwrap();
    fs::remove_dir_all(root.join("cache")).unwrap();
    fs::write(&input, "changed").unwrap();
    let rejected = invoke(&["sync"]);
    assert!(!rejected.status.success());
    assert!(String::from_utf8_lossy(&rejected.stderr).contains("repository contents differ"));
    assert_eq!(fs::read_dir(&cache).unwrap().count(), 0);
    assert_eq!(fs::read_dir(root.join("cache")).unwrap().count(), 0);
    assert_eq!(fs::read(root.join("Texium.lock")).unwrap(), lock);
    #[cfg(unix)]
    {
        let outside = Project::new();
        let external = outside.0.join("demo.sty");
        fs::write(&external, "original").unwrap();
        fs::remove_file(&input).unwrap();
        std::os::unix::fs::symlink(external, &input).unwrap();
        let result = invoke(&["sync"]);
        assert!(!result.status.success());
        assert!(String::from_utf8_lossy(&result.stderr).contains("inside the repository"));
        assert_eq!(fs::read_dir(&cache).unwrap().count(), 0);
        fs::remove_file(&input).unwrap();
    }
    fs::write(&input, "original").unwrap();
    assert!(invoke(&["sync"]).status.success());
}

#[test]
fn unresolved_transitive_requirement_fails_before_installation() {
    let project = Project::new();
    let root = &project.0;
    fs::create_dir(root.join("tlpkg")).unwrap();
    let mut records = String::new();
    for (name, dependencies) in [
        ("paper", "depend helper"),
        ("helper", "depend paper\ndepend missing"),
    ] {
        records.push_str(&format!("name {name}\ncategory Package\nrevision 1\n{dependencies}\nrunfiles size=1\n RELOC/tex/latex/{name}/{name}.sty\n\n"));
    }
    // No source files exist. Resolution should identify the missing edge first.
    fs::write(root.join("tlpkg/texlive.tlpdb"), records).unwrap();
    let output = project
        .cli()
        .env("TEXIUM_TEXLIVE_ROOT", root)
        .args(["add", "paper"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    let error = String::from_utf8_lossy(&output.stderr);
    assert!(error.contains("paper -> helper -> missing"), "{error}");
    for path in ["Texium.toml", "Texium.lock", ".texium/packages", "cache"] {
        assert!(!root.join(path).exists());
    }
}

#[test]
fn native_dependencies_are_verified_without_caching_executables() {
    let project = Project::new();
    let root = &project.0;
    let bin = root.join("bin/test");
    let exe = format!("helper{}", std::env::consts::EXE_SUFFIX);
    fs::create_dir_all(&bin).unwrap();
    fs::create_dir(root.join("tlpkg")).unwrap();
    fs::write(
        bin.join(format!("kpsewhich{}", std::env::consts::EXE_SUFFIX)),
        "probe",
    )
    .unwrap();
    fs::write(
        root.join("tlpkg/texlive.tlpdb"),
        format!(
            "name demo
category Package
revision 10
depend helper
runfiles size=1
 RELOC/tex/latex/demo/demo.sty

name helper
category TLCore
revision 11
depend helper.ARCH

name helper.test
category TLCore
revision 12
binfiles arch=test size=1
 bin/test/{exe}"
        ),
    )
    .unwrap();
    let inputs = root.join("texmf-dist/tex/latex/demo");
    fs::create_dir_all(&inputs).unwrap();
    fs::write(inputs.join("demo.sty"), "example").unwrap();
    let invoke = |args: &[&str]| {
        project
            .cli()
            .env("PATH", &bin)
            .env("TEXIUM_TEXLIVE_ROOT", root)
            .env("TEXIUM_OFFLINE", "1")
            .args(args)
            .output()
            .unwrap()
    };
    let missing = invoke(&["add", "demo"]);
    assert!(!missing.status.success());
    assert!(String::from_utf8_lossy(&missing.stderr).contains("missing native tool"));
    assert!(!root.join("Texium.lock").exists());
    assert!(!root.join(".texium/packages").exists());
    let tool = bin.join(&exe);
    fs::write(&tool, "original").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let output = invoke(&["add", "demo"]);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("helper.test r12 (runtime)"));
    assert_eq!(fs::read_dir(root.join("cache")).unwrap().count(), 1);
    assert!(invoke(&["sync"]).status.success());
    let shadow = root.join("shadow");
    fs::create_dir(&shadow).unwrap();
    fs::copy(&tool, shadow.join(&exe)).unwrap();
    let conflict = project
        .cli()
        .env("PATH", std::env::join_paths([&shadow, &bin]).unwrap())
        .arg("sync")
        .output()
        .unwrap();
    assert!(!conflict.status.success());
    assert!(String::from_utf8_lossy(&conflict.stderr).contains("shadowed on PATH"));
    fs::write(tool, "modified").unwrap();
    let changed = invoke(&["sync"]);
    assert!(!changed.status.success());
    assert!(String::from_utf8_lossy(&changed.stderr).contains("native tool checksum mismatch"));
    assert!(invoke(&["update"]).status.success());
}

#[test]
fn development_and_japanese_trees_are_scoped_to_the_requested_format() {
    use texium_core::packages::Environment;
    let project = Project::new();
    let root = &project.0;
    fs::create_dir(root.join("tlpkg")).unwrap();
    let mut db = String::from("name formats\ncategory Package\nrevision 1\nrunfiles size=6\n");
    for tree in ["latex", "latex-dev", "ptex", "uptex", "platex", "uplatex"] {
        let file = format!("tex/{tree}/base/test.tex");
        let path = root.join("texmf-dist").join(&file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, tree).unwrap();
        db.push_str(&format!(" RELOC/{file}\n"));
    }
    fs::write(root.join("tlpkg/texlive.tlpdb"), db).unwrap();
    fs::write(
        root.join("Texium.toml"),
        "isolated = true\npackages = [\"formats\"]",
    )
    .unwrap();
    assert!(project
        .cli()
        .env("TEXIUM_TEXLIVE_ROOT", root)
        .arg("update")
        .status()
        .unwrap()
        .success());
    for (program, expected) in [
        ("pdflatex", vec!["latex"]),
        ("xelatex", vec!["latex"]),
        ("pdflatex-dev", vec!["latex-dev", "latex"]),
        ("uplatex", vec!["uplatex", "platex", "latex"]),
        ("ptex", vec!["ptex", "latex"]),
        (
            "uplatex-dev",
            vec!["latex-dev", "uplatex", "platex", "latex"],
        ),
    ] {
        let mut command = Command::new(program);
        Environment::load_for_program(root, program)
            .unwrap()
            .apply(&mut command)
            .unwrap();
        let (_, value) = command
            .get_envs()
            .find(|(key, _)| *key == "TEXINPUTS")
            .unwrap();
        let names: Vec<_> = std::env::split_paths(value.unwrap())
            .skip(1)
            .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, expected, "{program}");
    }
}

#[test]
fn collections_pin_nested_runtime_revisions_and_reject_isolation() {
    let project = Project::new();
    let root = &project.0;
    let bin = root.join("bin/test");
    fs::create_dir_all(&bin).unwrap();
    fs::write(
        bin.join(format!("kpsewhich{}", std::env::consts::EXE_SUFFIX)),
        "probe",
    )
    .unwrap();
    fs::create_dir(root.join("tlpkg")).unwrap();
    let db = root.join("tlpkg/texlive.tlpdb");
    let index = "name collection-fonts
category Collection
revision 1
depend collection-base

name collection-base
category Collection
revision 2
depend fonts

name fonts
category Package
revision 3
runfiles size=1
 RELOC/fonts/tfm/demo/font.tfm";
    fs::write(&db, index).unwrap();
    let invoke = |args: &[&str]| {
        project
            .cli()
            .env("PATH", &bin)
            .env("TEXIUM_TEXLIVE_ROOT", root)
            .env("TEXIUM_OFFLINE", "1")
            .args(args)
            .output()
            .unwrap()
    };
    let add = invoke(&["add", "collection-fonts"]);
    assert!(
        add.status.success(),
        "{}",
        String::from_utf8_lossy(&add.stderr)
    );
    assert!(String::from_utf8_lossy(&add.stdout).contains("runtime collection, 3 records"));
    let lock = root.join("Texium.lock");
    let saved = fs::read(&lock).unwrap();
    assert!(!root.join(".texium/packages").exists());
    fs::write(&db, index.replace("revision 3", "revision 4")).unwrap();
    let drift = invoke(&["sync"]);
    assert!(!drift.status.success());
    assert!(String::from_utf8_lossy(&drift.stderr).contains("collection-fonts changed"));
    assert_eq!(fs::read(&lock).unwrap(), saved);
    assert!(invoke(&["update"]).status.success());
    assert_ne!(fs::read(&lock).unwrap(), saved);
    fs::write(&db, index.replace("depend fonts", "depend absent")).unwrap();
    let missing = invoke(&["update"]);
    assert!(!missing.status.success());
    assert!(String::from_utf8_lossy(&missing.stderr).contains("missing installed component absent"));
    fs::write(&db, index).unwrap();
    fs::write(
        root.join("Texium.toml"),
        "isolated = true\npackages = [\"collection-fonts\"]",
    )
    .unwrap();
    for action in ["sync", "update"] {
        let rejected = invoke(&[action]);
        assert!(!rejected.status.success());
        assert!(String::from_utf8_lossy(&rejected.stderr).contains("isolated projects"));
    }
}

#[test]
fn locked_build_never_initializes_or_updates_pins() {
    let project = Project::new();
    let root = &project.0;
    texium_core::init(root).unwrap();
    let manifest = root.join("Texium.toml");
    let lock = root.join("Texium.lock");
    let settings = "engine = \"xelatex\"\nauto_install = true\npackages = []\n";
    fs::write(&manifest, settings).unwrap();
    for command in ["build", "watch"] {
        let result = project.cli().args([command, "--locked"]).output().unwrap();
        assert!(!result.status.success());
        assert!(String::from_utf8_lossy(&result.stderr).contains("--locked requires"));
        assert!(!lock.exists());
    }
    assert!(project
        .cli()
        .arg("update")
        .output()
        .unwrap()
        .status
        .success());
    let original = fs::read(&lock).unwrap();
    let source = root.join("main.tex");
    assert!(Build::from_project(&source, None)
        .unwrap()
        .pdf()
        .ends_with("xelatex/main.pdf"));
    assert!(Build::from_project(&source, Some(Engine::LuaLatex))
        .unwrap()
        .pdf()
        .ends_with("lualatex/main.pdf"));
    fs::write(&manifest, settings.replace("[]", "[\"unknown\"]")).unwrap();
    let result = project.cli().args(["build", "--locked"]).output().unwrap();
    assert!(String::from_utf8_lossy(&result.stderr).contains("stale"));
    fs::write(&manifest, "engine = \"unknown\"").unwrap();
    assert!(!project
        .cli()
        .arg("update")
        .output()
        .unwrap()
        .status
        .success());
    assert_eq!(fs::read(lock).unwrap(), original);
}

#[test]
fn migrate_texlive_snapshots_the_source_and_preserves_existing_pins() {
    let project = Project::new();
    let source = Project::new();
    let bin = source.0.join("bin/test");
    fs::create_dir_all(&bin).unwrap();
    for tool in [
        "latexmk",
        "pdflatex",
        "xelatex",
        "lualatex",
        "kpsewhich",
        "bibtex",
    ] {
        fs::write(
            bin.join(format!("{tool}{}", std::env::consts::EXE_SUFFIX)),
            tool,
        )
        .unwrap();
    }
    fs::create_dir_all(source.0.join("texmf-dist/fonts")).unwrap();
    for name in [
        "tlpkg/texlive.tlpdb",
        "texmf-var/web2c/pdftex/pdflatex.fmt",
        "texmf-var/web2c/xetex/xelatex.fmt",
        "texmf-var/web2c/luahbtex/lualatex.fmt",
    ] {
        let path = source.0.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, name).unwrap();
    }
    let migrate = || {
        project
            .cli()
            .env("TEXIUM_OFFLINE", "1")
            .env("TEXIUM_TEXLIVE_ROOT", &source.0)
            .args(["migrate", "--from", "texlive"])
            .output()
            .unwrap()
    };
    let result = migrate();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let lock = project.0.join("Texium.runtime.lock");
    let pins = fs::read(&lock).unwrap();
    fs::write(source.0.join("tlpkg/texlive.tlpdb"), "new revision").unwrap();
    assert!(!migrate().status.success());
    assert_eq!(fs::read(lock).unwrap(), pins);
    assert!(project
        .cli()
        .args(["runtime", "verify"])
        .status()
        .unwrap()
        .success());
}
