//! One signature: wait for an unlock if locked, wait for the turn, ask the
//! frontend, sign with what it hands over.
//!
//! - Locked (nothing offered): the window comes forward; unlocked within
//!   [`WAIT`] of the request's arrival it goes on, else FAILURE. A list
//!   request waits the same way and is empty after it.
//! - Dialogs come one after another in arrival order (the app's one queue,
//!   shared with the local socket). A request
//!   that did not get its turn within [`WAIT`] of arriving fails without a
//!   dialog.
//! - A dialog without an answer for [`WAIT`] counts as refused.
//! - The frontend keeps the grants ("bis zum Sperren", "immer für diesen
//!   Host") and answers those at once; every signature still needs its
//!   answer, which carries the private key for this one signature.

use std::time::Duration;

use tokio::time::{Instant, timeout, timeout_at};
use wirevault_core::ssh::{agent_sign, agent_verify};

use std::sync::Arc;

use super::{Agent, Key, Request, Via};
use crate::listen::Peer;

pub const WAIT: Duration = Duration::from_secs(60);

/// What the agent needs of the app's window.
pub trait Frontend: Send + Sync + 'static {
    /// Brings the window forward (to unlock).
    fn show(&self);
    /// Sends `agent://request`.
    fn ask(&self, request: &Request);
}

/// The offered keys once unlocked; locked, the window comes forward and
/// this waits until `deadline` (`None`: still locked). Listing waits too:
/// ssh asks for a signature only with a key the list named.
pub(super) async fn unlocked(
    agent: &Agent,
    frontend: &dyn Frontend,
    deadline: Instant,
) -> Option<Arc<[Key]>> {
    let mut keys = agent.keys.subscribe();
    if keys.borrow().is_none() {
        frontend.show();
    }
    let keys = timeout_at(deadline, keys.wait_for(Option::is_some))
        .await
        .ok()?
        .ok()?;
    keys.clone()
}

/// The signature blob for SIGN_RESPONSE; `None` is FAILURE: locked too
/// long, a key not offered, no turn in time, refused, no answer, or a key
/// that does not sign for `blob`.
pub async fn sign(
    agent: &Agent,
    frontend: &dyn Frontend,
    process: &Peer,
    via: Via,
    blob: &[u8],
    data: &[u8],
    flags: u32,
) -> Option<Vec<u8>> {
    let deadline = Instant::now() + WAIT;
    unlocked(agent, frontend, deadline).await?;
    agent.offered(blob)?;
    let _turn = agent.queue.turn(deadline).await?;
    if Instant::now() >= deadline {
        return None;
    }
    // Locked or changed while it waited.
    let key = agent.offered(blob)?;
    let (request_id, mut answer) = agent.pending.register();
    frontend.ask(&Request {
        request_id,
        item_id: key.item_id.clone(),
        field_id: key.field_id.clone(),
        process: process.clone(),
        host: via.host,
        forwarded: via.forwarded,
    });
    let private = timeout(WAIT, &mut answer.0).await.ok()?.ok()??;
    let signature = agent_sign(&private, data, flags).ok()?;
    // agent_sign takes any key: the one handed over must be the one asked for
    // (a certificate's key signs for it).
    agent_verify(&key.blob, data, &signature).then_some(signature)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::agent::Offer;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use wirevault_core::ssh::agent_public_blob;
    use zeroize::Zeroizing;

    pub fn fixture(name: &str) -> String {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../crates/core/tests/fixtures/ssh")
            .join(name);
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{name}: {e}"))
    }

    pub fn offer(key: &str) -> Offer {
        Offer {
            item_id: format!("item-{key}"),
            field_id: "ssh".into(),
            title: format!("Key {key}"),
            public_key: fixture(&format!("{key}.pub")),
            certificate: None,
        }
    }

    pub fn blob(key: &str) -> Vec<u8> {
        agent_public_blob(&fixture(&format!("{key}.pub"))).unwrap()
    }

    /// `fixtures/ssh-cert/<name>-cert.pub`: OpenSSH certificates of the
    /// fixtures (ed25519 unless named after another key).
    pub fn certificate(name: &str) -> String {
        fixture(&format!("../ssh-cert/{name}-cert.pub"))
    }

    /// The certificate's wire blob (its base64).
    pub fn certificate_blob(name: &str) -> Vec<u8> {
        use base64::Engine;
        let text = certificate(name);
        let b64 = text.split_whitespace().nth(1).unwrap();
        base64::engine::general_purpose::STANDARD
            .decode(b64)
            .unwrap()
    }

    /// Records what the agent asks; answers only when told.
    #[derive(Default)]
    pub struct Fake {
        pub asked: Mutex<Vec<Request>>,
        pub shown: AtomicUsize,
    }

    impl Frontend for Fake {
        fn show(&self) {
            self.shown.fetch_add(1, Ordering::SeqCst);
        }
        fn ask(&self, request: &Request) {
            self.asked.lock().unwrap().push(request.clone());
        }
    }

    impl Fake {
        fn asked(&self) -> Vec<Request> {
            self.asked.lock().unwrap().clone()
        }
    }

    fn private(key: &str) -> Option<Zeroizing<String>> {
        Some(Zeroizing::new(fixture(key)))
    }

    fn unlocked(keys: &[&str]) -> Arc<Agent> {
        let agent = Arc::new(Agent::default());
        agent.offer(Some(keys.iter().map(|k| offer(k)).collect()));
        agent
    }

    type Task = tokio::task::JoinHandle<Option<Vec<u8>>>;

    fn request(agent: &Arc<Agent>, fake: &Arc<Fake>, key: &str, data: &[u8]) -> Task {
        let (agent, fake, blob, data) = (agent.clone(), fake.clone(), blob(key), data.to_vec());
        tokio::spawn(async move {
            sign(
                &agent,
                &*fake,
                &Peer::default(),
                Via::default(),
                &blob,
                &data,
                0,
            )
            .await
        })
    }

    /// Lets every task run as far as it can (time is paused).
    async fn settle() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    const ED: &str = "openssh_ed25519";

    #[tokio::test(start_paused = true)]
    async fn ten_requests_at_once_get_one_dialog_after_another() {
        let (agent, fake) = (unlocked(&[ED]), Arc::new(Fake::default()));
        let tasks: Vec<Task> = (0..10u8)
            .map(|i| request(&agent, &fake, ED, &[i]))
            .collect();
        for i in 0..10 {
            // 5 s pass with the dialog open: no second one, nothing signed.
            // (All ten fit into the 60 s the queue waits.)
            tokio::time::sleep(Duration::from_secs(5)).await;
            let asked = fake.asked();
            assert_eq!(asked.len(), i + 1, "one dialog at a time");
            assert_eq!(tasks.iter().filter(|t| t.is_finished()).count(), i);
            agent.answer(asked[i].request_id, private(ED));
            settle().await;
        }
        let blob = blob(ED);
        for (i, task) in tasks.into_iter().enumerate() {
            let signature = task.await.unwrap().expect("approved");
            assert!(agent_verify(&blob, &[i as u8], &signature), "{i}");
        }
        assert!(agent.pending.is_empty());
        assert_eq!(fake.shown.load(Ordering::SeqCst), 0, "unlocked");
    }

    #[tokio::test(start_paused = true)]
    async fn more_than_16_waiting_requests_fail_at_once() {
        use crate::listen::MAX_QUEUED;
        let (agent, fake) = (unlocked(&[ED]), Arc::new(Fake::default()));
        let mut tasks: Vec<Task> = (0..=MAX_QUEUED as u8)
            .map(|i| request(&agent, &fake, ED, &[i]))
            .collect();
        settle().await;
        // One shown, sixteen waiting: the next fails without a dialog.
        let refused = request(&agent, &fake, ED, b"one more");
        settle().await;
        assert!(refused.is_finished());
        assert_eq!(refused.await.unwrap(), None);
        assert_eq!(fake.asked().len(), 1);
        assert!(tasks.iter().all(|t| !t.is_finished()));
        // The waiting ones still get their dialogs.
        for i in 0..=MAX_QUEUED {
            agent.answer(fake.asked()[i].request_id, private(ED));
            settle().await;
        }
        for task in tasks.drain(..) {
            assert!(task.await.unwrap().is_some());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn unanswered_requests_fail_after_60_s_and_queued_ones_never_show() {
        let (agent, fake) = (unlocked(&[ED]), Arc::new(Fake::default()));
        let tasks: Vec<Task> = (0..10u8)
            .map(|i| request(&agent, &fake, ED, &[i]))
            .collect();
        tokio::time::sleep(Duration::from_secs(59)).await;
        assert!(tasks.iter().all(|t| !t.is_finished()));
        tokio::time::sleep(Duration::from_secs(2)).await;
        for task in tasks {
            assert_eq!(task.await.unwrap(), None);
        }
        assert_eq!(fake.asked().len(), 1);
        assert!(agent.pending.is_empty());
        // A late answer goes nowhere, and the next request gets its dialog.
        agent.answer(fake.asked()[0].request_id, private(ED));
        let next = request(&agent, &fake, ED, b"x");
        settle().await;
        assert_eq!(fake.asked().len(), 2);
        agent.answer(fake.asked()[1].request_id, private(ED));
        assert!(next.await.unwrap().is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn an_answer_for_a_timed_out_request_never_approves_the_next() {
        let (agent, fake) = (unlocked(&[ED]), Arc::new(Fake::default()));
        let first = request(&agent, &fake, ED, b"first");
        settle().await;
        // The second arrives 10 s later: its turn comes when the first's
        // dialog times out (60 s), before its own deadline (70 s).
        tokio::time::sleep(Duration::from_secs(10)).await;
        let second = request(&agent, &fake, ED, b"second");
        tokio::time::sleep(Duration::from_secs(51)).await;
        assert_eq!(first.await.unwrap(), None);
        let asked = fake.asked();
        assert_eq!(asked.len(), 2);
        // The click meant for the first, with its key: the second stays open.
        agent.answer(asked[0].request_id, private(ED));
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert!(!second.is_finished());
        // Unanswered itself, it fails after its own 60 s.
        tokio::time::sleep(Duration::from_secs(60)).await;
        assert_eq!(second.await.unwrap(), None);
    }

    #[tokio::test(start_paused = true)]
    async fn refused_or_wrong_keys_sign_nothing() {
        let (agent, fake) = (unlocked(&[ED]), Arc::new(Fake::default()));
        let denied = request(&agent, &fake, ED, b"x");
        settle().await;
        agent.answer(fake.asked()[0].request_id, None);
        assert_eq!(denied.await.unwrap(), None);
        // Another key than the offered one: its signature is not for `blob`.
        let wrong = request(&agent, &fake, ED, b"x");
        settle().await;
        agent.answer(fake.asked()[1].request_id, private("openssh_ecdsa256"));
        assert_eq!(wrong.await.unwrap(), None);
        // An encrypted key (a passphrase) cannot sign.
        let encrypted = request(&agent, &fake, ED, b"x");
        settle().await;
        agent.answer(fake.asked()[2].request_id, private("openssh_ed25519_enc"));
        assert_eq!(encrypted.await.unwrap(), None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_key_not_offered_fails_at_once_without_a_dialog() {
        let (agent, fake) = (unlocked(&[ED]), Arc::new(Fake::default()));
        let task = request(&agent, &fake, "openssh_rsa3072", b"x");
        settle().await;
        assert!(task.is_finished());
        assert_eq!(task.await.unwrap(), None);
        assert!(fake.asked().is_empty());
        assert_eq!(fake.shown.load(Ordering::SeqCst), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn locked_it_asks_for_an_unlock_and_goes_on_within_60_s() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        let task = request(&agent, &fake, ED, b"x");
        settle().await;
        assert_eq!(fake.shown.load(Ordering::SeqCst), 1, "window forward");
        tokio::time::sleep(Duration::from_secs(50)).await;
        assert!(fake.asked().is_empty());
        agent.offer(Some(vec![offer(ED)]));
        settle().await;
        let asked = fake.asked();
        assert_eq!(asked.len(), 1);
        assert_eq!(
            (asked[0].item_id.as_str(), asked[0].field_id.as_str()),
            ("item-openssh_ed25519", "ssh")
        );
        // The dialog has its own 60 s.
        tokio::time::sleep(Duration::from_secs(30)).await;
        agent.answer(asked[0].request_id, private(ED));
        assert!(task.await.unwrap().is_some());
    }

    #[tokio::test(start_paused = true)]
    async fn locked_for_60_s_fails_and_unlocking_without_the_key_too() {
        let (agent, fake) = (Arc::new(Agent::default()), Arc::new(Fake::default()));
        let task = request(&agent, &fake, ED, b"x");
        tokio::time::sleep(Duration::from_secs(61)).await;
        assert_eq!(task.await.unwrap(), None);

        let task = request(&agent, &fake, ED, b"x");
        settle().await;
        agent.offer(Some(vec![offer("openssh_rsa3072")]));
        settle().await;
        assert_eq!(task.await.unwrap(), None);
        assert!(fake.asked().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn locking_ends_the_open_dialog_and_the_queue() {
        let (agent, fake) = (unlocked(&[ED]), Arc::new(Fake::default()));
        let tasks: Vec<Task> = (0..3u8).map(|i| request(&agent, &fake, ED, &[i])).collect();
        settle().await;
        assert_eq!(fake.asked().len(), 1);
        agent.offer(None);
        settle().await;
        for task in tasks {
            assert!(task.is_finished());
            assert_eq!(task.await.unwrap(), None);
        }
        assert_eq!(fake.asked().len(), 1);
        // The old answer is useless after the lock.
        agent.offer(Some(vec![offer(ED)]));
        agent.answer(fake.asked()[0].request_id, private(ED));
        assert!(agent.pending.is_empty());
    }
}
