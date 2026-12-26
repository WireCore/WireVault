//! The browser extension's ops, which reach the socket through the native
//! messaging host (`native_messaging/`). Only while "Mit der
//! Browser-Extension zusammenarbeiten" is on (else `denied`), only unlocked
//! (`locked`) and only for the connected account (`not_found`).
//!
//! - Pairing, three requests on one connection. The app commits to its
//!   nonce first and reveals it only once the extension revealed its own,
//!   and the dialog with the code shows at that moment: neither side, nor
//!   anyone posing as one, learns the other's code without a dialog in the
//!   app, so nobody can try keys until the codes match. At most one pairing
//!   is open in the app, and at most [`MAX_PAIRINGS`] start per
//!   [`PAIRING_WINDOW`]; more are `denied` with the reason `busy`, also a
//!   second `extension.pair` on the connection of an open one. A pairing
//!   gives up its slot [`PAIRING_TIMEOUT`] after it began, whatever its
//!   connection does: its dialog ends, and its later steps are `denied`.
//!   1. `extension.pair { publicKey, label, server, userId }` → `{ publicKey:
//!      app's pairing key, commitment: SHA-256(nonceD) }`.
//!   2. `extension.reveal { nonce: nonceE }` → `{ nonce: nonceD }`; the dialog
//!      shows the code `pairing_code(keyE, keyD, nonceE || nonceD)`, which the
//!      extension shows too once it checked nonceD against the commitment.
//!   3. `extension.paired` → `{ paired: true }` once the user confirms.
//! - `extension.unlock { publicKey, nonce, server, userId }`: the frontend
//!   checks the pairing and asks (or trusts it); its account key is wrapped
//!   here with the core's `wrap_key_from`, from the app's pairing key to
//!   `publicKey`, bound to `aad::extension_unlock(server, userId, nonce)`,
//!   then wiped: `{ envelope }`.
//! - `extension.lock { server, userId }`: answered `{ locked: true }` once
//!   the vault locks or the account is no longer connected.
//!
//! The pairing key is the app's X25519 key per account in the keyring
//! (`secrets.rs`); without one `extension.pair` and `extension.unlock` are
//! `unsupported`.

use std::collections::VecDeque;
use std::sync::atomic::Ordering;
use std::sync::{Arc, PoisonError};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use desktop_ipc::{ErrorCode, Op, Reply};
use sha2::{Digest, Sha256};
use wirevault_core::crypto::{aad, pairing_code, public_key_of, wrap_key_from};
use zeroize::Zeroizing;

use tokio::task::JoinHandle;
use tokio::time::{Instant, timeout_at};

use super::approvals::{Frontend, ask};
use super::{Answer, Ipc, Request};
use crate::listen::Peer;

/// Pairings that may start per [`PAIRING_WINDOW`], app-wide.
pub const MAX_PAIRINGS: usize = 5;
pub const PAIRING_WINDOW: Duration = Duration::from_secs(60);
/// How long a pairing may hold the app's slot: the dialog's 60 s for its
/// turn and 60 s for the answer, with room for the steps (as the popup's
/// `STUCK_MS`).
pub const PAIRING_TIMEOUT: Duration = Duration::from_secs(3 * 60);

/// The app's pairings: the open one (its number and end), and when the
/// last ones began.
#[derive(Default)]
pub struct Pairings {
    open: Option<(u64, Instant)>,
    next: u64,
    started: VecDeque<Instant>,
}

/// A pairing between its requests; it holds the app's one open slot until
/// it is done or its connection ends.
pub struct Proposal {
    ipc: Arc<Ipc>,
    /// Its number in [`Pairings`] and when its slot ends.
    id: u64,
    deadline: Instant,
    server: String,
    user_id: String,
    label: String,
    extension: [u8; 32],
    key: [u8; 32],
    nonce: [u8; 32],
    /// The dialog, from `extension.reveal` on.
    asked: Option<JoinHandle<Result<Answer, ErrorCode>>>,
}

impl Drop for Proposal {
    fn drop(&mut self) {
        if let Some(asked) = &self.asked {
            asked.abort();
        }
        self.ipc.release_pairing(self.id);
    }
}

impl Ipc {
    fn pairings(&self) -> std::sync::MutexGuard<'_, Pairings> {
        self.pairings.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes the open slot (free again once the open pairing ran out),
    /// within the rate limit: its number and end, else `busy`.
    fn start_pairing(&self) -> Result<(u64, Instant), ErrorCode> {
        let mut pairings = self.pairings();
        let now = Instant::now();
        while pairings
            .started
            .front()
            .is_some_and(|t| now.duration_since(*t) >= PAIRING_WINDOW)
        {
            pairings.started.pop_front();
        }
        let open = pairings.open.is_some_and(|(_, end)| now < end);
        if open || pairings.started.len() >= MAX_PAIRINGS {
            return Err(ErrorCode::Busy);
        }
        pairings.next += 1;
        let slot = (pairings.next, now + PAIRING_TIMEOUT);
        pairings.open = Some(slot);
        pairings.started.push_back(now);
        Ok(slot)
    }

    /// Frees the slot if pairing `id` still holds it (not one that ran out
    /// and was taken by the next).
    fn release_pairing(&self, id: u64) {
        let mut pairings = self.pairings();
        if pairings.open.is_some_and(|(open, _)| open == id) {
            pairings.open = None;
        }
    }
}

pub async fn handle(
    ipc: &Arc<Ipc>,
    frontend: &Arc<dyn Frontend>,
    process: &Peer,
    op: Op,
    pairing: &mut Option<Proposal>,
) -> Result<Reply, ErrorCode> {
    if !ipc.extension.load(Ordering::Relaxed) {
        return Err(ErrorCode::Denied);
    }
    match op {
        Op::ExtensionLock { server, user_id } => {
            ipc.until_locked(&server, &user_id).await;
            Ok(Reply::Locked { locked: true })
        }
        Op::ExtensionPair {
            public_key,
            label,
            server,
            user_id,
        } => {
            // One still open on this connection stays as it is; one that
            // ran out goes.
            if pairing
                .as_ref()
                .is_some_and(|p| Instant::now() < p.deadline)
            {
                return Err(ErrorCode::Busy);
            }
            *pairing = None;
            ipc.serves(&server, &user_id)?;
            let extension = decode(&public_key)?;
            let mut nonce = [0u8; 32];
            getrandom::fill(&mut nonce).map_err(|_| ErrorCode::Denied)?;
            // Slot and rate limit first: a refused request never reaches
            // the keyring (a locked one would prompt every time).
            let (id, deadline) = ipc.start_pairing()?;
            let Some(private) = frontend.pairing_key(&server, &user_id) else {
                ipc.release_pairing(id);
                return Err(ErrorCode::Unsupported);
            };
            let proposal = pairing.insert(Proposal {
                ipc: ipc.clone(),
                id,
                deadline,
                server,
                user_id,
                label,
                extension,
                key: public_key_of(&private),
                nonce,
                asked: None,
            });
            Ok(Reply::Pair {
                public_key: B64.encode(proposal.key),
                commitment: B64.encode(Sha256::digest(nonce)),
            })
        }
        Op::ExtensionReveal { nonce } => {
            let proposal = pairing
                .as_mut()
                .filter(|p| p.asked.is_none())
                .ok_or(ErrorCode::BadRequest)?;
            if Instant::now() >= proposal.deadline {
                *pairing = None;
                return Err(ErrorCode::Denied);
            }
            let theirs = decode(&nonce)?;
            ipc.serves(&proposal.server, &proposal.user_id)?;
            let mut both = theirs.to_vec();
            both.extend_from_slice(&proposal.nonce);
            let request = Request {
                op: "extension.pair",
                process: process.clone(),
                public_key: Some(B64.encode(proposal.extension)),
                label: Some(proposal.label.clone()),
                code: Some(pairing_code(&proposal.extension, &proposal.key, &both)),
                ..Request::default()
            };
            // The dialog comes with the reveal: whoever learns the code has
            // shown it to the user. It ends with the pairing's time.
            let (ipc, frontend, deadline) = (ipc.clone(), frontend.clone(), proposal.deadline);
            proposal.asked = Some(tokio::spawn(async move {
                timeout_at(deadline, ask(&ipc, &*frontend, request))
                    .await
                    .unwrap_or(Err(ErrorCode::Denied))
            }));
            Ok(Reply::Reveal {
                nonce: B64.encode(proposal.nonce),
            })
        }
        Op::ExtensionPaired => {
            let asked = pairing
                .as_mut()
                .and_then(|p| p.asked.as_mut())
                .ok_or(ErrorCode::BadRequest)?;
            let answer = asked.await;
            // Used up either way.
            *pairing = None;
            match answer {
                Ok(Ok(Answer {
                    paired: Some(true), ..
                })) => Ok(Reply::Paired { paired: true }),
                Ok(Err(error)) => Err(error),
                _ => Err(ErrorCode::Denied),
            }
        }
        Op::ExtensionUnlock {
            public_key,
            nonce,
            server,
            user_id,
        } => {
            ipc.serves(&server, &user_id)?;
            let (extension, nonce) = (decode(&public_key)?, decode(&nonce)?);
            let private = frontend
                .pairing_key(&server, &user_id)
                .ok_or(ErrorCode::Unsupported)?;
            let request = Request {
                op: "extension.unlock",
                process: process.clone(),
                public_key: Some(public_key),
                ..Request::default()
            };
            let answer = ask(ipc, &**frontend, request).await?;
            let account_key = answer.account_key.ok_or(ErrorCode::Denied)?;
            let account_key = Zeroizing::new(
                B64.decode(account_key.as_bytes())
                    .map_err(|_| ErrorCode::Denied)?,
            );
            let account_key: &[u8; 32] = account_key
                .as_slice()
                .try_into()
                .map_err(|_| ErrorCode::Denied)?;
            // Locked or another account while the dialog showed.
            ipc.serves(&server, &user_id)?;
            let bound = aad::extension_unlock(&server, &user_id, &nonce);
            let envelope = wrap_key_from(account_key, &private, &extension, &bound)
                .map_err(|_| ErrorCode::BadRequest)?;
            Ok(Reply::Unlock { envelope })
        }
        _ => Err(ErrorCode::Unsupported),
    }
}

/// A key or nonce: 32 bytes in base64url.
fn decode(text: &str) -> Result<[u8; 32], ErrorCode> {
    B64.decode(text)
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or(ErrorCode::BadRequest)
}

#[cfg(test)]
mod tests {
    use super::super::approvals::handle as dispatch;
    use super::super::approvals::tests::{Fake, PAIRING_KEY, account};
    use super::*;
    use std::sync::Arc;
    use std::time::Duration;
    use wirevault_core::crypto::{generate_key_pair, unwrap_key_from};

    const SERVER: &str = "https://vault.example";

    fn b64(bytes: &[u8]) -> String {
        B64.encode(bytes)
    }

    fn unlocked() -> Arc<Ipc> {
        let ipc = Arc::new(Ipc::serving());
        ipc.set_account(account("u1", true));
        ipc
    }

    async fn run(
        ipc: &Arc<Ipc>,
        fake: &Arc<Fake>,
        op: Op,
        pairing: &mut Option<Proposal>,
    ) -> Result<Reply, ErrorCode> {
        let frontend: Arc<dyn Frontend> = fake.clone();
        dispatch(ipc, &frontend, &Peer::default(), op, pairing).await
    }

    fn pair_op(public: &[u8; 32], user: &str) -> Op {
        Op::ExtensionPair {
            public_key: b64(public),
            label: "Firefox".into(),
            server: SERVER.into(),
            user_id: user.into(),
        }
    }

    fn reveal(nonce: &[u8; 32]) -> Op {
        Op::ExtensionReveal { nonce: b64(nonce) }
    }

    /// `extension.pair` → the app's key and commitment.
    async fn offer(
        ipc: &Arc<Ipc>,
        fake: &Arc<Fake>,
        ours: &[u8; 32],
        pairing: &mut Option<Proposal>,
    ) -> ([u8; 32], Vec<u8>) {
        let Ok(Reply::Pair {
            public_key,
            commitment,
        }) = run(ipc, fake, pair_op(ours, "u1"), pairing).await
        else {
            panic!("no pair reply");
        };
        (
            B64.decode(public_key).unwrap().try_into().unwrap(),
            B64.decode(commitment).unwrap(),
        )
    }

    fn unlock_op(public: &[u8; 32], nonce: &[u8; 32], user: &str) -> Op {
        Op::ExtensionUnlock {
            public_key: b64(public),
            nonce: b64(nonce),
            server: SERVER.into(),
            user_id: user.into(),
        }
    }

    async fn asked(fake: &Fake, n: usize) -> Request {
        for _ in 0..100 {
            if let Some(request) = fake.asked().get(n) {
                return request.clone();
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("not asked");
    }

    #[tokio::test(start_paused = true)]
    async fn the_app_commits_first_reveals_after_the_extension_and_shows_the_code() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let ours = generate_key_pair().unwrap();
        let mut pairing = None;
        let (app, commitment) = offer(&ipc, &fake, &ours.public, &mut pairing).await;
        assert_eq!(app, public_key_of(&PAIRING_KEY));
        assert!(fake.asked().is_empty(), "no code before both nonces");
        // The extension reveals; the app reveals its nonce, the one it
        // committed to, and the dialog shows the code at the same time.
        let nonce = [4u8; 32];
        let Ok(Reply::Reveal { nonce: theirs }) =
            run(&ipc, &fake, reveal(&nonce), &mut pairing).await
        else {
            panic!("no reveal");
        };
        let theirs = B64.decode(theirs).unwrap();
        assert_eq!(Sha256::digest(&theirs).to_vec(), commitment);
        let request = asked(&fake, 0).await;
        let mut both = nonce.to_vec();
        both.extend(theirs);
        // What the extension computes on its side.
        let code = pairing_code(&ours.public, &app, &both);
        assert_eq!(request.op, "extension.pair");
        assert_eq!(request.code.as_deref(), Some(&*code));
        assert_eq!(request.label.as_deref(), Some("Firefox"));
        assert_eq!(request.public_key, Some(b64(&ours.public)));
        let task = {
            let (ipc, fake) = (ipc.clone(), fake.clone());
            tokio::spawn(async move { run(&ipc, &fake, Op::ExtensionPaired, &mut pairing).await })
        };
        tokio::time::sleep(Duration::from_millis(10)).await;
        assert!(!task.is_finished(), "waits for the user");
        ipc.answer(
            request.request_id,
            serde_json::from_value(serde_json::json!({ "paired": true })).unwrap(),
        );
        assert_eq!(task.await.unwrap(), Ok(Reply::Paired { paired: true }));
    }

    #[tokio::test(start_paused = true)]
    async fn the_steps_come_in_order_once_and_a_refusal_is_denied() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let ours = generate_key_pair().unwrap();
        // A later step without the earlier ones.
        for op in [reveal(&[4; 32]), Op::ExtensionPaired] {
            assert_eq!(
                run(&ipc, &fake, op, &mut None).await,
                Err(ErrorCode::BadRequest)
            );
        }
        let mut pairing = None;
        offer(&ipc, &fake, &ours.public, &mut pairing).await;
        assert_eq!(
            run(&ipc, &fake, Op::ExtensionPaired, &mut pairing).await,
            Err(ErrorCode::BadRequest),
            "no answer before the reveal"
        );
        pairing = None;
        offer(&ipc, &fake, &ours.public, &mut pairing).await;
        assert!(
            run(&ipc, &fake, reveal(&[4; 32]), &mut pairing)
                .await
                .is_ok()
        );
        assert_eq!(
            run(&ipc, &fake, reveal(&[5; 32]), &mut pairing).await,
            Err(ErrorCode::BadRequest),
            "one reveal per pairing"
        );
        let request = asked(&fake, 0).await;
        ipc.answer(
            request.request_id,
            serde_json::from_value(serde_json::json!({ "error": "denied" })).unwrap(),
        );
        assert_eq!(
            run(&ipc, &fake, Op::ExtensionPaired, &mut pairing).await,
            Err(ErrorCode::Denied)
        );
        assert!(pairing.is_none(), "used up");
    }

    #[tokio::test(start_paused = true)]
    async fn one_open_pairing_at_a_time_and_at_most_five_a_minute() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let ours = generate_key_pair().unwrap();
        let mut first = None;
        offer(&ipc, &fake, &ours.public, &mut first).await;
        // Another connection while one is open: busy, nothing asked.
        assert_eq!(
            run(&ipc, &fake, pair_op(&ours.public, "u1"), &mut None).await,
            Err(ErrorCode::Busy)
        );
        // The connection ends: the slot is free again.
        drop(first.take());
        for _ in 1..MAX_PAIRINGS {
            let mut next = None;
            offer(&ipc, &fake, &ours.public, &mut next).await;
        }
        // The sixth within a minute, even with none open.
        assert_eq!(
            run(&ipc, &fake, pair_op(&ours.public, "u1"), &mut None).await,
            Err(ErrorCode::Busy)
        );
        tokio::time::sleep(PAIRING_WINDOW).await;
        let mut same = None;
        offer(&ipc, &fake, &ours.public, &mut same).await;
        let reads = fake.keyring_reads.load(Ordering::Relaxed);
        assert_eq!(
            run(&ipc, &fake, pair_op(&ours.public, "u1"), &mut None).await,
            Err(ErrorCode::Busy)
        );
        // Refused before the keyring is read.
        assert_eq!(fake.keyring_reads.load(Ordering::Relaxed), reads);
        assert!(fake.asked().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_second_start_on_the_same_connection_is_busy_and_keeps_the_first() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let ours = generate_key_pair().unwrap();
        let mut pairing = None;
        let (_, commitment) = offer(&ipc, &fake, &ours.public, &mut pairing).await;
        assert_eq!(
            run(&ipc, &fake, pair_op(&ours.public, "u1"), &mut pairing).await,
            Err(ErrorCode::Busy)
        );
        // The first goes on with the nonce it committed to.
        let Ok(Reply::Reveal { nonce }) = run(&ipc, &fake, reveal(&[4; 32]), &mut pairing).await
        else {
            panic!("no reveal");
        };
        assert_eq!(
            Sha256::digest(B64.decode(nonce).unwrap()).to_vec(),
            commitment
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_pairing_gives_up_its_slot_and_its_dialog_after_three_minutes() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let ours = generate_key_pair().unwrap();
        // Held by a connection that stays (a `hello` now and then).
        let mut held = None;
        offer(&ipc, &fake, &ours.public, &mut held).await;
        tokio::time::sleep(PAIRING_TIMEOUT - Duration::from_secs(1)).await;
        assert_eq!(
            run(&ipc, &fake, pair_op(&ours.public, "u1"), &mut None).await,
            Err(ErrorCode::Busy)
        );
        tokio::time::sleep(Duration::from_secs(1)).await;
        // Free for another connection; the old one's next step is refused.
        let mut next = None;
        offer(&ipc, &fake, &ours.public, &mut next).await;
        assert_eq!(
            run(&ipc, &fake, reveal(&[4; 32]), &mut held).await,
            Err(ErrorCode::Denied)
        );
        drop(held);
        // The old one going does not free the new one's slot.
        assert_eq!(
            run(&ipc, &fake, pair_op(&ours.public, "u1"), &mut None).await,
            Err(ErrorCode::Busy)
        );

        // Revealed 30 s before its end, the extension never asking for the
        // answer: the dialog ends with the pairing, not 60 s later.
        tokio::time::sleep(PAIRING_TIMEOUT - Duration::from_secs(30)).await;
        assert!(run(&ipc, &fake, reveal(&[4; 32]), &mut next).await.is_ok());
        asked(&fake, 0).await;
        tokio::time::sleep(Duration::from_secs(28)).await;
        assert!(!ipc.pending.is_empty(), "the dialog shows");
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert!(ipc.pending.is_empty(), "the dialog ended");
        assert_eq!(
            run(&ipc, &fake, Op::ExtensionPaired, &mut next).await,
            Err(ErrorCode::Denied)
        );
        let mut third = None;
        offer(&ipc, &fake, &ours.public, &mut third).await;
    }

    #[tokio::test(start_paused = true)]
    async fn the_extensions_ops_need_the_switch_the_account_unlocked_and_a_keyring() {
        let ours = generate_key_pair().unwrap();
        let fake = Arc::new(Fake::default());
        let ipc = unlocked();
        ipc.extension.store(false, Ordering::Relaxed);
        for op in [
            pair_op(&ours.public, "u1"),
            unlock_op(&ours.public, &[4; 32], "u1"),
        ] {
            assert_eq!(
                run(&ipc, &fake, op, &mut None).await,
                Err(ErrorCode::Denied)
            );
        }
        let ipc = Arc::new(Ipc::serving());
        for (account, error) in [
            (None, ErrorCode::Locked),
            (account("u1", false), ErrorCode::Locked),
            (account("u2", true), ErrorCode::NotFound),
        ] {
            ipc.set_account(account);
            for op in [
                pair_op(&ours.public, "u1"),
                unlock_op(&ours.public, &[4; 32], "u1"),
            ] {
                assert_eq!(run(&ipc, &fake, op, &mut None).await, Err(error));
            }
        }
        let no_keyring = Arc::new(Fake {
            no_keyring: true,
            ..Fake::default()
        });
        let ipc = unlocked();
        for op in [
            pair_op(&ours.public, "u1"),
            unlock_op(&ours.public, &[4; 32], "u1"),
        ] {
            assert_eq!(
                run(&ipc, &no_keyring, op, &mut None).await,
                Err(ErrorCode::Unsupported)
            );
        }
        // Without a keyring the slot is free again.
        offer(&ipc, &fake, &ours.public, &mut None).await;
        // Not a key.
        let op = Op::ExtensionUnlock {
            public_key: "short".into(),
            nonce: b64(&[4; 32]),
            server: SERVER.into(),
            user_id: "u1".into(),
        };
        assert_eq!(
            run(&ipc, &fake, op, &mut None).await,
            Err(ErrorCode::BadRequest)
        );
        assert!(fake.asked().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn unlock_wraps_the_account_key_to_the_extension_bound_to_its_nonce() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let ours = generate_key_pair().unwrap();
        let account_key = [7u8; 32];
        let task = {
            let (ipc, fake) = (ipc.clone(), fake.clone());
            let op = unlock_op(&ours.public, &[1; 32], "u1");
            tokio::spawn(async move { run(&ipc, &fake, op, &mut None).await })
        };
        let request = asked(&fake, 0).await;
        assert_eq!(request.op, "extension.unlock");
        assert_eq!(request.public_key, Some(b64(&ours.public)));
        ipc.answer(
            request.request_id,
            serde_json::from_value(serde_json::json!({ "accountKey": b64(&account_key) })).unwrap(),
        );
        let Ok(Reply::Unlock { envelope }) = task.await.unwrap() else {
            panic!("no envelope");
        };
        let app = public_key_of(&PAIRING_KEY);
        let open = |user: &str, nonce: u8, sender: &[u8; 32]| {
            unwrap_key_from(
                &envelope,
                &ours.private,
                sender,
                &aad::extension_unlock(SERVER, user, &[nonce; 32]),
            )
        };
        assert_eq!(*open("u1", 1, &app).unwrap(), account_key);
        // Replayed for a later request, another account, another sender.
        assert!(open("u1", 2, &app).is_err());
        assert!(open("u2", 1, &app).is_err());
        assert!(open("u1", 1, &generate_key_pair().unwrap().public).is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn unlock_hands_on_the_frontends_refusal_and_ends_with_a_lock() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let ours = generate_key_pair().unwrap();
        let spawn = || {
            let (ipc, fake) = (ipc.clone(), fake.clone());
            let op = unlock_op(&ours.public, &[1; 32], "u1");
            tokio::spawn(async move { run(&ipc, &fake, op, &mut None).await })
        };
        // Not paired (the frontend knows the pairings).
        let task = spawn();
        let request = asked(&fake, 0).await;
        ipc.answer(
            request.request_id,
            serde_json::from_value(serde_json::json!({ "error": "not_found" })).unwrap(),
        );
        assert_eq!(task.await.unwrap(), Err(ErrorCode::NotFound));
        // An answer without a key.
        let task = spawn();
        let request = asked(&fake, 1).await;
        ipc.answer(request.request_id, Default::default());
        assert_eq!(task.await.unwrap(), Err(ErrorCode::Denied));
        // Locked while the dialog shows.
        let task = spawn();
        asked(&fake, 2).await;
        ipc.set_account(account("u1", false));
        assert_eq!(task.await.unwrap(), Err(ErrorCode::Locked));
    }

    #[tokio::test(start_paused = true)]
    async fn lock_is_answered_when_the_app_locks_or_the_account_goes() {
        let fake = Arc::new(Fake::default());
        let lock = |user: &str| Op::ExtensionLock {
            server: SERVER.into(),
            user_id: user.into(),
        };
        for change in [account("u1", false), account("u2", true), None] {
            let ipc = unlocked();
            let task = {
                let (ipc, fake) = (ipc.clone(), fake.clone());
                let op = lock("u1");
                tokio::spawn(async move { run(&ipc, &fake, op, &mut None).await })
            };
            tokio::time::sleep(Duration::from_secs(3600)).await;
            assert!(!task.is_finished(), "waits while unlocked");
            // A sync of the same account changes nothing.
            ipc.set_account(account("u1", true));
            tokio::time::sleep(Duration::from_millis(10)).await;
            assert!(!task.is_finished());
            ipc.set_account(change);
            assert_eq!(task.await.unwrap(), Ok(Reply::Locked { locked: true }));
        }
        // Already locked or another account: at once.
        let ipc = Arc::new(Ipc::serving());
        ipc.set_account(account("u2", true));
        assert_eq!(
            run(&ipc, &fake, lock("u1"), &mut None).await,
            Ok(Reply::Locked { locked: true })
        );
        assert!(fake.asked().is_empty());
    }
}
