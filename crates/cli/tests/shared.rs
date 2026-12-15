//! Items shared with the account through item grants, against the stub
//! server of `common`: in the standalone mode `wv://shared/<item>/<field>`
//! reads one (its grant opened from the sharer's key of `GET /people`) and
//! `item list` names its pseudo-vault; in the token mode a service account
//! never asks the key routes and never sees one, even if the sync named it.
//! Linux only (`XDG_CONFIG_HOME`).
#![cfg(target_os = "linux")]

mod common;

use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::mpsc;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use common::{ACCOUNT, SECRET, SESSION_TOKEN, SHARED_SECRET, Server, home, stub, vector};
use sha2::{Digest, Sha256};
use wirevault_core::crypto::seal_cli_session;

const SESSION_KEY: [u8; 32] = [0x05; 32];

/// Signed in to `origin` as `u1` and unlocked with [`SESSION_KEY`].
fn standalone_home(name: &str, origin: &str) -> PathBuf {
    let home = home(name);
    std::fs::create_dir_all(home.join("wirevault")).unwrap();
    std::fs::write(
        home.join("wirevault/config.json"),
        format!(r#"{{"server":"{origin}"}}"#),
    )
    .unwrap();
    let hash: String = Sha256::digest(origin.as_bytes())[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    std::fs::write(
        home.join(format!("wirevault/token-{hash}")),
        format!(r#"{{"token":"{SESSION_TOKEN}","sessionId":"s1","userId":"u1"}}"#),
    )
    .unwrap();
    let envelope = seal_cli_session(&ACCOUNT, &SESSION_KEY, origin, "u1").unwrap();
    std::fs::write(home.join(format!("wirevault/session-{hash}.bin")), envelope).unwrap();
    home
}

fn standalone(home: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_wirevault"))
        .args(args)
        .env("XDG_CONFIG_HOME", home)
        // No desktop app there.
        .env("XDG_RUNTIME_DIR", home)
        .env_remove("WIREVAULT_TOKEN")
        .env_remove("WIREVAULT_SERVER")
        .env_remove("WIREVAULT_INSECURE_HTTP")
        .env_remove("DBUS_SESSION_BUS_ADDRESS")
        .env("WIREVAULT_SESSION", B64URL.encode(SESSION_KEY))
        .stdin(Stdio::null())
        .output()
        .unwrap()
}

fn token_read(home: &Path, origin: &str, reference: &str) -> Output {
    Command::new(env!("CARGO_BIN_EXE_wirevault"))
        .args(["read", reference])
        .env("XDG_CONFIG_HOME", home)
        .env("WIREVAULT_TOKEN", vector()["token"].as_str().unwrap())
        .env("WIREVAULT_SERVER", origin)
        .env_remove("WIREVAULT_SESSION")
        .env_remove("WIREVAULT_INSECURE_HTTP")
        .env_remove("DBUS_SESSION_BUS_ADDRESS")
        .output()
        .unwrap()
}

/// `<method> <path>` of each request.
fn routes(seen: &mpsc::Receiver<String>) -> Vec<String> {
    seen.try_iter()
        .map(|r| r.splitn(3, ' ').take(2).collect::<Vec<_>>().join(" "))
        .collect()
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

#[test]
fn standalone_reads_a_shared_item_through_the_pseudo_vault() {
    let (origin, seen) = stub(Server::SharedStandalone);
    let home = standalone_home("shared-standalone", &origin);

    let out = standalone(&home, &["read", "wv://shared/Shared DB/password"]);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert_eq!(out.stdout, SHARED_SECRET.as_bytes());
    let seen = routes(&seen);
    assert!(seen.contains(&"GET /api/v1/people".to_owned()), "{seen:?}");

    // By id too; the own vault stays as it was.
    let out = standalone(&home, &["read", "wv://shared/s1/password"]);
    assert_eq!(text(&out.stdout), SHARED_SECRET);
    let out = standalone(&home, &["item", "list"]);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    let list = text(&out.stdout);
    let line = list.lines().find(|l| l.starts_with("Shared DB")).unwrap();
    assert!(line.contains(" shared "), "{list}");
    assert!(list.lines().any(|l| l.starts_with("Deploy")), "{list}");

    // A shared item is read only here: nothing is written.
    let out = standalone(
        &home,
        &["item", "edit", "wv://shared/Shared DB", "--title", "New"],
    );
    assert_ne!(out.status.code(), Some(0));
    assert!(
        text(&out.stderr).contains("you can only read the vault \"shared\""),
        "{}",
        text(&out.stderr)
    );
}

#[test]
fn a_service_account_never_asks_the_key_routes_and_never_sees_a_shared_item() {
    let (origin, seen) = stub(Server::SharedToken);
    let home = home("shared-token");

    let out = token_read(&home, &origin, "wv://CI/Prod DB/password");
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert_eq!(out.stdout, SECRET.as_bytes());
    assert_eq!(
        routes(&seen),
        [
            "POST /api/v1/service/token-session",
            "GET /api/v1/sync",
            "DELETE /api/v1/sessions/sess-1"
        ]
    );

    let out = token_read(&home, &origin, "wv://shared/Shared DB/password");
    assert_eq!(out.status.code(), Some(5), "{}", text(&out.stderr));
    assert!(out.stdout.is_empty());
    assert!(
        text(&out.stderr).contains("not_found: no vault \"shared\""),
        "{}",
        text(&out.stderr)
    );
    assert!(!routes(&seen).iter().any(|r| r.contains("/people")));
}
