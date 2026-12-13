//! Where the agent listens and how long: Linux
//! `$XDG_RUNTIME_DIR/wirevault/ssh-agent.sock` (else
//! `~/.wirevault/ssh-agent.sock`), macOS `~/.wirevault/ssh-agent.sock`,
//! Windows `\\.\pipe\wirevault-ssh-agent`; from `agent_enable(true)` until
//! `agent_enable(false)` or the app ends.

use std::path::{Path, PathBuf};
use std::sync::{Arc, PoisonError};
use std::time::Duration;

use tokio::task::{JoinHandle, JoinSet};

use super::{Agent, Frontend, Status, serve};
use crate::listen;

/// The accept loop and the socket file; dropping it stops the loop and its
/// connections and removes the file.
pub struct Running {
    task: JoinHandle<()>,
    #[cfg(unix)]
    _file: listen::SocketFile,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[cfg(unix)]
fn address() -> Option<PathBuf> {
    listen::socket_path("ssh-agent.sock")
}

#[cfg(windows)]
fn address() -> Option<PathBuf> {
    Some(listen::pipe_name("ssh-agent").into())
}

pub fn enable(agent: &Arc<Agent>, frontend: Arc<dyn Frontend>, on: bool) -> Status {
    let mut running = agent.running.lock().unwrap_or_else(PoisonError::into_inner);
    let address = address();
    let shown = address.as_ref().map(|a| a.display().to_string());
    let mut error = None;
    if !on {
        *running = None;
    } else if running.is_none() {
        match address.as_ref().map(|a| start(agent.clone(), frontend, a)) {
            Some(Ok(started)) => *running = Some(started),
            Some(Err(e)) => error = Some(e),
            None => error = Some("failed"),
        }
        if let Some(error) = error {
            eprintln!("ssh agent: not started at {shown:?}: {error}");
        }
    }
    Status {
        running: running.is_some(),
        address: shown,
        error,
    }
}

#[cfg(unix)]
fn start(
    agent: Arc<Agent>,
    frontend: Arc<dyn Frontend>,
    path: &Path,
) -> Result<Running, &'static str> {
    let (listener, file) = listen::bind(path).map_err(|error| match error {
        listen::BindError::InUse => "in_use",
        listen::BindError::Foreign(path) => {
            eprintln!("ssh agent: {} is not ours, left alone", path.display());
            "foreign"
        }
        listen::BindError::Io(error) => {
            eprintln!("ssh agent: {error}");
            "failed"
        }
    })?;
    let task = tokio::spawn(async move {
        let mut connections = JoinSet::new();
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let process = listen::peer(&stream);
                    connections.spawn(serve(stream, process, agent.clone(), frontend.clone()));
                }
                // Out of file handles and the like: again a little later.
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
            while connections.try_join_next().is_some() {}
        }
    });
    Ok(Running { task, _file: file })
}

#[cfg(windows)]
fn start(
    agent: Arc<Agent>,
    frontend: Arc<dyn Frontend>,
    path: &Path,
) -> Result<Running, &'static str> {
    let name = path.to_string_lossy().into_owned();
    // The first instance fails if the pipe exists: another process has it.
    let mut server = listen::pipe(&name, true).map_err(|error| match error.kind() {
        std::io::ErrorKind::PermissionDenied => "in_use",
        _ => "failed",
    })?;
    let task = tokio::spawn(async move {
        let mut connections = JoinSet::new();
        loop {
            let connected = server.connect().await;
            // The next client's instance, before this one is handed on.
            let Ok(next) = listen::pipe(&name, false) else {
                eprintln!("ssh agent: no new pipe instance, stopped");
                return;
            };
            let client = std::mem::replace(&mut server, next);
            if connected.is_ok() {
                let process = listen::pipe_peer(&client);
                connections.spawn(serve(client, process, agent.clone(), frontend.clone()));
            } else {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            while connections.try_join_next().is_some() {}
        }
    });
    Ok(Running { task })
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::approvals::tests::{fixture, offer};
    use super::super::{Agent, Request};
    use super::*;
    use std::fs;
    use std::process::{Command, Output, Stdio};
    use std::sync::Mutex;
    use zeroize::Zeroizing;

    /// The test-only approval: answers every request at once with the
    /// fixture's private key.
    struct AutoApprove {
        agent: Arc<Agent>,
        asked: Mutex<Vec<Request>>,
    }

    impl Frontend for AutoApprove {
        fn show(&self) {}
        fn ask(&self, request: &Request) {
            self.asked.lock().unwrap().push(request.clone());
            let key = request.item_id.strip_prefix("item-").unwrap();
            self.agent
                .answer(request.request_id, Some(Zeroizing::new(fixture(key))));
        }
    }

    async fn run(socket: &Path, args: &[&str], dir: &Path) -> Output {
        let (socket, dir) = (socket.to_path_buf(), dir.to_path_buf());
        let mut args = args.iter().map(|a| a.to_string());
        let program = args.next().unwrap();
        let args: Vec<String> = args.collect();
        tokio::task::spawn_blocking(move || {
            Command::new(program)
                .args(args)
                .current_dir(dir)
                .env("SSH_AUTH_SOCK", socket)
                .stdin(Stdio::null())
                .output()
                .unwrap()
        })
        .await
        .unwrap()
    }

    fn public(key: &str) -> String {
        // "<type> <base64>", without the comment.
        let text = fixture(&format!("{key}.pub"));
        let mut parts = text.split_whitespace();
        format!("{} {}", parts.next().unwrap(), parts.next().unwrap())
    }

    #[tokio::test]
    async fn openssh_lists_only_offered_keys_and_signs_through_the_agent() {
        if Command::new("ssh-add")
            .arg("-h")
            .stderr(Stdio::null())
            .status()
            .is_err()
        {
            assert!(std::env::var_os("CI").is_none(), "OpenSSH is not installed");
            eprintln!("skipping: OpenSSH is not installed");
            return;
        }
        let dir: PathBuf =
            std::env::temp_dir().join(format!("wv-agent-openssh-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let socket = dir.join("run").join("ssh-agent.sock");
        let agent = Arc::new(Agent::default());
        let keys = ["openssh_ed25519", "openssh_rsa3072"];
        agent.offer(Some(keys.iter().map(|k| offer(k)).collect()));
        let frontend = Arc::new(AutoApprove {
            agent: agent.clone(),
            asked: Mutex::default(),
        });
        let _running = start(agent.clone(), frontend.clone(), &socket).unwrap();

        let listed = run(&socket, &["ssh-add", "-L"], &dir).await;
        assert!(listed.status.success(), "{listed:?}");
        let listed = String::from_utf8(listed.stdout).unwrap();
        let lines: Vec<&str> = listed.lines().collect();
        assert_eq!(lines.len(), 2, "{listed}");
        for (line, key) in lines.iter().zip(keys) {
            assert_eq!(*line, format!("{} Key {key}", public(key)));
        }
        assert!(!listed.contains(&public("openssh_ecdsa256")));

        fs::write(dir.join("message"), "signed through the agent\n").unwrap();
        let mut allowed = String::new();
        for key in keys {
            fs::write(dir.join(format!("{key}.pub")), public(key)).unwrap();
            allowed += &format!("tester {}\n", public(key));
        }
        fs::write(dir.join("allowed"), allowed).unwrap();
        for key in keys {
            let message = format!("message-{key}");
            fs::copy(dir.join("message"), dir.join(&message)).unwrap();
            let signed = run(
                &socket,
                &[
                    "ssh-keygen",
                    "-Y",
                    "sign",
                    "-n",
                    "file",
                    "-f",
                    &format!("{key}.pub"),
                    &message,
                ],
                &dir,
            )
            .await;
            assert!(signed.status.success(), "{key}: {signed:?}");
            let verify = format!(
                "ssh-keygen -Y verify -f allowed -I tester -n file -s {message}.sig < {message}"
            );
            let verified = run(&socket, &["sh", "-c", &verify], &dir).await;
            assert!(verified.status.success(), "{key}: {verified:?}");
        }
        let asked = frontend.asked.lock().unwrap().clone();
        assert_eq!(asked.len(), 2);
        assert!(
            asked
                .iter()
                .all(|r| r.process.name.as_deref() == Some("ssh-keygen"))
        );

        // A key that is not offered does not sign.
        fs::write(dir.join("ecdsa.pub"), public("openssh_ecdsa256")).unwrap();
        let refused = run(
            &socket,
            &[
                "ssh-keygen",
                "-Y",
                "sign",
                "-n",
                "file",
                "-f",
                "ecdsa.pub",
                "message",
            ],
            &dir,
        )
        .await;
        assert!(!refused.status.success());
        assert_eq!(frontend.asked.lock().unwrap().len(), 2);
        drop(_running);
        assert!(!socket.exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
