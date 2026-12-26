//! Unlocking with Windows Hello (Windows only; elsewhere the option is
//! hidden: `biometric_available` is `false`).
//!
//! A key in the Windows Hello store, named `WireVault <userId> <id16>` (the
//! first 16 hex digits of SHA-256(origin \n userId)), signs the
//! fixed challenge `wirevault-biometric-v1:<origin>:<userId>`. The core
//! derives the wrap key from that signature and seals the account key with it,
//! bound to `{ origin, userId }` (`seal_biometric`). Hello keys are RSA with
//! PKCS#1 v1.5 signatures, which are deterministic: the same key over the same
//! challenge gives the same wrap key on every unlock. The sealed key lives in
//! the local app data folder, one file per account (`biometric/<sha256>.json`),
//! never the account key in plain text.
//!
//! Commands (the account key crosses as base64url, Rust's copy is wiped):
//! - `biometric_available() -> bool`.
//! - `biometric_status(server, userId) -> bool`: a wrap exists.
//! - `biometric_enable(server, userId, stamp, accountKey)`: creates the Hello
//!   key, signs, seals and stores. The frontend checked the master password.
//! - `biometric_unlock(server, userId, stamp) -> accountKey`.
//! - `biometric_disable(server, userId)`: deletes the wrap and the Hello key.
//!
//! `stamp` is the frontend's fingerprint of the account's key id and
//! password wrap: another one at unlock means the master password changed or
//! the account key was renewed, and the wrap goes (`changed`). Errors:
//! `canceled` (the user closed the Hello prompt; not counted), `failed`,
//! `removed` (the wrap is gone: the third failed unseal, or the Hello key is
//! missing), `changed`, `broken` (the wrap file's content is no wrap: it is
//! deleted with the Hello key, so Hello can be set up anew), `none`,
//! `unavailable`, `storage` (also a wrap file that cannot be read just now:
//! nothing is deleted).
//!
//! The wrap is written to a temporary file, flushed to disk with its folder
//! and renamed over the old one: a crash leaves the old wrap or the new
//! one, never half of one.

#[cfg(windows)]
mod windows;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use wirevault_core::crypto::{Secret32, open_biometric, seal_biometric};
use zeroize::Zeroizing;

/// Failed unseals after which the wrap is deleted.
pub const MAX_FAILURES: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
// `Canceled` comes only from the Windows store.
#[cfg_attr(not(windows), allow(dead_code))]
pub enum HelloError {
    /// The user closed or refused the prompt.
    Canceled,
    /// No key of that name in the Hello store.
    Missing,
    Failed,
}

/// A key in the Windows Hello store; a fake in the tests.
pub trait HelloKey {
    /// Creates the key `name`, replacing one of that name.
    fn create(&self, name: &str) -> Result<(), HelloError>;
    /// Asks the user (the Hello prompt) and signs `data` with the key `name`.
    fn sign(&self, name: &str, data: &[u8]) -> Result<Zeroizing<Vec<u8>>, HelloError>;
    fn delete(&self, name: &str) -> Result<(), HelloError>;
}

/// SHA-256 of origin and account, hex: the wrap's file name, and in the
/// Hello key's name, so two origins never share a key.
fn account_id(origin: &str, user_id: &str) -> String {
    let id = Sha256::digest(format!("{origin}\n{user_id}"));
    id.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn key_name(origin: &str, user_id: &str) -> String {
    format!("WireVault {user_id} {}", &account_id(origin, user_id)[..16])
}

pub fn challenge(origin: &str, user_id: &str) -> String {
    format!("wirevault-biometric-v1:{origin}:{user_id}")
}

/// What is stored per account.
#[derive(Debug, Serialize, Deserialize)]
struct Wrap {
    stamp: String,
    envelope: String,
    failures: u32,
}

/// The wraps in `<dir>/biometric/`, one file per `{ origin, userId }`.
pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(app_data: &Path) -> Self {
        Self {
            dir: app_data.join("biometric"),
        }
    }

    fn path(&self, origin: &str, user_id: &str) -> PathBuf {
        self.dir
            .join(format!("{}.json", account_id(origin, user_id)))
    }

    /// `None`: no wrap; `broken`: a file whose content is no wrap;
    /// `storage`: it could not be read now (in use, no access), which may
    /// pass.
    fn load(&self, origin: &str, user_id: &str) -> Result<Option<Wrap>, &'static str> {
        match std::fs::read(self.path(origin, user_id)) {
            Ok(text) => serde_json::from_slice(&text)
                .map(Some)
                .map_err(|_| "broken"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err("storage"),
        }
    }

    /// Atomically and durably: a temporary file flushed to disk, renamed
    /// over the old one, and the rename flushed with the folder.
    fn save(&self, origin: &str, user_id: &str, wrap: &Wrap) -> Result<(), &'static str> {
        use std::io::Write;
        let path = self.path(origin, user_id);
        let temp = path.with_extension("tmp");
        let text = serde_json::to_vec(wrap).map_err(|_| "storage")?;
        std::fs::create_dir_all(&self.dir)
            .and_then(|()| {
                let mut file = std::fs::File::create(&temp)?;
                file.write_all(&text)?;
                file.sync_all()
            })
            .and_then(|()| replace(&temp, &path, &self.dir))
            .map_err(|_| "storage")
    }

    /// A wrap file is there, readable or not: a broken one shows the
    /// button, and unlocking says what is wrong.
    pub fn exists(&self, origin: &str, user_id: &str) -> bool {
        self.path(origin, user_id).exists()
    }
}

/// Renames `temp` over `path` and flushes the rename to disk: the folder's
/// fsync on Unix, a write-through move on Windows (which cannot open a
/// folder for that).
#[cfg(not(windows))]
fn replace(temp: &Path, path: &Path, dir: &Path) -> std::io::Result<()> {
    std::fs::rename(temp, path)?;
    std::fs::File::open(dir)?.sync_all()
}

#[cfg(windows)]
fn replace(temp: &Path, path: &Path, _dir: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };
    let wide = |p: &Path| -> Vec<u16> { p.as_os_str().encode_wide().chain([0]).collect() };
    let (from, to) = (wide(temp), wide(path));
    // SAFETY: both are NUL-terminated wide strings that outlive the call.
    let moved = unsafe {
        MoveFileExW(
            from.as_ptr(),
            to.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if moved == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// Deletes the wrap and the Hello key; a Hello key that is already gone, or
/// that cannot be deleted, does not keep the wrap.
pub fn disable(
    hello: &dyn HelloKey,
    store: &Store,
    origin: &str,
    user_id: &str,
) -> Result<(), &'static str> {
    let _ = hello.delete(&key_name(origin, user_id));
    match std::fs::remove_file(store.path(origin, user_id)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err("storage"),
        _ => Ok(()),
    }
}

pub fn enable(
    hello: &dyn HelloKey,
    store: &Store,
    origin: &str,
    user_id: &str,
    stamp: &str,
    account_key: &[u8; 32],
) -> Result<(), &'static str> {
    let name = key_name(origin, user_id);
    hello.create(&name).map_err(code)?;
    let sealed = hello
        .sign(&name, challenge(origin, user_id).as_bytes())
        .map_err(code)
        .and_then(|signature| {
            seal_biometric(account_key, &signature, origin, user_id).map_err(|_| "failed")
        })
        .and_then(|envelope| {
            let wrap = Wrap {
                stamp: stamp.into(),
                envelope,
                failures: 0,
            };
            store.save(origin, user_id, &wrap)
        });
    // Nothing half done stays behind.
    if sealed.is_err() {
        let _ = hello.delete(&name);
    }
    sealed
}

pub fn unlock(
    hello: &dyn HelloKey,
    store: &Store,
    origin: &str,
    user_id: &str,
    stamp: &str,
) -> Result<Secret32, &'static str> {
    let mut wrap = match store.load(origin, user_id) {
        Ok(Some(wrap)) => wrap,
        Ok(None) => return Err("none"),
        // It can never open: gone, so Hello can be set up anew.
        Err("broken") => {
            disable(hello, store, origin, user_id)?;
            return Err("broken");
        }
        // Not readable just now: everything stays for the next try.
        Err(error) => return Err(error),
    };
    if wrap.stamp != stamp {
        disable(hello, store, origin, user_id)?;
        return Err("changed");
    }
    let signature = match hello.sign(
        &key_name(origin, user_id),
        challenge(origin, user_id).as_bytes(),
    ) {
        Ok(signature) => signature,
        // Without its Hello key the wrap never opens again.
        Err(HelloError::Missing) => {
            disable(hello, store, origin, user_id)?;
            return Err("removed");
        }
        Err(error) => return Err(code(error)),
    };
    match open_biometric(&wrap.envelope, &signature, origin, user_id) {
        Ok(key) => {
            if wrap.failures > 0 {
                wrap.failures = 0;
                store.save(origin, user_id, &wrap)?;
            }
            Ok(key)
        }
        Err(_) => {
            wrap.failures += 1;
            if wrap.failures >= MAX_FAILURES {
                disable(hello, store, origin, user_id)?;
                return Err("removed");
            }
            store.save(origin, user_id, &wrap)?;
            Err("failed")
        }
    }
}

fn code(error: HelloError) -> &'static str {
    match error {
        HelloError::Canceled => "canceled",
        HelloError::Missing | HelloError::Failed => "failed",
    }
}

// ---- Commands

/// One Hello operation at a time: the failure count is read and written
/// around the prompt.
static BUSY: Mutex<()> = Mutex::new(());

#[cfg(windows)]
use self::windows::Hello;

/// Off Windows: an empty Hello store that creates nothing.
#[cfg(not(windows))]
struct Hello;

#[cfg(not(windows))]
impl HelloKey for Hello {
    fn create(&self, _: &str) -> Result<(), HelloError> {
        Err(HelloError::Failed)
    }
    fn sign(&self, _: &str, _: &[u8]) -> Result<Zeroizing<Vec<u8>>, HelloError> {
        Err(HelloError::Missing)
    }
    fn delete(&self, _: &str) -> Result<(), HelloError> {
        Ok(())
    }
}

/// Whether this system offers Windows Hello; always `false` off Windows.
pub fn available() -> bool {
    #[cfg(windows)]
    return self::windows::available();
    #[cfg(not(windows))]
    false
}

fn store(app: &AppHandle) -> Result<Store, String> {
    // Local, not roaming: the Hello key never leaves this device.
    let dir = app.path().app_local_data_dir().map_err(|_| "storage")?;
    Ok(Store::new(&dir))
}

/// Runs `job` off the main thread: the Hello calls block until the user
/// answers the prompt.
async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, &'static str> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _busy = BUSY
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        job()
    })
    .await
    .map_err(|_| "failed".to_string())?
    .map_err(String::from)
}

#[tauri::command]
pub async fn biometric_available() -> bool {
    tauri::async_runtime::spawn_blocking(available)
        .await
        .unwrap_or(false)
}

#[tauri::command]
/// Only whether the file is there (the main thread runs this): the WebView
/// asks `biometric_available` once, and enable and unlock check again.
pub fn biometric_status(app: AppHandle, server: String, user_id: String) -> Result<bool, String> {
    Ok(store(&app)?.exists(&server, &user_id))
}

#[tauri::command]
pub async fn biometric_enable(
    app: AppHandle,
    server: String,
    user_id: String,
    stamp: String,
    account_key: Zeroizing<String>,
) -> Result<(), String> {
    let store = store(&app)?;
    let decoded = Zeroizing::new(B64.decode(account_key.as_bytes()).map_err(|_| "failed")?);
    let key: Secret32 = Zeroizing::new(decoded.as_slice().try_into().map_err(|_| "failed")?);
    blocking(move || {
        if !available() {
            return Err("unavailable");
        }
        enable(&Hello, &store, &server, &user_id, &stamp, &key)
    })
    .await
}

#[tauri::command]
pub async fn biometric_unlock(
    app: AppHandle,
    server: String,
    user_id: String,
    stamp: String,
) -> Result<String, String> {
    let store = store(&app)?;
    blocking(move || {
        if !available() {
            return Err("unavailable");
        }
        let key = unlock(&Hello, &store, &server, &user_id, &stamp)?;
        Ok(B64.encode(*key))
    })
    .await
}

#[tauri::command]
pub async fn biometric_disable(
    app: AppHandle,
    server: String,
    user_id: String,
) -> Result<(), String> {
    let store = store(&app)?;
    blocking(move || disable(&Hello, &store, &server, &user_id)).await
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;

    use super::*;

    const ORIGIN: &str = "https://vault.example";

    /// A Hello store: a key is a random secret, its "signature" a
    /// deterministic function of key and data, as with RSA PKCS#1 v1.5.
    #[derive(Default)]
    struct FakeHello {
        keys: RefCell<HashMap<String, [u8; 32]>>,
        /// The next prompt is canceled.
        cancel: Cell<bool>,
        prompts: Cell<u32>,
    }

    impl HelloKey for FakeHello {
        fn create(&self, name: &str) -> Result<(), HelloError> {
            let mut secret = [0u8; 32];
            getrandom::fill(&mut secret).unwrap();
            self.keys.borrow_mut().insert(name.into(), secret);
            Ok(())
        }
        fn sign(&self, name: &str, data: &[u8]) -> Result<Zeroizing<Vec<u8>>, HelloError> {
            self.prompts.set(self.prompts.get() + 1);
            if self.cancel.take() {
                return Err(HelloError::Canceled);
            }
            let keys = self.keys.borrow();
            let secret = keys.get(name).ok_or(HelloError::Missing)?;
            let mut signature = Sha256::digest([&secret[..], data].concat()).to_vec();
            signature.resize(256, 0);
            Ok(Zeroizing::new(signature))
        }
        fn delete(&self, name: &str) -> Result<(), HelloError> {
            self.keys.borrow_mut().remove(name);
            Ok(())
        }
    }

    fn temp_store() -> Store {
        let mut id = [0u8; 8];
        getrandom::fill(&mut id).unwrap();
        let dir = std::env::temp_dir().join(format!("wirevault-biometric-{}", B64.encode(id)));
        Store::new(&dir)
    }

    fn enabled(hello: &FakeHello, store: &Store, user: &str) -> Secret32 {
        let key: Secret32 = Zeroizing::new([7u8; 32]);
        enable(hello, store, ORIGIN, user, "s1", &key).unwrap();
        key
    }

    /// Breaks the stored envelope: the signature is right, the unseal fails.
    fn tamper(store: &Store, user: &str) {
        let mut wrap = store.load(ORIGIN, user).unwrap().unwrap();
        let other: Secret32 = Zeroizing::new([9u8; 32]);
        wrap.envelope = seal_biometric(&other, &[0; 256], ORIGIN, user).unwrap();
        store.save(ORIGIN, user, &wrap).unwrap();
    }

    #[test]
    fn the_name_and_the_challenge_are_fixed() {
        assert_eq!(
            key_name(ORIGIN, "u1"),
            format!("WireVault u1 {}", &account_id(ORIGIN, "u1")[..16])
        );
        assert!(
            temp_store()
                .path(ORIGIN, "u1")
                .ends_with(format!("{}.json", account_id(ORIGIN, "u1")))
        );
        assert_eq!(
            challenge(ORIGIN, "u1"),
            "wirevault-biometric-v1:https://vault.example:u1"
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn off_windows_hello_is_not_offered() {
        assert!(!available());
    }

    #[test]
    fn enabled_it_unlocks_and_the_account_key_is_never_stored_in_plain_text() {
        let (hello, store) = (FakeHello::default(), temp_store());
        let key = enabled(&hello, &store, "u1");
        assert!(store.exists(ORIGIN, "u1"));
        let text = std::fs::read_to_string(store.path(ORIGIN, "u1")).unwrap();
        assert!(!text.contains(&B64.encode(*key)));
        assert!(!text.contains("0707070707"));
        assert_eq!(*unlock(&hello, &store, ORIGIN, "u1", "s1").unwrap(), *key);
        assert_eq!(*unlock(&hello, &store, ORIGIN, "u1", "s1").unwrap(), *key);
        // The temporary file of the atomic write is gone.
        assert!(!store.path(ORIGIN, "u1").with_extension("tmp").exists());
    }

    #[test]
    fn the_wrap_belongs_to_its_origin_and_account() {
        let (hello, store) = (FakeHello::default(), temp_store());
        enabled(&hello, &store, "u1");
        assert!(!store.exists("https://other.example", "u1"));
        assert!(!store.exists(ORIGIN, "u2"));
        assert_eq!(
            unlock(&hello, &store, "https://other.example", "u1", "s1").err(),
            Some("none")
        );
        assert_eq!(
            unlock(&hello, &store, ORIGIN, "u2", "s1").err(),
            Some("none")
        );
        // A file moved to another account does not unseal there.
        hello.create(&key_name(ORIGIN, "u2")).unwrap();
        std::fs::copy(store.path(ORIGIN, "u1"), store.path(ORIGIN, "u2")).unwrap();
        assert_eq!(
            unlock(&hello, &store, ORIGIN, "u2", "s1").err(),
            Some("failed")
        );
    }

    #[test]
    fn two_origins_with_the_same_user_id_have_their_own_hello_key() {
        const OTHER: &str = "https://lan.vault.example";
        assert_ne!(key_name(ORIGIN, "u1"), key_name(OTHER, "u1"));
        let (hello, store) = (FakeHello::default(), temp_store());
        let key = enabled(&hello, &store, "u1");
        let other: Secret32 = Zeroizing::new([8u8; 32]);
        enable(&hello, &store, OTHER, "u1", "s1", &other).unwrap();
        // Switching on B did not replace A's key: A still unlocks.
        assert_eq!(*unlock(&hello, &store, ORIGIN, "u1", "s1").unwrap(), *key);
        // Deleting A's wrap leaves B's Hello key and wrap.
        disable(&hello, &store, ORIGIN, "u1").unwrap();
        assert!(hello.keys.borrow().contains_key(&key_name(OTHER, "u1")));
        assert!(!hello.keys.borrow().contains_key(&key_name(ORIGIN, "u1")));
        assert_eq!(*unlock(&hello, &store, OTHER, "u1", "s1").unwrap(), *other);
    }

    #[test]
    fn switching_it_off_deletes_the_wrap_and_the_hello_key() {
        let (hello, store) = (FakeHello::default(), temp_store());
        enabled(&hello, &store, "u1");
        disable(&hello, &store, ORIGIN, "u1").unwrap();
        assert!(!store.exists(ORIGIN, "u1"));
        assert!(hello.keys.borrow().is_empty());
        // Nothing left: deleting again is fine.
        disable(&hello, &store, ORIGIN, "u1").unwrap();
    }

    #[test]
    fn a_changed_master_password_or_account_key_deletes_the_wrap_before_any_prompt() {
        let (hello, store) = (FakeHello::default(), temp_store());
        enabled(&hello, &store, "u1");
        assert_eq!(
            unlock(&hello, &store, ORIGIN, "u1", "s2").err(),
            Some("changed")
        );
        assert_eq!(hello.prompts.get(), 1, "only the one of switching it on");
        assert!(!store.exists(ORIGIN, "u1"));
        assert!(hello.keys.borrow().is_empty());
    }

    #[test]
    fn three_failed_unseals_delete_the_wrap_and_a_success_resets_the_count() {
        let (hello, store) = (FakeHello::default(), temp_store());
        let key = enabled(&hello, &store, "u1");
        let good = std::fs::read(store.path(ORIGIN, "u1")).unwrap();
        tamper(&store, "u1");
        assert_eq!(
            unlock(&hello, &store, ORIGIN, "u1", "s1").err(),
            Some("failed")
        );
        assert_eq!(
            unlock(&hello, &store, ORIGIN, "u1", "s1").err(),
            Some("failed")
        );
        // Two failures, then a success: the count starts again.
        let mut wrap: Wrap = serde_json::from_slice(&good).unwrap();
        wrap.failures = store.load(ORIGIN, "u1").unwrap().unwrap().failures;
        assert_eq!(wrap.failures, 2);
        store.save(ORIGIN, "u1", &wrap).unwrap();
        assert_eq!(*unlock(&hello, &store, ORIGIN, "u1", "s1").unwrap(), *key);
        assert_eq!(store.load(ORIGIN, "u1").unwrap().unwrap().failures, 0);
        tamper(&store, "u1");
        assert_eq!(
            unlock(&hello, &store, ORIGIN, "u1", "s1").err(),
            Some("failed")
        );
        assert_eq!(
            unlock(&hello, &store, ORIGIN, "u1", "s1").err(),
            Some("failed")
        );
        assert_eq!(
            unlock(&hello, &store, ORIGIN, "u1", "s1").err(),
            Some("removed")
        );
        assert!(!store.exists(ORIGIN, "u1"));
        assert!(hello.keys.borrow().is_empty());
    }

    #[test]
    fn a_canceled_prompt_does_not_count() {
        let (hello, store) = (FakeHello::default(), temp_store());
        let key = enabled(&hello, &store, "u1");
        for _ in 0..5 {
            hello.cancel.set(true);
            assert_eq!(
                unlock(&hello, &store, ORIGIN, "u1", "s1").err(),
                Some("canceled")
            );
        }
        assert_eq!(store.load(ORIGIN, "u1").unwrap().unwrap().failures, 0);
        assert_eq!(*unlock(&hello, &store, ORIGIN, "u1", "s1").unwrap(), *key);
    }

    #[test]
    fn a_missing_hello_key_deletes_the_wrap() {
        let (hello, store) = (FakeHello::default(), temp_store());
        enabled(&hello, &store, "u1");
        hello.delete(&key_name(ORIGIN, "u1")).unwrap();
        assert_eq!(
            unlock(&hello, &store, ORIGIN, "u1", "s1").err(),
            Some("removed")
        );
        assert!(!store.exists(ORIGIN, "u1"));
    }

    #[test]
    fn a_broken_wrap_file_is_an_error_and_goes_with_its_hello_key() {
        for content in [&b"{ not json"[..], b"", br#"{"stamp":"s1"}"#] {
            let (hello, store) = (FakeHello::default(), temp_store());
            enabled(&hello, &store, "u1");
            std::fs::write(store.path(ORIGIN, "u1"), content).unwrap();
            // Not "none": the button shows, and unlocking says why.
            assert!(store.exists(ORIGIN, "u1"));
            assert_eq!(
                unlock(&hello, &store, ORIGIN, "u1", "s1").err(),
                Some("broken")
            );
            assert_eq!(hello.prompts.get(), 1, "no prompt for it");
            assert!(!store.exists(ORIGIN, "u1"));
            assert!(hello.keys.borrow().is_empty());
            // Set up anew, it unlocks again.
            let key = enabled(&hello, &store, "u1");
            assert_eq!(*unlock(&hello, &store, ORIGIN, "u1", "s1").unwrap(), *key);
        }
        // No file at all is still "none".
        let (hello, store) = (FakeHello::default(), temp_store());
        assert_eq!(
            unlock(&hello, &store, ORIGIN, "u1", "s1").err(),
            Some("none")
        );
    }

    #[test]
    fn a_wrap_file_that_cannot_be_read_now_deletes_nothing() {
        let (hello, store) = (FakeHello::default(), temp_store());
        let key = enabled(&hello, &store, "u1");
        // Something holds the place (a read error that is no content).
        let path = store.path(ORIGIN, "u1");
        let wrap = std::fs::read(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert_eq!(
            unlock(&hello, &store, ORIGIN, "u1", "s1").err(),
            Some("storage")
        );
        assert!(path.is_dir(), "left as it was");
        assert_eq!(hello.keys.borrow().len(), 1, "the Hello key stays");
        // Readable again: it unlocks.
        std::fs::remove_dir(&path).unwrap();
        std::fs::write(&path, wrap).unwrap();
        assert_eq!(*unlock(&hello, &store, ORIGIN, "u1", "s1").unwrap(), *key);
    }

    #[test]
    fn a_saved_wrap_replaces_the_old_one_and_leaves_no_temporary_file() {
        let (hello, store) = (FakeHello::default(), temp_store());
        enabled(&hello, &store, "u1");
        let mut wrap = store.load(ORIGIN, "u1").unwrap().unwrap();
        wrap.failures = 2;
        store.save(ORIGIN, "u1", &wrap).unwrap();
        assert_eq!(store.load(ORIGIN, "u1").unwrap().unwrap().failures, 2);
        let names: Vec<_> = std::fs::read_dir(&store.dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, [format!("{}.json", account_id(ORIGIN, "u1"))]);
    }

    #[test]
    fn a_canceled_prompt_when_switching_on_stores_nothing() {
        let (hello, store) = (FakeHello::default(), temp_store());
        hello.cancel.set(true);
        let key: Secret32 = Zeroizing::new([7u8; 32]);
        assert_eq!(
            enable(&hello, &store, ORIGIN, "u1", "s1", &key).err(),
            Some("canceled")
        );
        assert!(!store.exists(ORIGIN, "u1"));
        assert!(hello.keys.borrow().is_empty());
    }
}
