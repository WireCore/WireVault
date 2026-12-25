//! `wirevault read` in the token mode against a stub server: the token of
//! the core's vectors signs in, the chain opens, exactly the value goes to
//! stdout and the session ends. An expired or revoked token is exit code 3
//! and prints nothing on stdout. Linux only (`XDG_CONFIG_HOME`).
#![cfg(target_os = "linux")]

mod common;

use std::ffi::OsStr;
use std::path::PathBuf;
use std::process::{Command, Output};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use common::{SECRET, Server, home, stub, vector};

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
fn status_asks_the_server_whether_the_token_holds() {
    for (server, code, line) in [
        (Server::Live, 0, "token: valid\n"),
        (Server::Expired, 3, "token: not accepted\n"),
        (Server::RevokedLater, 3, "token: not accepted\n"),
    ] {
        let (origin, seen) = stub(server);
        let home = home("status");
        let out = Command::new(env!("CARGO_BIN_EXE_wirevault"))
            .arg("status")
            .env("XDG_CONFIG_HOME", &home)
            .env("XDG_RUNTIME_DIR", &home)
            .env("WIREVAULT_TOKEN", token())
            .env("WIREVAULT_SERVER", &origin)
            .env_remove("WIREVAULT_SESSION")
            .env_remove("WIREVAULT_INSECURE_HTTP")
            .env_remove("DBUS_SESSION_BUS_ADDRESS")
            .output()
            .unwrap();
        let (stdout, stderr) = (
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr),
        );
        assert_eq!(out.status.code(), Some(code), "{server:?}: {stderr}");
        assert!(stdout.ends_with(line), "{server:?}: {stdout}");
        assert!(!stdout.contains(&token()) && !stderr.contains(&token()));
        let routes: Vec<_> = requests(&seen)
            .iter()
            .map(|r| r.splitn(3, ' ').take(2).collect::<Vec<_>>().join(" "))
            .collect();
        assert_eq!(
            routes[0], "POST /api/v1/service/token-session",
            "{server:?}"
        );
        if !matches!(server, Server::Expired) {
            assert_eq!(
                routes[1..],
                ["GET /api/v1/keys/me", "DELETE /api/v1/sessions/sess-1"]
            );
        }
    }
}

#[test]
fn a_rate_limited_sign_in_is_tried_once_more_after_retry_after() {
    let (origin, seen) = stub(Server::LimitedOnce);
    let home = home("limited-once");
    let start = Instant::now();
    let out = read(&home, Some(&origin), token(), "wv://CI/Prod DB/password");
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "{stderr}");
    assert_eq!(out.stdout, SECRET.as_bytes());
    // `Retry-After: 1`.
    assert!(start.elapsed() >= Duration::from_secs(1));
    let sign_ins = requests(&seen)
        .iter()
        .filter(|r| r.starts_with("POST /api/v1/service/token-session"))
        .count();
    assert_eq!(sign_ins, 2);
}

#[test]
fn a_sign_in_still_rate_limited_is_1_with_a_clear_message() {
    let (origin, seen) = stub(Server::Limited);
    let home = home("limited");
    let start = Instant::now();
    let out = read(&home, Some(&origin), token(), "wv://CI/Prod DB/password");
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(1), "{stderr}");
    assert!(out.stdout.is_empty());
    assert!(
        stderr.contains("too many sign-ins with service tokens"),
        "{stderr}"
    );
    // No `Retry-After`: 2 s, then exactly one more try.
    assert!(start.elapsed() >= Duration::from_secs(2));
    assert_eq!(requests(&seen).len(), 2);
}

#[test]
fn a_server_without_service_tokens_is_1_not_5() {
    let (origin, _seen) = stub(Server::Old);
    let home = home("old");
    let out = read(&home, Some(&origin), token(), "wv://CI/Prod DB/password");
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(1), "{stderr}");
    assert!(out.stdout.is_empty());
    assert!(
        stderr.contains("the server does not support service tokens (update the server)"),
        "{stderr}"
    );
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
