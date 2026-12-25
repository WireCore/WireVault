//! `wirevault ssh-agent` of the binary against the stub server of `common`:
//! it lists only the named keys and signs with them (raw messages, and real
//! OpenSSH: `ssh-add -L`, `ssh-keygen -Y sign` and `-Y verify`), with a
//! valid certificate too (never an expired one), refuses
//! adding and removing, ends with its socket on SIGTERM (0), after
//! `wirevault lock` (4), at the token session's expiry or a revoked token
//! (3), and never listens when a key does not resolve. Linux only
//! (`XDG_CONFIG_HOME`).
#![cfg(target_os = "linux")]

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use common::{
    ACCOUNT, PUBLIC_KEY, SESSION_TOKEN, Server, certificate_fixture, fixture, home, stub, vector,
};
use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use sha2::{Digest, Sha256};
use ssh_agent_proto::testing::{message, sign_request};
use wirevault_core::crypto::seal_cli_session;
use wirevault_core::ssh::{agent_public_blob, agent_verify};

const SESSION_KEY: [u8; 32] = [0x05; 32];

/// The agent's process; killed if a test fails before it ended.
struct Agent {
    child: Child,
    socket: PathBuf,
}

impl Drop for Agent {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Agent {
    /// Starts `command` and reads its export line.
    fn start(mut command: Command) -> Agent {
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let Some(socket) = line.trim_end().strip_prefix("export SSH_AUTH_SOCK=") else {
            let mut stderr = String::new();
            child
                .stderr
                .take()
                .unwrap()
                .read_to_string(&mut stderr)
                .unwrap();
            panic!("no export line: {line:?}, stderr: {stderr}");
        };
        let socket = PathBuf::from(socket);
        Agent { child, socket }
    }

    fn connect(&self) -> UnixStream {
        UnixStream::connect(&self.socket).unwrap()
    }

    /// Its exit code and stderr once it ended, within `limit`.
    fn ended(&mut self, limit: Duration) -> (Option<i32>, String) {
        let start = Instant::now();
        let status = loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                break status;
            }
            assert!(start.elapsed() < limit, "still running after {limit:?}");
            std::thread::sleep(Duration::from_millis(50));
        };
        let mut stderr = String::new();
        self.child
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut stderr)
            .unwrap();
        (status.code(), stderr)
    }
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
        .env_remove("WIREVAULT_SESSION")
        .env_remove("WIREVAULT_INSECURE_HTTP")
        .env_remove("DBUS_SESSION_BUS_ADDRESS");
    command
}

/// `wirevault ssh-agent --socket <home>/run/agent.sock <args>` in the
/// token mode against `origin`.
fn token_agent(home: &Path, origin: &str, args: &[&str]) -> Command {
    let socket = home.join("run/agent.sock");
    let mut command = wirevault(home, &["ssh-agent", "--socket", socket.to_str().unwrap()]);
    command
        .args(args)
        .env("WIREVAULT_SERVER", origin)
        .env("WIREVAULT_TOKEN", vector()["token"].as_str().unwrap());
    command
}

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

fn standalone(home: &Path, args: &[&str]) -> Command {
    let mut command = wirevault(home, args);
    command.env("WIREVAULT_SESSION", B64URL.encode(SESSION_KEY));
    command
}

fn roundtrip(stream: &mut UnixStream, message: &[u8]) -> Vec<u8> {
    stream.write_all(message).unwrap();
    let mut len = [0; 4];
    stream.read_exact(&mut len).unwrap();
    let mut body = vec![0; u32::from_be_bytes(len) as usize];
    stream.read_exact(&mut body).unwrap();
    body
}

fn requests(seen: &mpsc::Receiver<String>) -> Vec<String> {
    seen.try_iter()
        .map(|r| r.splitn(3, ' ').take(2).collect::<Vec<_>>().join(" "))
        .collect()
}

fn mode(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
}

#[test]
fn lists_only_the_named_key_signs_refuses_changes_and_ends_on_sigterm() {
    let (origin, seen) = stub(Server::Live);
    let home = home("agent-token");
    let mut agent = Agent::start(token_agent(
        &home,
        &origin,
        &["--key", "wv://CI/Deploy/key"],
    ));
    assert_eq!(agent.socket, home.join("run/agent.sock"));
    assert_eq!(mode(&agent.socket), 0o600);
    assert_eq!(mode(&home.join("run")), 0o700);
    let blob = agent_public_blob(PUBLIC_KEY).unwrap();
    let mut client = agent.connect();

    let listed = roundtrip(&mut client, &message(11, &[]));
    let want = ssh_agent_proto::identities([(blob.as_slice(), "Deploy")].into_iter());
    assert_eq!(listed, want[4..]);
    for request in [
        message(17, &[b"ssh-ed25519", b"key"]),
        message(18, &[&blob]),
        message(19, &[]),
        message(22, &[b"password"]),
    ] {
        assert_eq!(roundtrip(&mut client, &request), [5]);
    }
    assert_eq!(roundtrip(&mut client, &message(11, &[])), want[4..]);

    // The live token keeps signing: the check before each signature uses a
    // route of the automation session (the stub refuses `GET /sessions`).
    for data in [&b"signed through the CLI's agent"[..], b"and again"] {
        let answer = roundtrip(&mut client, &sign_request(&blob, data, 0));
        assert_eq!(answer[0], 14);
        assert!(agent_verify(&blob, data, &answer[5..]));
    }

    kill(Pid::from_raw(agent.child.id() as i32), Signal::SIGTERM).unwrap();
    let (code, stderr) = agent.ended(Duration::from_secs(10));
    assert_eq!(code, Some(0), "{stderr}");
    assert!(stderr.contains("signed with \"Deploy\""), "{stderr}");
    assert!(!stderr.contains("cannot check"), "{stderr}");
    assert!(!stderr.contains("warning"), "{stderr}");
    assert!(!agent.socket.exists());
    assert_eq!(
        requests(&seen),
        [
            "POST /api/v1/service/token-session",
            "GET /api/v1/sync",
            // Before each signature.
            "GET /api/v1/keys/me",
            "GET /api/v1/keys/me",
            "DELETE /api/v1/sessions/sess-1"
        ]
    );
}

fn openssh() -> bool {
    let found = Command::new("ssh-add")
        .arg("-h")
        .stderr(Stdio::null())
        .status()
        .is_ok();
    if !found {
        assert!(std::env::var_os("CI").is_none(), "OpenSSH is not installed");
        eprintln!("skipping the OpenSSH part: OpenSSH is not installed");
    }
    found
}

/// `<type> <base64>` of a fixture's public key.
fn public(key: &str) -> String {
    let text = fixture(&format!("{key}.pub"));
    let mut parts = text.split_whitespace();
    format!("{} {}", parts.next().unwrap(), parts.next().unwrap())
}

fn sh(socket: &Path, dir: &Path, script: &str) -> std::process::Output {
    Command::new("sh")
        .args(["-c", script])
        .current_dir(dir)
        .env("SSH_AUTH_SOCK", socket)
        .stdin(Stdio::null())
        .output()
        .unwrap()
}

#[test]
fn openssh_sees_only_the_named_keys_and_signs_and_lock_ends_the_agent() {
    let (origin, _seen) = stub(Server::Standalone);
    let home = standalone_home("agent-standalone", &origin);
    let socket = home.join("run/agent.sock");
    let command = standalone(
        &home,
        &[
            "ssh-agent",
            "--socket",
            socket.to_str().unwrap(),
            // The item form and the field form; `Other` is not named.
            "--key",
            "wv://Keys/Deploy",
            "--key",
            "wv://Keys/Backup/key",
        ],
    );
    let mut agent = Agent::start(command);

    let openssh_ran = openssh();
    if openssh_ran {
        let keys = [("openssh_ed25519", "Deploy"), ("openssh_rsa3072", "Backup")];
        let listed = sh(&socket, &home, "ssh-add -L");
        assert!(listed.status.success(), "{listed:?}");
        let listed = String::from_utf8(listed.stdout).unwrap();
        let want: Vec<String> = keys
            .iter()
            .map(|(key, title)| format!("{} {title}", public(key)))
            .collect();
        assert_eq!(listed.lines().collect::<Vec<_>>(), want, "{listed}");
        assert!(!listed.contains(&public("openssh_ecdsa256")));

        let mut allowed = String::new();
        for (key, _) in keys {
            std::fs::write(home.join(format!("{key}.pub")), public(key)).unwrap();
            allowed += &format!("tester {}\n", public(key));
        }
        std::fs::write(home.join("allowed"), allowed).unwrap();
        for (key, _) in keys {
            std::fs::write(home.join(format!("message-{key}")), "a commit\n").unwrap();
            let script = format!(
                "ssh-keygen -Y sign -n git -f {key}.pub message-{key} && \
                 ssh-keygen -Y verify -f allowed -I tester -n git -s message-{key}.sig < message-{key}"
            );
            let out = sh(&socket, &home, &script);
            assert!(out.status.success(), "{key}: {out:?}");
        }
        // A key that is not named does not sign.
        std::fs::write(home.join("other.pub"), public("openssh_ecdsa256")).unwrap();
        let refused = sh(
            &socket,
            &home,
            "ssh-keygen -Y sign -n git -f other.pub message-openssh_ed25519",
        );
        assert!(!refused.status.success());
    }

    // Connected before the lock; its signature right after the lock is
    // refused by the check before each signature (the 5 s check may also
    // have ended the agent: then the connection closes).
    let mut client = agent.connect();
    let locked = standalone(&home, &["lock"]).output().unwrap();
    assert!(locked.status.success(), "{locked:?}");
    let blob = agent_public_blob(&public("openssh_ed25519")).unwrap();
    client
        .write_all(&sign_request(&blob, b"after the lock", 0))
        .unwrap();
    let mut answer = [0; 5];
    match client.read_exact(&mut answer) {
        Ok(()) => assert_eq!(answer, [0, 0, 0, 1, 5]),
        Err(e) => assert_eq!(e.kind(), std::io::ErrorKind::UnexpectedEof),
    }
    let (code, stderr) = agent.ended(Duration::from_secs(10));
    assert_eq!(code, Some(4), "{stderr}");
    assert!(
        stderr.contains("the SSH agent ends: locked: no unlocked session"),
        "{stderr}"
    );
    let signed = if openssh_ran { 2 } else { 0 };
    assert_eq!(stderr.matches("signed with").count(), signed, "{stderr}");
    assert!(!socket.exists());
}

#[test]
fn a_valid_certificate_is_listed_and_signs_an_expired_one_gets_a_note() {
    let (origin, _seen) = stub(Server::Standalone);
    let home = standalone_home("agent-certificate", &origin);
    let socket = home.join("run/agent.sock");
    let mut agent = Agent::start(standalone(
        &home,
        &[
            "ssh-agent",
            "--socket",
            socket.to_str().unwrap(),
            "--key",
            "wv://Keys/Certified",
            "--key",
            "wv://Keys/Stale",
        ],
    ));
    let cert_blob = |name: &str| {
        let text = certificate_fixture(name);
        base64::engine::general_purpose::STANDARD
            .decode(text.split_whitespace().nth(1).unwrap())
            .unwrap()
    };
    let rsa = agent_public_blob(&public("openssh_rsa3072")).unwrap();
    let ed = agent_public_blob(&public("openssh_ed25519")).unwrap();
    let mut client = agent.connect();
    let listed = roundtrip(&mut client, &message(11, &[]));
    let certified = cert_blob("rsa3072");
    let want = ssh_agent_proto::identities(
        [
            (rsa.as_slice(), "Certified"),
            (certified.as_slice(), "Certified"),
            (ed.as_slice(), "Stale"),
        ]
        .into_iter(),
    );
    assert_eq!(listed, want[4..]);
    // The certificate signs with its key; the expired one does not sign.
    let answer = roundtrip(&mut client, &sign_request(&certified, b"data", 4));
    assert_eq!(answer[0], 14);
    assert!(agent_verify(&rsa, b"data", &answer[5..]));
    let expired = sign_request(&cert_blob("expired"), b"data", 0);
    assert_eq!(roundtrip(&mut client, &expired), [5]);

    let openssh_ran = openssh();
    if openssh_ran {
        let cert_line = |name: &str| {
            let text = certificate_fixture(name);
            let parts: Vec<&str> = text.split_whitespace().take(2).collect();
            parts.join(" ")
        };
        let listed = sh(&socket, &home, "ssh-add -L");
        assert!(listed.status.success(), "{listed:?}");
        let listed = String::from_utf8(listed.stdout).unwrap();
        assert_eq!(
            listed.lines().collect::<Vec<_>>(),
            [
                format!("{} Certified", public("openssh_rsa3072")),
                format!("{} Certified", cert_line("rsa3072")),
                format!("{} Stale", public("openssh_ed25519")),
            ],
            "{listed}"
        );
        // Only the CA is trusted for `tester`.
        std::fs::write(
            home.join("allowed"),
            format!(
                "tester cert-authority {}",
                fixture("../ssh-cert/ca.pub").trim_end()
            ),
        )
        .unwrap();
        std::fs::write(
            home.join("certified-cert.pub"),
            certificate_fixture("rsa3072"),
        )
        .unwrap();
        std::fs::write(
            home.join("expired-cert.pub"),
            certificate_fixture("expired"),
        )
        .unwrap();
        std::fs::write(home.join("message"), "a commit\n").unwrap();
        let out = sh(
            &socket,
            &home,
            "ssh-keygen -Y sign -n git -f certified-cert.pub message && \
             ssh-keygen -Y verify -f allowed -I tester -n git -s message.sig < message",
        );
        assert!(out.status.success(), "{out:?}");
        let refused = sh(
            &socket,
            &home,
            "ssh-keygen -Y sign -n git -f expired-cert.pub message",
        );
        assert!(!refused.status.success());
    }

    kill(Pid::from_raw(agent.child.id() as i32), Signal::SIGTERM).unwrap();
    let (code, stderr) = agent.ended(Duration::from_secs(10));
    assert_eq!(code, Some(0), "{stderr}");
    assert!(
        stderr.contains("note: the certificate of \"Stale\" is not offered: it has expired"),
        "{stderr}"
    );
    assert!(!stderr.contains("certificate of \"Certified\""), "{stderr}");
    let signed = if openssh_ran { 2 } else { 1 };
    assert_eq!(
        stderr.matches("signed with \"Certified\"").count(),
        signed,
        "{stderr}"
    );
}

#[test]
fn the_token_sessions_expiry_ends_the_agent() {
    let (origin, seen) = stub(Server::ExpiresSoon);
    let home = home("agent-expiry");
    // A relative --socket: the export line names it absolute.
    let mut command = wirevault(
        &home,
        &[
            "ssh-agent",
            "--socket",
            "run/rel.sock",
            "--key",
            "wv://CI/Deploy",
        ],
    );
    command
        .current_dir(&home)
        .env("WIREVAULT_SERVER", &origin)
        .env("WIREVAULT_TOKEN", vector()["token"].as_str().unwrap());
    let mut agent = Agent::start(command);
    assert_eq!(agent.socket, home.join("run/rel.sock"));
    let (code, stderr) = agent.ended(Duration::from_secs(15));
    assert_eq!(code, Some(3), "{stderr}");
    assert!(
        stderr.contains("the SSH agent ends: the token session has expired"),
        "{stderr}"
    );
    assert!(!agent.socket.exists());
    assert!(requests(&seen).contains(&"DELETE /api/v1/sessions/sess-1".to_owned()));
}

#[test]
fn a_revoked_token_refuses_the_next_signature_and_ends_the_agent() {
    let (origin, _seen) = stub(Server::RevokedLater);
    let home = home("agent-revoked");
    let mut agent = Agent::start(token_agent(
        &home,
        &origin,
        &["--key", "wv://Acme/CI/Deploy"],
    ));
    let blob = agent_public_blob(PUBLIC_KEY).unwrap();
    // FAILURE, or the connection closes as the agent ends: no signature.
    let mut client = agent.connect();
    client.write_all(&sign_request(&blob, b"data", 0)).unwrap();
    let mut answer = Vec::new();
    let _ = client.read_to_end(&mut answer);
    assert!(answer.is_empty() || answer == [0, 0, 0, 1, 5], "{answer:?}");
    let (code, stderr) = agent.ended(Duration::from_secs(10));
    assert_eq!(code, Some(3), "{stderr}");
    assert!(stderr.contains("has expired or was revoked"), "{stderr}");
    assert!(!stderr.contains("signed with"), "{stderr}");
    assert!(!agent.socket.exists());
}

#[test]
fn a_session_displaced_by_newer_sign_ins_is_renewed_once_with_the_token() {
    let (origin, seen) = stub(Server::Displaced);
    let home = home("agent-displaced");
    let mut agent = Agent::start(token_agent(&home, &origin, &["--key", "wv://CI/Deploy"]));
    let blob = agent_public_blob(PUBLIC_KEY).unwrap();
    let mut client = agent.connect();
    let answer = roundtrip(&mut client, &sign_request(&blob, b"data", 0));
    assert_eq!(answer[0], 14);
    assert!(agent_verify(&blob, b"data", &answer[5..]));

    kill(Pid::from_raw(agent.child.id() as i32), Signal::SIGTERM).unwrap();
    let (code, stderr) = agent.ended(Duration::from_secs(10));
    assert_eq!(code, Some(0), "{stderr}");
    assert_eq!(
        requests(&seen),
        [
            "POST /api/v1/service/token-session",
            "GET /api/v1/sync",
            // Displaced: one sign-in more, the new session checked, the
            // old one ended.
            "GET /api/v1/keys/me",
            "POST /api/v1/service/token-session",
            "GET /api/v1/keys/me",
            "DELETE /api/v1/sessions/sess-1",
            "DELETE /api/v1/sessions/sess-1"
        ]
    );
}

#[test]
fn a_key_that_does_not_resolve_ends_it_with_its_code_and_nothing_listens() {
    let (origin, _seen) = stub(Server::Live);
    let home = home("agent-refs");
    for (key, code) in [
        ("wv://CI/Nope/key", 5),
        ("wv://CI/Deploy/notes", 2),
        ("wv://CI/Prod DB/password", 2),
        ("wv://CI/Prod DB", 5),
        ("wv://CI", 2),
    ] {
        let out = token_agent(&home, &origin, &["--key", "wv://CI/Deploy", "--key", key])
            .stdin(Stdio::null())
            .output()
            .unwrap();
        assert_eq!(
            out.status.code(),
            Some(code),
            "{key}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(out.stdout.is_empty(), "{key}");
        assert!(!home.join("run/agent.sock").exists(), "{key}");
    }
    // Without --key: a usage error.
    let out = token_agent(&home, &origin, &[]).output().unwrap();
    assert_eq!(out.status.code(), Some(2));
    // --mode desktop: 6, without asking the app (none runs here, which
    // would be 3 if it were asked).
    let out = token_agent(
        &home,
        &origin,
        &["--mode", "desktop", "--key", "wv://CI/Deploy"],
    )
    .output()
    .unwrap();
    assert_eq!(out.status.code(), Some(6));
    assert!(String::from_utf8_lossy(&out.stderr).contains("its own SSH agent"));
}

#[test]
fn an_explicit_socket_folder_must_be_private_and_is_never_changed() {
    let (origin, seen) = stub(Server::Live);
    let home = home("agent-open-folder");
    let open = home.join("open");
    std::fs::create_dir(&open).unwrap();
    std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o755)).unwrap();
    let socket = open.join("agent.sock");
    let out = wirevault(
        &home,
        &[
            "ssh-agent",
            "--socket",
            socket.to_str().unwrap(),
            "--key",
            "wv://CI/Deploy",
        ],
    )
    .env("WIREVAULT_SERVER", &origin)
    .env("WIREVAULT_TOKEN", vector()["token"].as_str().unwrap())
    .output()
    .unwrap();
    assert_eq!(out.status.code(), Some(2));
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        stderr.contains("must be a private folder (0700)"),
        "{stderr}"
    );
    assert!(stderr.contains("is 0755"), "{stderr}");
    assert_eq!(mode(&open), 0o755);
    assert!(!socket.exists());
    // A usage error: before any request.
    assert!(requests(&seen).is_empty());
}

#[test]
fn a_token_session_without_an_expiry_is_refused() {
    let (origin, seen) = stub(Server::NoExpiry);
    let home = home("agent-no-expiry");
    let out = token_agent(&home, &origin, &["--key", "wv://CI/Deploy"])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert!(out.stdout.is_empty());
    assert!(String::from_utf8_lossy(&out.stderr).contains("no session expiry"));
    assert!(!home.join("run/agent.sock").exists());
    assert!(requests(&seen).contains(&"DELETE /api/v1/sessions/sess-1".to_owned()));
}
