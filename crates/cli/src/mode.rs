//! The CLI's three modes (BAUPLAN 9.2), chosen in this order: a service
//! token in `WIREVAULT_TOKEN`, then a desktop app that is reachable,
//! unlocked and has the integration switched on, else standalone.
//! `--mode desktop|standalone|token` forces one.

use std::env::VarError;
use std::time::Duration;

use zeroize::Zeroizing;

use crate::api::{self, Api, Error};
use crate::config::Config;
use crate::desktop::{self, Attached};
use crate::session;
use crate::sync::{self, View};
use crate::token::{self, SERVER_VAR, TOKEN_VAR, TokenSession};

/// How the CLI reaches the vaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum Mode {
    /// Attached to the desktop app over its local socket.
    Desktop,
    /// Its own session (`login`) and master password (`unlock`).
    Standalone,
    /// An automation account's token (`WIREVAULT_TOKEN`).
    Token,
}

impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Mode::Standalone => "standalone",
            Mode::Token => "token",
            Mode::Desktop => "desktop",
        }
    }
}

/// The mode of this call, with what it needs.
pub enum Chosen<A = Attached> {
    Standalone,
    Token(Zeroizing<String>),
    Desktop(A),
}

impl<A> Chosen<A> {
    pub fn mode(&self) -> Mode {
        match self {
            Chosen::Standalone => Mode::Standalone,
            Chosen::Token(_) => Mode::Token,
            Chosen::Desktop(_) => Mode::Desktop,
        }
    }
}

/// The value of `WIREVAULT_TOKEN`; set but empty counts as unset.
pub fn token_var() -> Result<Option<Zeroizing<String>>, Error> {
    match std::env::var(TOKEN_VAR) {
        Ok(token) => Ok(Some(Zeroizing::new(token)).filter(|t| !t.is_empty())),
        Err(VarError::NotPresent) => Ok(None),
        // Set but unreadable: never a silent fall-back to another mode.
        Err(VarError::NotUnicode(_)) => {
            Err(Error::Config(format!("{TOKEN_VAR} is not valid UTF-8")))
        }
    }
}

/// This call's mode: `forced` (`--mode`), else by the order above. A
/// `WIREVAULT_TOKEN` that is not UTF-8 is a usage error unless `forced`
/// is standalone or desktop. A forced
/// desktop mode that cannot attach is an error (exit code 3 or 4); unforced,
/// such an app is passed over.
pub fn choose(forced: Option<Mode>) -> Result<Chosen, Error> {
    // A forced standalone or desktop mode does not look at the token.
    let token = match forced {
        None | Some(Mode::Token) => token_var()?,
        Some(Mode::Standalone | Mode::Desktop) => None,
    };
    pick(forced, token, desktop::attach)
}

fn pick<A>(
    forced: Option<Mode>,
    token: Option<Zeroizing<String>>,
    attach: impl FnOnce() -> Result<A, Error>,
) -> Result<Chosen<A>, Error> {
    match (forced, token) {
        (Some(Mode::Standalone), _) => Ok(Chosen::Standalone),
        (Some(Mode::Desktop), _) => attach().map(Chosen::Desktop),
        (Some(Mode::Token) | None, Some(token)) => Ok(Chosen::Token(token)),
        (Some(Mode::Token), None) => Err(Error::Config(format!(
            "--mode token needs the service token in {TOKEN_VAR}"
        ))),
        (None, None) => Ok(attach().map_or(Chosen::Standalone, Chosen::Desktop)),
    }
}

/// The server of the token mode from `WIREVAULT_SERVER`, by the address
/// rule; never the login server: the token's `authKey` would go to it.
pub fn token_server(insecure_http: bool) -> Result<String, Error> {
    let server = std::env::var(SERVER_VAR)
        .ok()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            Error::Config(format!(
                "the token mode needs {SERVER_VAR}: the address of the server that issued the token"
            ))
        })?;
    api::check_server(&server, insecure_http)
}

/// The vaults of the token mode (`token`) or else the standalone mode,
/// synced and opened. In token mode the token session lives as long as the
/// returned guard and ends with it.
pub fn view(
    config: &Config,
    token: Option<&str>,
    insecure_http: bool,
) -> Result<(View, Option<TokenSession>), Error> {
    match token {
        Some(token) => {
            let server = token_server(insecure_http)?;
            let session = token::sign_in(token, &server)?;
            Ok((session.sync()?, Some(session)))
        }
        None => {
            let (session, unlocked) = session::unlocked(config)?;
            let api = Api::new(config.origin()?, Some(&session.token));
            Ok((sync::sync(&api, &unlocked)?, None))
        }
    }
}

/// As [`view`], plus the session's API with `timeout` per request, for
/// more requests after the sync (a file).
pub fn view_and_api(
    config: &Config,
    token: Option<&str>,
    insecure_http: bool,
    timeout: Duration,
) -> Result<(View, Api, Option<TokenSession>), Error> {
    match token {
        Some(token) => {
            let server = token_server(insecure_http)?;
            let session = token::sign_in(token, &server)?;
            let view = session.sync()?;
            let api = session.api().with_timeout(timeout);
            Ok((view, api, Some(session)))
        }
        None => {
            let (session, unlocked) = session::unlocked(config)?;
            let api = Api::new(config.origin()?, Some(&session.token));
            let view = sync::sync(&api, &unlocked)?;
            Ok((view, api.with_timeout(timeout), None))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::cli_exit_code;

    fn token() -> Option<Zeroizing<String>> {
        Some(Zeroizing::new("wvs_x".into()))
    }

    fn attached() -> Result<(), Error> {
        Ok(())
    }

    fn locked() -> Result<(), Error> {
        Err(Error::Locked("unlock the WireVault desktop app".into()))
    }

    fn never() -> Result<(), Error> {
        panic!("the desktop app was asked")
    }

    fn mode(chosen: Result<Chosen<()>, Error>) -> Result<Mode, u8> {
        chosen.map(|c| c.mode()).map_err(|e| cli_exit_code(&e))
    }

    #[test]
    fn a_token_wins_then_an_attached_app_then_standalone() {
        assert_eq!(mode(pick(None, token(), never)), Ok(Mode::Token));
        assert_eq!(mode(pick(None, None, attached)), Ok(Mode::Desktop));
        // A locked or unreachable app is passed over.
        assert_eq!(mode(pick(None, None, locked)), Ok(Mode::Standalone));
    }

    #[test]
    fn mode_forces_one() {
        assert_eq!(
            mode(pick(Some(Mode::Standalone), token(), never)),
            Ok(Mode::Standalone)
        );
        assert_eq!(
            mode(pick(Some(Mode::Desktop), token(), attached)),
            Ok(Mode::Desktop)
        );
        // Forced, a locked app is an error: exit code 4.
        assert_eq!(mode(pick(Some(Mode::Desktop), None, locked)), Err(4));
        assert_eq!(
            mode(pick(Some(Mode::Token), token(), never)),
            Ok(Mode::Token)
        );
        // Forced without a token: a usage error.
        assert_eq!(mode(pick(Some(Mode::Token), None, never)), Err(2));
    }
}
