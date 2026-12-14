//! The CLI's three modes (BAUPLAN 9.2), chosen in this order: a service
//! token in `WIREVAULT_TOKEN`, then a reachable desktop app, else
//! standalone. Standalone and token mode exist; T8 adds the desktop mode
//! and `--mode`.

use std::env::VarError;

use zeroize::Zeroizing;

use crate::api::{self, Api, Error};
use crate::config::Config;
use crate::session;
use crate::sync::{self, View};
use crate::token::{self, SERVER_VAR, TOKEN_VAR, TokenSession};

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

/// The vaults of this call's mode, synced and opened. In token mode the
/// token session lives as long as the returned guard and ends with it.
pub fn view(config: &Config, insecure_http: bool) -> Result<(View, Option<TokenSession>), Error> {
    let token = match std::env::var(TOKEN_VAR) {
        Ok(token) => Some(Zeroizing::new(token)),
        Err(VarError::NotPresent) => None,
        // Set but unreadable: never a silent fall-back to another mode.
        Err(VarError::NotUnicode(_)) => {
            return Err(Error::Config(format!("{TOKEN_VAR} is not valid UTF-8")));
        }
    };
    match Mode::detect(token.as_deref().map(String::as_str)) {
        Mode::Token => {
            // Never the login server: the token's `authKey` would go to it.
            let server = std::env::var(SERVER_VAR)
                .ok()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    Error::Config(format!(
                        "the token mode needs {SERVER_VAR}: the address of the server that issued the token"
                    ))
                })?;
            // The address rule as for `login`: the token travels to it.
            let server = api::check_server(&server, insecure_http)?;
            let session = token::sign_in(token.as_deref().expect("token mode"), &server)?;
            Ok((session.sync()?, Some(session)))
        }
        Mode::Standalone => {
            let (session, unlocked) = session::unlocked(config)?;
            let api = Api::new(config.origin()?, Some(&session.token));
            Ok((sync::sync(&api, &unlocked)?, None))
        }
        Mode::Desktop => Err(Error::Other(
            "the desktop mode is not available in this version".into(),
        )),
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
