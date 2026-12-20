use std::ffi::OsString;
use std::path::Path;
use std::process::Command;

use crate::{BuildMode, CompileOptions, Engine};

pub(crate) const LATEXMK: &str = "latexmk";

pub(crate) fn build_command(
    root: &Path,
    source: &Path,
    output: &Path,
    engine: Engine,
    mode: BuildMode,
    force: bool,
    options: CompileOptions,
) -> Command {
    let engine_flag = match engine {
        Engine::PdfLatex => "-pdf",
        Engine::XeLatex => "-pdfxe",
        Engine::LuaLatex => "-pdflua",
    };
    let mut output_arg = OsString::from("-outdir=");
    output_arg.push(output);

    let mut command = Command::new(LATEXMK);
    command
        .current_dir(root)
        .args([
            "-norc",
            engine_flag,
            "-interaction=nonstopmode",
            "-file-line-error",
            "-synctex=1",
            "-latexoption=-no-shell-escape",
        ])
        .arg(output_arg);
    if !options.continue_on_error {
        command.arg("-halt-on-error");
    }
    if options.draft {
        command.arg(r"-usepretex=\PassOptionsToPackage{draft}{graphicx}\PassOptionsToPackage{draft}{graphics}");
    }
    if force {
        command.arg("-g");
    }
    if mode == BuildMode::Watch {
        command.args(["-pvc", "-view=none"]);
    }
    command.arg(source);
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editor_options_change_error_handling_and_graphics() {
        let options = CompileOptions {
            draft: true,
            continue_on_error: true,
        };
        let command = build_command(
            Path::new("."),
            Path::new("./main.tex"),
            Path::new("out"),
            Engine::PdfLatex,
            BuildMode::Once,
            false,
            options,
        );
        let args: Vec<_> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(!args.iter().any(|arg| arg == "-halt-on-error"));
        assert!(args
            .iter()
            .any(|arg| arg.starts_with("-usepretex=") && arg.contains("{draft}{graphicx}")));
    }

    #[test]
    fn watch_flags_are_only_used_for_continuous_builds() {
        let root = Path::new("paper directory");
        let source = Path::new("./-first draft.tex");
        for mode in [BuildMode::Once, BuildMode::Watch] {
            let command = build_command(
                root,
                source,
                Path::new("out"),
                Engine::XeLatex,
                mode,
                false,
                CompileOptions::default(),
            );
            assert_eq!(command.get_current_dir(), Some(root));
            let args: Vec<_> = command.get_args().collect();
            assert_eq!(args.last().copied(), Some(source.as_os_str()));
            for flag in ["-pvc", "-view=none"] {
                assert_eq!(
                    args.contains(&std::ffi::OsStr::new(flag)),
                    mode == BuildMode::Watch
                );
            }
            for flag in [
                "-halt-on-error",
                "-norc",
                "-pdfxe",
                "-latexoption=-no-shell-escape",
                "-outdir=out",
            ] {
                assert!(args.contains(&std::ffi::OsStr::new(flag)));
            }
        }
    }
}
