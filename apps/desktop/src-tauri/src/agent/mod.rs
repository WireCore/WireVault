//! The SSH agent: off until switched on in the settings, then it lists the
//! keys the user offers on this device and signs with them, each signature
//! after an answer from the app (`approvals.rs`).
//!
//! Rust holds only public keys (`agent_offer`: the frontend sends them on
//! unlock, sync and settings changes, `null` while locked), each with its
//! OpenSSH certificate if it has one: that is listed too while it is a
//! valid user certificate of the key, and signs as the key does (the same
//! request and answer). The private key
//! comes with the answer (`agent_answer`) for one signature and is zeroized
//! when it is done.
//!
//! - `agent://request { requestId, itemId, fieldId, process, host,
//!   forwarded }`: a signature waits for an answer; `host` is the
//!   fingerprint of the host key from `session-bind@openssh.com` (the key a
//!   host certificate certifies), only for a login to that host; `forwarded`:
//!   the connection's bind says it carries a forwarded agent (`ssh -A`), so
//!   the request comes from another machine. A connection binds once; a
//!   second bind is refused.
//! - Dialogs of the agent and of the local socket share one queue
//!   ([`Queue`], `lib.rs`): one at a time, in arrival order.
//! - `agent_answer(requestId, decision, privateKey?)`: `once`, `untilLock`,
//!   `always` sign with `privateKey`, `deny` (or anything else) refuses.
//! - `agent_enable(on) -> { running, address, error }`; `agent_show()`
//!   brings the window forward for a dialog.

pub(crate) mod approvals;
mod listener;

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use ssh_agent_proto as protocol;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::sync::watch;
use wirevault_core::ssh::{
    agent_certificate_blob, agent_host_key, agent_public_blob, agent_verify, host_key_fingerprint,
};
use zeroize::Zeroizing;

pub use approvals::Frontend;
use protocol::Request as Message;

use crate::listen::{self, Peer, Pending, Queue, Status};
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
    #[serde(default)]
    certificate: Option<String>,
}

#[derive(Clone)]
struct Key {
    item_id: String,
    field_id: String,
    title: String,
    blob: Vec<u8>,
    certificate: Option<String>,
}

impl Key {
    /// The certificate's blob while it is valid (checked at each use: it
    /// may expire while unlocked).
    fn certificate_blob(&self) -> Option<Vec<u8>> {
        agent_certificate_blob(self.certificate.as_deref()?, &self.blob, unix_now())
    }

    /// The key's blob, then its certificate's while valid.
    fn blobs(&self) -> impl Iterator<Item = Vec<u8>> {
        std::iter::once(self.blob.clone()).chain(self.certificate_blob())
    }
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// `agent://request`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub(crate) request_id: u64,
    item_id: String,
    field_id: String,
    process: Peer,
    host: Option<String>,
    forwarded: bool,
}

/// Where a signature request comes from, as its connection's
/// `session-bind` says.
#[derive(Clone, Default)]
pub struct Via {
    /// The host key's fingerprint, for a login to that host.
    host: Option<String>,
    /// A forwarded agent.
    forwarded: bool,
}

type Answer = Option<Zeroizing<String>>;

#[derive(Default)]
pub struct Agent {
    /// `None` while locked.
    keys: watch::Sender<Option<Arc<[Key]>>>,
    /// The app's one dialog queue, shared with the local socket.
    queue: Arc<Queue>,
    pending: Pending<Answer>,
    running: Mutex<Option<listen::Running>>,
}

impl Agent {
    /// An agent whose dialogs wait in `dialogs` (the app's, shared with the
    /// local socket).
    pub fn with_dialogs(dialogs: Arc<Queue>) -> Self {
        Self {
            queue: dialogs,
            ..Self::default()
        }
    }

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
                        certificate: offer.certificate,
                    })
                })
                .collect()
        });
        if keys.is_none() {
            self.pending.clear();
        }
        self.keys.send_replace(keys);
    }

    /// Hands the answer to the request waiting for it; an answer nobody
    /// waits for any more (timed out, locked) is dropped and zeroized.
    pub fn answer(&self, request_id: u64, private_key: Answer) {
        self.pending.answer(request_id, private_key);
    }

    /// The offered key for `blob` (its own or its valid certificate's), if
    /// unlocked and offered.
    fn offered(&self, blob: &[u8]) -> Option<Key> {
        let keys = self.keys.borrow();
        keys.as_ref()?
            .iter()
            .find(|key| key.blobs().any(|b| b == blob))
            .cloned()
    }
}

/// Answers one client until it hangs up or sends no complete message for
/// [`listen::IDLE`]. `bound`: the host key fingerprint, the session id and
/// the forwarding of the connection's one valid `session-bind`.
async fn serve(
    mut stream: impl AsyncRead + AsyncWrite + Unpin,
    process: Peer,
    agent: Arc<Agent>,
    frontend: Arc<dyn Frontend>,
) {
    let mut bound: Option<(String, Vec<u8>, bool)> = None;
    while let Ok(Ok(Some(body))) =
        tokio::time::timeout(listen::IDLE, protocol::read(&mut stream)).await
    {
        let reply = match protocol::parse(&body) {
            Message::Identities => {
                let deadline = tokio::time::Instant::now() + approvals::WAIT;
                let keys = approvals::unlocked(&agent, &*frontend, deadline)
                    .await
                    .unwrap_or_default();
                let listed: Vec<(Vec<u8>, &str)> = keys
                    .iter()
                    .flat_map(|key| key.blobs().map(|blob| (blob, key.title.as_str())))
                    .collect();
                protocol::identities(listed.iter().map(|(blob, title)| (blob.as_slice(), *title)))
            }
            Message::Sign { blob, data, flags } => {
                let via = Via {
                    host: bound
                        .as_ref()
                        .filter(|(_, session, _)| protocol::is_login_of(&data, session))
                        .map(|(host, _, _)| host.clone()),
                    forwarded: bound.as_ref().is_some_and(|(_, _, forwarded)| *forwarded),
                };
                approvals::sign(&agent, &*frontend, &process, via, &blob, &data, flags)
                    .await
                    .map_or_else(protocol::failure, |signature| {
                        protocol::signature(&signature)
                    })
            }
            // Once per connection: a later bind would move the logins it
            // names to another host.
            Message::SessionBind {
                host_key,
                session_id,
                signature,
                is_forwarding,
            } if bound.is_none() => match agent_host_key(&host_key) {
                Some(key) if agent_verify(&key, &session_id, &signature) => {
                    bound = Some((host_key_fingerprint(&key), session_id, is_forwarding));
                    protocol::success()
                }
                _ => protocol::failure(),
            },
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
    use super::approvals::tests::{Fake, blob, certificate, certificate_blob, fixture, offer};
    use super::*;
    use ssh_agent_proto::testing::{forwarded_session_bind, message, session_bind, sign_request};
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

    #[tokio::test(start_paused = true)]
    async fn a_client_silent_for_60_s_is_closed() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        agent.offer(Some(vec![]));
        let mut client = connect(&agent, &fake);
        // Within the 60 s: answered.
        tokio::time::sleep(Duration::from_secs(59)).await;
        assert_eq!(
            roundtrip(&mut client, &message(11, &[])).await,
            [12, 0, 0, 0, 0]
        );
        // Half a message, then nothing: closed 60 s after the last answer.
        client.write_all(&[0, 0]).await.unwrap();
        let started = tokio::time::Instant::now();
        let mut rest = Vec::new();
        client.read_to_end(&mut rest).await.unwrap();
        assert!(rest.is_empty());
        assert_eq!(started.elapsed().as_secs(), 60);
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
            assert!(!request.forwarded);
            agent.answer(request.request_id, Some(Zeroizing::new(fixture(ED))));
            let answer = protocol::read(&mut client).await.unwrap().unwrap();
            assert_eq!(answer[0], 14);
            let signature = &answer[5..];
            assert!(agent_verify(&blob(ED), &data, signature));
        }
    }

    /// The next request the frontend is asked, answered with the key.
    async fn asked_and_signed(
        agent: &Arc<Agent>,
        fake: &Arc<Fake>,
        client: &mut DuplexStream,
        data: &[u8],
    ) -> Request {
        client
            .write_all(&sign_request(&blob(ED), data, 0))
            .await
            .unwrap();
        let request = loop {
            if let Some(r) = fake.asked.lock().unwrap().pop() {
                break r;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };
        agent.answer(request.request_id, Some(Zeroizing::new(fixture(ED))));
        assert_eq!(protocol::read(client).await.unwrap().unwrap()[0], 14);
        request
    }

    fn login(session: &[u8]) -> Vec<u8> {
        [
            &(session.len() as u32).to_be_bytes()[..],
            session,
            &[50],
            b"user",
        ]
        .concat()
    }

    #[tokio::test]
    async fn a_connection_binds_once_a_second_bind_is_refused() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        agent.offer(Some(vec![offer(ED)]));
        let mut client = connect(&agent, &fake);
        let rsa = blob("openssh_rsa3072");
        let first = agent_sign(&fixture("openssh_rsa3072"), b"sid-1", 4).unwrap();
        assert_eq!(
            roundtrip(&mut client, &session_bind(&rsa, b"sid-1", &first)).await,
            [6]
        );
        // Another valid bind, to another host: refused, the first stands.
        let ec = blob("openssh_ecdsa256");
        let second = agent_sign(&fixture("openssh_ecdsa256"), b"sid-2", 0).unwrap();
        assert_eq!(
            roundtrip(&mut client, &session_bind(&ec, b"sid-2", &second)).await,
            [5]
        );
        let request = asked_and_signed(&agent, &fake, &mut client, &login(b"sid-1")).await;
        assert_eq!(request.host, Some(host_key_fingerprint(&rsa)));
        let request = asked_and_signed(&agent, &fake, &mut client, &login(b"sid-2")).await;
        assert_eq!(request.host, None);
        // A new connection binds anew.
        let mut other = connect(&agent, &fake);
        assert_eq!(
            roundtrip(&mut other, &session_bind(&ec, b"sid-2", &second)).await,
            [6]
        );
    }

    #[tokio::test]
    async fn a_forwarded_agent_is_named_in_every_request_of_its_connection() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        agent.offer(Some(vec![offer(ED)]));
        let mut client = connect(&agent, &fake);
        let rsa = blob("openssh_rsa3072");
        let signed = agent_sign(&fixture("openssh_rsa3072"), b"sid", 4).unwrap();
        assert_eq!(
            roundtrip(&mut client, &forwarded_session_bind(&rsa, b"sid", &signed)).await,
            [6]
        );
        let request = asked_and_signed(&agent, &fake, &mut client, &login(b"sid")).await;
        assert_eq!(
            (request.host, request.forwarded),
            (Some(host_key_fingerprint(&rsa)), true)
        );
        // The forwarded host logs in elsewhere: no host, still forwarded.
        let request = asked_and_signed(&agent, &fake, &mut client, &login(b"other")).await;
        assert_eq!((request.host.clone(), request.forwarded), (None, true));
        let sent = serde_json::to_value(&request).unwrap();
        assert_eq!(sent["forwarded"], true);
        // Without a bind: neither.
        let mut plain = connect(&agent, &fake);
        let request = asked_and_signed(&agent, &fake, &mut plain, b"data").await;
        assert_eq!((request.host, request.forwarded), (None, false));
    }

    #[tokio::test]
    async fn a_host_certificate_binds_with_the_key_it_certifies() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        agent.offer(Some(vec![offer(ED)]));
        let mut client = connect(&agent, &fake);
        // `host`: a host certificate of the ed25519 fixture, whose key signs.
        let signed = agent_sign(&fixture(ED), b"sid", 0).unwrap();
        assert_eq!(
            roundtrip(
                &mut client,
                &session_bind(&certificate_blob("host"), b"sid", &signed)
            )
            .await,
            [6]
        );
        let request = asked_and_signed(&agent, &fake, &mut client, &login(b"sid")).await;
        assert_eq!(request.host, Some(host_key_fingerprint(&blob(ED))));
        // A user certificate is no host key.
        let mut other = connect(&agent, &fake);
        assert_eq!(
            roundtrip(
                &mut other,
                &session_bind(&certificate_blob("ed25519"), b"sid", &signed)
            )
            .await,
            [5]
        );
    }

    fn with_certificate(key: &str, name: &str) -> Offer {
        Offer {
            certificate: Some(certificate(name)),
            ..offer(key)
        }
    }

    fn identities(keys: &[(Vec<u8>, &str)]) -> Vec<u8> {
        protocol::identities(keys.iter().map(|(b, t)| (b.as_slice(), *t)))[4..].to_vec()
    }

    #[tokio::test]
    async fn a_valid_certificate_is_listed_after_its_key_others_never() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        agent.offer(Some(vec![
            with_certificate(ED, "ed25519"),
            with_certificate("openssh_rsa3072", "rsa3072"),
            // Expired, not yet valid, a host's, another key's, not one.
            with_certificate(ED, "expired"),
            with_certificate(ED, "future"),
            with_certificate(ED, "host"),
            with_certificate(ED, "foreign"),
            with_certificate("openssh_ecdsa256", "ed25519"),
            Offer {
                certificate: Some("ssh-ed25519-cert-v01@openssh.com AAAA".into()),
                ..offer(ED)
            },
        ]));
        let mut client = connect(&agent, &fake);
        let (ed, rsa, ec) = (
            format!("Key {ED}"),
            "Key openssh_rsa3072".to_string(),
            "Key openssh_ecdsa256".to_string(),
        );
        let mut want = vec![
            (blob(ED), ed.as_str()),
            (certificate_blob("ed25519"), ed.as_str()),
            (blob("openssh_rsa3072"), rsa.as_str()),
            (certificate_blob("rsa3072"), rsa.as_str()),
        ];
        want.extend(std::iter::repeat_n((blob(ED), ed.as_str()), 4));
        want.push((blob("openssh_ecdsa256"), ec.as_str()));
        want.push((blob(ED), ed.as_str()));
        assert_eq!(
            roundtrip(&mut client, &message(11, &[])).await,
            identities(&want)
        );

        // Signing with a certificate that is not listed: no dialog.
        for name in ["expired", "future", "host", "foreign"] {
            let request = sign_request(&certificate_blob(name), b"data", 0);
            assert_eq!(roundtrip(&mut client, &request).await, [5], "{name}");
        }
        assert!(fake.asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_certificate_signs_with_its_key_after_the_same_dialog() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        agent.offer(Some(vec![
            with_certificate(ED, "ed25519"),
            with_certificate("openssh_rsa3072", "rsa3072"),
        ]));
        let mut client = connect(&agent, &fake);
        for (key, name, flags) in [(ED, "ed25519", 0), ("openssh_rsa3072", "rsa3072", 4)] {
            client
                .write_all(&sign_request(&certificate_blob(name), b"data", flags))
                .await
                .unwrap();
            let request = loop {
                if let Some(r) = fake.asked.lock().unwrap().pop() {
                    break r;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            };
            assert_eq!(
                (request.item_id.as_str(), request.field_id.as_str()),
                (format!("item-{key}").as_str(), "ssh")
            );
            // Refused: nothing signed.
            agent.answer(request.request_id, None);
            assert_eq!(protocol::read(&mut client).await.unwrap().unwrap(), [5]);

            client
                .write_all(&sign_request(&certificate_blob(name), b"data", flags))
                .await
                .unwrap();
            let request = loop {
                if let Some(r) = fake.asked.lock().unwrap().pop() {
                    break r;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            };
            agent.answer(request.request_id, Some(Zeroizing::new(fixture(key))));
            let answer = protocol::read(&mut client).await.unwrap().unwrap();
            assert_eq!(answer[0], 14);
            assert!(agent_verify(&blob(key), b"data", &answer[5..]), "{key}");
        }
        // Not offered any more: the certificate goes with its key.
        agent.offer(Some(vec![offer("openssh_rsa3072")]));
        let request = sign_request(&certificate_blob("ed25519"), b"data", 0);
        assert_eq!(roundtrip(&mut client, &request).await, [5]);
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
