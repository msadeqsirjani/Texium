use std::ffi::OsString;
use std::path::PathBuf;

use crate::web::server::Command;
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
  texium server start --data DIR [--listen ADDRESS] [--url URL] [--trust-users] [--no-sandbox]
                      [--build-slots N] [--build-timeout SECONDS]
                      [--smtp URL --mail-from ADDRESS [--smtp-user NAME]]
  texium server add-user EMAIL --data DIR [--name NAME]
  texium server reset-password EMAIL --data DIR
  texium server import DIRECTORY --owner EMAIL --data DIR
  texium doctor
  texium <pdflatex|xelatex|lualatex|latexmk|bibtex|biber|makeindex|kpsewhich> [ARGS...]
  texium <latex|tex|pdftex|xetex|luatex> [ARGS...]
  texium <ptex|eptex|uptex|euptex|platex|uplatex> [ARGS...]
  texium <latex-dev|pdflatex-dev|xelatex-dev|lualatex-dev|platex-dev|uplatex-dev> [ARGS...]
  texium --version

SOURCE defaults to main.tex. --engine overrides the Texium.toml setting.
ENGINE is pdflatex (default), xelatex, or lualatex.
serve opens an editor for one person. server is a web app with accounts and projects.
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
    Server(Command),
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
                        | "server"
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
            Some("server") => server_args(args).map(Self::Server),
            Some("doctor") if args.is_empty() => Ok(Self::Doctor),
            _ => Err("invalid command or arguments; run texium --help".into()),
        }
    }
}

fn server_args(args: &[OsString]) -> Result<Command, String> {
    const USAGE: &str = "usage: texium server start|add-user EMAIL|reset-password EMAIL|import DIRECTORY --data DIR; run texium --help";
    let (verb, rest) = args.split_first().ok_or(USAGE)?;
    let (mut data, mut target, mut name, mut owner) = (None, None, None, None);
    let (mut listen, mut url, mut trust_users, mut sandbox) = (None, None, false, true);
    let (mut smtp, mut smtp_user, mut mail_from) = (None, None, None);
    let (mut build_slots, mut build_timeout) = (None, None);
    let mut rest = rest.iter();
    let text = |value: &OsString| value.to_str().map(str::to_owned).ok_or(USAGE);
    while let Some(arg) = rest.next() {
        let mut value = || {
            rest.next()
                .ok_or(format!("{} needs a value", arg.display()))
        };
        match arg.to_str() {
            Some("--data") => data = Some(PathBuf::from(value()?)),
            Some("--listen") => listen = Some(text(value()?)?),
            Some("--url") => url = Some(text(value()?)?),
            Some("--name") => name = Some(text(value()?)?),
            Some("--owner") => owner = Some(text(value()?)?),
            Some("--trust-users") => trust_users = true,
            Some("--no-sandbox") => sandbox = false,
            Some("--build-slots") => {
                let count = text(value()?)?
                    .parse::<usize>()
                    .ok()
                    .filter(|n| (1..=tokio::sync::Semaphore::MAX_PERMITS).contains(n))
                    .ok_or("--build-slots needs a positive number of slots")?;
                build_slots = Some(count);
            }
            Some("--build-timeout") => {
                let seconds = text(value()?)?
                    .parse::<u64>()
                    .ok()
                    .filter(|n| (1..=86400).contains(n))
                    .ok_or("--build-timeout needs a number of seconds between 1 and 86400")?;
                build_timeout = Some(seconds);
            }
            Some("--smtp") => smtp = Some(text(value()?)?),
            Some("--smtp-user") => smtp_user = Some(text(value()?)?),
            Some("--mail-from") => mail_from = Some(text(value()?)?),
            _ if !arg.as_encoded_bytes().starts_with(b"-") && target.is_none() => {
                target = Some(arg.clone())
            }
            _ => return Err(USAGE.into()),
        }
    }
    let data = data.ok_or("choose a folder for the server data with --data DIR")?;
    // Options that belong to another command are mistakes, not extras.
    let serving = listen.is_some()
        || url.is_some()
        || trust_users
        || !sandbox
        || smtp.is_some()
        || smtp_user.is_some()
        || mail_from.is_some()
        || build_slots.is_some()
        || build_timeout.is_some();
    match (verb.to_str(), target) {
        (Some("start"), None) if name.is_none() && owner.is_none() => {
            let listen = listen.unwrap_or_else(|| "127.0.0.1:8040".into());
            let listen = listen.parse().map_err(|_| {
                format!("invalid --listen {listen}: use an address such as 127.0.0.1:8040")
            })?;
            let mail = match (smtp, mail_from) {
                (Some(url), Some(from)) => Some(crate::web::server::Mail {
                    url,
                    from,
                    user: smtp_user,
                }),
                (None, None) if smtp_user.is_none() => None,
                _ => return Err("email needs both --smtp URL and --mail-from ADDRESS".into()),
            };
            Ok(Command::Start {
                data,
                listen,
                url,
                trust_users,
                sandbox,
                build_slots,
                build_timeout,
                mail,
            })
        }
        (Some("add-user"), Some(email)) if !serving && owner.is_none() => Ok(Command::AddUser {
            data,
            email: text(&email)?,
            name,
        }),
        (Some("reset-password"), Some(email)) if !serving && name.is_none() && owner.is_none() => {
            Ok(Command::ResetPassword {
                data,
                email: text(&email)?,
            })
        }
        (Some("import"), Some(path)) if !serving && name.is_none() => Ok(Command::Import {
            data,
            path: path.into(),
            owner: owner.ok_or("choose who gets the projects with --owner EMAIL")?,
        }),
        _ => Err(USAGE.into()),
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
    fn server_commands() {
        let parse = |text: &str| {
            CliCommand::parse(&text.split(' ').map(OsString::from).collect::<Vec<_>>())
        };
        assert_eq!(
            parse("server start --data d").unwrap(),
            CliCommand::Server(Command::Start {
                data: "d".into(),
                listen: "127.0.0.1:8040".parse().unwrap(),
                url: None,
                trust_users: false,
                sandbox: true,
                build_slots: None,
                build_timeout: None,
                mail: None,
            })
        );
        assert_eq!(
            parse("server add-user a@b.org --name Ada --data d").unwrap(),
            CliCommand::Server(Command::AddUser {
                data: "d".into(),
                email: "a@b.org".into(),
                name: Some("Ada".into()),
            })
        );
        assert_eq!(
            parse("server import paper --owner a@b.org --data d").unwrap(),
            CliCommand::Server(Command::Import {
                data: "d".into(),
                path: "paper".into(),
                owner: "a@b.org".into(),
            })
        );
        for bad in [
            "server",
            "server import paper --data d",
            "server start --data d --owner a@b.org",
            "server start",
            "server start --data",
            "server start a@b.org --data d",
            "server start --data d --listen here",
            "server start --data d --build-slots 0",
            "server start --data d --build-timeout 0",
            "server add-user a@b.org --data d --build-slots 2",
            "server add-user --data d",
            "server add-user a@b.org c@d.org --data d",
            "server reset-password a@b.org --data d --trust-users",
            "server stop --data d",
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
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
