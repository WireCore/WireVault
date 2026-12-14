//! The `wirevault` binary: configuration errors end it with exit code 2
//! before any request; a stop ends it with 0 even while the server hangs.

#[cfg(unix)]
use std::io::BufRead;
use std::path::PathBuf;
#[cfg(unix)]
use std::process::Stdio;
use std::process::{Command, Output};
#[cfg(unix)]
use std::time::{Duration, Instant};

fn wirevault(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_wirevault"))
        .args(args)
        .env_remove("WIREVAULT_KEY_FILE")
        .env_remove("WIREVAULT_INTERVAL")
        .output()
        .unwrap()
}

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("wirevault-cli-it-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir.join(name)
}

#[test]
fn provision_without_a_key_file_ends_with_2() {
    let path = temp("missing.json");
    let out = wirevault(&["provision", "--key-file", path.to_str().unwrap()]);
    assert_eq!(out.status.code(), Some(2));
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(stderr.contains("key file"), "{stderr}");
    assert!(out.stdout.is_empty());
}

#[test]
fn an_interval_below_2_is_refused_with_2() {
    let path = temp("interval.json");
    let out = wirevault(&[
        "provision",
        "--key-file",
        path.to_str().unwrap(),
        "--interval",
        "1",
    ]);
    assert_eq!(out.status.code(), Some(2));
    assert!(String::from_utf8_lossy(&out.stderr).contains("interval"));
}

#[test]
fn init_refuses_an_existing_key_file_before_using_the_token() {
    let path = temp("existing.json");
    std::fs::write(&path, "keep").unwrap();
    // Port 9 (discard): a request would fail with another code.
    let out = wirevault(&[
        "provision",
        "init",
        "--server",
        "http://127.0.0.1:9",
        "--token",
        "wvsetup_secret",
        "--key-file",
        path.to_str().unwrap(),
    ]);
    assert_eq!(out.status.code(), Some(2));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "keep");
    assert!(String::from_utf8_lossy(&out.stderr).contains("already exists"));
    let all = [out.stdout, out.stderr].concat();
    assert!(!String::from_utf8_lossy(&all).contains("wvsetup_secret"));
}

#[test]
fn a_failed_setup_leaves_no_key_file() {
    let path = temp("failed-setup.json");
    let _ = std::fs::remove_file(&path);
    // Port 9 (discard): nothing listens, the setup fails.
    let out = wirevault(&[
        "provision",
        "init",
        "--server",
        "http://127.0.0.1:9",
        "--token",
        "wvsetup_secret",
        "--key-file",
        path.to_str().unwrap(),
    ]);
    assert_eq!(out.status.code(), Some(1));
    assert!(!path.exists());
}

#[cfg(unix)]
#[test]
fn sigterm_ends_with_0_within_the_docker_grace_while_the_server_hangs() {
    use std::os::unix::fs::PermissionsExt;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    // Accepts every connection and never answers.
    let (accepted, connected) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut held = Vec::new();
        for stream in listener.incoming() {
            held.push(stream);
            let _ = accepted.send(());
        }
    });
    let path = temp("hanging.json");
    std::fs::write(
        &path,
        format!(
            r#"{{"version":1,"server":"http://127.0.0.1:{port}","userId":"u","orgId":"o","memberId":"m","apiToken":"wvapi_x","privateKey":"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc="}}"#
        ),
    )
    .unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    let child = Command::new(env!("CARGO_BIN_EXE_wirevault"))
        .args(["provision", "--key-file", path.to_str().unwrap()])
        .env_remove("WIREVAULT_KEY_FILE")
        .env_remove("WIREVAULT_INTERVAL")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // The first request is in flight (the hanging server prints nothing).
    connected.recv_timeout(Duration::from_secs(20)).unwrap();
    let start = Instant::now();
    let kill = Command::new("sh")
        .args(["-c", &format!("kill -TERM {}", child.id())])
        .status()
        .unwrap();
    assert!(kill.success());
    let out = child.wait_with_output().unwrap();
    assert!(start.elapsed() < Duration::from_secs(10));
    assert_eq!(out.status.code(), Some(0));
    assert!(String::from_utf8_lossy(&out.stdout).contains("stopped"));
}

/// Answers one request per connection: the provisioner's first round against
/// an org where it has no membership key yet. Sends the body of the
/// membership key upload to `put`.
#[cfg(unix)]
fn fake_server(listener: std::net::TcpListener, put: std::sync::mpsc::Sender<String>) {
    use std::io::{BufRead, BufReader, Read, Write};
    const KEY: &str = "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=";
    for stream in listener.incoming() {
        let mut stream = stream.unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let mut parts = line.split_whitespace();
        let route = (
            parts.next().unwrap_or("").to_owned(),
            parts.next().unwrap_or("").to_owned(),
        );
        let mut length = 0;
        loop {
            let mut header = String::new();
            reader.read_line(&mut header).unwrap();
            if header.trim().is_empty() {
                break;
            }
            if let Some(v) = header.to_ascii_lowercase().strip_prefix("content-length:") {
                length = v.trim().parse().unwrap();
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        let (status, answer) = match (route.0.as_str(), route.1.as_str()) {
            ("POST", "/api/v1/service/session") => {
                ("201 Created", r#"{"sessionToken":"s"}"#.into())
            }
            ("POST", "/api/v1/keys/me/proof/challenge") => (
                "201 Created",
                format!(r#"{{"id":"c","serverPublicKey":"{KEY}","nonce":"{KEY}"}}"#),
            ),
            ("POST", "/api/v1/keys/me/proof") => ("204 No Content", String::new()),
            ("GET", "/api/v1/key-requests") => ("200 OK", "[]".into()),
            ("GET", "/api/v1/sync") => (
                "200 OK",
                r#"{"orgs":[{"id":"o","membership":{"memberId":"m","key":null},"teams":[]}]}"#
                    .into(),
            ),
            ("PUT", "/api/v1/orgs/o/membership-key") => {
                let _ = put.send(String::from_utf8(body).unwrap());
                ("201 Created", "{}".into())
            }
            _ => ("404 Not Found", "{}".into()),
        };
        let _ = write!(
            stream,
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}",
            answer.len()
        );
    }
}

#[cfg(unix)]
#[test]
fn provision_prints_the_fingerprint_of_a_membership_key_it_creates() {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD as B64;
    use std::os::unix::fs::PermissionsExt;
    use wirevault_core::crypto::org::fingerprint;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (put, uploaded) = std::sync::mpsc::channel();
    std::thread::spawn(move || fake_server(listener, put));
    let path = temp("creates-membership-key.json");
    std::fs::write(
        &path,
        format!(
            r#"{{"version":1,"server":"http://127.0.0.1:{port}","userId":"u","orgId":"o","memberId":"m","apiToken":"wvapi_x","privateKey":"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc="}}"#
        ),
    )
    .unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_wirevault"))
        .args(["provision", "--key-file", path.to_str().unwrap()])
        .env_remove("WIREVAULT_KEY_FILE")
        .env_remove("WIREVAULT_INTERVAL")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let body: serde_json::Value =
        serde_json::from_str(&uploaded.recv_timeout(Duration::from_secs(20)).unwrap()).unwrap();
    let public: [u8; 32] = B64
        .decode(body["publicKey"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    // The line follows the answer to the upload: wait for it.
    let mut lines = std::io::BufReader::new(child.stdout.take().unwrap()).lines();
    let line = lines
        .find(|l| {
            l.as_ref()
                .is_ok_and(|l| l.starts_with("membership key fingerprint"))
        })
        .unwrap()
        .unwrap();
    Command::new("sh")
        .args(["-c", &format!("kill -TERM {}", child.id())])
        .status()
        .unwrap();
    child.wait().unwrap();
    assert_eq!(
        line,
        format!("membership key fingerprint {}", fingerprint(&public))
    );
}

/// A key file naming a server outside the address rule (here 127.0.0.2, as a
/// compose name like `http://wirevault:3000` would be): refused with 2, and
/// served with `WIREVAULT_INSECURE_HTTP=1`, with a warning.
#[cfg(target_os = "linux")]
#[test]
fn run_takes_http_to_any_host_only_with_the_opt_in() {
    use std::os::unix::fs::PermissionsExt;
    let listener = std::net::TcpListener::bind("127.0.0.2:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (put, uploaded) = std::sync::mpsc::channel();
    std::thread::spawn(move || fake_server(listener, put));
    let path = temp("insecure-http.json");
    std::fs::write(
        &path,
        format!(
            r#"{{"version":1,"server":"http://127.0.0.2:{port}","userId":"u","orgId":"o","memberId":"m","apiToken":"wvapi_x","privateKey":"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc="}}"#
        ),
    )
    .unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    let start = |opt_in: bool| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_wirevault"));
        command
            .args(["provision", "--key-file", path.to_str().unwrap()])
            .env_remove("WIREVAULT_KEY_FILE")
            .env_remove("WIREVAULT_INTERVAL")
            .env_remove("WIREVAULT_INSECURE_HTTP")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if opt_in {
            command.env("WIREVAULT_INSECURE_HTTP", "1");
        }
        command.spawn().unwrap()
    };

    let out = start(false).wait_with_output().unwrap();
    assert_eq!(out.status.code(), Some(2));
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(stderr.contains("--insecure-http"), "{stderr}");

    let mut child = start(true);
    // It reached the server: the membership key upload arrives.
    uploaded.recv_timeout(Duration::from_secs(20)).unwrap();
    Command::new("sh")
        .args(["-c", &format!("kill -TERM {}", child.id())])
        .status()
        .unwrap();
    child.wait().unwrap();
    let mut stderr = String::new();
    std::io::Read::read_to_string(&mut child.stderr.take().unwrap(), &mut stderr).unwrap();
    assert!(
        stderr.contains(&format!(
            "warning: http://127.0.0.2:{port} is not encrypted"
        )),
        "{stderr}"
    );
}
