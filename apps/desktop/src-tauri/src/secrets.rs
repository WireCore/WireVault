//! The session token in the system's keyring (Credential Manager, Keychain,
//! Secret Service): service `com.wirecore.wirevault`, account
//! `session:<server origin>`. Never on disk otherwise. Without a keyring
//! nothing is stored and the app connects again on every start.

use keyring::{Entry, Error};

const SERVICE: &str = "com.wirecore.wirevault";

fn entry(server: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, &format!("session:{server}")).map_err(unavailable)
}

/// The keyring is missing, locked or refuses (`NoDefaultStore`,
/// `NoStorageAccess`, any platform failure): the frontend's "no keystore".
fn unavailable(_: Error) -> String {
    "no_keystore".into()
}

/// `NoEntry` is "not connected yet"; every other error is no keyring.
fn lookup(result: Result<String, Error>) -> Result<Option<String>, String> {
    match result {
        Ok(token) => Ok(Some(token)),
        Err(Error::NoEntry) => Ok(None),
        Err(error) => Err(unavailable(error)),
    }
}

pub fn load(server: &str) -> Result<Option<String>, String> {
    lookup(entry(server)?.get_password())
}

pub fn store(server: &str, token: &str) -> Result<(), String> {
    entry(server)?.set_password(token).map_err(unavailable)
}

pub fn forget(server: &str) -> Result<(), String> {
    match entry(server)?.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(error) => Err(unavailable(error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_entry_is_not_connected_and_any_failure_is_no_keystore() {
        assert_eq!(lookup(Ok("t0ken".into())), Ok(Some("t0ken".into())));
        assert_eq!(lookup(Err(Error::NoEntry)), Ok(None));
        for error in [
            Error::NoDefaultStore,
            Error::NoStorageAccess("locked".into()),
            Error::PlatformFailure("dbus".into()),
        ] {
            assert_eq!(lookup(Err(error)), Err("no_keystore".into()));
        }
    }

    /// Against the real keyring: run in the desktop container under
    /// `dbus-run-session` with an unlocked GNOME Keyring
    /// (`cargo test -p wirevault-desktop -- --ignored`).
    #[test]
    #[ignore]
    fn the_keyring_keeps_the_token_per_server_and_forgets_it() {
        let a = "http://secrets-test-a.local";
        let b = "http://secrets-test-b.local";
        forget(a).unwrap();
        forget(b).unwrap();
        assert_eq!(load(a), Ok(None));
        store(a, "token-a").unwrap();
        assert_eq!(load(a), Ok(Some("token-a".into())));
        assert_eq!(load(b), Ok(None));
        store(a, "token-a2").unwrap();
        assert_eq!(load(a), Ok(Some("token-a2".into())));
        forget(a).unwrap();
        assert_eq!(load(a), Ok(None));
        forget(a).unwrap();
    }
}
