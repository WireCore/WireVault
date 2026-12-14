//! The CLI's three modes (BAUPLAN 9.2), chosen in this order: a service
//! token in `WIREVAULT_TOKEN`, then a reachable desktop app, else
//! standalone. Only standalone exists yet: T7 adds the token mode, T8 the
//! desktop mode and `--mode`.

/// How the CLI reaches the vaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Its own session (`login`) and master password (`unlock`).
    Standalone,
    /// An automation account's token (`WIREVAULT_TOKEN`).
    Token,
    /// Attached to the desktop app over its local socket.
    Desktop,
}

impl Mode {
    /// The mode of this call. `token` is the value of `WIREVAULT_TOKEN`.
    pub fn detect(token: Option<&str>) -> Mode {
        if token.is_some_and(|t| !t.is_empty()) {
            Mode::Token
        } else if desktop_available() {
            Mode::Desktop
        } else {
            Mode::Standalone
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Mode::Standalone => "standalone",
            Mode::Token => "token",
            Mode::Desktop => "desktop",
        }
    }
}

/// shortcut: never, until T8 asks the desktop app's socket.
fn desktop_available() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_wins_and_standalone_is_the_rest() {
        assert_eq!(Mode::detect(Some("wvs_x")), Mode::Token);
        assert_eq!(Mode::detect(Some("")), Mode::Standalone);
        assert_eq!(Mode::detect(None), Mode::Standalone);
    }
}
