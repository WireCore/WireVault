//! The `wirevault` binary's own session, without a server: `status` and
//! `lock` on a config folder of their own (`XDG_CONFIG_HOME`, so Linux
//! only). Locked is exit code 4 with the reason on stderr, never a panic,
//! and stdout never carries the token or the session key.
#![cfg(target_os = "linux")]

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use sha2::{Digest, Sha256};
use wirevault_core::crypto::seal_cli_session;

const ORIGIN: &str = "http://localhost:1";
const TOKEN: &str = "secret-token.signature";

fn home(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("wirevault-cli-it-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("wirevault")).unwrap();
    dir
}

fn file(home: &Path, name: &str) -> PathBuf {
    file_of(home, ORIGIN, name)
}

fn file_of(home: &Path, origin: &str, name: &str) -> PathBuf {
    let digest = Sha256::digest(origin.as_bytes());
    let hash: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    home.join("wirevault").join(format!("{name}-{hash}"))
}

fn wirevault(home: &Path, args: &[&str], session: Option<&str>) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_wirevault"));
    command
        .args(args)
        .env("XDG_CONFIG_HOME", home)
        // No desktop app there: the standalone mode.
        .env("XDG_RUNTIME_DIR", home)
        .env_remove("WIREVAULT_TOKEN")
        .env_remove("WIREVAULT_SESSION")
        .env_remove("WIREVAULT_INSECURE_HTTP")
        // No keyring: the token file is all there is.
        .env_remove("DBUS_SESSION_BUS_ADDRESS");
    if let Some(value) = session {
        command.env("WIREVAULT_SESSION", value);
    }
    command.output().unwrap()
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

/// Signed in to `ORIGIN` as `u1`; with `key`, unlocked with that session key.
fn signed_in(home: &Path, key: Option<&[u8; 32]>) {
    std::fs::write(
        home.join("wirevault/config.json"),
        format!(r#"{{"server":"{ORIGIN}"}}"#),
    )
    .unwrap();
    std::fs::write(
        file(home, "token"),
        format!(r#"{{"token":"{TOKEN}","sessionId":"s1","userId":"u1"}}"#),
    )
    .unwrap();
    if let Some(key) = key {
        let envelope = seal_cli_session(&[7; 32], key, ORIGIN, "u1").unwrap();
        std::fs::write(file(home, "session").with_extension("bin"), envelope).unwrap();
    }
}

#[test]
fn status_says_not_signed_in_with_3() {
    let home = home("none");
    let out = wirevault(&home, &["status"], None);
    assert_eq!(out.status.code(), Some(3), "{}", text(&out.stderr));
    let stdout = text(&out.stdout);
    assert!(stdout.contains("mode: standalone"), "{stdout}");
    assert!(stdout.contains("signed in: no"), "{stdout}");
}

#[test]
fn unlocked_until_lock_then_locked_with_4() {
    let home = home("lock");
    let key = [5u8; 32];
    let value = B64URL.encode(key);
    signed_in(&home, Some(&key));

    let out = wirevault(&home, &["status"], Some(&value));
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    let stdout = text(&out.stdout);
    assert!(stdout.contains("server: http://localhost:1"), "{stdout}");
    assert!(stdout.contains("signed in: yes (user u1)"), "{stdout}");
    assert!(stdout.contains("vault: unlocked"), "{stdout}");
    assert!(
        !stdout.contains(TOKEN) && !stdout.contains(&value),
        "{stdout}"
    );

    // Without the variable: locked.
    let out = wirevault(&home, &["status"], None);
    assert_eq!(out.status.code(), Some(4));
    assert!(text(&out.stderr).contains("WIREVAULT_SESSION is not set"));

    let out = wirevault(&home, &["lock"], None);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert!(out.stdout.is_empty());
    let out = wirevault(&home, &["status"], Some(&value));
    assert_eq!(out.status.code(), Some(4));
    assert!(text(&out.stdout).contains("vault: locked"));
    assert!(text(&out.stderr).contains("no unlocked session"));
}

#[test]
fn a_corrupt_session_file_is_locked_with_4_not_a_panic() {
    let home = home("corrupt");
    let key = [5u8; 32];
    signed_in(&home, Some(&key));
    std::fs::write(
        file(&home, "session").with_extension("bin"),
        [0xff, 0x00, 0x13],
    )
    .unwrap();
    let out = wirevault(&home, &["status"], Some(&B64URL.encode(key)));
    assert_eq!(out.status.code(), Some(4));
    let stderr = text(&out.stderr);
    assert!(
        stderr.contains("damaged") && stderr.contains("wirevault unlock"),
        "{stderr}"
    );
    assert!(!stderr.contains("panicked"), "{stderr}");
}

#[test]
fn a_session_key_of_another_unlock_is_locked() {
    let home = home("other");
    signed_in(&home, Some(&[5u8; 32]));
    let out = wirevault(&home, &["status"], Some(&B64URL.encode([6u8; 32])));
    assert_eq!(out.status.code(), Some(4));
    assert!(text(&out.stderr).contains("does not open the session file"));
}

#[test]
fn login_refuses_a_public_http_server_with_2() {
    let home = home("http");
    let out = wirevault(
        &home,
        &["login", "--server", "http://vault.example", "--no-browser"],
        None,
    );
    assert_eq!(out.status.code(), Some(2));
    assert!(text(&out.stderr).contains("not a server address"));
    assert!(!home.join("wirevault/config.json").exists());
}

#[test]
fn login_takes_a_compose_name_only_with_the_opt_in() {
    let home = home("opt-in");
    let args = ["login", "--server", "http://wirevault:3000", "--no-browser"];
    let out = wirevault(&home, &args, None);
    assert_eq!(out.status.code(), Some(2));
    // With the flag: past the address rule, to the code prompt (stdin is
    // empty, so no code).
    let out = wirevault(&home, &[&args[..], &["--insecure-http"]].concat(), None);
    let stderr = text(&out.stderr);
    assert!(
        stderr.contains("warning: http://wirevault:3000 is not encrypted"),
        "{stderr}"
    );
    assert!(
        stderr.contains("http://wirevault:3000/connect-cli?mode=paste"),
        "{stderr}"
    );
    assert_eq!(out.status.code(), Some(2), "{stderr}");
    assert!(stderr.contains("not a code"), "{stderr}");
}

#[test]
fn a_stored_insecure_server_warns_on_every_call_that_reaches_it() {
    // Kept from `login --insecure-http`; 0.0.0.0 is this machine on Linux,
    // where nothing listens on port 1.
    let origin = "http://0.0.0.0:1";
    let home = home("insecure");
    std::fs::write(
        home.join("wirevault/config.json"),
        format!(r#"{{"server":"{origin}"}}"#),
    )
    .unwrap();
    let token = r#"{"token":"t.sig","sessionId":"s1","userId":"u1"}"#;
    for args in [&["unlock", "--password-stdin"][..], &["logout"]] {
        std::fs::write(file_of(&home, origin, "token"), token).unwrap();
        let out = wirevault(&home, args, None);
        let stderr = text(&out.stderr);
        assert_eq!(
            stderr
                .matches("warning: http://0.0.0.0:1 is not encrypted; use https")
                .count(),
            1,
            "{args:?}: {stderr}"
        );
        assert!(out.stdout.is_empty(), "{args:?}");
    }
}

#[test]
fn unlock_without_a_login_is_exit_3() {
    let home = home("unlock");
    let out = wirevault(&home, &["unlock", "--password-stdin"], None);
    assert_eq!(out.status.code(), Some(3));
    assert!(out.stdout.is_empty());
}
