use std::ffi::OsString;
use std::path::Path;
use std::process::Command;

use crate::{BuildMode, Engine};

pub(crate) const LATEXMK: &str = "latexmk";

pub(crate) fn build_command(
    root: &Path,
    source: &Path,
    output: &Path,
    engine: Engine,
    mode: BuildMode,
    force: bool,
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
            "-halt-on-error",
            "-file-line-error",
            "-synctex=1",
            "-latexoption=-no-shell-escape",
        ])
        .arg(output_arg);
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
    fn watch_flags_are_only_used_for_continuous_builds() {
        let root = Path::new("paper directory");
        let source = Path::new("./-first draft.tex");
        for mode in [BuildMode::Once, BuildMode::Watch] {
            let command =
                build_command(root, source, Path::new("out"), Engine::XeLatex, mode, false);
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
