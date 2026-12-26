//! The local socket for desktop integration (the CLI, WireTerm): off until
//! switched on in the settings. Protocol and framing: `crates/desktop-ipc`.
//!
//! Rust holds no vault data. The frontend says who is connected and whether
//! the vault is unlocked; `list` and `read` go to it, and it answers with the
//! refs or the one value after the user's approval (`approvals.rs`).
//!
//! - `ipc_account({ server, userId, unlocked } | null)`: on every change;
//!   `hello` answers from it. A lock or another account ends every waiting
//!   request.
//! - `ipc://request { requestId, op, itemId, fieldId, process, purpose? }`:
//!   `op` is `list` or `read` (`itemId`, `fieldId` and the client's
//!   `purpose`, e.g. `mcp`, only for `read`).
//! - `ipc_answer(requestId, answer)`: `answer` is `{ items }` for `list`
//!   (refs only: a value in them is dropped, [`Ref`] has no place for one),
//!   `{ value, type }` for `read` (the field's type: only known types go
//!   out, `approvals.rs`), or `{ error }`. The value is wiped once written.
//! - `ipc_enable(on) -> { running, address, error }`; `ipc_show()` brings
//!   the window forward for a dialog.
//!
//! The browser extension (through the native messaging host, `extension.*`
//! ops, `extension.rs`) has a switch of its own: `ipc_extension(on)` runs the
//! same listener, but `list` and `read` stay `denied` unless `ipc_enable`
//! switched them on too. `extension.pair` and `extension.unlock` reach the
//! frontend as `ipc://request` with `publicKey`, and for pairing `label` and
//! `code`; it answers `{ paired: true }` or `{ accountKey }` (base64url),
//! which Rust wraps to the extension and wipes. `extension_forget(server,
//! userId)` deletes the account's pairing key from the keyring.

mod approvals;
mod extension;
pub(crate) mod listener;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use desktop_ipc::{ErrorCode, MAX_LINE, Ref, Rejected, Reply, Request as Line, Response};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use wirevault_core::crypto::Secret32;
use zeroize::Zeroizing;

pub use approvals::Frontend;

use crate::listen::{self, Peer, Pending, Queue, Status};
use crate::tray::{self, Background};

pub const EVENT_REQUEST: &str = "ipc://request";

/// The connected account, from the frontend.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    server: String,
    user_id: String,
    unlocked: bool,
}

/// `ipc://request`.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    request_id: u64,
    op: &'static str,
    item_id: Option<String>,
    field_id: Option<String>,
    process: Peer,
    /// The `read`'s purpose as the client claims it (`mcp`): no grant until
    /// lock for it.
    #[serde(skip_serializing_if = "Option::is_none")]
    purpose: Option<String>,
    /// The extension's public key (base64url), for `extension.*`.
    #[serde(skip_serializing_if = "Option::is_none")]
    public_key: Option<String>,
    /// What the extension calls itself (its own claim), for pairing.
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    /// The pairing code the extension shows too.
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
}

/// The frontend's answer to one request.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    error: Option<ErrorCode>,
    items: Option<Vec<Ref>>,
    value: Option<Zeroizing<String>>,
    /// The type of the field `value` is of.
    #[serde(rename = "type")]
    kind: Option<String>,
    paired: Option<bool>,
    account_key: Option<Zeroizing<String>>,
}

#[derive(Default)]
pub struct Ipc {
    account: Mutex<Option<Account>>,
    /// Every change of the account (lock, unlock, another account).
    changed: tokio::sync::Notify,
    /// Raised by every lock and every other account: a request belongs to
    /// the unlock it came in under (`approvals::ask`).
    epoch: AtomicU64,
    /// The app's one dialog queue, shared with the SSH agent.
    queue: Arc<Queue>,
    pending: Pending<Answer>,
    running: Mutex<Option<listen::Running>>,
    /// `list` and `read` (the settings' "Desktop-Integration").
    generic: AtomicBool,
    /// `extension.*` ("Mit der Browser-Extension zusammenarbeiten").
    extension: AtomicBool,
    /// The open pairing and the rate limit (`extension.rs`).
    pairings: Mutex<extension::Pairings>,
}

impl Ipc {
    /// A socket whose dialogs wait in `dialogs` (the app's, shared with the
    /// SSH agent).
    pub fn with_dialogs(dialogs: Arc<Queue>) -> Self {
        Self {
            queue: dialogs,
            ..Self::default()
        }
    }

    /// A lock or another account (not a sync of the same one) ends every
    /// waiting request.
    pub fn set_account(&self, account: Option<Account>) {
        let mut current = self.account();
        let same = |a: &Account, b: &Account| a.server == b.server && a.user_id == b.user_id;
        let keeps = match (current.as_ref(), account.as_ref()) {
            (Some(old), Some(new)) => same(old, new) && new.unlocked,
            _ => false,
        };
        if !keeps {
            self.epoch.fetch_add(1, Ordering::Relaxed);
            self.pending.clear();
        }
        *current = account;
        self.changed.notify_waiters();
    }

    /// Unlocked with this account: else `locked`, or `not_found` for
    /// another account.
    fn serves(&self, server: &str, user_id: &str) -> Result<(), ErrorCode> {
        match &*self.account() {
            Some(a) if !a.unlocked => Err(ErrorCode::Locked),
            Some(a) if a.server == server && a.user_id == user_id => Ok(()),
            Some(_) => Err(ErrorCode::NotFound),
            None => Err(ErrorCode::Locked),
        }
    }

    /// Returns once the vault locks or this account is no longer the one
    /// connected (at once if it is not now).
    async fn until_locked(&self, server: &str, user_id: &str) {
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if self.serves(server, user_id).is_err() {
                return;
            }
            changed.await;
        }
    }

    pub fn answer(&self, request_id: u64, answer: Answer) {
        self.pending.answer(request_id, answer);
    }

    fn hello(&self) -> Reply {
        let account = self.account().clone();
        Reply::Hello {
            unlocked: account.as_ref().is_some_and(|a| a.unlocked),
            server: account.as_ref().map(|a| a.server.clone()),
            user_id: account.map(|a| a.user_id),
            integration: self.generic.load(Ordering::Relaxed),
        }
    }

    /// The epoch of the current unlock; `locked` while locked.
    fn unlocked(&self) -> Result<u64, ErrorCode> {
        // Under the account's lock: `set_account` raises it under the same.
        match &*self.account() {
            Some(account) if account.unlocked => Ok(self.epoch.load(Ordering::Relaxed)),
            _ => Err(ErrorCode::Locked),
        }
    }

    fn account(&self) -> MutexGuard<'_, Option<Account>> {
        self.account.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Answers one client, one request after the other, until it hangs up,
/// sends a line over [`MAX_LINE`] (`bad_request`, then closed: its rest
/// cannot be framed) or no complete line for [`listen::IDLE`].
async fn serve(
    stream: impl AsyncRead + AsyncWrite + Unpin,
    process: Peer,
    ipc: Arc<Ipc>,
    frontend: Arc<dyn Frontend>,
) {
    let mut stream = BufReader::new(stream);
    // A pairing started on this connection (`extension.pair`).
    let mut pairing = None;
    loop {
        let mut buf = Vec::new();
        let read = async {
            let mut line = (&mut stream).take(MAX_LINE as u64 + 1);
            line.read_until(b'\n', &mut buf).await
        };
        let Ok(Ok(_)) = tokio::time::timeout(listen::IDLE, read).await else {
            break;
        };
        let (response, close) = match desktop_ipc::finish_line(buf, MAX_LINE) {
            Ok(None) => break,
            Err(_) => (bad_request(), true),
            Ok(Some(line)) => match Line::decode(&line) {
                Ok(Line { id, op }) => {
                    let result =
                        approvals::handle(&ipc, &frontend, &process, op, &mut pairing).await;
                    let id = Some(id);
                    (Response { id, result }, false)
                }
                Err(rejected) => (rejected.into(), false),
            },
        };
        if stream.write_all(&response.encode()).await.is_err() || close {
            break;
        }
    }
}

fn bad_request() -> Response {
    Rejected {
        id: None,
        error: ErrorCode::BadRequest,
    }
    .into()
}

impl Frontend for AppHandle {
    fn ask(&self, request: &Request) {
        let _ = self.emit(EVENT_REQUEST, request);
    }

    fn pairing_key(&self, server: &str, user_id: &str) -> Option<Secret32> {
        crate::secrets::pairing_key(server, user_id).ok()
    }
}

#[tauri::command]
pub fn ipc_account(ipc: State<'_, Arc<Ipc>>, account: Option<Account>) {
    ipc.set_account(account);
}

#[tauri::command]
pub fn ipc_answer(ipc: State<'_, Arc<Ipc>>, request_id: u64, answer: Answer) {
    ipc.answer(request_id, answer);
}

#[tauri::command]
pub fn ipc_show(app: AppHandle) {
    tray::show_main(&app);
}

/// Switches `list` and `read` on or off; the socket runs while they or the
/// extension's ops are on (async: binding needs the runtime). While it
/// runs, closing the window hides it into the tray.
#[tauri::command]
pub async fn ipc_enable(app: AppHandle, on: bool) -> Status {
    let ipc = app.state::<Arc<Ipc>>().inner().clone();
    ipc.generic.store(on, Ordering::Relaxed);
    apply(&app, &ipc)
}

/// Switches the browser extension's ops on or off; on, it also writes the
/// native messaging host manifests for this binary.
#[tauri::command]
pub async fn ipc_extension(app: AppHandle, on: bool) -> Status {
    let ipc = app.state::<Arc<Ipc>>().inner().clone();
    ipc.extension.store(on, Ordering::Relaxed);
    if on && let Err(error) = crate::native_messaging::manifests::install() {
        eprintln!("native messaging: manifests not written: {error}");
    }
    apply(&app, &ipc)
}

fn apply(app: &AppHandle, ipc: &Arc<Ipc>) -> Status {
    let on = ipc.generic.load(Ordering::Relaxed) || ipc.extension.load(Ordering::Relaxed);
    let frontend: Arc<dyn Frontend> = Arc::new(app.clone());
    let status = listener::enable(ipc, frontend, on);
    app.state::<Background>()
        .socket
        .store(status.running, Ordering::Relaxed);
    status
}

/// The disconnect hook: the account's pairing key leaves the keyring.
#[tauri::command]
pub fn extension_forget(server: String, user_id: String) -> Result<(), String> {
    crate::secrets::forget_pairing_key(&server, &user_id)
}

#[cfg(test)]
mod tests {
    use super::approvals::tests::{Fake, account, error, value};
    use super::*;
    use serde_json::{Value, json};
    use std::time::Duration;
    use tokio::io::{DuplexStream, duplex};

    fn connect(ipc: &Arc<Ipc>, fake: &Arc<Fake>) -> BufReader<DuplexStream> {
        let (client, server) = duplex(1 << 20);
        let process = Peer {
            pid: Some(42),
            name: Some("wirevault".into()),
            path: Some("/usr/bin/wirevault".into()),
        };
        tokio::spawn(serve(server, process, ipc.clone(), fake.clone()));
        BufReader::new(client)
    }

    async fn send(client: &mut BufReader<DuplexStream>, line: &str) {
        client
            .write_all(format!("{line}\n").as_bytes())
            .await
            .unwrap();
    }

    async fn answer(client: &mut BufReader<DuplexStream>) -> Value {
        let mut line = String::new();
        client.read_line(&mut line).await.unwrap();
        serde_json::from_str(&line).unwrap_or_else(|_| panic!("{line:?}"))
    }

    async fn roundtrip(client: &mut BufReader<DuplexStream>, line: &str) -> Value {
        send(client, line).await;
        answer(client).await
    }

    const HELLO: &str = r#"{"v":1,"id":1,"op":"hello","client":"test"}"#;
    const LIST: &str = r#"{"v":1,"id":2,"op":"list"}"#;
    const READ: &str = r#"{"v":1,"id":3,"op":"read","itemId":"i1","fieldId":"password"}"#;

    /// The request the frontend was asked, once it was.
    async fn asked(fake: &Fake, n: usize) -> Request {
        for _ in 0..1000 {
            if let Some(request) = fake.asked().get(n) {
                return request.clone();
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("not asked");
    }

    #[tokio::test(start_paused = true)]
    async fn hello_needs_no_approval_and_works_while_locked() {
        let (ipc, fake) = (Arc::new(Ipc::serving()), Arc::new(Fake::default()));
        let mut client = connect(&ipc, &fake);
        assert_eq!(
            roundtrip(&mut client, HELLO).await,
            json!({ "v": 1, "id": 1, "ok": true, "server": null, "userId": null, "unlocked": false, "integration": true })
        );
        ipc.set_account(account("u1", false));
        assert_eq!(
            roundtrip(&mut client, HELLO).await,
            json!({ "v": 1, "id": 1, "ok": true, "server": "https://vault.example", "userId": "u1", "unlocked": false, "integration": true })
        );
        ipc.set_account(account("u1", true));
        assert_eq!(roundtrip(&mut client, HELLO).await["unlocked"], true);
        // Only the extension's ops on: `list` and `read` are not served.
        ipc.generic.store(false, Ordering::Relaxed);
        assert_eq!(roundtrip(&mut client, HELLO).await["integration"], false);
        assert!(fake.asked().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn list_and_read_while_locked_are_locked_at_once() {
        let (ipc, fake) = (Arc::new(Ipc::serving()), Arc::new(Fake::default()));
        let mut client = connect(&ipc, &fake);
        for account in [None, account("u1", false)] {
            ipc.set_account(account);
            let started = tokio::time::Instant::now();
            for (line, id) in [(LIST, 2), (READ, 3)] {
                assert_eq!(
                    roundtrip(&mut client, line).await,
                    json!({ "v": 1, "id": id, "ok": false, "error": "locked" })
                );
            }
            assert_eq!(started.elapsed(), Duration::ZERO);
        }
        assert!(fake.asked().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn list_asks_the_frontend_and_never_carries_a_value() {
        let (ipc, fake) = (Arc::new(Ipc::serving()), Arc::new(Fake::default()));
        ipc.set_account(account("u1", true));
        let mut client = connect(&ipc, &fake);
        send(&mut client, LIST).await;
        let request = asked(&fake, 0).await;
        assert_eq!(
            serde_json::to_value(&request).unwrap(),
            json!({
                "requestId": request.request_id, "op": "list", "itemId": null, "fieldId": null,
                "process": { "pid": 42, "name": "wirevault", "path": "/usr/bin/wirevault" },
            })
        );
        // Even a frontend that sent values along: they go nowhere.
        let answer_json = json!({ "items": [{
            "vaultId": "v1", "vaultName": "Private", "orgName": null, "orgId": null, "itemId": "i1", "title": "Mail", "value": "secret-1",
            "fields": [{ "id": "password", "label": null, "type": "concealed", "value": "secret-2" }],
        }, {
            "vaultId": "v2", "vaultName": "CI", "orgName": "Acme", "orgId": "o1", "itemId": "i2", "title": "Deploy",
            "fields": [],
        }] });
        ipc.answer(
            request.request_id,
            serde_json::from_value(answer_json).unwrap(),
        );
        let got = answer(&mut client).await;
        assert_eq!(
            got,
            json!({ "v": 1, "id": 2, "ok": true, "items": [{
                "vaultId": "v1", "vaultName": "Private", "orgName": null, "orgId": null, "itemId": "i1", "title": "Mail",
                "fields": [{ "id": "password", "label": null, "type": "concealed" }],
            }, {
                "vaultId": "v2", "vaultName": "CI", "orgName": "Acme", "orgId": "o1", "itemId": "i2", "title": "Deploy",
                "fields": [],
            }] })
        );
        assert!(!got.to_string().contains("secret"));
    }

    #[tokio::test(start_paused = true)]
    async fn read_hands_on_the_one_value_or_the_frontends_error() {
        let (ipc, fake) = (Arc::new(Ipc::serving()), Arc::new(Fake::default()));
        ipc.set_account(account("u1", true));
        let mut client = connect(&ipc, &fake);
        send(&mut client, READ).await;
        let request = asked(&fake, 0).await;
        assert_eq!(
            (
                request.op,
                request.item_id.as_deref(),
                request.field_id.as_deref()
            ),
            ("read", Some("i1"), Some("password"))
        );
        ipc.answer(request.request_id, value("hunter2"));
        assert_eq!(
            answer(&mut client).await,
            json!({ "v": 1, "id": 3, "ok": true, "value": "hunter2" })
        );
        for (n, (code, text)) in [
            (ErrorCode::NotFound, "not_found"),
            (ErrorCode::Unsupported, "unsupported"),
            (ErrorCode::Denied, "denied"),
        ]
        .into_iter()
        .enumerate()
        {
            send(&mut client, READ).await;
            let request = asked(&fake, n + 1).await;
            ipc.answer(request.request_id, error(code));
            assert_eq!(
                answer(&mut client).await,
                json!({ "v": 1, "id": 3, "ok": false, "error": text })
            );
        }
        // The frontend's answer as `ipc_answer` gets it.
        let parsed: Answer = serde_json::from_value(json!({ "error": "not_found" })).unwrap();
        assert_eq!(parsed.error, Some(ErrorCode::NotFound));
        let parsed: Answer =
            serde_json::from_value(json!({ "value": "x", "type": "concealed" })).unwrap();
        assert_eq!(parsed.kind.as_deref(), Some("concealed"));
    }

    #[tokio::test(start_paused = true)]
    async fn bad_lines_get_their_error_and_the_connection_goes_on() {
        let (ipc, fake) = (Arc::new(Ipc::serving()), Arc::new(Fake::default()));
        let mut client = connect(&ipc, &fake);
        for (line, want) in [
            (
                "nope",
                json!({ "v": 1, "id": null, "ok": false, "error": "bad_request" }),
            ),
            (
                r#"{"v":2,"id":5,"op":"hello","client":"x"}"#,
                json!({ "v": 1, "id": 5, "ok": false, "error": "unsupported" }),
            ),
            (
                r#"{"v":1,"id":6,"op":"write"}"#,
                json!({ "v": 1, "id": 6, "ok": false, "error": "unsupported" }),
            ),
            (
                r#"{"v":1,"id":7,"op":"read","itemId":"i1"}"#,
                json!({ "v": 1, "id": 7, "ok": false, "error": "bad_request" }),
            ),
        ] {
            assert_eq!(roundtrip(&mut client, line).await, want, "{line}");
        }
        assert_eq!(roundtrip(&mut client, HELLO).await["ok"], true);
    }

    #[tokio::test(start_paused = true)]
    async fn a_line_over_64_kib_is_a_bad_request_and_ends_the_connection() {
        let (ipc, fake) = (Arc::new(Ipc::serving()), Arc::new(Fake::default()));
        let mut client = connect(&ipc, &fake);
        // A line of exactly 64 KiB is read (and is no JSON).
        send(&mut client, &" ".repeat(MAX_LINE)).await;
        assert_eq!(answer(&mut client).await["error"], "bad_request");
        assert_eq!(roundtrip(&mut client, HELLO).await["ok"], true);
        send(&mut client, &format!("{HELLO}{}", " ".repeat(MAX_LINE))).await;
        assert_eq!(
            answer(&mut client).await,
            json!({ "v": 1, "id": null, "ok": false, "error": "bad_request" })
        );
        let mut rest = Vec::new();
        client.read_to_end(&mut rest).await.unwrap();
        assert!(rest.is_empty(), "closed");
    }

    #[tokio::test(start_paused = true)]
    async fn the_extensions_ops_over_the_line_pairing_per_connection_and_the_lock() {
        use base64::Engine;
        use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
        use sha2::{Digest, Sha256};
        let (ipc, fake) = (Arc::new(Ipc::serving()), Arc::new(Fake::default()));
        ipc.set_account(account("u1", true));
        let pair = json!({
            "v": 1, "id": 1, "op": "extension.pair",
            "publicKey": B64.encode([5u8; 32]),
            "label": "Firefox", "server": "https://vault.example", "userId": "u1",
        });
        let reveal =
            json!({ "v": 1, "id": 2, "op": "extension.reveal", "nonce": B64.encode([4u8; 32]) });
        let paired = json!({ "v": 1, "id": 2, "op": "extension.paired" });
        let mut client = connect(&ipc, &fake);
        let offer = roundtrip(&mut client, &pair.to_string()).await;
        // The next step on another connection knows no pairing.
        let mut other = connect(&ipc, &fake);
        assert_eq!(
            roundtrip(&mut other, &reveal.to_string()).await["error"],
            "bad_request"
        );
        let revealed = roundtrip(&mut client, &reveal.to_string()).await;
        let nonce = B64.decode(revealed["nonce"].as_str().unwrap()).unwrap();
        assert_eq!(
            B64.encode(Sha256::digest(nonce)),
            offer["commitment"].as_str().unwrap()
        );
        send(&mut client, &paired.to_string()).await;
        let request = asked(&fake, 0).await;
        assert_eq!(request.op, "extension.pair");
        ipc.answer(
            request.request_id,
            serde_json::from_value(json!({ "paired": true })).unwrap(),
        );
        assert_eq!(
            answer(&mut client).await,
            json!({ "v": 1, "id": 2, "ok": true, "paired": true })
        );
        // The lock: waits beyond the idle limit, answered when the app locks.
        let lock = json!({ "v": 1, "id": 3, "op": "extension.lock", "server": "https://vault.example", "userId": "u1" });
        send(&mut client, &lock.to_string()).await;
        tokio::time::sleep(Duration::from_secs(600)).await;
        ipc.set_account(account("u1", false));
        assert_eq!(
            answer(&mut client).await,
            json!({ "v": 1, "id": 3, "ok": true, "locked": true })
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_client_silent_for_60_s_is_closed() {
        let (ipc, fake) = (Arc::new(Ipc::serving()), Arc::new(Fake::default()));
        let mut client = connect(&ipc, &fake);
        tokio::time::sleep(Duration::from_secs(59)).await;
        assert_eq!(roundtrip(&mut client, HELLO).await["ok"], true);
        // Half a line, then nothing: closed 60 s after the last answer.
        client.write_all(b"{\"v\":1,").await.unwrap();
        let started = tokio::time::Instant::now();
        let mut rest = Vec::new();
        client.read_to_end(&mut rest).await.unwrap();
        assert!(rest.is_empty());
        assert_eq!(started.elapsed().as_secs(), 60);
    }
}
