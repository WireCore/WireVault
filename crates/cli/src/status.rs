//! `wirevault status`: the mode of this call and what it tells without a
//! value; nothing secret. The exit code says the same for scripts: 0 ready,
//! 3 not signed in (or the desktop app not reachable, or the token not
//! accepted), 4 locked.
//!
//! - desktop: the app's account (it is unlocked, else the mode is not
//!   chosen; forced with `--mode desktop`, exit code 3 or 4 with a hint);
//! - token: the server from `WIREVAULT_SERVER`, never the login's, and
//!   whether the token holds there: it signs in and asks `GET /keys/me`, then
//!   the session ends;
//! - standalone: the server, signed in, locked or unlocked, without a
//!   request to the server.

use crate::api::Error;
use crate::config::Config;
use crate::mode::{self, Chosen, Mode};
use crate::session::{self, SESSION_VAR, Session};
use crate::token;

pub fn status(config: &Config, forced: Option<Mode>, insecure_http: bool) -> Result<(), Error> {
    let chosen = mode::choose(forced).inspect_err(|_| {
        if let Some(mode) = forced {
            println!("mode: {}", mode.name());
        }
    })?;
    println!("mode: {}", chosen.mode().name());
    match chosen {
        Chosen::Desktop(attached) => {
            println!("desktop app: unlocked, {}", attached.account());
            Ok(())
        }
        Chosen::Token(token) => {
            let server = mode::token_server(insecure_http)?;
            println!("server: {server}");
            let checked = token::sign_in(&token, &server).and_then(|session| session.check());
            match &checked {
                Ok(()) => println!("token: valid"),
                // A token of the wrong form (exit code 2) or one the server
                // refuses (3).
                Err(Error::SignedOut(_) | Error::Config(_)) => println!("token: not accepted"),
                Err(_) => println!("token: not checked"),
            }
            checked
        }
        Chosen::Standalone => standalone(config),
    }
}

fn standalone(config: &Config) -> Result<(), Error> {
    println!("server: {}", config.server.as_deref().unwrap_or("none"));
    let Some(session) = config
        .server
        .as_ref()
        .map(|_| Session::load(config))
        .transpose()?
        .flatten()
    else {
        println!("signed in: no");
        return Err(Error::SignedOut(
            "not signed in; run `wirevault login`".into(),
        ));
    };
    println!("signed in: yes (user {})", session.user_id);
    let var = std::env::var(SESSION_VAR).ok();
    match session::open_unlocked(config, &session.user_id, var.as_deref()) {
        Ok(_) => {
            println!("vault: unlocked");
            Ok(())
        }
        Err(error) => {
            println!("vault: locked");
            Err(error)
        }
    }
}
