//! The mode choice and `status` of the `wirevault` binary: a fake desktop
//! app on the socket where the real one listens (`XDG_RUNTIME_DIR`), and
//! the token mode without a request; `wirevault mcp` in the desktop mode
//! (its `read`s name `purpose: "mcp"`, `reveal_secret` with the switch).
//! Linux only (`XDG_CONFIG_HOME`).
#![cfg(target_os = "linux")]

use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::mpsc;

use desktop_ipc::{ErrorCode, Op, Reply, Request, Response};

fn home(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "wirevault-cli-desktop-{}-{name}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("wirevault")).unwrap();
    dir
}

/// A desktop app at `home`'s runtime folder: `unlocked` or locked, with
/// one item `Private/Mail` whose `password` is `hunter2`. The receiver gets
/// the `purpose` of each `read`.
fn app(home: &Path, unlocked: bool) -> mpsc::Receiver<Option<String>> {
    let listener = UnixListener::bind(home.join("wirevault/desktop.sock")).unwrap();
    let (seen, reads) = mpsc::channel();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut out = stream;
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                let request = Request::decode(line.trim_end().as_bytes()).unwrap();
                line.clear();
                let result = match request.op {
                    Op::Hello { .. } => Ok(Reply::Hello {
                        server: Some("https://vault.example".into()),
                        user_id: Some("u1".into()),
                        unlocked,
                        integration: true,
                    }),
                    _ if !unlocked => Err(ErrorCode::Locked),
                    Op::List => Ok(Reply::List {
                        items: vec![
                            serde_json::from_value(serde_json::json!({
                                "vaultId": "v1", "vaultName": "Private", "orgName": null, "orgId": null,
                                "itemId": "i1", "title": "Mail",
                                "fields": [{ "id": "password", "label": null, "type": "concealed" }],
                            }))
                            .unwrap(),
                        ],
                    }),
                    Op::Read { purpose, .. } => {
                        let _ = seen.send(purpose);
                        Ok(Reply::Read {
                            value: String::from("hunter2").into(),
                        })
                    }
                    _ => Err(ErrorCode::Unsupported),
                };
                let response = Response {
                    id: Some(request.id),
                    result,
                };
                if out.write_all(&response.encode()).is_err() {
                    break;
                }
            }
        }
    });
    reads
}

fn wirevault(home: &Path, args: &[&str], env: &[(&str, &OsStr)]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_wirevault"));
    command
        .args(args)
        .env("XDG_CONFIG_HOME", home)
        .env("XDG_RUNTIME_DIR", home)
        .env_remove("WIREVAULT_TOKEN")
        .env_remove("WIREVAULT_SERVER")
        .env_remove("WIREVAULT_SESSION")
        .env_remove("WIREVAULT_INSECURE_HTTP")
        .env_remove("DBUS_SESSION_BUS_ADDRESS");
    for (key, value) in env {
        command.env(key, value);
    }
    command.output().unwrap()
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

#[test]
fn an_unlocked_app_is_chosen_and_read_from() {
    let home = home("unlocked");
    app(&home, true);
    let out = wirevault(&home, &["status"], &[]);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert_eq!(
        text(&out.stdout),
        "mode: desktop\ndesktop app: unlocked, user u1 at https://vault.example\n"
    );
    let out = wirevault(&home, &["read", "wv://Private/Mail/password"], &[]);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert_eq!(out.stdout, b"hunter2");
    // Forced standalone: the app is left alone.
    let out = wirevault(&home, &["--mode", "standalone", "status"], &[]);
    assert_eq!(out.status.code(), Some(3));
    assert!(text(&out.stdout).starts_with("mode: standalone\n"));
}

#[test]
fn the_desktop_mode_cannot_download_an_attachment_exit_6_and_no_file() {
    let home = home("attachment");
    let reads = app(&home, true);
    let out = home.join("cert.pem");
    let refused = wirevault(
        &home,
        &[
            "item",
            "attachment",
            "get",
            "wv://Private/Mail",
            "cert.pem",
            "-o",
            out.to_str().unwrap(),
        ],
        &[],
    );
    assert_eq!(refused.status.code(), Some(6), "{}", text(&refused.stderr));
    assert!(text(&refused.stderr).contains("--mode standalone"));
    assert!(!out.exists());
    assert!(reads.try_recv().is_err());
}

#[test]
fn a_locked_app_is_passed_over_unless_forced_then_exit_4_with_the_hint() {
    let home = home("locked");
    app(&home, false);
    let out = wirevault(&home, &["status"], &[]);
    assert!(text(&out.stdout).starts_with("mode: standalone\n"));
    assert_eq!(out.status.code(), Some(3), "not signed in");

    for args in [
        &["--mode", "desktop", "status"][..],
        &["--mode", "desktop", "read", "wv://Private/Mail/password"],
        &["read", "--mode", "desktop", "wv://Private/Mail/password"],
    ] {
        let out = wirevault(&home, args, &[]);
        assert_eq!(out.status.code(), Some(4), "{args:?}");
        let stderr = text(&out.stderr);
        assert_eq!(stderr.lines().count(), 1, "{stderr}");
        assert!(
            stderr.contains("unlock the WireVault desktop app"),
            "{stderr}"
        );
        assert!(!text(&out.stdout).contains("hunter2"));
    }
}

#[test]
fn no_app_forced_is_exit_3_with_the_hint() {
    let home = home("none");
    let out = wirevault(&home, &["--mode", "desktop", "status"], &[]);
    assert_eq!(out.status.code(), Some(3));
    assert_eq!(text(&out.stdout), "mode: desktop\n");
    assert!(
        text(&out.stderr)
            .contains("start the desktop app and turn on its desktop integration (Settings)")
    );
    // Unforced: standalone.
    let out = wirevault(&home, &["status"], &[]);
    assert!(text(&out.stdout).starts_with("mode: standalone\n"));
}

#[test]
fn status_in_the_token_mode_names_its_server_never_the_login_s() {
    let home = home("token");
    // Even beside an unlocked app: the token comes first.
    app(&home, true);
    // The login's server is never the token mode's.
    std::fs::write(
        home.join("wirevault/config.json"),
        r#"{"server":"https://login.example"}"#,
    )
    .unwrap();
    let token = OsStr::new("wvs_x_y");
    let out = wirevault(
        &home,
        &["status"],
        &[
            ("WIREVAULT_TOKEN", token),
            ("WIREVAULT_SERVER", OsStr::new("https://vault.example/")),
        ],
    );
    // Not a service token: refused before the sign-in that checks it
    // (`tests/token.rs`).
    assert_eq!(out.status.code(), Some(2), "{}", text(&out.stderr));
    assert_eq!(
        text(&out.stdout),
        "mode: token\nserver: https://vault.example\ntoken: not accepted\n"
    );
    let out = wirevault(&home, &["status"], &[("WIREVAULT_TOKEN", token)]);
    assert_eq!(out.status.code(), Some(2));
    assert!(text(&out.stderr).contains("needs WIREVAULT_SERVER"));
    assert!(!text(&out.stdout).contains("login.example"));
    // Forced without a token: a usage error.
    let out = wirevault(&home, &["--mode", "token", "status"], &[]);
    assert_eq!(out.status.code(), Some(2));
}

#[test]
fn status_with_a_token_that_is_not_utf8_is_2() {
    use std::os::unix::ffi::OsStrExt;
    let home = home("not-utf8");
    let out = wirevault(
        &home,
        &["status"],
        &[("WIREVAULT_TOKEN", OsStr::from_bytes(b"wvs_\xff\xfe"))],
    );
    assert_eq!(out.status.code(), Some(2));
    assert!(text(&out.stderr).contains("WIREVAULT_TOKEN is not valid UTF-8"));
}

#[test]
fn a_forced_standalone_or_desktop_mode_ignores_a_token_that_is_not_utf8() {
    use std::os::unix::ffi::OsStrExt;
    let home = home("forced-not-utf8");
    app(&home, true);
    let token = OsStr::from_bytes(b"wvs_\xff\xfe");
    let out = wirevault(
        &home,
        &["--mode", "standalone", "status"],
        &[("WIREVAULT_TOKEN", token)],
    );
    assert_eq!(
        out.status.code(),
        Some(3),
        "not signed in, not a usage error"
    );
    assert!(text(&out.stdout).starts_with("mode: standalone\n"));
    let out = wirevault(
        &home,
        &["--mode", "desktop", "read", "wv://Private/Mail/password"],
        &[("WIREVAULT_TOKEN", token)],
    );
    assert_eq!(out.status.code(), Some(0), "{}", text(&out.stderr));
    assert_eq!(out.stdout, b"hunter2");
    // Forced to the token mode, it still counts.
    let out = wirevault(
        &home,
        &["--mode", "token", "status"],
        &[("WIREVAULT_TOKEN", token)],
    );
    assert_eq!(out.status.code(), Some(2));
}

#[test]
fn the_mcp_server_marks_its_reads_and_reveals_only_with_the_switch() {
    let home = home("mcp");
    let reads = app(&home, true);
    // A plain `read` names no purpose.
    let out = wirevault(&home, &["read", "wv://Private/Mail/password"], &[]);
    assert_eq!(out.stdout, b"hunter2");
    assert_eq!(reads.try_iter().collect::<Vec<_>>(), [None]);

    let session = |home: &Path| {
        let call = |id: u64, tool: &str, arguments: serde_json::Value| {
            serde_json::json!({ "jsonrpc": "2.0", "id": id, "method": "tools/call",
                                "params": { "name": tool, "arguments": arguments } })
            .to_string()
        };
        let reference = serde_json::json!({ "reference": "wv://Private/Mail/password" });
        let lines = [
            call(1, "reveal_secret", reference.clone()),
            call(
                2,
                "run_with_secrets",
                serde_json::json!({ "command": ["sh", "-c", r#"printf '%s' "$P""#],
                                    "env": { "P": "wv://Private/Mail/password" } }),
            ),
            call(
                3,
                "get_item_metadata",
                serde_json::json!({ "reference": "wv://Private/Mail" }),
            ),
        ];
        let mut child = Command::new(env!("CARGO_BIN_EXE_wirevault"))
            .arg("mcp")
            .env("XDG_CONFIG_HOME", home)
            .env("XDG_RUNTIME_DIR", home)
            .env_remove("WIREVAULT_TOKEN")
            .env_remove("WIREVAULT_SESSION")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        for line in lines {
            writeln!(stdin, "{line}").unwrap();
        }
        drop(stdin);
        let out = child.wait_with_output().unwrap();
        text(&out.stdout)
            .lines()
            .map(|l| serde_json::from_str::<serde_json::Value>(l).unwrap()["result"].clone())
            .collect::<Vec<_>>()
    };

    // Switched off: refused before the app is asked.
    let results = session(&home);
    assert_eq!(results[0]["isError"], true);
    assert_eq!(results[0]["structuredContent"]["error"]["code"], "denied");
    assert_eq!(
        results[1]["structuredContent"]["stdout"],
        "<concealed by WireVault>"
    );
    assert_eq!(
        results[2]["structuredContent"]["fields"][0]["reference"],
        "wv://v1/i1/password"
    );
    assert_eq!(
        reads.try_iter().collect::<Vec<_>>(),
        [Some("mcp".to_owned())]
    );

    // Switched on: the value, after the app's dialog for this one read.
    std::fs::write(
        home.join("wirevault/config.json"),
        r#"{"mcp":{"revealSecret":true}}"#,
    )
    .unwrap();
    let results = session(&home);
    assert_eq!(results[0]["isError"], false);
    assert_eq!(results[0]["structuredContent"]["value"], "hunter2");
    assert_eq!(
        reads.try_iter().collect::<Vec<_>>(),
        [Some("mcp".to_owned()), Some("mcp".to_owned())]
    );
}
