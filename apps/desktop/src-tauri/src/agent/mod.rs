//! The SSH agent: off until switched on in the settings, then it lists the
//! keys the user offers on this device and signs with them, each signature
//! after an answer from the app (`approvals.rs`).
//!
//! Rust holds only public keys (`agent_offer`: the frontend sends them on
//! unlock, sync and settings changes, `null` while locked). The private key
//! comes with the answer (`agent_answer`) for one signature and is zeroized
//! when it is done.
//!
//! - `agent://request { requestId, itemId, fieldId, process, host }`: a
//!   signature waits for an answer; `host` is the fingerprint of the host
//!   key from `session-bind@openssh.com`, only for a login to that host.
//! - `agent_answer(requestId, decision, privateKey?)`: `once`, `untilLock`,
//!   `always` sign with `privateKey`, `deny` (or anything else) refuses.
//! - `agent_enable(on) -> { running, address, error }`; `agent_show()`
//!   brings the window forward for a dialog.

mod approvals;
mod listener;
mod protocol;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::sync::{oneshot, watch};
use wirevault_core::ssh::{agent_public_blob, agent_verify, host_key_fingerprint};
use zeroize::Zeroizing;

pub use approvals::Frontend;
use protocol::Request as Message;

use crate::listen::{Peer, Queue};
use crate::tray::{self, Background};

pub const EVENT_REQUEST: &str = "agent://request";

/// A key the frontend offers: public data only.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    item_id: String,
    field_id: String,
    title: String,
    public_key: String,
}

#[derive(Clone)]
struct Key {
    item_id: String,
    field_id: String,
    title: String,
    blob: Vec<u8>,
}

/// `agent://request`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    request_id: u64,
    item_id: String,
    field_id: String,
    process: Peer,
    host: Option<String>,
}

type Answer = Option<Zeroizing<String>>;

#[derive(Default)]
pub struct Agent {
    /// `None` while locked.
    keys: watch::Sender<Option<Arc<[Key]>>>,
    queue: Queue,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Answer>>>,
    next: AtomicU64,
    running: Mutex<Option<listener::Running>>,
}

/// A registered request: its answer, and its entry goes when it is dropped.
struct Waiting<'a>(oneshot::Receiver<Answer>, &'a Agent, u64);

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.1.waiting().remove(&self.2);
    }
}

impl Agent {
    /// The keys to list and sign with; `None`: locked. Keys whose public
    /// key does not parse are left out. Locking refuses the open dialog.
    pub fn offer(&self, keys: Option<Vec<Offer>>) {
        let keys = keys.map(|keys| {
            keys.into_iter()
                .filter_map(|offer| {
                    Some(Key {
                        blob: agent_public_blob(&offer.public_key).ok()?,
                        item_id: offer.item_id,
                        field_id: offer.field_id,
                        title: offer.title,
                    })
                })
                .collect()
        });
        if keys.is_none() {
            self.waiting().clear();
        }
        self.keys.send_replace(keys);
    }

    /// Hands the answer to the request waiting for it; an answer nobody
    /// waits for any more (timed out, locked) is dropped and zeroized.
    pub fn answer(&self, request_id: u64, private_key: Answer) {
        if let Some(waiting) = self.waiting().remove(&request_id) {
            let _ = waiting.send(private_key);
        }
    }

    /// The offered key for `blob`, if unlocked and offered.
    fn offered(&self, blob: &[u8]) -> Option<Key> {
        let keys = self.keys.borrow();
        keys.as_ref()?.iter().find(|key| key.blob == blob).cloned()
    }

    fn register(&self) -> (u64, Waiting<'_>) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (send, receive) = oneshot::channel();
        self.waiting().insert(id, send);
        (id, Waiting(receive, self, id))
    }

    fn waiting(&self) -> MutexGuard<'_, HashMap<u64, oneshot::Sender<Answer>>> {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Answers one client until it hangs up. `bound`: the host key fingerprint
/// and session id of the connection's last valid `session-bind`.
async fn serve(
    mut stream: impl AsyncRead + AsyncWrite + Unpin,
    process: Peer,
    agent: Arc<Agent>,
    frontend: Arc<dyn Frontend>,
) {
    let mut bound: Option<(String, Vec<u8>)> = None;
    while let Ok(Some(body)) = protocol::read(&mut stream).await {
        let reply = match protocol::parse(&body) {
            Message::Identities => {
                let deadline = tokio::time::Instant::now() + approvals::WAIT;
                let keys = approvals::unlocked(&agent, &*frontend, deadline)
                    .await
                    .unwrap_or_default();
                protocol::identities(
                    keys.iter()
                        .map(|key| (key.blob.as_slice(), key.title.as_str())),
                )
            }
            Message::Sign { blob, data, flags } => {
                let host = bound
                    .as_ref()
                    .filter(|(_, session)| protocol::is_login_of(&data, session))
                    .map(|(host, _)| host.clone());
                approvals::sign(&agent, &*frontend, &process, host, &blob, &data, flags)
                    .await
                    .map_or_else(protocol::failure, |signature| {
                        protocol::signature(&signature)
                    })
            }
            Message::SessionBind {
                host_key,
                session_id,
                signature,
            } if agent_verify(&host_key, &session_id, &signature) => {
                bound = Some((host_key_fingerprint(&host_key), session_id));
                protocol::success()
            }
            _ => protocol::failure(),
        };
        if stream.write_all(&reply).await.is_err() {
            break;
        }
    }
}

impl Frontend for AppHandle {
    fn show(&self) {
        tray::show_main(self);
    }
    fn ask(&self, request: &Request) {
        let _ = self.emit(EVENT_REQUEST, request);
    }
}

#[tauri::command]
pub fn agent_offer(agent: State<'_, Arc<Agent>>, keys: Option<Vec<Offer>>) {
    agent.offer(keys);
}

#[tauri::command]
pub fn agent_answer(
    agent: State<'_, Arc<Agent>>,
    request_id: u64,
    decision: String,
    private_key: Option<Zeroizing<String>>,
) {
    agent.answer(request_id, private_key.filter(|_| approves(&decision)));
}

fn approves(decision: &str) -> bool {
    matches!(decision, "once" | "untilLock" | "always")
}

#[tauri::command]
pub fn agent_show(app: AppHandle) {
    tray::show_main(&app);
}

/// `agent_enable`'s answer. `error`: `in_use` (another process listens
/// there), `foreign` (a file that is not ours is in the way), `failed`.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Status {
    running: bool,
    address: Option<String>,
    error: Option<&'static str>,
}

/// Starts or stops the listener (async: binding needs the runtime). While
/// it runs, closing the window hides it into the tray.
#[tauri::command]
pub async fn agent_enable(app: AppHandle, on: bool) -> Status {
    let agent = app.state::<Arc<Agent>>().inner().clone();
    let frontend: Arc<dyn Frontend> = Arc::new(app.clone());
    let status = listener::enable(&agent, frontend, on);
    app.state::<Background>()
        .ssh_agent
        .store(status.running, Ordering::Relaxed);
    status
}

#[cfg(test)]
mod tests {
    use super::approvals::tests::{Fake, blob, fixture, offer};
    use super::protocol::tests::{message, session_bind, sign_request};
    use super::*;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, DuplexStream, duplex};
    use wirevault_core::ssh::agent_sign;

    const ED: &str = "openssh_ed25519";

    fn connect(agent: &Arc<Agent>, fake: &Arc<Fake>) -> DuplexStream {
        let (client, server) = duplex(1 << 20);
        tokio::spawn(serve(server, Peer::default(), agent.clone(), fake.clone()));
        client
    }

    async fn roundtrip(client: &mut DuplexStream, message: &[u8]) -> Vec<u8> {
        client.write_all(message).await.unwrap();
        protocol::read(client).await.unwrap().expect("an answer")
    }

    #[tokio::test(start_paused = true)]
    async fn only_offered_keys_are_listed_and_none_while_locked() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        let mut client = connect(&agent, &fake);
        // Locked: the window comes forward; nobody unlocks in 60 s.
        let started = tokio::time::Instant::now();
        assert_eq!(
            roundtrip(&mut client, &message(11, &[])).await,
            [12, 0, 0, 0, 0]
        );
        assert_eq!(started.elapsed().as_secs(), 60);
        assert_eq!(fake.shown.load(std::sync::atomic::Ordering::SeqCst), 1);

        // Unlocked within the 60 s: the offered keys.
        client.write_all(&message(11, &[])).await.unwrap();
        tokio::time::sleep(Duration::from_secs(20)).await;
        agent.offer(Some(vec![offer(ED), offer("openssh_rsa3072")]));
        let answer = protocol::read(&mut client).await.unwrap().unwrap();
        let mut want = vec![12, 0, 0, 0, 2];
        for key in [ED, "openssh_rsa3072"] {
            let (blob, title) = (blob(key), format!("Key {key}"));
            want.extend((blob.len() as u32).to_be_bytes());
            want.extend(blob);
            want.extend((title.len() as u32).to_be_bytes());
            want.extend(title.bytes());
        }
        assert_eq!(answer, want);
        assert_eq!(roundtrip(&mut client, &message(11, &[])).await, want);
        // Unlocked with nothing offered: an empty list at once.
        agent.offer(Some(vec![]));
        assert_eq!(
            roundtrip(&mut client, &message(11, &[])).await,
            [12, 0, 0, 0, 0]
        );
        assert_eq!(fake.shown.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn unknown_messages_get_failure_and_the_connection_goes_on() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        agent.offer(Some(vec![]));
        let mut client = connect(&agent, &fake);
        for request in [
            vec![0, 0, 0, 0],
            message(17, &[b"key"]),
            message(19, &[]),
            message(27, &[b"query"]),
            // A session-bind whose signature is not the host's.
            session_bind(&blob(ED), b"sid", b"forged"),
        ] {
            assert_eq!(roundtrip(&mut client, &request).await, [5]);
        }
        assert_eq!(
            roundtrip(&mut client, &message(11, &[])).await,
            [12, 0, 0, 0, 0]
        );
    }

    #[tokio::test]
    async fn a_message_over_256_kib_ends_the_connection() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        let mut client = connect(&agent, &fake);
        client
            .write_all(&((protocol::MAX_MESSAGE + 1) as u32).to_be_bytes())
            .await
            .unwrap();
        let mut rest = Vec::new();
        // Closed at once, not waiting for a body (a hang fails here).
        tokio::time::timeout(Duration::from_secs(5), client.read_to_end(&mut rest))
            .await
            .expect("connection closed")
            .unwrap();
        assert!(rest.is_empty());
    }

    #[tokio::test]
    async fn a_request_for_a_key_not_offered_fails() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        agent.offer(Some(vec![offer(ED)]));
        let mut client = connect(&agent, &fake);
        let request = sign_request(&blob("openssh_rsa3072"), b"data", 0);
        assert_eq!(roundtrip(&mut client, &request).await, [5]);
        assert!(fake.asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn the_host_of_a_valid_session_bind_comes_with_logins_to_it() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        agent.offer(Some(vec![offer(ED)]));
        let mut client = connect(&agent, &fake);
        // The "host" is the RSA fixture: its key signs the session id.
        let host = blob("openssh_rsa3072");
        let session = b"session-id-1".to_vec();
        let signed = agent_sign(&fixture("openssh_rsa3072"), &session, 4).unwrap();
        assert_eq!(
            roundtrip(&mut client, &session_bind(&host, &session, &signed)).await,
            [6]
        );

        let login = [
            &(session.len() as u32).to_be_bytes()[..],
            &session,
            &[50],
            b"user",
        ]
        .concat();
        let other = [&[0, 0, 0, 5][..], b"other", &[50]].concat();
        for (data, want) in [
            (login, Some(host_key_fingerprint(&host))),
            (other, None),
            (b"SSHSIG...".to_vec(), None),
        ] {
            let sent = sign_request(&blob(ED), &data, 0);
            client.write_all(&sent).await.unwrap();
            let request = loop {
                if let Some(r) = fake.asked.lock().unwrap().pop() {
                    break r;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            };
            assert_eq!(request.host, want);
            agent.answer(request.request_id, Some(Zeroizing::new(fixture(ED))));
            let answer = protocol::read(&mut client).await.unwrap().unwrap();
            assert_eq!(answer[0], 14);
            let signature = &answer[5..];
            assert!(agent_verify(&blob(ED), &data, signature));
        }
    }

    #[test]
    fn deny_and_unknown_decisions_refuse() {
        for (decision, signs) in [
            ("once", true),
            ("untilLock", true),
            ("always", true),
            ("deny", false),
            ("", false),
            ("Once", false),
        ] {
            assert_eq!(approves(decision), signs, "{decision}");
        }
    }
}
