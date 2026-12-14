//! Where the socket listens and how long: Linux
//! `$XDG_RUNTIME_DIR/wirevault/desktop.sock` (else `~/.wirevault/desktop.sock`),
//! macOS `~/.wirevault/desktop.sock`, Windows `\\.\pipe\wirevault-desktop`;
//! from `ipc_enable(true)` until `ipc_enable(false)` or the app ends. Rights,
//! leftover files and bounds as for the agent (`local-listen`).

use std::path::Path;
use std::sync::Arc;

/// Also where the native messaging host connects; the same as the clients'.
pub use desktop_ipc::client::address;

use super::{Frontend, Ipc, serve};
use crate::listen::{self, Running, Status};

pub fn enable(ipc: &Arc<Ipc>, frontend: Arc<dyn Frontend>, on: bool) -> Status {
    listen::enable(&ipc.running, address(), on, |path| {
        start(ipc.clone(), frontend, path)
    })
}

fn start(ipc: Arc<Ipc>, frontend: Arc<dyn Frontend>, path: &Path) -> Result<Running, &'static str> {
    listen::start(path, move |stream, process| {
        serve(stream, process, ipc.clone(), frontend.clone())
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::approvals::tests::{Fake, account};
    use super::super::{Answer, Request};
    use super::*;
    use desktop_ipc::client::{PIPE_NAME, SOCKET_FILE as FILE};
    use desktop_ipc::{ErrorCode, FieldRef, Ref};
    use serde_json::{Value, json};
    use std::fs;
    use std::os::unix::fs::MetadataExt;
    use std::path::PathBuf;
    use std::process::{Command, Output};
    use std::sync::Mutex;

    #[test]
    fn the_addresses() {
        if let Some(path) = address() {
            assert!(
                path.ends_with("wirevault/desktop.sock")
                    || path.ends_with(".wirevault/desktop.sock")
            );
        }
        assert_eq!(listen::pipe_name(PIPE_NAME), r"\\.\pipe\wirevault-desktop");
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wv-ipc-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn unlocked() -> Arc<Ipc> {
        let ipc = Arc::new(Ipc::serving());
        ipc.set_account(account("u1", true));
        ipc
    }

    #[tokio::test]
    async fn rights_and_leftover_files_as_for_the_agent() {
        let dir = temp("rights");
        let socket = dir.join("run").join(FILE);
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let running = start(ipc.clone(), fake.clone(), &socket).unwrap();
        let mode = |path: &Path| fs::symlink_metadata(path).unwrap().mode() & 0o777;
        assert_eq!(mode(&dir.join("run")), 0o700);
        assert_eq!(mode(&socket), 0o600);
        // A second start keeps its hands off.
        assert_eq!(
            start(ipc.clone(), fake.clone(), &socket).err(),
            Some("in_use")
        );
        drop(running);
        assert!(!socket.exists());

        // A crash left the socket behind: replaced.
        drop(std::os::unix::net::UnixListener::bind(&socket).unwrap());
        assert!(socket.exists());
        let running = start(ipc.clone(), fake.clone(), &socket).unwrap();
        drop(running);

        // A file that is not ours: reported and left alone.
        fs::write(&socket, "not a socket").unwrap();
        assert_eq!(start(ipc, fake, &socket).err(), Some("foreign"));
        assert_eq!(fs::read_to_string(&socket).unwrap(), "not a socket");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn at_most_32_clients_at_once() {
        let dir = temp("bound");
        let socket = dir.join(FILE);
        let running = start(unlocked(), Arc::new(Fake::default()), &socket).unwrap();
        let hello = b"{\"v\":1,\"id\":1,\"op\":\"hello\",\"client\":\"t\"}\n";
        let clients = listen::fill(&socket, hello).await;
        assert_eq!(clients.len(), listen::MAX_CONNECTIONS);
        drop(running);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// The test-only approval: answers every request at once, `list` with
    /// one ref, `read` of `i1/password` with its value, else `not_found`.
    struct AutoApprove {
        ipc: Arc<Ipc>,
        asked: Mutex<Vec<Request>>,
    }

    impl Frontend for AutoApprove {
        fn ask(&self, request: &Request) {
            self.asked.lock().unwrap().push(request.clone());
            let answer = match (request.item_id.as_deref(), request.field_id.as_deref()) {
                (None, _) => Answer {
                    items: Some(vec![Ref {
                        vault_id: "v1".into(),
                        vault_name: Some("Private".into()),
                        org_name: None,
                        item_id: "i1".into(),
                        title: "Mail".into(),
                        fields: vec![FieldRef {
                            id: "password".into(),
                            label: None,
                            kind: "concealed".into(),
                        }],
                    }]),
                    ..Answer::default()
                },
                (Some("i1"), Some("password")) => Answer {
                    value: Some(String::from("hunter2").into()),
                    kind: Some("concealed".into()),
                    ..Answer::default()
                },
                _ => Answer {
                    error: Some(ErrorCode::NotFound),
                    ..Answer::default()
                },
            };
            self.ipc.answer(request.request_id, answer);
        }

        fn pairing_key(
            &self,
            _server: &str,
            _user_id: &str,
        ) -> Option<wirevault_core::crypto::Secret32> {
            None
        }
    }

    /// `crates/desktop-ipc/examples/client`, built by
    /// `cargo test -p wirevault-desktop -p desktop-ipc`.
    fn example() -> Option<PathBuf> {
        // target/<profile>/deps/<this test> → target/<profile>/examples/client
        let exe = std::env::current_exe().ok()?;
        let path = exe.parent()?.parent()?.join("examples").join("client");
        path.exists().then_some(path)
    }

    async fn run(client: &Path, socket: &Path, args: &[&str]) -> (Output, Vec<Value>) {
        let mut command = Command::new(client);
        command.arg(socket).args(args);
        let output = tokio::task::spawn_blocking(move || command.output().unwrap())
            .await
            .unwrap();
        let lines = String::from_utf8(output.stdout.clone())
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        (output, lines)
    }

    #[tokio::test]
    async fn the_example_client_says_hello_lists_and_reads() {
        let Some(client) = example() else {
            assert!(std::env::var_os("CI").is_none(), "the example is not built");
            eprintln!("skipping: run with -p desktop-ipc so the example client is built");
            return;
        };
        let dir = temp("client");
        let socket = dir.join(FILE);
        let ipc = unlocked();
        let frontend = Arc::new(AutoApprove {
            ipc: ipc.clone(),
            asked: Mutex::default(),
        });
        let running = start(ipc.clone(), frontend.clone(), &socket).unwrap();

        let (output, lines) = run(&client, &socket, &["hello"]).await;
        assert!(output.status.success(), "{output:?}");
        assert_eq!(
            lines,
            [
                json!({ "v": 1, "id": 1, "ok": true, "server": "https://vault.example", "userId": "u1", "unlocked": true, "integration": true })
            ]
        );
        assert!(
            frontend.asked.lock().unwrap().is_empty(),
            "hello asks nothing"
        );

        let (output, lines) = run(&client, &socket, &["list"]).await;
        assert!(output.status.success(), "{output:?}");
        assert_eq!(
            lines[1],
            json!({ "v": 1, "id": 2, "ok": true, "items": [{
                "vaultId": "v1", "vaultName": "Private", "orgName": null, "itemId": "i1", "title": "Mail",
                "fields": [{ "id": "password", "label": null, "type": "concealed" }],
            }] })
        );

        let (output, lines) = run(&client, &socket, &["read", "i1", "password"]).await;
        assert!(output.status.success(), "{output:?}");
        assert_eq!(
            lines[1],
            json!({ "v": 1, "id": 2, "ok": true, "value": "hunter2" })
        );

        let (output, lines) = run(&client, &socket, &["read", "i1", "nope"]).await;
        assert_eq!(output.status.code(), Some(1));
        assert_eq!(lines[1]["error"], "not_found");

        // The dialog would have named the example's process.
        let asked = frontend.asked.lock().unwrap().clone();
        assert_eq!(asked.len(), 3);
        for request in &asked {
            assert_eq!(request.process.name.as_deref(), Some("client"));
            assert_eq!(request.process.path.as_deref(), client.to_str());
        }

        // Locked: `locked` at once, nothing asked.
        ipc.set_account(account("u1", false));
        let (output, lines) = run(&client, &socket, &["list"]).await;
        assert_eq!(output.status.code(), Some(1));
        assert_eq!(lines[0]["unlocked"], false);
        assert_eq!(lines[1]["error"], "locked");
        assert_eq!(frontend.asked.lock().unwrap().len(), 3);
        drop(running);
        assert!(!socket.exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
