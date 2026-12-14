//! `wirevault read` in the token mode against a stub server: the token of
//! the core's vectors signs in, the chain opens, exactly the value goes to
//! stdout and the session ends. An expired or revoked token is exit code 3
//! and prints nothing on stdout. Linux only (`XDG_CONFIG_HOME`).
#![cfg(target_os = "linux")]

use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Command, Output};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::{STANDARD as B64, URL_SAFE_NO_PAD as B64URL};
use serde_json::{Value, json};
use wirevault_core::crypto::public_key_of;
use wirevault_core::crypto::service::wrap_service_membership_key;
use wirevault_core::crypto::vault as cv;
use wirevault_core::item;

const SECRET: &str = "s3cr3t-db-password";
const SESSION_TOKEN: &str = "session-token.sig";

/// Token 0 of `crates/core/tests/vectors/service-token.json`.
fn vector() -> Value {
    let text = include_str!("../../core/tests/vectors/service-token.json");
    serde_json::from_str::<Value>(text).unwrap()["tokens"][0].clone()
}

fn bytes32(v: &Value, key: &str) -> [u8; 32] {
    hex::decode(v[key].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap()
}

/// What `GET /sync` gives the automation account: one org, one vault
/// granted to its membership key, one item.
fn sync_body() -> String {
    let account = bytes32(&vector(), "key_hex");
    let membership = [0x22u8; 32];
    let vault_key = [0x23u8; 32];
    let item_key = [0x24u8; 32];
    let mut it = item::new_item("login").unwrap();
    it.title = "Prod DB".into();
    for field in &mut it.sections[0].fields {
        if field.id == "password" {
            field.value = Some(json!(SECRET));
        }
    }
    let json = item::to_json(&it).unwrap();
    json!({
        "orgs": [{
            "id": "o1", "name": "Acme", "orgKey": null, "teams": [],
            "membership": { "memberId": "m1", "key": {
                "keyId": 1, "publicKey": B64.encode(public_key_of(&membership)),
                "privateWrap": wrap_service_membership_key(&membership, &public_key_of(&account), "o1", 1).unwrap()
            }}
        }],
        "vaults": [{
            "id": "v1", "name": cv::seal_vault_name(&vault_key, b"CI", "v1", 1).unwrap(),
            "keyVersion": 1, "role": "read",
            "grant": { "envelope": cv::wrap_vault_key(&vault_key, &public_key_of(&membership), "v1", 1).unwrap(), "keyVersion": 1 },
            "orgId": "o1", "via": "member", "teamId": null, "rotating": null, "data": false
        }],
        "items": [{
            "id": "i1", "vaultId": "v1",
            "itemKey": cv::seal_item_key(&vault_key, &item_key, "v1", 1).unwrap(),
            "itemKeyVersion": 1, "vaultKeyVersion": 1, "schemaVersion": cv::ITEM_SCHEMA_VERSION,
            "data": cv::seal_item_blob(&item_key, "i1", 1, &json).unwrap(),
            "revision": 1, "deletedAt": null, "purgedAt": null
        }, {
            // Does not open: no candidate, counted on stderr.
            "id": "i-broken", "vaultId": "v1",
            "itemKey": "wv1.xc20p.AAAA.AAAA", "itemKeyVersion": 1, "vaultKeyVersion": 1,
            "schemaVersion": cv::ITEM_SCHEMA_VERSION, "data": "wv1.xc20p.AAAA.AAAA",
            "revision": 1, "deletedAt": null, "purgedAt": null
        }]
    })
    .to_string()
}

/// How the stub answers.
#[derive(Clone, Copy)]
enum Server {
    /// Signs in and serves the sync.
    Live,
    /// The token has run out or was revoked: `401 SA-TOK` at sign-in.
    Expired,
    /// Signs in, then the token is revoked: `401 A-NA` for the sync.
    RevokedAfterSignIn,
    /// As `Live`, but the session DELETE hangs for 20 s.
    HangOnDelete,
}

/// One request per connection; each request goes to `seen` as
/// `"<method> <path> <body>"`.
fn serve(listener: TcpListener, server: Server, seen: mpsc::Sender<String>) {
    let v = vector();
    let auth_key = B64URL.encode(bytes32(&v, "auth_key_hex"));
    for stream in listener.incoming() {
        let mut stream = stream.unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let mut parts = line.split_whitespace();
        let (method, path) = (
            parts.next().unwrap_or("").to_owned(),
            parts.next().unwrap_or("").to_owned(),
        );
        let (mut length, mut bearer) = (0, String::new());
        loop {
            let mut header = String::new();
            reader.read_line(&mut header).unwrap();
            if header.trim().is_empty() {
                break;
            }
            let lower = header.to_ascii_lowercase();
            if let Some(n) = lower.strip_prefix("content-length:") {
                length = n.trim().parse().unwrap();
            }
            if let Some(b) = lower.strip_prefix("authorization: bearer ") {
                bearer = b.trim().to_owned();
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        let body = String::from_utf8(body).unwrap();
        let _ = seen.send(format!("{method} {path} {body}"));
        let signed_in = bearer == SESSION_TOKEN;
        let (status, answer) = match (method.as_str(), path.as_str(), server) {
            ("POST", "/api/v1/service/token-session", Server::Expired) => {
                ("401 Unauthorized", r#"{"code":"SA-TOK"}"#.into())
            }
            ("POST", "/api/v1/service/token-session", _) => {
                let sent: Value = serde_json::from_str(&body).unwrap();
                if sent["tokenId"] == v["token_id"] && sent["authKey"] == auth_key.as_str() {
                    (
                        "201 Created",
                        json!({
                            "token": SESSION_TOKEN, "sessionId": "sess-1",
                            "wrappedKey": v["envelope"], "accountId": "sa1", "orgId": "o1",
                            "expiresAt": "2027-01-01T00:00:00.000Z"
                        })
                        .to_string(),
                    )
                } else {
                    ("401 Unauthorized", r#"{"code":"SA-TOK"}"#.into())
                }
            }
            ("GET", "/api/v1/sync", Server::RevokedAfterSignIn) => {
                ("401 Unauthorized", r#"{"code":"A-NA"}"#.into())
            }
            ("GET", "/api/v1/sync", _) if signed_in => ("200 OK", sync_body()),
            ("DELETE", "/api/v1/sessions/sess-1", Server::HangOnDelete) => {
                std::thread::sleep(Duration::from_secs(20));
                ("204 No Content", String::new())
            }
            ("DELETE", "/api/v1/sessions/sess-1", _) if signed_in => {
                ("204 No Content", String::new())
            }
            _ => ("401 Unauthorized", r#"{"code":"A-NA"}"#.into()),
        };
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}",
            answer.len()
        );
    }
}

/// A stub at `127.0.0.1:<port>`; the receiver lists the requests.
fn stub(server: Server) -> (String, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let (seen, requests) = mpsc::channel();
    std::thread::spawn(move || serve(listener, server, seen));
    (origin, requests)
}

fn home(name: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("wirevault-cli-token-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn read(home: &PathBuf, server: Option<&str>, token: impl AsRef<OsStr>, reference: &str) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_wirevault"));
    command
        .args(["read", reference])
        .env("XDG_CONFIG_HOME", home)
        .env("WIREVAULT_TOKEN", token)
        .env_remove("WIREVAULT_SERVER")
        .env_remove("WIREVAULT_SESSION")
        .env_remove("WIREVAULT_INSECURE_HTTP")
        .env_remove("DBUS_SESSION_BUS_ADDRESS");
    if let Some(server) = server {
        command.env("WIREVAULT_SERVER", server);
    }
    command.output().unwrap()
}

fn token() -> String {
    vector()["token"].as_str().unwrap().to_owned()
}

fn requests(seen: &mpsc::Receiver<String>) -> Vec<String> {
    seen.try_iter().collect()
}

#[test]
fn reads_exactly_the_value_and_ends_the_session() {
    let (origin, seen) = stub(Server::Live);
    let home = home("live");
    let out = read(&home, Some(&origin), token(), "wv://CI/Prod DB/password");
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    // Not a terminal: no line break, nothing else.
    assert_eq!(out.stdout, SECRET.as_bytes());
    // The item that does not open: counted, never named.
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        stderr.contains("note: 1 item(s) in this vault could not be opened"),
        "{stderr}"
    );
    assert!(!stderr.contains("i-broken"), "{stderr}");
    let routes: Vec<_> = requests(&seen)
        .iter()
        .map(|r| r.splitn(3, ' ').take(2).collect::<Vec<_>>().join(" "))
        .collect();
    assert_eq!(
        routes,
        [
            "POST /api/v1/service/token-session",
            "GET /api/v1/sync",
            "DELETE /api/v1/sessions/sess-1"
        ]
    );
    // Neither the keyring fallback nor a session file: the folder is empty.
    assert_eq!(std::fs::read_dir(&home).unwrap().count(), 0);
}

#[test]
fn the_org_form_and_ids_resolve_too() {
    let (origin, _seen) = stub(Server::Live);
    let home = home("org");
    for reference in ["wv://Acme/CI/Prod DB/password", "wv://o1/v1/i1/password"] {
        let out = read(&home, Some(&origin), token(), reference);
        assert_eq!(out.status.code(), Some(0), "{reference}");
        assert_eq!(out.stdout, SECRET.as_bytes(), "{reference}");
    }
}

#[test]
fn an_expired_or_revoked_token_is_3_with_nothing_on_stdout() {
    for server in [Server::Expired, Server::RevokedAfterSignIn] {
        let (origin, seen) = stub(server);
        let home = home("expired");
        let out = read(&home, Some(&origin), token(), "wv://CI/Prod DB/password");
        assert_eq!(out.status.code(), Some(3));
        assert!(out.stdout.is_empty());
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(
            stderr.contains("WIREVAULT_TOKEN has expired or was revoked"),
            "{stderr}"
        );
        assert!(!stderr.contains(SECRET) && !stderr.contains(&token()));
        if matches!(server, Server::RevokedAfterSignIn) {
            // The DELETE is still tried.
            assert!(requests(&seen).iter().any(|r| r.starts_with("DELETE")));
        }
    }
}

#[test]
fn a_reference_that_does_not_resolve_is_5_with_nothing_on_stdout() {
    let (origin, seen) = stub(Server::Live);
    let home = home("missing");
    for reference in [
        "wv://CI/Prod DB/nope",
        "wv://CI/prod db/password",
        "wv://Other/Prod DB/password",
    ] {
        let out = read(&home, Some(&origin), token(), reference);
        assert_eq!(out.status.code(), Some(5), "{reference}");
        assert!(out.stdout.is_empty(), "{reference}");
        // After the note on the item that does not open, if titles were looked at.
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(
            stderr
                .lines()
                .last()
                .is_some_and(|l| l.starts_with("not_found:")),
            "{stderr}"
        );
    }
    assert!(
        requests(&seen)
            .iter()
            .filter(|r| r.starts_with("DELETE /api/v1/sessions/sess-1"))
            .count()
            == 3
    );
}

#[test]
fn usage_errors_are_2_before_any_request() {
    let (origin, seen) = stub(Server::Live);
    let home = home("usage");
    let foreign = origin.replace("127.0.0.1", "127.0.0.2");
    for (server, given, reference) in [
        // A malformed reference.
        (Some(origin.as_str()), token(), "wv://CI/Prod DB"),
        // A malformed token.
        (
            Some(origin.as_str()),
            "wvs_nope".to_owned(),
            "wv://CI/Prod DB/password",
        ),
        // No server.
        (None, token(), "wv://CI/Prod DB/password"),
        // Outside the address rule, without --insecure-http.
        (Some(foreign.as_str()), token(), "wv://CI/Prod DB/password"),
    ] {
        let out = read(&home, server, &given, reference);
        assert_eq!(out.status.code(), Some(2), "{server:?} {reference}");
        assert!(out.stdout.is_empty());
        assert!(!String::from_utf8_lossy(&out.stderr).contains(&token()));
    }
    assert_eq!(requests(&seen), Vec::<String>::new());
}

#[test]
fn a_hanging_session_end_holds_the_value_back_briefly() {
    let (origin, seen) = stub(Server::HangOnDelete);
    let home = home("hang");
    let start = Instant::now();
    let out = read(&home, Some(&origin), token(), "wv://v1/i1/password");
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(out.stdout, SECRET.as_bytes());
    assert!(
        start.elapsed() < Duration::from_secs(10),
        "{:?}",
        start.elapsed()
    );
    assert!(requests(&seen).iter().any(|r| r.starts_with("DELETE")));
}

#[test]
fn the_token_never_goes_to_the_login_server() {
    let (origin, seen) = stub(Server::Live);
    let home = home("login-server");
    std::fs::create_dir_all(home.join("wirevault")).unwrap();
    std::fs::write(
        home.join("wirevault/config.json"),
        format!(r#"{{"server":"{origin}"}}"#),
    )
    .unwrap();
    let out = read(&home, None, token(), "wv://CI/Prod DB/password");
    assert_eq!(out.status.code(), Some(2));
    assert!(out.stdout.is_empty());
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(stderr.contains("needs WIREVAULT_SERVER"), "{stderr}");
    assert_eq!(requests(&seen), Vec::<String>::new());
}

#[test]
fn a_token_that_is_not_utf8_is_2_not_another_mode() {
    use std::os::unix::ffi::OsStrExt;
    let (origin, seen) = stub(Server::Live);
    let home = home("not-utf8");
    let out = read(
        &home,
        Some(&origin),
        OsStr::from_bytes(b"wvs_\xff\xfe"),
        "wv://CI/Prod DB/password",
    );
    assert_eq!(out.status.code(), Some(2));
    assert!(out.stdout.is_empty());
    assert!(String::from_utf8_lossy(&out.stderr).contains("WIREVAULT_TOKEN is not valid UTF-8"));
    assert_eq!(requests(&seen), Vec::<String>::new());
}
