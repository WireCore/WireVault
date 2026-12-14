//! `wirevault status`: mode, server, signed in, locked or unlocked; nothing
//! secret. The exit code says the same for scripts: 0 unlocked, 3 not
//! signed in, 4 locked. No request to the server.

use crate::api::Error;
use crate::config::Config;
use crate::mode::Mode;
use crate::session::{self, SESSION_VAR, Session};

pub fn status(config: &Config, mode: Mode) -> Result<(), Error> {
    println!("mode: {}", mode.name());
    if mode != Mode::Standalone {
        return Err(Error::Other(format!(
            "the {} mode is not available in this version",
            mode.name()
        )));
    }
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
