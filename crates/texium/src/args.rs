use std::ffi::OsString;
use std::path::PathBuf;

use texium_core::{BuildMode, Engine, DEFAULT_SOURCE};

pub(crate) const HELP: &str = "\
Texium — local LaTeX builds

Usage:
  texium init [DIRECTORY]
  texium build [SOURCE] [--engine ENGINE] [--locked]
  texium watch [SOURCE] [--engine ENGINE] [--locked]
  texium add PACKAGE
  texium tree
  texium sync
  texium update
  texium export [DIRECTORY]
  texium migrate --from texlive
  texium runtime install|verify|rollback
  texium runtime upgrade [DIRECTORY]
  texium runtime import|export DIRECTORY
  texium serve
  texium doctor
  texium <pdflatex|xelatex|lualatex|latexmk|bibtex|biber|makeindex|kpsewhich> [ARGS...]
  texium <latex|tex|pdftex|xetex|luatex> [ARGS...]
  texium <ptex|eptex|uptex|euptex|platex|uplatex> [ARGS...]
  texium <latex-dev|pdflatex-dev|xelatex-dev|lualatex-dev|platex-dev|uplatex-dev> [ARGS...]
  texium --version

SOURCE defaults to main.tex. --engine overrides the Texium.toml setting.
ENGINE is pdflatex (default), xelatex, or lualatex.
--locked requires a matching package lock and disables automatic additions.
Use -- before a path beginning with a hyphen.";

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum CliCommand {
    Help,
    Version,
    Init {
        directory: PathBuf,
    },
    Compile {
        source: PathBuf,
        engine: Option<Engine>,
        locked: bool,
        mode: BuildMode,
    },
    Add(String),
    Tree,
    Sync,
    Update,
    Export(PathBuf),
    Runtime(RuntimeAction),
    Serve,
    Doctor,
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum RuntimeAction {
    MigrateTexLive,
    Install,
    Upgrade(Option<PathBuf>),
    Rollback,
    Verify,
    Import(PathBuf),
    Export(PathBuf),
}

impl CliCommand {
    pub(crate) fn parse(args: &[OsString]) -> Result<Self, String> {
        let Some((command, args)) = args.split_first() else {
            return Ok(Self::Help);
        };
        if args == ["--help"]
            && matches!(
                command.to_str(),
                Some(
                    "init"
                        | "build"
                        | "watch"
                        | "serve"
                        | "doctor"
                        | "add"
                        | "tree"
                        | "sync"
                        | "update"
                        | "migrate"
                        | "runtime"
                        | "export"
                )
            )
        {
            return Ok(Self::Help);
        }

        match command.to_str() {
            Some("-h" | "--help" | "help") if args.is_empty() => Ok(Self::Help),
            Some("-V" | "--version") if args.is_empty() => Ok(Self::Version),
            Some("init") => {
                let directory = match args {
                    [] => PathBuf::from("."),
                    [flag, directory] if flag == "--" => PathBuf::from(directory),
                    [directory] if !directory.as_encoded_bytes().starts_with(b"-") => {
                        PathBuf::from(directory)
                    }
                    _ => return Err("usage: texium init [DIRECTORY]".into()),
                };
                Ok(Self::Init { directory })
            }
            Some("build" | "watch") => {
                let (source, engine, locked) = build_args(args)?;
                let mode = if command == "watch" {
                    BuildMode::Watch
                } else {
                    BuildMode::Once
                };
                Ok(Self::Compile {
                    source,
                    engine,
                    locked,
                    mode,
                })
            }
            Some("add") => match args {
                [name] => Ok(Self::Add(
                    name.to_str().ok_or("invalid package name")?.to_owned(),
                )),
                _ => Err("usage: texium add PACKAGE".into()),
            },
            Some("tree") if args.is_empty() => Ok(Self::Tree),
            Some("sync") if args.is_empty() => Ok(Self::Sync),
            Some("update") if args.is_empty() => Ok(Self::Update),
            Some("export") => match args {
                [] => Ok(Self::Export("texium-export".into())),
                [path] if !path.as_encoded_bytes().starts_with(b"-") => {
                    Ok(Self::Export(path.into()))
                }
                _ => Err("usage: texium export [DIRECTORY]".into()),
            },
            Some("migrate") if args == ["--from", "texlive"] => {
                Ok(Self::Runtime(RuntimeAction::MigrateTexLive))
            }
            Some("migrate") => Err("usage: texium migrate --from texlive".into()),
            Some("runtime") => match args {
                [verb] if verb == "rollback" => Ok(Self::Runtime(RuntimeAction::Rollback)),
                [verb] if verb == "upgrade" => Ok(Self::Runtime(RuntimeAction::Upgrade(None))),
                [verb, path] if verb == "upgrade" => Ok(Self::Runtime(RuntimeAction::Upgrade(Some(path.into())))),
                [verb] if verb == "install" => Ok(Self::Runtime(RuntimeAction::Install)),
                [verb] if verb == "verify" => Ok(Self::Runtime(RuntimeAction::Verify)),
                [verb, path] if verb == "import" => {
                    Ok(Self::Runtime(RuntimeAction::Import(path.into())))
                }
                [verb, path] if verb == "export" => {
                    Ok(Self::Runtime(RuntimeAction::Export(path.into())))
                }
                _ => Err("usage: texium runtime install|verify|upgrade [DIR]|rollback|import DIR|export DIR".into()),
            },
            Some("serve") if args.is_empty() => Ok(Self::Serve),
            Some("doctor") if args.is_empty() => Ok(Self::Doctor),
            _ => Err("invalid command or arguments; run texium --help".into()),
        }
    }
}

fn build_args(args: &[OsString]) -> Result<(PathBuf, Option<Engine>, bool), String> {
    let mut args = args.iter();
    let mut source = None;
    let mut engine = None;
    let mut positional = false;
    let mut locked = false;
    while let Some(arg) = args.next() {
        if !positional {
            match arg.to_str() {
                Some("--") => {
                    positional = true;
                    continue;
                }
                Some("--locked") => {
                    if locked {
                        return Err("--locked may only be given once".into());
                    }
                    locked = true;
                    continue;
                }
                Some("--engine") => {
                    if engine.is_some() {
                        return Err("--engine may only be given once".into());
                    }
                    let name = args
                        .next()
                        .and_then(|value| value.to_str())
                        .ok_or("--engine needs an engine name")?;
                    engine = Some(name.parse()?);
                    continue;
                }
                _ if arg.as_encoded_bytes().starts_with(b"-") => {
                    return Err(format!("unknown option {arg:?}"));
                }
                _ => {}
            }
        }
        if source.is_some() {
            return Err("expected one .tex source file".into());
        }
        source = Some(PathBuf::from(arg));
    }
    Ok((
        source.unwrap_or_else(|| DEFAULT_SOURCE.into()),
        engine,
        locked,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_defaults_to_the_starter_document() {
        assert_eq!(
            CliCommand::parse(&["build".into()]).unwrap(),
            CliCommand::Compile {
                source: "main.tex".into(),
                engine: None,
                locked: false,
                mode: BuildMode::Once,
            }
        );
    }

    #[test]
    fn watch_accepts_explicit_engine_and_hyphenated_path() {
        let args = [
            "watch",
            "--locked",
            "--engine",
            "lualatex",
            "--",
            "-draft.tex",
        ]
        .map(OsString::from);
        assert_eq!(
            CliCommand::parse(&args).unwrap(),
            CliCommand::Compile {
                source: "-draft.tex".into(),
                engine: Some(Engine::LuaLatex),
                locked: true,
                mode: BuildMode::Watch,
            }
        );
    }
}
