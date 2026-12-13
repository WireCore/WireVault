//! The session token in the system's keyring (Credential Manager, Keychain,
//! Secret Service): service `com.wirecore.wirevault`, account
//! `session:<server origin>`. Never on disk otherwise. Without a keyring
//! nothing is stored and the app connects again on every start.
//!
//! Beside it, per account, the app's X25519 pairing key for the browser
//! extension (`extension-pair:<server origin>:<userId>`, base64url). Without
//! a keyring there is none, and the extension cannot pair.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use keyring::{Entry, Error};
use wirevault_core::crypto::{Secret32, generate_key_pair};
use zeroize::Zeroizing;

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
    delete(entry(server)?)
}

fn delete(entry: Entry) -> Result<(), String> {
    match entry.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(error) => Err(unavailable(error)),
    }
}

fn pairing_entry(server: &str, user_id: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, &format!("extension-pair:{server}:{user_id}")).map_err(unavailable)
}

/// The account's pairing key, made and stored on first use.
pub fn pairing_key(server: &str, user_id: &str) -> Result<Secret32, String> {
    let entry = pairing_entry(server, user_id)?;
    if let Some(stored) = lookup(entry.get_password())? {
        let stored = Zeroizing::new(stored);
        let bytes = Zeroizing::new(B64.decode(stored.as_bytes()).map_err(|_| "broken")?);
        let key: [u8; 32] = bytes.as_slice().try_into().map_err(|_| "broken")?;
        return Ok(key.into());
    }
    let key = generate_key_pair().map_err(|_| "random")?.private;
    entry
        .set_password(&Zeroizing::new(B64.encode(*key)))
        .map_err(unavailable)?;
    Ok(key)
}

pub fn forget_pairing_key(server: &str, user_id: &str) -> Result<(), String> {
    delete(pairing_entry(server, user_id)?)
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
        // The pairing key: per account, the same on the next use, gone when
        // forgotten.
        let key = pairing_key(a, "u1").unwrap();
        assert_eq!(*pairing_key(a, "u1").unwrap(), *key);
        assert_ne!(*pairing_key(a, "u2").unwrap(), *key);
        forget_pairing_key(a, "u1").unwrap();
        forget_pairing_key(a, "u2").unwrap();
        assert_ne!(*pairing_key(a, "u1").unwrap(), *key);
        forget_pairing_key(a, "u1").unwrap();
    }
}
