//! `wirevault breach check`: whether a password appears in the
//! Have-I-Been-Pwned list, through the server's leak-check proxy as the web
//! app does it: only the first 5 hex characters of the SHA-1 go out
//! (k-anonymity, core `breach_query`), the match happens here
//! (`breach_count`). A rate limit (`429`) is retried after 2, 4 and 8 s.
//!
//! The password comes from stdin, or a hidden prompt on a terminal, never
//! from the command line. The proxy needs a signed-in session: the
//! standalone one (`login`, no unlock). An automation account may not use
//! it, so the token mode is refused before any request.

use std::io::{IsTerminal, Read};
use std::time::Duration;

use wirevault_core::breach::{breach_count, breach_query};
use zeroize::Zeroizing;

use crate::api::{Api, Error};
use crate::config::Config;
use crate::mode::{self, Mode};
use crate::session::Session;

const BACKOFF: [u64; 3] = [2, 4, 8];

pub fn check(config: &Config, forced: Option<Mode>) -> Result<(), Error> {
    if forced == Some(Mode::Desktop) {
        return Err(Error::Config(
            "the desktop app does not offer the leak check; it uses the CLI's own session".into(),
        ));
    }
    refuse_token(forced)?;
    let password = password()?;
    let count = count(config, &password)?;
    if count > 0 {
        println!("found {count} times in known data breaches: do not use this password");
    } else {
        println!("not found in known data breaches");
    }
    Ok(())
}

/// The token mode may not use the leak check: refused before any request.
pub fn refuse_token(forced: Option<Mode>) -> Result<(), Error> {
    let token_mode = match forced {
        Some(Mode::Token) => true,
        Some(_) => false,
        None => mode::token_var()?.is_some(),
    };
    if token_mode {
        return Err(Error::Denied(
            "an automation account cannot use the leak check; sign in with `wirevault login` \
             and use --mode standalone"
                .into(),
        ));
    }
    Ok(())
}

/// How often `password` appears in known breaches, through the standalone
/// session's leak-check proxy.
pub fn count(config: &Config, password: &str) -> Result<u32, Error> {
    let session = Session::load(config)?
        .ok_or_else(|| Error::SignedOut("not signed in; run `wirevault login`".into()))?;
    let api = Api::new(config.origin()?, Some(&session.token));
    let query = breach_query(password);
    Ok(breach_count(&range(&api, &query.prefix)?, &query.suffix))
}

fn password() -> Result<Zeroizing<String>, Error> {
    let password = read_secret("Password to check")?;
    if password.is_empty() {
        return Err(Error::Config("no password given".into()));
    }
    Ok(password)
}

/// A secret from a hidden prompt `<what>: ` on a terminal, else all of
/// stdin without one line break at its end; never from the command line.
pub fn read_secret(what: &str) -> Result<Zeroizing<String>, Error> {
    if std::io::stdin().is_terminal() {
        return rpassword::prompt_password(format!("{what}: "))
            .map(Zeroizing::new)
            .map_err(|e| Error::Other(format!("cannot read the value: {}", e.kind())));
    }
    let mut text = Zeroizing::new(String::new());
    std::io::stdin()
        .read_to_string(&mut text)
        .map_err(|e| Error::Config(format!("cannot read the value: {}", e.kind())))?;
    // One line break at the end is the line's, not the secret's.
    let end = text.strip_suffix('\n').unwrap_or(&text);
    Ok(Zeroizing::new(
        end.strip_suffix('\r').unwrap_or(end).to_owned(),
    ))
}

fn range(api: &Api, prefix: &str) -> Result<String, Error> {
    let path = format!("/api/v1/breach/range/{prefix}");
    let mut waits = BACKOFF.iter();
    loop {
        match api.call("GET", &path, None) {
            Err(Error::Http { status: 429, code }) => match waits.next() {
                Some(wait) => std::thread::sleep(Duration::from_secs(*wait)),
                None => {
                    return Err(Error::Other(format!(
                        "the leak check is rate limited (server answered 429 {code}); try again later"
                    )));
                }
            },
            Err(Error::Http { status: 503, .. }) => {
                return Err(Error::Other(
                    "the leak check is switched off on this server".into(),
                ));
            }
            Err(Error::Http { status, code }) => {
                return Err(Error::Other(format!(
                    "the leak check failed (server answered {status} {code}); nothing was checked"
                )));
            }
            other => return other,
        }
    }
}
