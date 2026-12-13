//! The browser extension's ops, which reach the socket through the native
//! messaging host (`native_messaging/`). Only while "Mit der
//! Browser-Extension zusammenarbeiten" is on (else `denied`), only unlocked
//! (`locked`) and only for the connected account (`not_found`).
//!
//! - Pairing, two requests on one connection, so that neither side can pick
//!   its nonce after seeing the other's (no grinding a matching code):
//!   1. `extension.pair { publicKey, commitment = SHA-256(nonceE), label,
//!      server, userId }` → `{ publicKey: app's pairing key, nonce: nonceD }`.
//!   2. `extension.paired { nonce: nonceE }`: checked against the
//!      commitment, then the dialog shows the code
//!      `pairing_code(keyE, keyD, nonceE || nonceD)`, which the extension
//!      shows too; `{ paired: true }` once the user confirms there.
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

use std::sync::atomic::Ordering;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use desktop_ipc::{ErrorCode, Op, Reply};
use sha2::{Digest, Sha256};
use wirevault_core::crypto::{aad, pairing_code, public_key_of, wrap_key_from};
use zeroize::Zeroizing;

use super::approvals::{Frontend, ask};
use super::{Ipc, Request};
use crate::listen::Peer;

/// A pairing between its two requests.
pub struct Proposal {
    server: String,
    user_id: String,
    label: String,
    extension: [u8; 32],
    commitment: [u8; 32],
    key: [u8; 32],
    nonce: [u8; 32],
}

pub async fn handle(
    ipc: &Ipc,
    frontend: &dyn Frontend,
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
            commitment,
            label,
            server,
            user_id,
        } => {
            // A new pairing replaces one begun before on this connection.
            *pairing = None;
            ipc.serves(&server, &user_id)?;
            let (extension, commitment) = (decode(&public_key)?, decode(&commitment)?);
            let private = frontend
                .pairing_key(&server, &user_id)
                .ok_or(ErrorCode::Unsupported)?;
            let mut nonce = [0u8; 32];
            getrandom::fill(&mut nonce).map_err(|_| ErrorCode::Denied)?;
            let key = public_key_of(&private);
            *pairing = Some(Proposal {
                server,
                user_id,
                label,
                extension,
                commitment,
                key,
                nonce,
            });
            Ok(Reply::Pair {
                public_key: B64.encode(key),
                nonce: B64.encode(nonce),
            })
        }
        Op::ExtensionPaired { nonce } => {
            // Used up either way: a second guess needs a new pairing.
            let proposal = pairing.take().ok_or(ErrorCode::BadRequest)?;
            let theirs = decode(&nonce)?;
            if Sha256::digest(theirs).as_slice() != proposal.commitment {
                return Err(ErrorCode::Denied);
            }
            ipc.serves(&proposal.server, &proposal.user_id)?;
            let mut both = theirs.to_vec();
            both.extend_from_slice(&proposal.nonce);
            let code = pairing_code(&proposal.extension, &proposal.key, &both);
            let request = Request {
                op: "extension.pair",
                process: process.clone(),
                public_key: Some(B64.encode(proposal.extension)),
                label: Some(proposal.label),
                code: Some(code),
                ..Request::default()
            };
            match ask(ipc, frontend, request).await?.paired {
                Some(true) => Ok(Reply::Paired { paired: true }),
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
            let answer = ask(ipc, frontend, request).await?;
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
        ipc: &Ipc,
        fake: &Fake,
        op: Op,
        pairing: &mut Option<Proposal>,
    ) -> Result<Reply, ErrorCode> {
        dispatch(ipc, fake, &Peer::default(), op, pairing).await
    }

    fn pair_op(public: &[u8; 32], nonce: &[u8; 32], user: &str) -> Op {
        Op::ExtensionPair {
            public_key: b64(public),
            commitment: b64(&Sha256::digest(nonce)),
            label: "Firefox".into(),
            server: SERVER.into(),
            user_id: user.into(),
        }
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
    async fn pairing_shows_the_same_code_and_needs_the_users_confirmation() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let ours = generate_key_pair().unwrap();
        let nonce = [4u8; 32];
        let mut pairing = None;
        let Ok(Reply::Pair {
            public_key,
            nonce: theirs,
        }) = run(
            &ipc,
            &fake,
            pair_op(&ours.public, &nonce, "u1"),
            &mut pairing,
        )
        .await
        else {
            panic!("no pair reply");
        };
        let app: [u8; 32] = B64.decode(public_key).unwrap().try_into().unwrap();
        assert_eq!(app, public_key_of(&PAIRING_KEY));
        assert!(fake.asked().is_empty(), "the dialog waits for the nonce");
        // What the extension computes on its side.
        let mut both = nonce.to_vec();
        both.extend(B64.decode(theirs).unwrap());
        let code = pairing_code(&ours.public, &app, &both);

        let task = {
            let (ipc, fake) = (ipc.clone(), fake.clone());
            let op = Op::ExtensionPaired { nonce: b64(&nonce) };
            tokio::spawn(async move { run(&ipc, &fake, op, &mut pairing).await })
        };
        let request = asked(&fake, 0).await;
        assert_eq!(request.op, "extension.pair");
        assert_eq!(request.code.as_deref(), Some(&*code));
        assert_eq!(request.label.as_deref(), Some("Firefox"));
        assert_eq!(request.public_key, Some(b64(&ours.public)));
        ipc.answer(
            request.request_id,
            serde_json::from_value(serde_json::json!({ "paired": true })).unwrap(),
        );
        assert_eq!(task.await.unwrap(), Ok(Reply::Paired { paired: true }));
    }

    #[tokio::test(start_paused = true)]
    async fn pairing_is_refused_without_confirmation_or_with_another_nonce() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let ours = generate_key_pair().unwrap();
        // The second step alone.
        let paired = |n: [u8; 32]| Op::ExtensionPaired { nonce: b64(&n) };
        assert_eq!(
            run(&ipc, &fake, paired([4; 32]), &mut None).await,
            Err(ErrorCode::BadRequest)
        );
        // A nonce that is not the committed one: no dialog.
        let mut pairing = None;
        assert!(
            run(
                &ipc,
                &fake,
                pair_op(&ours.public, &[4; 32], "u1"),
                &mut pairing
            )
            .await
            .is_ok()
        );
        assert_eq!(
            run(&ipc, &fake, paired([5; 32]), &mut pairing).await,
            Err(ErrorCode::Denied)
        );
        assert!(fake.asked().is_empty());
        // The pairing is used up either way.
        assert_eq!(
            run(&ipc, &fake, paired([4; 32]), &mut pairing).await,
            Err(ErrorCode::BadRequest)
        );
        // Refused in the dialog.
        let mut pairing = None;
        run(
            &ipc,
            &fake,
            pair_op(&ours.public, &[4; 32], "u1"),
            &mut pairing,
        )
        .await
        .unwrap();
        let task = {
            let (ipc, fake) = (ipc.clone(), fake.clone());
            tokio::spawn(async move { run(&ipc, &fake, paired([4; 32]), &mut pairing).await })
        };
        let request = asked(&fake, 0).await;
        ipc.answer(
            request.request_id,
            serde_json::from_value(serde_json::json!({ "error": "denied" })).unwrap(),
        );
        assert_eq!(task.await.unwrap(), Err(ErrorCode::Denied));
    }

    #[tokio::test(start_paused = true)]
    async fn the_extensions_ops_need_the_switch_the_account_unlocked_and_a_keyring() {
        let ours = generate_key_pair().unwrap();
        let fake = Arc::new(Fake::default());
        let ipc = unlocked();
        ipc.extension.store(false, Ordering::Relaxed);
        for op in [
            pair_op(&ours.public, &[4; 32], "u1"),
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
                pair_op(&ours.public, &[4; 32], "u1"),
                unlock_op(&ours.public, &[4; 32], "u1"),
            ] {
                assert_eq!(run(&ipc, &fake, op, &mut None).await, Err(error));
            }
        }
        let no_keyring = Fake {
            no_keyring: true,
            ..Fake::default()
        };
        let ipc = unlocked();
        for op in [
            pair_op(&ours.public, &[4; 32], "u1"),
            unlock_op(&ours.public, &[4; 32], "u1"),
        ] {
            assert_eq!(
                run(&ipc, &no_keyring, op, &mut None).await,
                Err(ErrorCode::Unsupported)
            );
        }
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
