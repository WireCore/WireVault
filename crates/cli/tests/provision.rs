//! The `wirevault` binary: configuration errors end it with exit code 2
//! before any request.

use std::path::PathBuf;
use std::process::{Command, Output};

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
    assert!(String::from_utf8_lossy(&out.stderr).contains("exists already"));
    let all = [out.stdout, out.stderr].concat();
    assert!(!String::from_utf8_lossy(&all).contains("wvsetup_secret"));
}
