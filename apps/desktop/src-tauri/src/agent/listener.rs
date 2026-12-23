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
    use super::super::approvals::tests::{certificate, fixture, offer};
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

    fn openssh() -> bool {
        let found = Command::new("ssh-add")
            .arg("-h")
            .stderr(Stdio::null())
            .status()
            .is_ok();
        if !found {
            assert!(std::env::var_os("CI").is_none(), "OpenSSH is not installed");
            eprintln!("skipping: OpenSSH is not installed");
        }
        found
    }

    #[tokio::test]
    async fn openssh_lists_only_offered_keys_and_signs_through_the_agent() {
        if !openssh() {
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

    #[tokio::test]
    async fn openssh_lists_a_valid_certificate_and_signs_with_it() {
        if !openssh() {
            return;
        }
        let dir: PathBuf =
            std::env::temp_dir().join(format!("wv-agent-cert-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let socket = dir.join("run").join("ssh-agent.sock");
        let agent = Arc::new(Agent::default());
        let with = |key: &str, cert: &str| crate::agent::Offer {
            certificate: Some(certificate(cert)),
            ..offer(key)
        };
        agent.offer(Some(vec![
            with("openssh_ed25519", "ed25519"),
            with("openssh_rsa3072", "rsa3072"),
            // The key once more, with an expired certificate.
            crate::agent::Offer {
                title: "Expired".into(),
                ..with("openssh_ed25519", "expired")
            },
        ]));
        let frontend = Arc::new(AutoApprove {
            agent: agent.clone(),
            asked: Mutex::default(),
        });
        let _running = start(agent.clone(), frontend.clone(), &socket).unwrap();

        let listed = run(&socket, &["ssh-add", "-L"], &dir).await;
        assert!(listed.status.success(), "{listed:?}");
        let listed = String::from_utf8(listed.stdout).unwrap();
        let cert_line = |name: &str| {
            let text = certificate(name);
            let mut parts = text.split_whitespace();
            format!("{} {}", parts.next().unwrap(), parts.next().unwrap())
        };
        assert_eq!(
            listed.lines().collect::<Vec<_>>(),
            [
                format!("{} Key openssh_ed25519", public("openssh_ed25519")),
                format!("{} Key openssh_ed25519", cert_line("ed25519")),
                format!("{} Key openssh_rsa3072", public("openssh_rsa3072")),
                format!("{} Key openssh_rsa3072", cert_line("rsa3072")),
                format!("{} Expired", public("openssh_ed25519")),
            ],
            "{listed}"
        );

        // Signed with the certificate: only the CA is trusted for `tester`.
        fs::write(
            dir.join("allowed"),
            format!("tester cert-authority {}", fixture("../ssh-cert/ca.pub")),
        )
        .unwrap();
        for name in ["ed25519", "rsa3072"] {
            fs::write(dir.join(format!("{name}-cert.pub")), certificate(name)).unwrap();
            fs::write(dir.join(format!("message-{name}")), "signed with a cert\n").unwrap();
            let script = format!(
                "ssh-keygen -Y sign -n file -f {name}-cert.pub message-{name} && \
                 ssh-keygen -Y verify -f allowed -I tester -n file -s message-{name}.sig < message-{name}"
            );
            let out = run(&socket, &["sh", "-c", &script], &dir).await;
            assert!(out.status.success(), "{name}: {out:?}");
        }
        // Each through the dialog, for the key's item and field.
        let asked: Vec<String> = frontend
            .asked
            .lock()
            .unwrap()
            .iter()
            .map(|r| format!("{}/{}", r.item_id, r.field_id))
            .collect();
        assert_eq!(
            asked,
            ["item-openssh_ed25519/ssh", "item-openssh_rsa3072/ssh"]
        );

        // The expired one is neither listed nor signs.
        fs::write(dir.join("expired-cert.pub"), certificate("expired")).unwrap();
        let refused = run(
            &socket,
            &[
                "ssh-keygen",
                "-Y",
                "sign",
                "-n",
                "file",
                "-f",
                "expired-cert.pub",
                "message-ed25519",
            ],
            &dir,
        )
        .await;
        assert!(!refused.status.success());
        assert_eq!(frontend.asked.lock().unwrap().len(), 2);
        drop(_running);
        fs::remove_dir_all(&dir).unwrap();
    }
}
