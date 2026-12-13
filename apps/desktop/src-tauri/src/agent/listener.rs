//! Where the agent listens and how long: Linux
//! `$XDG_RUNTIME_DIR/wirevault/ssh-agent.sock` (else
//! `~/.wirevault/ssh-agent.sock`), macOS `~/.wirevault/ssh-agent.sock`,
//! Windows `\\.\pipe\wirevault-ssh-agent`; from `agent_enable(true)` until
//! `agent_enable(false)` or the app ends.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::{Agent, Frontend, serve};
use crate::listen::{self, Running, Status};

#[cfg(unix)]
fn address() -> Option<PathBuf> {
    listen::socket_path("ssh-agent.sock")
}

#[cfg(windows)]
fn address() -> Option<PathBuf> {
    Some(listen::pipe_name("ssh-agent").into())
}

pub fn enable(agent: &Arc<Agent>, frontend: Arc<dyn Frontend>, on: bool) -> Status {
    listen::enable(&agent.running, address(), on, |path| {
        start(agent.clone(), frontend, path)
    })
}

fn start(
    agent: Arc<Agent>,
    frontend: Arc<dyn Frontend>,
    path: &Path,
) -> Result<Running, &'static str> {
    listen::start(path, move |stream, process| {
        serve(stream, process, agent.clone(), frontend.clone())
    })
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

    #[tokio::test]
    async fn at_most_32_clients_at_once() {
        let dir = std::env::temp_dir().join(format!("wv-agent-bound-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let socket = dir.join("ssh-agent.sock");
        let agent = Arc::new(Agent::default());
        agent.offer(Some(vec![]));
        let fake = Arc::new(super::super::approvals::tests::Fake::default());
        let running = start(agent, fake, &socket).unwrap();
        // REQUEST_IDENTITIES: each of the 32 gets its answer.
        let clients = listen::fill(&socket, &[0, 0, 0, 1, 11]).await;
        assert_eq!(clients.len(), listen::MAX_CONNECTIONS);
        drop(running);
        fs::remove_dir_all(&dir).unwrap();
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
