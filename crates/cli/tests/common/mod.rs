//! The stub server of the token-mode tests: the token of the core's vectors
//! signs in, `GET /sync` gives one org vault `CI` with the login `Prod DB`
//! (username `ci`, password [`SECRET`]) and the SSH key `Deploy` (private
//! key [`PRIVATE_KEY`]), plus an item that does not open. With the session
//! token as bearer it also answers the leak check for SHA-1 prefix `5BAA6`.
#![allow(dead_code)]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::{STANDARD as B64, URL_SAFE_NO_PAD as B64URL};
use serde_json::{Value, json};
use wirevault_core::crypto::public_key_of;
use wirevault_core::crypto::service::wrap_service_membership_key;
use wirevault_core::crypto::vault as cv;
use wirevault_core::item;

pub const PRIVATE_KEY: &str = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU\nAAAAC3NzaC1lZDI1NTE5AAAAIOqm\n-----END OPENSSH PRIVATE KEY-----\n";
pub const PUBLIC_KEY: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOqm deploy";
/// SHA-1 of `password` is 5BAA6 1E4C9B93F3F0682250B6CF8331B7EE68FD8.
pub const RANGE_5BAA6: &str =
    "0018A45C4D1DEF81644B54AB7F969B88D65:0\r\n1E4C9B93F3F0682250B6CF8331B7EE68FD8:9545824\r\n";

pub const SECRET: &str = "s3cr3t-db-password";
pub const SESSION_TOKEN: &str = "session-token.sig";

/// Token 0 of `crates/core/tests/vectors/service-token.json`.
pub fn vector() -> Value {
    let text = include_str!("../../../core/tests/vectors/service-token.json");
    serde_json::from_str::<Value>(text).unwrap()["tokens"][0].clone()
}

pub fn bytes32(v: &Value, key: &str) -> [u8; 32] {
    hex::decode(v[key].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap()
}

/// What `GET /sync` gives the automation account: one org, one vault
/// granted to its membership key, two items and one that does not open.
pub fn sync_body() -> String {
    let account = bytes32(&vector(), "key_hex");
    let membership = [0x22u8; 32];
    let vault_key = [0x23u8; 32];
    let item_key = [0x24u8; 32];
    let mut it = item::new_item("login").unwrap();
    it.title = "Prod DB".into();
    for field in &mut it.sections[0].fields {
        match field.id.as_str() {
            "password" => field.value = Some(json!(SECRET)),
            // Under 4 bytes: not masked.
            "username" => field.value = Some(json!("ci")),
            _ => {}
        }
    }
    let json = item::to_json(&it).unwrap();
    let mut key = item::new_item("sshKey").unwrap();
    key.title = "Deploy".into();
    key.sections[0].fields[0].value = Some(json!({
        "privateKey": PRIVATE_KEY, "publicKey": PUBLIC_KEY,
        "fingerprint": "SHA256:x", "keyType": "ed25519", "comment": "deploy"
    }));
    let key_json = item::to_json(&key).unwrap();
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
            "id": "i2", "vaultId": "v1",
            "itemKey": cv::seal_item_key(&vault_key, &item_key, "v1", 1).unwrap(),
            "itemKeyVersion": 1, "vaultKeyVersion": 1, "schemaVersion": cv::ITEM_SCHEMA_VERSION,
            "data": cv::seal_item_blob(&item_key, "i2", 1, &key_json).unwrap(),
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
pub enum Server {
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
pub fn serve(listener: TcpListener, server: Server, seen: mpsc::Sender<String>) {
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
            ("GET", "/api/v1/breach/range/5BAA6", _) if signed_in => ("200 OK", RANGE_5BAA6.into()),
            ("GET", p, _) if signed_in && p.starts_with("/api/v1/breach/range/") => {
                ("200 OK", "0018A45C4D1DEF81644B54AB7F969B88D65:0\r\n".into())
            }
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
pub fn stub(server: Server) -> (String, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let (seen, requests) = mpsc::channel();
    std::thread::spawn(move || serve(listener, server, seen));
    (origin, requests)
}

pub fn home(name: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("wirevault-cli-token-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
