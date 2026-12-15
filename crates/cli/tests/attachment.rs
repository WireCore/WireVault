//! `wirevault item attachment get` and the attachments of `item get`
//! against the stub server of `common`: standalone and token mode, a file
//! cut at a block boundary and metadata that does not open leave no file,
//! an existing file needs `--force`, the file is 0600, a name must be
//! unique. The desktop mode's refusal is in `desktop.rs`. Linux only
//! (`XDG_CONFIG_HOME`).
#![cfg(target_os = "linux")]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use common::{
    ACCOUNT, ATTACHMENT_ID, DUP_IDS, SESSION_TOKEN, Server, WRONG_META_ID, attachment_bytes, home,
    stub, vector,
};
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

fn wirevault(home: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_wirevault"));
    command
        .args(args)
        .env("XDG_CONFIG_HOME", home)
        // No desktop app there.
        .env("XDG_RUNTIME_DIR", home)
        .env_remove("WIREVAULT_TOKEN")
        .env_remove("WIREVAULT_SERVER")
        .env_remove("WIREVAULT_INSECURE_HTTP")
        .env_remove("DBUS_SESSION_BUS_ADDRESS")
        .env("WIREVAULT_SESSION", B64URL.encode(SESSION_KEY))
        .stdin(Stdio::null());
    command
}

fn get(home: &Path, which: &str, out: &Path, extra: &[&str]) -> Output {
    wirevault(
        home,
        &[
            &["item", "attachment", "get", "wv://Keys/Deploy", which, "-o"],
            &[out.to_str().unwrap()][..],
            extra,
        ]
        .concat(),
    )
    .output()
    .unwrap()
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

fn files(dir: &Path) -> Vec<String> {
    let mut names: Vec<_> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n != "wirevault")
        .collect();
    names.sort();
    names
}

#[test]
fn standalone_writes_the_file_whole_and_0600_and_replaces_one_only_with_force() {
    let (origin, _seen) = stub(Server::Attachments);
    let home = standalone_home("att-get", &origin);
    let out = home.join("cert.pem");
    let done = get(&home, "cert.pem", &out, &[]);
    assert_eq!(done.status.code(), Some(0), "{}", text(&done.stderr));
    assert!(done.stdout.is_empty());
    assert_eq!(std::fs::read(&out).unwrap(), attachment_bytes());
    let mode = std::fs::metadata(&out).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600);

    // There now: refused (usage error), left as it is.
    std::fs::write(&out, b"mine").unwrap();
    let refused = get(&home, ATTACHMENT_ID, &out, &[]);
    assert_eq!(refused.status.code(), Some(2), "{}", text(&refused.stderr));
    assert!(text(&refused.stderr).contains("--force"));
    assert_eq!(std::fs::read(&out).unwrap(), b"mine");
    // By id, with --force.
    let forced = get(&home, ATTACHMENT_ID, &out, &["--force"]);
    assert_eq!(forced.status.code(), Some(0), "{}", text(&forced.stderr));
    assert_eq!(std::fs::read(&out).unwrap(), attachment_bytes());
    assert_eq!(files(&home), ["cert.pem"]);
}

#[test]
fn a_file_cut_at_a_block_boundary_fails_and_leaves_no_file() {
    let (origin, seen) = stub(Server::AttachmentsCut);
    let home = standalone_home("att-cut", &origin);
    let out = home.join("cert.pem");
    let failed = get(&home, "cert.pem", &out, &[]);
    assert_eq!(failed.status.code(), Some(1), "{}", text(&failed.stderr));
    assert!(text(&failed.stderr).contains("damaged or incomplete"));
    assert_eq!(files(&home), Vec::<String>::new());
    assert!(
        seen.try_iter()
            .any(|r| r.starts_with(&format!("GET /api/v1/items/k1/attachments/{ATTACHMENT_ID}")))
    );
    // An existing file stays as it was, also with --force.
    std::fs::write(&out, b"mine").unwrap();
    let failed = get(&home, "cert.pem", &out, &["--force"]);
    assert_eq!(failed.status.code(), Some(1));
    assert_eq!(std::fs::read(&out).unwrap(), b"mine");
    assert_eq!(files(&home), ["cert.pem"]);
}

#[test]
fn wrong_metadata_and_an_ambiguous_name_fetch_nothing() {
    let (origin, seen) = stub(Server::Attachments);
    let home = standalone_home("att-bad", &origin);
    let out = home.join("x");
    // Sealed for another item: it has no name, and by id it does not open.
    let failed = get(&home, "other.txt", &out, &[]);
    assert_eq!(failed.status.code(), Some(5), "{}", text(&failed.stderr));
    let failed = get(&home, WRONG_META_ID, &out, &[]);
    assert_eq!(failed.status.code(), Some(1), "{}", text(&failed.stderr));
    assert!(text(&failed.stderr).contains("cannot be opened"));
    let failed = get(&home, "dup.txt", &out, &[]);
    assert_eq!(failed.status.code(), Some(5));
    let message = text(&failed.stderr);
    assert!(message.starts_with("ambiguous: 2 attachments named \"dup.txt\""));
    assert!(message.contains(DUP_IDS[0]) && message.contains(DUP_IDS[1]));
    // The id tells them apart.
    let done = get(&home, DUP_IDS[1], &out, &[]);
    assert_eq!(done.status.code(), Some(0), "{}", text(&done.stderr));
    assert_eq!(std::fs::read(&out).unwrap(), b"small");
    // Only the last one downloaded anything.
    let downloads: Vec<_> = seen
        .try_iter()
        .filter(|r| r.contains("/attachments/"))
        .collect();
    assert_eq!(downloads.len(), 1, "{downloads:?}");
    assert_eq!(files(&home), ["x"]);
}

#[test]
fn item_get_lists_attachments_without_their_content() {
    let (origin, _seen) = stub(Server::Attachments);
    let home = standalone_home("att-list", &origin);
    let out = wirevault(&home, &["item", "get", "wv://Keys/Deploy"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    let shown = text(&out.stdout);
    assert!(
        shown.contains(&format!(
            "attachments:\n  cert.pem ({} bytes, {ATTACHMENT_ID})\n",
            attachment_bytes().len()
        )),
        "{shown}"
    );
    assert!(shown.contains(&format!("  (cannot be opened, {WRONG_META_ID})")));
    let out = wirevault(&home, &["item", "get", "wv://Keys/Deploy", "--json"])
        .output()
        .unwrap();
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(json["attachments"][0]["name"], "cert.pem");
    assert_eq!(json["attachments"][1]["name"], serde_json::Value::Null);
    // Name, size, type and id only: never the file key.
    let fields: Vec<_> = json["attachments"][0]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    assert_eq!(fields, ["id", "mime", "name", "size"]);
}

#[test]
fn the_token_mode_downloads_too() {
    let (origin, _seen) = stub(Server::Attachments);
    let home = home("att-token");
    let out = home.join("cert.pem");
    let done = Command::new(env!("CARGO_BIN_EXE_wirevault"))
        .args([
            "item",
            "attachment",
            "get",
            "wv://CI/Prod DB",
            "cert.pem",
            "-o",
        ])
        .arg(&out)
        .env("XDG_CONFIG_HOME", &home)
        .env("XDG_RUNTIME_DIR", &home)
        .env("WIREVAULT_SERVER", &origin)
        .env("WIREVAULT_TOKEN", vector()["token"].as_str().unwrap())
        .env_remove("WIREVAULT_SESSION")
        .env_remove("WIREVAULT_INSECURE_HTTP")
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_eq!(done.status.code(), Some(0), "{}", text(&done.stderr));
    assert_eq!(std::fs::read(&out).unwrap(), attachment_bytes());
}
