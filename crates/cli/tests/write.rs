//! `item create|edit|delete` of the binary against a stub server, in the
//! standalone mode (signed in and unlocked in a config folder of its own,
//! `XDG_CONFIG_HOME`, so Linux only): the requests' shapes, `If-Match`, a
//! `409 S-CF` merged through the core and saved once more, the trash route,
//! and the refusals (exit code 6 for a read-only vault, the token and the
//! desktop mode, a server's 403; 2 for a delete without terminal or --yes).
#![cfg(target_os = "linux")]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, mpsc};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use wirevault_core::crypto::vault as cv;
use wirevault_core::crypto::{public_key_of, seal_cli_session};
use wirevault_core::item::{self, Item};

const ACCOUNT: [u8; 32] = [0x07; 32];
const SESSION_KEY: [u8; 32] = [0x05; 32];
const VAULT_KEY: [u8; 32] = [0x23; 32];
const READ_KEY: [u8; 32] = [0x25; 32];
const ITEM_KEY: [u8; 32] = [0x24; 32];
const TOKEN: &str = "session-token.sig";

#[derive(Debug)]
struct Request {
    method: String,
    path: String,
    if_match: Option<String>,
    body: String,
}

/// The content of `Mail` as a later client wrote it: unknown keys on the
/// item, a section, a field and inside a passkey's value, a field of an
/// unknown type with a `null` value and one without a value.
fn stored() -> Value {
    let vector: Value = serde_json::from_str(include_str!(
        "../../core/tests/vectors/item-match-passkey.json"
    ))
    .unwrap();
    let mut passkey = vector["item"]["sections"][0]["fields"][4].clone();
    assert_eq!(passkey["type"], "passkey");
    passkey["value"]["transports"] = json!(["usb", "nfc"]);
    let field = |id: &str, kind: &str, role: Value, value: &str| json!({ "id": id, "type": kind, "role": role, "label": null, "value": value });
    let mut username = field("username", "text", json!("username"), "alice");
    username["hint"] = json!("work account");
    json!({
        "type": "login", "templateVersion": 1, "title": "Mail",
        "future": { "pinned": [1, 2] },
        "sections": [{
            "id": "main", "label": null, "collapsed": true,
            "fields": [
                username,
                field("password", "concealed", json!("password"), "old"),
                field("url", "url", Value::Null, "https://mail.example"),
                passkey,
                { "id": "f-null", "type": "hologram", "role": null, "label": "Later", "value": null },
                { "id": "f-bare", "type": "hologram", "role": null, "label": "Bare" }
            ]
        }]
    })
}

/// The login `Mail` (username `alice`, password `old`, see [`stored`]) in
/// the private vault `Private` (role `write`) at `revision`, as the server
/// holds it.
fn mail(revision: u32, change: impl FnOnce(&mut Item)) -> Value {
    let mut it: Item = serde_json::from_value(stored()).unwrap();
    change(&mut it);
    json!({
        "id": "i1", "vaultId": "v1",
        "itemKey": cv::seal_item_key(&VAULT_KEY, &ITEM_KEY, "v1", 1).unwrap(),
        "itemKeyVersion": 1, "vaultKeyVersion": 1, "schemaVersion": 1,
        "data": cv::seal_item_blob(&ITEM_KEY, "i1", 1, &item::to_json(&it).unwrap()).unwrap(),
        "revision": revision, "deletedAt": null, "purgedAt": null,
        "updatedAt": "2026-12-14T00:00:00.000Z", "editedAt": "2026-12-14T00:00:00.000Z"
    })
}

fn set(it: &mut Item, id: &str, value: &str) {
    for f in it.sections.iter_mut().flat_map(|s| &mut s.fields) {
        if f.id == id {
            f.value = Some(json!(value));
        }
    }
}

fn vault(id: &str, name: &str, key: &[u8; 32], role: &str) -> Value {
    json!({
        "id": id, "name": cv::seal_vault_name(key, name.as_bytes(), id, 1).unwrap(),
        "keyVersion": 1, "revision": 1, "role": role,
        "grant": { "envelope": cv::wrap_vault_key(key, &public_key_of(&ACCOUNT), id, 1).unwrap(), "keyVersion": 1 },
        "orgId": null, "via": "user", "teamId": null, "rotating": null, "data": false
    })
}

fn sync_body() -> String {
    json!({
        "orgs": [],
        "vaults": [vault("v1", "Private", &VAULT_KEY, "write"), vault("v2", "Shared", &READ_KEY, "read")],
        "items": [mail(1, |_| {})]
    })
    .to_string()
}

/// WireCloud suspended the private area: every private vault is read-only.
fn suspended_sync_body() -> String {
    let mut body: Value = serde_json::from_str(&sync_body()).unwrap();
    body["wirecloud"] = json!({ "privateSuspended": true, "privateLimits": {}, "refusedOrgs": [] });
    body.to_string()
}

/// How the stub answers a `PUT /items/i1`, by how many came before it.
type Put = fn(usize) -> (u16, String);

/// A stub at `127.0.0.1:<port>`: the sync, creates, `put` for edits, the
/// trash. Every request goes to the receiver.
fn stub(put: Put) -> (String, mpsc::Receiver<Request>) {
    stub_with(sync_body, put)
}

/// [`stub`] with another sync.
fn stub_with(sync: fn() -> String, put: Put) -> (String, mpsc::Receiver<Request>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let (seen, requests) = mpsc::channel();
    let puts = Arc::new(AtomicUsize::new(0));
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let mut parts = line.split_whitespace();
            let method = parts.next().unwrap_or("").to_owned();
            let path = parts.next().unwrap_or("").to_owned();
            let (mut length, mut bearer, mut if_match) = (0, String::new(), None);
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
                if let Some(m) = lower.strip_prefix("if-match:") {
                    if_match = Some(m.trim().to_owned());
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let body = String::from_utf8(body).unwrap();
            let (status, answer) = if bearer != TOKEN {
                (401, r#"{"code":"A-NA"}"#.to_owned())
            } else {
                match (method.as_str(), path.as_str()) {
                    ("GET", "/api/v1/sync") => (200, sync()),
                    ("POST", "/api/v1/vaults/v1/items") => (201, r#"{"revision":1}"#.into()),
                    ("PUT", "/api/v1/items/i1") => put(puts.fetch_add(1, Ordering::SeqCst)),
                    ("POST", "/api/v1/items/i1/trash") => (200, r#"{"revision":2}"#.into()),
                    _ => (404, r#"{"code":"S-NF"}"#.into()),
                }
            };
            let _ = seen.send(Request {
                method,
                path,
                if_match,
                body,
            });
            let _ = write!(
                stream,
                "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}",
                answer.len()
            );
        }
    });
    (origin, requests)
}

/// Signed in to `origin` as `u1` and unlocked; the value of
/// `WIREVAULT_SESSION` for it.
fn home(name: &str, origin: &str) -> PathBuf {
    let home =
        std::env::temp_dir().join(format!("wirevault-cli-write-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&home);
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
        format!(r#"{{"token":"{TOKEN}","sessionId":"s1","userId":"u1"}}"#),
    )
    .unwrap();
    let envelope = seal_cli_session(&ACCOUNT, &SESSION_KEY, origin, "u1").unwrap();
    std::fs::write(home.join(format!("wirevault/session-{hash}.bin")), envelope).unwrap();
    home
}

/// `wirevault <args>` with `stdin` piped in (none: no stdin, no terminal).
fn wirevault(home: &Path, args: &[&str], stdin: Option<&str>) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_wirevault"));
    command
        .args(args)
        .env("XDG_CONFIG_HOME", home)
        // No desktop app there: the standalone mode.
        .env("XDG_RUNTIME_DIR", home)
        .env("WIREVAULT_SESSION", B64URL.encode(SESSION_KEY))
        .env_remove("WIREVAULT_TOKEN")
        .env_remove("WIREVAULT_SERVER")
        .env_remove("WIREVAULT_INSECURE_HTTP")
        .env_remove("DBUS_SESSION_BUS_ADDRESS")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().unwrap();
    let mut pipe = child.stdin.take().unwrap();
    if let Some(text) = stdin {
        pipe.write_all(text.as_bytes()).unwrap();
    }
    drop(pipe);
    child.wait_with_output().unwrap()
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn requests(seen: &mpsc::Receiver<Request>) -> Vec<Request> {
    seen.try_iter().collect()
}

fn value<'a>(it: &'a Item, id: &str) -> &'a Value {
    it.sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|f| f.id == id)
        .and_then(|f| f.value.as_ref())
        .unwrap()
}

/// The item a `PUT /items/i1` body seals, opened with the item key.
fn opened(body: &str) -> Item {
    serde_json::from_value(opened_json(body)).unwrap()
}

/// The JSON a `PUT /items/i1` body seals, as it is: nothing parsed away.
fn opened_json(body: &str) -> Value {
    let body: Value = serde_json::from_str(body).unwrap();
    assert_eq!(body["schemaVersion"], 1);
    assert_eq!(body.as_object().unwrap().len(), 2, "{body}");
    let json = cv::open_item_blob(&ITEM_KEY, body["data"].as_str().unwrap(), "i1", 1, 1).unwrap();
    item::parse(&json).unwrap();
    serde_json::from_slice(&json).unwrap()
}

fn ok_put(_: usize) -> (u16, String) {
    (200, r#"{"revision":2}"#.into())
}

#[test]
fn create_seals_the_item_for_its_vault_and_prints_its_id() {
    let (origin, seen) = stub(ok_put);
    let home = home("create", &origin);
    let out = wirevault(
        &home,
        &[
            "item",
            "create",
            "--vault",
            "Private",
            "--type",
            "login",
            "--title",
            "Web",
            "--field",
            "username=bob",
            "--field",
            "password=-",
            "--field",
            "Pin:concealed=-",
        ],
        // One value from stdin only.
        Some("s3cret\n"),
    );
    assert_eq!(out.status.code(), Some(2), "{}", text(&out.stderr));
    assert!(requests(&seen).is_empty());

    let out = wirevault(
        &home,
        &[
            "item",
            "create",
            "--vault",
            "Private",
            "--type",
            "login",
            "--title",
            "Web",
            "--field",
            "username=bob",
            "--field",
            "password=-",
        ],
        Some("s3cret\n"),
    );
    let stderr = text(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "{stderr}");
    assert!(!stderr.contains("warning"), "{stderr}");
    let id = text(&out.stdout).trim_end().to_owned();
    let seen = requests(&seen);
    let [sync, create] = &seen[..] else {
        panic!("{seen:?}")
    };
    assert_eq!(
        (sync.method.as_str(), sync.path.as_str()),
        ("GET", "/api/v1/sync")
    );
    assert_eq!(
        (
            create.method.as_str(),
            create.path.as_str(),
            create.if_match.as_deref()
        ),
        ("POST", "/api/v1/vaults/v1/items", None)
    );
    let body: Value = serde_json::from_str(&create.body).unwrap();
    let mut keys: Vec<_> = body.as_object().unwrap().keys().cloned().collect();
    keys.sort();
    assert_eq!(
        keys,
        [
            "data",
            "id",
            "itemKey",
            "itemKeyVersion",
            "schemaVersion",
            "vaultKeyVersion"
        ]
    );
    assert_eq!(body["id"], id.as_str());
    assert_eq!(
        (
            &body["itemKeyVersion"],
            &body["vaultKeyVersion"],
            &body["schemaVersion"]
        ),
        (&json!(1), &json!(1), &json!(1))
    );
    // Opens as the web app opens it: item key under the vault key, blob
    // under the item key bound to the new id.
    let item_key =
        cv::open_item_key(&VAULT_KEY, body["itemKey"].as_str().unwrap(), "v1", 1).unwrap();
    let json = cv::open_item_blob(&item_key, body["data"].as_str().unwrap(), &id, 1, 1).unwrap();
    let it = item::parse(&json).unwrap();
    assert_eq!((it.r#type.as_str(), it.title.as_str()), ("login", "Web"));
    assert_eq!(value(&it, "username"), "bob");
    assert_eq!(value(&it, "password"), "s3cret");
    assert!(!create.body.contains("s3cret"));

    // A secret on the command line: written, with a warning.
    let out = wirevault(
        &home,
        &[
            "item",
            "create",
            "--vault",
            "Private",
            "--type",
            "note",
            "--title",
            "N",
            "--field",
            "Key:concealed=k",
        ],
        None,
    );
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert!(text(&out.stderr).contains("warning: the value of \"Key\" is on the command line"));
}

#[test]
fn an_edit_changes_only_its_fields_with_if_match() {
    let (origin, seen) = stub(ok_put);
    let home = home("edit", &origin);
    let out = wirevault(
        &home,
        &[
            "item",
            "edit",
            "wv://Private/Mail",
            "--title",
            "Mail 2",
            "--field",
            "password=-",
        ],
        Some("new-pass"),
    );
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert!(out.stdout.is_empty());
    let sent = requests(&seen);
    let put = &sent[1];
    assert_eq!(
        (put.method.as_str(), put.path.as_str()),
        ("PUT", "/api/v1/items/i1")
    );
    assert_eq!(put.if_match.as_deref(), Some("\"1\""));
    let it = opened(&put.body);
    assert_eq!(it.title, "Mail 2");
    assert_eq!(value(&it, "password"), "new-pass");
    assert_eq!(value(&it, "username"), "alice");
    // Everything else as stored, unknown keys, types and the passkey too.
    let mut expected = stored();
    expected["title"] = json!("Mail 2");
    expected["sections"][0]["fields"][1]["value"] = json!("new-pass");
    assert_eq!(opened_json(&put.body), expected);

    // The fields as JSON on stdin: one set, one added.
    let out = wirevault(
        &home,
        &["item", "edit", "i1", "--json", "-"],
        Some(r#"{ "username": "zed", "Port:number": "5432" }"#),
    );
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    let it = opened(&requests(&seen)[1].body);
    assert_eq!(value(&it, "username"), "zed");
    assert_eq!(value(&it, "password"), "old");
    let port = it.sections[0].fields.last().unwrap();
    assert_eq!(
        (
            port.label.as_deref(),
            port.r#type.as_str(),
            port.value.as_ref()
        ),
        (Some("Port"), "number", Some(&json!("5432")))
    );
}

/// The server holds revision 2 with the username `bob` (and, with
/// `password`, the password `theirs`).
fn conflict(password: bool) -> (u16, String) {
    let current = mail(2, |it| {
        set(it, "username", "bob");
        if password {
            set(it, "password", "theirs");
        }
    });
    (
        409,
        json!({ "code": "S-CF", "current": current }).to_string(),
    )
}

#[test]
fn a_conflict_is_merged_through_the_core_and_saved_with_the_new_revision() {
    let (origin, seen) = stub(|n| match n {
        0 => conflict(false),
        _ => (200, r#"{"revision":3}"#.into()),
    });
    let home = home("merge", &origin);
    let out = wirevault(
        &home,
        &["item", "edit", "i1", "--field", "password=-"],
        Some("mine\n"),
    );
    let stderr = text(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "{stderr}");
    assert!(!stderr.contains("warning"), "{stderr}");
    let seen = requests(&seen);
    let puts: Vec<_> = seen.iter().filter(|r| r.method == "PUT").collect();
    assert_eq!(puts.len(), 2, "{seen:?}");
    assert_eq!(puts[0].if_match.as_deref(), Some("\"1\""));
    assert_eq!(puts[1].if_match.as_deref(), Some("\"2\""));
    // Both changes stand: the edit's password, the server's username.
    let merged = opened(&puts[1].body);
    assert_eq!(value(&merged, "password"), "mine");
    assert_eq!(value(&merged, "username"), "bob");
}

#[test]
fn a_field_both_changed_keeps_the_edit_and_says_so_as_the_app() {
    let (origin, seen) = stub(|n| match n {
        0 => conflict(true),
        _ => (200, r#"{"revision":3}"#.into()),
    });
    let home = home("merge-conflict", &origin);
    let out = wirevault(
        &home,
        &["item", "edit", "i1", "--field", "password=-"],
        Some("mine"),
    );
    let stderr = text(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "{stderr}");
    assert!(
        stderr.contains("your value replaced the other one for: password"),
        "{stderr}"
    );
    let puts: Vec<_> = requests(&seen)
        .into_iter()
        .filter(|r| r.method == "PUT")
        .collect();
    let merged = opened(&puts[1].body);
    assert_eq!(value(&merged, "password"), "mine");
    assert_eq!(value(&merged, "username"), "bob");
}

#[test]
fn a_second_conflict_writes_nothing_more() {
    let (origin, seen) = stub(|_| conflict(false));
    let home = home("conflict-twice", &origin);
    let out = wirevault(
        &home,
        &["item", "edit", "i1", "--field", "username=carol"],
        None,
    );
    assert_eq!(out.status.code(), Some(1));
    assert!(text(&out.stderr).contains("changed again while merging"));
    let puts = requests(&seen)
        .into_iter()
        .filter(|r| r.method == "PUT")
        .count();
    assert_eq!(puts, 2);
}

#[test]
fn delete_moves_to_the_trash_with_if_match_and_needs_yes_without_a_terminal() {
    let (origin, seen) = stub(ok_put);
    let home = home("delete", &origin);
    let out = wirevault(&home, &["item", "delete", "wv://Private/Mail"], None);
    assert_eq!(out.status.code(), Some(2));
    assert!(text(&out.stderr).contains("--yes"));
    assert!(requests(&seen).is_empty());

    let out = wirevault(&home, &["item", "delete", "i1", "--yes"], None);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    let seen = requests(&seen);
    let trash = &seen[1];
    assert_eq!(
        (
            trash.method.as_str(),
            trash.path.as_str(),
            trash.if_match.as_deref(),
            trash.body.as_str()
        ),
        ("POST", "/api/v1/items/i1/trash", Some("\"1\""), "{}")
    );
}

#[test]
fn a_vault_wirecloud_suspended_is_exit_6_with_only_the_sync_sent() {
    let (origin, seen) = stub_with(suspended_sync_body, ok_put);
    let home = home("suspended", &origin);
    for args in [
        &[
            "item", "create", "--vault", "Private", "--type", "note", "--title", "N",
        ][..],
        &["item", "edit", "i1", "--title", "X"],
        &["item", "delete", "i1", "--yes"],
    ] {
        let out = wirevault(&home, args, None);
        assert_eq!(out.status.code(), Some(6), "{args:?}");
        assert!(
            text(&out.stderr).contains("WireCloud suspended"),
            "{args:?}"
        );
        let sent: Vec<_> = requests(&seen).into_iter().map(|r| r.path).collect();
        assert_eq!(sent, ["/api/v1/sync"], "{args:?}");
    }
}

#[test]
fn a_server_409_wc_sus_is_exit_6() {
    let (origin, _seen) = stub(|_| (409, r#"{"code":"WC-SUS"}"#.into()));
    let home = home("wc-sus", &origin);
    let out = wirevault(&home, &["item", "edit", "i1", "--title", "X"], None);
    assert_eq!(out.status.code(), Some(6));
    assert!(text(&out.stderr).contains("WireCloud suspended"));
}

#[test]
fn refusals_are_exit_6_before_any_write() {
    let (origin, seen) = stub(|_| (403, r#"{"code":"A-NATR"}"#.into()));
    let home = home("refused", &origin);
    let create = [
        "item", "create", "--vault", "Shared", "--type", "note", "--title", "N",
    ];

    // A vault this account may only read: synced, nothing written.
    let out = wirevault(&home, &create, None);
    assert_eq!(out.status.code(), Some(6));
    assert!(text(&out.stderr).contains("writing needs the role write or manage"));
    let seen_now = requests(&seen);
    assert_eq!(seen_now.len(), 1, "{seen_now:?}");

    // The server's 403.
    let out = wirevault(&home, &["item", "edit", "i1", "--title", "X"], None);
    assert_eq!(out.status.code(), Some(6));
    assert!(text(&out.stderr).contains("403 A-NATR"));
    requests(&seen);

    // The token and the desktop mode: no request at all.
    let mut token = Command::new(env!("CARGO_BIN_EXE_wirevault"));
    let out = token
        .args(create)
        .env("XDG_CONFIG_HOME", &home)
        .env("XDG_RUNTIME_DIR", &home)
        .env("WIREVAULT_TOKEN", "wvs_x_y")
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(6));
    assert_eq!(text(&out.stderr), "service accounts are read-only\n");
    let out = wirevault(&home, &[&["--mode", "desktop"], &create[..]].concat(), None);
    assert_eq!(out.status.code(), Some(6));
    assert!(text(&out.stderr).contains("use `--mode standalone`"));
    assert!(requests(&seen).is_empty());

    // A type the CLI does not create, a field it does not have: 2 and 5.
    let out = wirevault(
        &home,
        &[
            "item", "create", "--vault", "Private", "--type", "t:x", "--title", "N",
        ],
        None,
    );
    assert_eq!(out.status.code(), Some(2));
    let out = wirevault(&home, &["item", "edit", "i1", "--field", "nope=x"], None);
    assert_eq!(out.status.code(), Some(5));
}
