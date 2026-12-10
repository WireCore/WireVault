//! The `wirevault` binary: configuration errors end it with exit code 2
//! before any request; a stop ends it with 0 even while the server hangs.

use std::path::PathBuf;
use std::process::{Command, Output, Stdio};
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
    std::thread::spawn(move || {
        let held: Vec<_> = listener.incoming().collect();
        drop(held);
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
    std::thread::sleep(Duration::from_secs(1));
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
