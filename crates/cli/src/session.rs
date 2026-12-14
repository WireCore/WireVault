//! The CLI's two sessions with a server:
//!
//! - [`Session`]: signed in (`login`). The server session's token, id and
//!   user id, in the OS keyring (service `com.wirecore.wirevault`, account
//!   `cli:<origin>`), or without a usable keyring in `<config>/token-<hash>`
//!   (0600).
//! - Unlocked (`unlock`): the account key sealed with a random session key
//!   in `<config>/session-<hash>.bin` (0600, written atomically). Only the
//!   shell's `WIREVAULT_SESSION` holds the session key: without it, or with
//!   another one, every command is locked (exit code 4).

use std::io::{BufRead, IsTerminal};
use std::path::PathBuf;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use keyring::Entry;
use serde::{Deserialize, Serialize};
use wirevault_core::CoreError;
use wirevault_core::crypto::{Secret32, open_cli_session, random_key, seal_cli_session};
use zeroize::Zeroizing;

use crate::api::{Api, Error};
use crate::config::{self, Config};
use crate::keys::{self, MyKeys, Unlocked};

const SERVICE: &str = "com.wirecore.wirevault";
/// The variable that holds the session key (base64url, 32 bytes).
pub const SESSION_VAR: &str = "WIREVAULT_SESSION";

/// The server session of `login`, as `POST /api/v1/desktop/sessions`
/// returns it.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub token: Zeroizing<String>,
    pub session_id: String,
    pub user_id: String,
}

/// Where [`Session::store`] put the token.
#[derive(Debug, PartialEq, Eq)]
pub enum Stored {
    Keyring,
    /// No usable keyring: this 0600 file.
    File(PathBuf),
}

fn not_signed_in() -> Error {
    Error::SignedOut("not signed in; run `wirevault login`".into())
}

fn entry(config: &Config) -> Option<Entry> {
    if !config.keyring {
        return None;
    }
    Entry::new(SERVICE, &format!("cli:{}", config.origin().ok()?)).ok()
}

impl Session {
    /// The stored session of the configured server: the keyring first, then
    /// the file (a locked keyring answers reads with "no entry").
    pub fn load(config: &Config) -> Result<Option<Session>, Error> {
        let broken =
            || Error::SignedOut("the stored session is damaged; run `wirevault login`".into());
        if let Some(text) = entry(config).and_then(|e| e.get_password().ok()) {
            let text = Zeroizing::new(text);
            return serde_json::from_str(&text).map(Some).map_err(|_| broken());
        }
        let Ok(path) = config.file("token") else {
            return Ok(None);
        };
        match std::fs::read_to_string(&path) {
            Ok(text) => {
                let text = Zeroizing::new(text);
                serde_json::from_str(&text).map(Some).map_err(|_| broken())
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(Error::Other(format!(
                "cannot read {}: {}",
                path.display(),
                e.kind()
            ))),
        }
    }

    /// Stores the session for the configured server: in the keyring, else
    /// in the token file.
    pub fn store(&self, config: &Config) -> Result<Stored, Error> {
        let text = Zeroizing::new(serde_json::to_string(self).expect("strings serialize"));
        let path = config.file("token")?;
        if let Some(entry) = entry(config) {
            if entry.set_password(&text).is_ok() {
                // A token from an earlier fallback must not outlive this one.
                config::remove(&path)?;
                return Ok(Stored::Keyring);
            }
            // Nor one from an earlier keyring store: `load` reads it first.
            let _ = entry.delete_credential();
        }
        config::write_private(&path, text.as_bytes())?;
        Ok(Stored::File(path))
    }

    /// Deletes the stored session from the keyring and the file.
    pub fn forget(config: &Config) -> Result<(), Error> {
        if let Some(entry) = entry(config) {
            let _ = entry.delete_credential();
        }
        config::remove(&config.file("token")?)
    }
}

/// `<config>/session-<hash>.bin`.
fn session_file(config: &Config) -> Result<PathBuf, Error> {
    Ok(config.file("session")?.with_extension("bin"))
}

/// Seals `account_key` with a fresh session key into the session file and
/// returns the session key (base64url) for `WIREVAULT_SESSION`.
pub fn write_unlocked(
    config: &Config,
    user_id: &str,
    account_key: &[u8; 32],
) -> Result<Zeroizing<String>, Error> {
    let session_key = random_key().map_err(|_| Error::Other("no random numbers".into()))?;
    let envelope = seal_cli_session(account_key, &session_key, config.origin()?, user_id)
        .map_err(|_| Error::Other("no random numbers".into()))?;
    config::write_private(&session_file(config)?, envelope.as_bytes())?;
    Ok(Zeroizing::new(B64URL.encode(session_key.as_slice())))
}

/// The account key from the session file, opened with `session_key` (the
/// value of `WIREVAULT_SESSION`). Anything missing, wrong or damaged is
/// [`Error::Locked`], with the reason.
pub fn open_unlocked(
    config: &Config,
    user_id: &str,
    session_key: Option<&str>,
) -> Result<Secret32, Error> {
    let locked = |why: &str| Error::Locked(format!("locked: {why}; run `wirevault unlock`"));
    let value = session_key
        .filter(|v| !v.is_empty())
        .ok_or_else(|| locked(&format!("{SESSION_VAR} is not set")))?;
    let decoded = Zeroizing::new(B64URL.decode(value.trim()).unwrap_or_default());
    if decoded.len() != 32 {
        return Err(locked(&format!("{SESSION_VAR} is not a session key")));
    }
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&decoded);
    let path = session_file(config)?;
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(locked("no unlocked session (locked or never unlocked)"));
        }
        Err(_) => {
            return Err(locked(&format!(
                "the session file {} is damaged",
                path.display()
            )));
        }
    };
    open_cli_session(text.trim(), &key, config.origin()?, user_id).map_err(|e| match e {
        CoreError::Decrypt => locked(&format!(
            "{SESSION_VAR} does not open the session file (unlocked again since, or another account)"
        )),
        _ => locked(&format!("the session file {} is damaged", path.display())),
    })
}

/// The entry point of every command that reads vaults in standalone mode:
/// the stored session and the account key of this shell.
#[allow(dead_code)] // the commands of T7–T12
pub fn unlocked(config: &Config) -> Result<(Session, Unlocked), Error> {
    let session = Session::load(config)?.ok_or_else(not_signed_in)?;
    let var = std::env::var(SESSION_VAR).ok();
    let key = open_unlocked(config, &session.user_id, var.as_deref())?;
    let unlocked = Unlocked::user(session.user_id.clone(), key);
    Ok((session, unlocked))
}

/// Reads the master password: from the terminal without echo, or with
/// `--password-stdin` the first line of stdin.
fn read_password(from_stdin: bool) -> Result<Zeroizing<String>, Error> {
    if from_stdin {
        // Room for any password: a growing buffer would leave copies behind.
        let mut line = Zeroizing::new(String::with_capacity(4096));
        std::io::stdin()
            .lock()
            .read_line(&mut line)
            .map_err(|_| Error::Other("cannot read the master password from stdin".into()))?;
        let trimmed = line.trim_end_matches(['\r', '\n']).len();
        line.truncate(trimmed);
        return Ok(line);
    }
    rpassword::prompt_password("Master password: ")
        .map(Zeroizing::new)
        .map_err(|_| {
            Error::Config(
                "cannot read the master password from a terminal; use --password-stdin".into(),
            )
        })
}

/// `wirevault unlock`: opens the account key with the master password,
/// proves it to the server for this session, seals it into the session file
/// and prints the session key. The only command that writes a secret to
/// stdout.
pub fn unlock(config: &Config, password_stdin: bool, raw: bool) -> Result<(), Error> {
    let origin = config.origin()?;
    let session = Session::load(config)?.ok_or_else(not_signed_in)?;
    let api = Api::new(origin, Some(&session.token));
    let my_keys: MyKeys = match api.json("GET", "/api/v1/keys/me", None) {
        Err(Error::Http { status: 404, .. }) => {
            return Err(Error::Other(
                "the account has no keys yet; set it up in the web app".into(),
            ));
        }
        other => other?,
    };
    let password = read_password(password_stdin)?;
    let key = keys::open_account(&session.user_id, &my_keys, &password)?;
    drop(password);
    api.prove(&key)?;
    let session_key = write_unlocked(config, &session.user_id, &key)?;
    if raw {
        println!("{}", session_key.as_str());
    } else {
        println!("export {SESSION_VAR}={}", session_key.as_str());
        if std::io::stdout().is_terminal() {
            eprintln!(
                "To keep the key out of your shell history, start the export line with a space, \
                 or run: eval \"$(wirevault unlock)\""
            );
        }
    }
    Ok(())
}

/// `wirevault lock`: deletes the session file; every `WIREVAULT_SESSION`
/// is worthless after it.
pub fn lock(config: &Config) -> Result<(), Error> {
    if config.server.is_some() {
        config::remove(&session_file(config)?)?;
    }
    eprintln!("Locked. You can also `unset {SESSION_VAR}`.");
    Ok(())
}

/// `wirevault logout`: ends the session on the server, then deletes the
/// token and the session file here, also when the server could not be
/// reached (then with an error).
pub fn logout(config: &Config) -> Result<(), Error> {
    let origin = config.origin()?;
    let ended = match Session::load(config) {
        Ok(Some(session)) => Api::new(origin, Some(&session.token))
            .call(
                "DELETE",
                &format!("/api/v1/sessions/{}", session.session_id),
                None,
            )
            .map(drop),
        _ => Ok(()),
    };
    Session::forget(config)?;
    config::remove(&session_file(config)?)?;
    match ended {
        // Ended already.
        Ok(()) | Err(Error::SignedOut(_)) | Err(Error::Http { status: 404, .. }) => {
            eprintln!("Signed out of {origin}.");
            Ok(())
        }
        Err(e) => Err(Error::Other(format!(
            "signed out here, but the server session could not be ended ({e}); \
             end it in the web app's session list"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::thread;

    use super::*;
    use crate::api::cli_exit_code;
    use crate::config::testing::config;

    const ORIGIN: &str = "https://vault.example";

    fn session(user: &str) -> Session {
        Session {
            token: Zeroizing::new("tok.sig".into()),
            session_id: "s1".into(),
            user_id: user.into(),
        }
    }

    #[test]
    fn without_a_keyring_the_token_goes_to_a_private_file() {
        let config = config("token", Some(ORIGIN));
        assert!(Session::load(&config).unwrap().is_none());
        let stored = session("u1").store(&config).unwrap();
        let Stored::File(path) = stored else {
            panic!("keyring off in tests")
        };
        assert_eq!(path, config.file("token").unwrap());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let loaded = Session::load(&config).unwrap().unwrap();
        assert_eq!(
            (
                loaded.token.as_str(),
                loaded.session_id.as_str(),
                loaded.user_id.as_str()
            ),
            ("tok.sig", "s1", "u1")
        );
        Session::forget(&config).unwrap();
        assert!(Session::load(&config).unwrap().is_none());
    }

    #[test]
    fn the_session_key_opens_the_account_key_and_nothing_else_does() {
        let config = config("open", Some(ORIGIN));
        let account = [7u8; 32];
        let value = write_unlocked(&config, "u1", &account).unwrap();
        assert_eq!(value.len(), 43);
        assert_eq!(
            *open_unlocked(&config, "u1", Some(&value)).unwrap(),
            account
        );

        let other = B64URL.encode([9u8; 32]);
        for (user, var) in [
            ("u1", None),
            ("u1", Some("")),
            ("u1", Some("not base64!")),
            ("u1", Some(&B64URL.encode([9u8; 16])[..])),
            ("u1", Some(other.as_str())),
            // Signed in as another account since.
            ("u2", Some(value.as_str())),
        ] {
            let error = open_unlocked(&config, user, var).unwrap_err();
            assert_eq!(cli_exit_code(&error), 4, "{user} {var:?}: {error}");
            assert!(error.to_string().starts_with("locked: "), "{error}");
        }
    }

    #[test]
    fn after_lock_every_session_key_is_locked() {
        let config = config("lock", Some(ORIGIN));
        let value = write_unlocked(&config, "u1", &[7u8; 32]).unwrap();
        lock(&config).unwrap();
        let error = open_unlocked(&config, "u1", Some(&value)).unwrap_err();
        assert_eq!(cli_exit_code(&error), 4);
        assert!(error.to_string().contains("no unlocked session"), "{error}");
        // Locking twice is fine.
        lock(&config).unwrap();
    }

    #[test]
    fn a_corrupt_session_file_is_locked_with_a_reason_never_a_panic() {
        let config = config("corrupt", Some(ORIGIN));
        let value = write_unlocked(&config, "u1", &[7u8; 32]).unwrap();
        let path = session_file(&config).unwrap();
        let good = std::fs::read(&path).unwrap();
        let mut flipped = good.clone();
        let last = flipped.len() - 1;
        flipped[last] = if flipped[last] == b'A' { b'B' } else { b'A' };
        for content in [
            Vec::new(),
            b"garbage".to_vec(),
            vec![0xff, 0xfe, 0x00, 0x80],
            good[..good.len() / 2].to_vec(),
            flipped,
        ] {
            std::fs::write(&path, &content).unwrap();
            let error = open_unlocked(&config, "u1", Some(&value)).unwrap_err();
            assert_eq!(cli_exit_code(&error), 4, "{content:?}: {error}");
            assert!(error.to_string().starts_with("locked: "), "{error}");
        }
    }

    #[test]
    fn two_unlocks_at_once_leave_one_valid_session_file() {
        let config = Arc::new(config("race", Some(ORIGIN)));
        // Every envelope of a 32-byte key has this length.
        let whole = {
            write_unlocked(&config, "u1", &[9; 32]).unwrap();
            std::fs::read(session_file(&config).unwrap()).unwrap().len()
        };
        let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
        // A command reading meanwhile sees a whole file, never a part.
        let reader = {
            let (config, done) = (config.clone(), done.clone());
            thread::spawn(move || {
                let path = session_file(&config).unwrap();
                let mut partial = 0;
                while !done.load(std::sync::atomic::Ordering::Relaxed) {
                    if let Ok(bytes) = std::fs::read(&path)
                        && bytes.len() != whole
                    {
                        partial += 1;
                    }
                }
                partial
            })
        };
        let runs: Vec<_> = (0..2)
            .map(|n| {
                let config = config.clone();
                thread::spawn(move || {
                    let mut last = Zeroizing::new(String::new());
                    for _ in 0..200 {
                        last = write_unlocked(&config, "u1", &[n as u8 + 1; 32]).unwrap();
                    }
                    last
                })
            })
            .collect();
        let values: Vec<_> = runs.into_iter().map(|r| r.join().unwrap()).collect();
        done.store(true, std::sync::atomic::Ordering::Relaxed);
        assert_eq!(reader.join().unwrap(), 0, "a reader saw a partial file");
        // The last rename wins whole: exactly one of the two last keys opens
        // it, to its own account key.
        let opened: Vec<_> = values
            .iter()
            .filter_map(|v| open_unlocked(&config, "u1", Some(v)).ok())
            .collect();
        assert_eq!(opened.len(), 1);
        assert!(*opened[0] == [1; 32] || *opened[0] == [2; 32]);
        // No temp file left behind.
        let names: Vec<_> = std::fs::read_dir(&config.dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names.len(), 1, "{names:?}");
        assert!(names[0].starts_with("session-") && names[0].ends_with(".bin"));
    }
}
