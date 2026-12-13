//! The app binary in host mode, as a browser starts it: native messaging
//! frames on stdin (a 4-byte length in native byte order, then JSON) reach
//! the app's socket as lines, the answers come back as frames, and no window
//! or Tauri runtime starts. The socket here is the test's own listener at the
//! app's address (`$XDG_RUNTIME_DIR/wirevault/desktop.sock`).
#![cfg(target_os = "linux")]

use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixListener;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

use serde_json::{Value, json};

const BIN: &str = env!("CARGO_BIN_EXE_wirevault-desktop");

fn runtime(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("wv-host-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("wirevault")).unwrap();
    dir
}

fn frame(value: &Value) -> Vec<u8> {
    let body = value.to_string().into_bytes();
    let mut out = (body.len() as u32).to_ne_bytes().to_vec();
    out.extend(body);
    out
}

fn read_frame(input: &mut impl Read) -> Value {
    let mut length = [0u8; 4];
    input.read_exact(&mut length).unwrap();
    let mut body = vec![0; u32::from_ne_bytes(length) as usize];
    input.read_exact(&mut body).unwrap();
    serde_json::from_slice(&body).unwrap()
}

fn host(runtime: &PathBuf, args: &[&str]) -> std::process::Child {
    Command::new(BIN)
        .args(args)
        .env("XDG_RUNTIME_DIR", runtime)
        // No display: a window or GTK start would fail loudly.
        .env_remove("DISPLAY")
        .env_remove("WAYLAND_DISPLAY")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap()
}

#[test]
fn the_host_relays_frames_to_the_socket_and_back() {
    let dir = runtime("relay");
    let listener = UnixListener::bind(dir.join("wirevault/desktop.sock")).unwrap();
    let app = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut lines = BufReader::new(stream.try_clone().unwrap());
        let mut writer = stream;
        let mut seen = Vec::new();
        for _ in 0..2 {
            let mut line = String::new();
            lines.read_line(&mut line).unwrap();
            let request: Value = serde_json::from_str(&line).unwrap();
            let answer = json!({ "v": 1, "id": request["id"], "ok": true, "locked": true });
            writer.write_all(format!("{answer}\n").as_bytes()).unwrap();
            seen.push(request);
        }
        seen
    });

    let mut child = host(
        &dir,
        &["chrome-extension://ajipnaobnafjlgdloanihggglndkaled/"],
    );
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let lock = json!({ "v": 1, "id": 7, "op": "extension.lock", "server": "https://vault.example", "userId": "u1" });
    stdin.write_all(&frame(&lock)).unwrap();
    assert_eq!(
        read_frame(&mut stdout),
        json!({ "v": 1, "id": 7, "ok": true, "locked": true })
    );
    // Refused by the host itself: never reaches the app.
    stdin
        .write_all(&frame(&json!({ "v": 1, "id": 8, "op": "list" })))
        .unwrap();
    assert_eq!(
        read_frame(&mut stdout),
        json!({ "v": 1, "id": 8, "ok": false, "error": "unsupported" })
    );
    let hello = json!({ "v": 1, "id": 9, "op": "hello", "client": "extension" });
    stdin.write_all(&frame(&hello)).unwrap();
    assert_eq!(read_frame(&mut stdout)["id"], 9);
    // The browser closes the port: the host ends.
    drop(stdin);
    assert!(child.wait().unwrap().success());
    assert_eq!(app.join().unwrap(), [lock, hello]);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn without_the_app_the_host_ends_at_once() {
    let dir = runtime("absent");
    let mut child = host(
        &dir,
        &[
            "/home/ann/.mozilla/native-messaging-hosts/com.wirecore.wirevault.json",
            "wirevault@wirecore.net",
        ],
    );
    let started = std::time::Instant::now();
    let status = child.wait().unwrap();
    assert_eq!(status.code(), Some(1));
    assert!(started.elapsed() < Duration::from_secs(10));
    let mut out = Vec::new();
    child.stdout.take().unwrap().read_to_end(&mut out).unwrap();
    assert!(out.is_empty(), "nothing for the browser");
    std::fs::remove_dir_all(dir).unwrap();
}
