//! One `list` or `read`: refused at once while locked, else asked of the
//! frontend in turn.
//!
//! - Locked (or no account): `locked` at once, without a dialog and without
//!   bringing the window forward (unlike the agent): integration clients
//!   poll and tell the user to unlock.
//! - Dialogs come one after another in arrival order (the app's one queue,
//!   shared with the SSH agent: never two dialogs at once). A request
//!   that did not get its turn within [`WAIT`] of arriving, or that finds
//!   [`local_listen::MAX_QUEUED`] others waiting, is `denied`.
//! - The frontend decides and answers: it keeps the grants ("Bis zum
//!   Sperren" per program and op, for `read` per item; never for a `read`
//!   with a `purpose`, which the CLI's MCP server sends), shows the dialog,
//!   and hands over the refs or the one value, or an error (`not_found`,
//!   `unsupported`, `denied`, `locked`). No answer within [`WAIT`] is
//!   `denied`; a lock or another account meanwhile is `locked` or `denied`.
//! - A request belongs to the unlock it came in under: one that waited
//!   while the vault locked (and unlocked again) or another account was
//!   connected is `locked` or `denied` (`AccountChanged`), never asked
//!   again.
//! - `read` hands out a value only of a field type in [`READABLE`] and in
//!   that type's form ([`in_form`]): a `passkey`, a type this version does
//!   not know, or a `totp` or `sshKey` value that is not a code or a public
//!   key is `unsupported`.

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use desktop_ipc::{ErrorCode, Op, Reply};
use tokio::time::{Instant, timeout};
use wirevault_core::crypto::Secret32;

use super::extension::{self, Proposal};
use super::{Answer, Ipc, Request};
use crate::listen::Peer;

pub const WAIT: Duration = Duration::from_secs(60);

/// The field types `read` hands out: the core's template field types. Not
/// `passkey`, nor a type of a later version (its value may be a secret this
/// version cannot tell).
const READABLE: [&str; 15] = [
    "text",
    "concealed",
    "url",
    "email",
    "phone",
    "number",
    "multiline",
    "totp",
    "reference",
    "date",
    "monthYear",
    "boolean",
    "select",
    "address",
    "sshKey",
];

/// Whether `value` has the form `read` hands out for `kind`: a `totp` its
/// current code (6 to 8 digits), an `sshKey` its OpenSSH public key (or
/// nothing); never the secret behind them, should the frontend send it.
fn in_form(kind: &str, value: &str) -> bool {
    match kind {
        "totp" => (6..=8).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_digit()),
        "sshKey" => value.is_empty() || wirevault_core::ssh::agent_public_blob(value).is_ok(),
        _ => true,
    }
}

/// What the socket needs of the app: its window, and the keyring for the
/// pairing key of the extension's ops.
pub trait Frontend: Send + Sync + 'static {
    /// Sends `ipc://request`.
    fn ask(&self, request: &Request);
    /// The app's pairing key for this account, made on first use; `None`
    /// without a keyring.
    fn pairing_key(&self, server: &str, user_id: &str) -> Option<Secret32>;
}

pub async fn handle(
    ipc: &Arc<Ipc>,
    frontend: &Arc<dyn Frontend>,
    process: &Peer,
    op: Op,
    pairing: &mut Option<Proposal>,
) -> Result<Reply, ErrorCode> {
    let (item_id, field_id, purpose) = match op {
        Op::Hello { .. } => return Ok(ipc.hello()),
        Op::List => (None, None, None),
        Op::Read {
            item_id,
            field_id,
            purpose,
        } => (Some(item_id), Some(field_id), purpose),
        op => return extension::handle(ipc, frontend, process, op, pairing).await,
    };
    // Only the extension's ops are switched on.
    if !ipc.generic.load(Ordering::Relaxed) {
        return Err(ErrorCode::Denied);
    }
    let read = item_id.is_some();
    let answer = ask(
        ipc,
        &**frontend,
        Request {
            op: if read { "read" } else { "list" },
            item_id,
            field_id,
            process: process.clone(),
            purpose,
            ..Request::default()
        },
    )
    .await?;
    match answer {
        Answer {
            items: Some(items), ..
        } if !read => Ok(Reply::List { items }),
        Answer {
            value: Some(value),
            kind,
            ..
        } if read => match kind {
            Some(kind) if READABLE.contains(&kind.as_str()) && in_form(&kind, &value) => {
                Ok(Reply::Read { value })
            }
            _ => Err(ErrorCode::Unsupported),
        },
        _ => Err(ErrorCode::Denied),
    }
}

/// Asks the frontend about `request` in turn: refused at once while
/// locked, `denied` without a turn or an answer within [`WAIT`],
/// `AccountChanged` once the unlock it came in under has ended (a lock
/// and an unlock, another account), the frontend's error as it is.
pub async fn ask(
    ipc: &Ipc,
    frontend: &dyn Frontend,
    mut request: Request,
) -> Result<Answer, ErrorCode> {
    let epoch = ipc.unlocked()?;
    // Locked now: `locked`; unlocked again or another account since.
    let still = || match ipc.unlocked()? {
        now if now == epoch => Ok(()),
        _ => Err(ErrorCode::AccountChanged),
    };
    let deadline = Instant::now() + WAIT;
    let _turn = ipc.queue.turn(deadline).await.ok_or(ErrorCode::Denied)?;
    if Instant::now() >= deadline {
        return Err(ErrorCode::Denied);
    }
    still()?;
    let (request_id, mut answer) = ipc.pending.register();
    request.request_id = request_id;
    frontend.ask(&request);
    let answer = match timeout(WAIT, &mut answer.0).await {
        Ok(Ok(answer)) => answer,
        Err(_) => return Err(ErrorCode::Denied),
        // Dropped: a lock or another account.
        Ok(Err(_)) => return still().and(Err(ErrorCode::Denied)),
    };
    still()?;
    match answer.error {
        Some(error) => Err(error),
        None => Ok(answer),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::ipc::Account;
    use crate::listen::MAX_QUEUED;
    use std::sync::atomic::AtomicUsize;
    use std::sync::{Arc, Mutex};

    /// Records what the socket asks; answers only when told. Its pairing
    /// key is [`PAIRING_KEY`], or none (`no_keyring`).
    #[derive(Default)]
    pub struct Fake {
        pub asked: Mutex<Vec<Request>>,
        pub no_keyring: bool,
        pub keyring_reads: AtomicUsize,
    }

    pub const PAIRING_KEY: [u8; 32] = [9; 32];

    impl Frontend for Fake {
        fn ask(&self, request: &Request) {
            self.asked.lock().unwrap().push(request.clone());
        }

        fn pairing_key(&self, _server: &str, _user_id: &str) -> Option<Secret32> {
            self.keyring_reads.fetch_add(1, Ordering::Relaxed);
            (!self.no_keyring).then(|| PAIRING_KEY.into())
        }
    }

    impl Ipc {
        /// With `list` and `read` and the extension's ops switched on.
        pub fn serving() -> Self {
            let ipc = Self::default();
            ipc.generic.store(true, Ordering::Relaxed);
            ipc.extension.store(true, Ordering::Relaxed);
            ipc
        }
    }

    impl Fake {
        pub fn asked(&self) -> Vec<Request> {
            self.asked.lock().unwrap().clone()
        }
    }

    pub fn account(user: &str, unlocked: bool) -> Option<Account> {
        Some(Account {
            server: "https://vault.example".into(),
            user_id: user.into(),
            unlocked,
        })
    }

    pub fn value(text: &str) -> Answer {
        Answer {
            value: Some(text.to_string().into()),
            kind: Some("concealed".into()),
            ..Answer::default()
        }
    }

    pub fn error(error: ErrorCode) -> Answer {
        Answer {
            error: Some(error),
            ..Answer::default()
        }
    }

    type Task = tokio::task::JoinHandle<Result<Reply, ErrorCode>>;

    fn read(ipc: &Arc<Ipc>, fake: &Arc<Fake>, item: &str) -> Task {
        read_for(ipc, fake, item, None)
    }

    fn read_for(ipc: &Arc<Ipc>, fake: &Arc<Fake>, item: &str, purpose: Option<&str>) -> Task {
        let (ipc, fake) = (ipc.clone(), fake.clone());
        let op = Op::Read {
            item_id: item.into(),
            field_id: "password".into(),
            purpose: purpose.map(str::to_owned),
        };
        let frontend: Arc<dyn Frontend> = fake;
        tokio::spawn(async move { handle(&ipc, &frontend, &Peer::default(), op, &mut None).await })
    }

    async fn settle() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    fn unlocked() -> Arc<Ipc> {
        let ipc = Arc::new(Ipc::serving());
        ipc.set_account(account("u1", true));
        ipc
    }

    #[tokio::test(start_paused = true)]
    async fn requests_get_one_dialog_after_another_and_60_s_each() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let tasks: Vec<Task> = (0..3)
            .map(|i| read(&ipc, &fake, &format!("i{i}")))
            .collect();
        for i in 0..3 {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let asked = fake.asked();
            assert_eq!(asked.len(), i + 1, "one dialog at a time");
            assert_eq!(asked[i].item_id.as_deref(), Some(&*format!("i{i}")));
            ipc.answer(asked[i].request_id, value(&format!("v{i}")));
            settle().await;
        }
        for (i, task) in tasks.into_iter().enumerate() {
            assert_eq!(
                task.await.unwrap(),
                Ok(Reply::Read {
                    value: format!("v{i}").into()
                })
            );
        }
        // Unanswered: denied after 60 s; the next one in the queue never
        // shows (its own 60 s ran out too).
        let tasks: Vec<Task> = (0..2).map(|_| read(&ipc, &fake, "i")).collect();
        tokio::time::sleep(Duration::from_secs(59)).await;
        assert!(tasks.iter().all(|t| !t.is_finished()));
        tokio::time::sleep(Duration::from_secs(2)).await;
        for task in tasks {
            assert_eq!(task.await.unwrap(), Err(ErrorCode::Denied));
        }
        assert_eq!(fake.asked().len(), 4);
        assert!(ipc.pending.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn the_agent_and_the_socket_share_one_dialog_at_a_time() {
        use crate::agent::approvals::{
            sign,
            tests::{Fake as AgentFake, blob, fixture, offer},
        };
        use crate::agent::{Agent, Via};
        use wirevault_core::ssh::agent_verify;
        const ED: &str = "openssh_ed25519";
        let dialogs = Arc::new(crate::listen::Queue::default());
        let (agent, agent_fake) = (
            Arc::new(Agent::with_dialogs(dialogs.clone())),
            Arc::new(AgentFake::default()),
        );
        agent.offer(Some(vec![offer(ED)]));
        let ipc = Arc::new(Ipc::with_dialogs(dialogs));
        ipc.generic.store(true, Ordering::Relaxed);
        ipc.set_account(account("u1", true));
        let fake = Arc::new(Fake::default());

        // The agent asks first, the socket a moment later.
        let signing = {
            let (agent, fake) = (agent.clone(), agent_fake.clone());
            tokio::spawn(async move {
                let blob = blob(ED);
                sign(
                    &agent,
                    &*fake,
                    &Peer::default(),
                    Via::default(),
                    &blob,
                    b"x",
                    0,
                )
                .await
            })
        };
        settle().await;
        let reading = read(&ipc, &fake, "i1");
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert_eq!(agent_fake.asked.lock().unwrap().len(), 1);
        assert!(fake.asked().is_empty(), "the second waits");
        assert!(!reading.is_finished());

        // The agent's answer reaches the agent; then the socket's dialog.
        let request_id = agent_fake.asked.lock().unwrap()[0].request_id;
        agent.answer(request_id, Some(zeroize::Zeroizing::new(fixture(ED))));
        let signature = signing.await.unwrap().expect("signed");
        assert!(agent_verify(&blob(ED), b"x", &signature));
        settle().await;
        assert_eq!(fake.asked().len(), 1);
        ipc.answer(fake.asked()[0].request_id, value("v"));
        assert_eq!(
            reading.await.unwrap(),
            Ok(Reply::Read {
                value: "v".to_string().into()
            })
        );
        assert_eq!(agent_fake.asked.lock().unwrap().len(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn the_purpose_of_a_read_reaches_the_frontend() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let tasks = [
            read_for(&ipc, &fake, "i1", Some("mcp")),
            read(&ipc, &fake, "i2"),
        ];
        for i in 0..2 {
            settle().await;
            ipc.answer(fake.asked()[i].request_id, value("v"));
        }
        for task in tasks {
            assert!(task.await.unwrap().is_ok());
        }
        let sent: Vec<serde_json::Value> = fake
            .asked()
            .iter()
            .map(|r| serde_json::to_value(r).unwrap())
            .collect();
        assert_eq!(sent[0]["purpose"], "mcp");
        assert!(sent[1].get("purpose").is_none(), "{}", sent[1]);
    }

    #[tokio::test(start_paused = true)]
    async fn more_than_16_waiting_requests_are_denied_at_once() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let tasks: Vec<Task> = (0..=MAX_QUEUED).map(|_| read(&ipc, &fake, "i")).collect();
        settle().await;
        let refused = read(&ipc, &fake, "i");
        settle().await;
        assert!(refused.is_finished());
        assert_eq!(refused.await.unwrap(), Err(ErrorCode::Denied));
        assert_eq!(fake.asked().len(), 1);
        for i in 0..=MAX_QUEUED {
            ipc.answer(fake.asked()[i].request_id, value("v"));
            settle().await;
        }
        for task in tasks {
            assert!(task.await.unwrap().is_ok());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_lock_or_another_account_ends_the_open_dialog_and_the_queue() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let tasks: Vec<Task> = (0..2).map(|_| read(&ipc, &fake, "i")).collect();
        settle().await;
        ipc.set_account(account("u1", false));
        settle().await;
        for task in tasks {
            assert_eq!(task.await.unwrap(), Err(ErrorCode::Locked));
        }
        assert_eq!(fake.asked().len(), 1);
        // The old answer is useless after the lock.
        ipc.set_account(account("u1", true));
        ipc.answer(fake.asked()[0].request_id, value("late"));
        assert!(ipc.pending.is_empty());

        // Another account, unlocked: the request of the old one is denied
        // as an account change.
        let task = read(&ipc, &fake, "i");
        settle().await;
        ipc.set_account(account("u2", true));
        assert_eq!(task.await.unwrap(), Err(ErrorCode::AccountChanged));
        // The same account again (a sync): nothing ends.
        let task = read(&ipc, &fake, "i");
        settle().await;
        ipc.set_account(account("u2", true));
        ipc.answer(fake.asked().last().unwrap().request_id, value("v"));
        assert!(task.await.unwrap().is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn a_request_waiting_under_one_account_is_never_asked_under_another() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        // The first shows its dialog, the second waits for its turn.
        let tasks: Vec<Task> = (0..2).map(|_| read(&ipc, &fake, "i")).collect();
        settle().await;
        assert_eq!(fake.asked().len(), 1);
        // Locked and another account unlocked before either got an answer.
        ipc.set_account(account("u1", false));
        ipc.set_account(account("u2", true));
        settle().await;
        for task in tasks {
            assert_eq!(task.await.unwrap(), Err(ErrorCode::AccountChanged));
        }
        assert_eq!(fake.asked().len(), 1, "u2 never sees u1's request");

        // Switched straight to another account (no lock between): the same.
        let tasks: Vec<Task> = (0..2).map(|_| read(&ipc, &fake, "i")).collect();
        settle().await;
        ipc.set_account(account("u3", true));
        settle().await;
        for task in tasks {
            assert_eq!(task.await.unwrap(), Err(ErrorCode::AccountChanged));
        }
        assert_eq!(fake.asked().len(), 2);
        // An answer given just before the switch, taken up only after it:
        // it goes nowhere.
        let task = read(&ipc, &fake, "i");
        settle().await;
        let asked = fake.asked().last().unwrap().clone();
        ipc.answer(asked.request_id, value("u3's value"));
        ipc.set_account(account("u4", true));
        assert_eq!(task.await.unwrap(), Err(ErrorCode::AccountChanged));
    }

    #[tokio::test(start_paused = true)]
    async fn a_lock_and_an_unlock_as_the_same_account_end_every_waiting_request() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        // The first shows its dialog, the second waits for its turn.
        let tasks: Vec<Task> = (0..2).map(|_| read(&ipc, &fake, "i")).collect();
        settle().await;
        assert_eq!(fake.asked().len(), 1);
        // Locked and unlocked again before either task runs again.
        ipc.set_account(account("u1", false));
        ipc.set_account(account("u1", true));
        settle().await;
        for task in tasks {
            assert_eq!(task.await.unwrap(), Err(ErrorCode::AccountChanged));
        }
        assert_eq!(fake.asked().len(), 1, "not asked again after the unlock");
        // A request after the unlock is asked as usual.
        let task = read(&ipc, &fake, "i");
        settle().await;
        ipc.answer(fake.asked().last().unwrap().request_id, value("v"));
        assert!(task.await.unwrap().is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn read_hands_out_only_known_field_types_in_their_form() {
        const PUBLIC: &str = "ssh-ed25519 \
            AAAAC3NzaC1lZDI1NTE5AAAAIONc50ltj9f9vdxjumloR5lity09xHGKJuDPTy37mpyr deploy";
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        for (kind, text, want) in [
            (Some("concealed"), "v", true),
            (Some("address"), "v", true),
            (Some("totp"), "123456", true),
            (Some("totp"), "12345678", true),
            (Some("sshKey"), PUBLIC, true),
            // An SSH key without a public key.
            (Some("sshKey"), "", true),
            // A frontend that would hand out the secret behind a code or a
            // public key.
            (Some("totp"), "JBSWY3DPEHPK3PXP", false),
            (
                Some("totp"),
                "otpauth://totp/x?secret=JBSWY3DPEHPK3PXP",
                false,
            ),
            (Some("totp"), "12345", false),
            (Some("totp"), "123456789", false),
            (
                Some("sshKey"),
                "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE=\n-----END OPENSSH PRIVATE KEY-----\n",
                false,
            ),
            (Some("sshKey"), "ssh-ed25519 not-base64", false),
            (Some("passkey"), "v", false),
            (Some("x-later"), "v", false),
            (Some(""), "v", false),
            (None, "v", false),
        ] {
            let task = read(&ipc, &fake, "i");
            settle().await;
            let answer = Answer {
                kind: kind.map(str::to_owned),
                ..value(text)
            };
            ipc.answer(fake.asked().last().unwrap().request_id, answer);
            let got = task.await.unwrap();
            if want {
                assert_eq!(
                    got,
                    Ok(Reply::Read {
                        value: text.to_string().into()
                    }),
                    "{kind:?} {text:?}"
                );
            } else {
                assert_eq!(got, Err(ErrorCode::Unsupported), "{kind:?} {text:?}");
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn list_and_read_are_denied_while_only_the_extension_is_switched_on() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        ipc.generic.store(false, Ordering::Relaxed);
        assert_eq!(
            read(&ipc, &fake, "i").await.unwrap(),
            Err(ErrorCode::Denied)
        );
        let frontend: Arc<dyn Frontend> = fake.clone();
        let list = handle(&ipc, &frontend, &Peer::default(), Op::List, &mut None).await;
        assert_eq!(list, Err(ErrorCode::Denied));
        assert!(fake.asked().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn the_frontends_answer_must_fit_the_op() {
        let (ipc, fake) = (unlocked(), Arc::new(Fake::default()));
        let task = read(&ipc, &fake, "i");
        settle().await;
        let items = Answer {
            items: Some(vec![]),
            ..Answer::default()
        };
        ipc.answer(fake.asked()[0].request_id, items);
        assert_eq!(task.await.unwrap(), Err(ErrorCode::Denied));
        let task = read(&ipc, &fake, "i");
        settle().await;
        ipc.answer(fake.asked()[1].request_id, Answer::default());
        assert_eq!(task.await.unwrap(), Err(ErrorCode::Denied));
    }
}
