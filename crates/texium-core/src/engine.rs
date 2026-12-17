use std::str::FromStr;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Engine {
    #[default]
    PdfLatex,
    XeLatex,
    LuaLatex,
}

impl Engine {
    pub const ALL: [Self; 3] = [Self::PdfLatex, Self::XeLatex, Self::LuaLatex];

    pub fn executable(self) -> &'static str {
        match self {
            Self::PdfLatex => "pdflatex",
            Self::XeLatex => "xelatex",
            Self::LuaLatex => "lualatex",
        }
    }
}

impl FromStr for Engine {
    type Err = String;

    fn from_str(name: &str) -> Result<Self, Self::Err> {
        Self::ALL
            .into_iter()
            .find(|engine| engine.executable() == name)
            .ok_or_else(|| format!("unknown engine {name:?}; use pdflatex, xelatex, or lualatex"))
    }
}
