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
//! - `ipc://request { requestId, op, itemId, fieldId, process }`: `op` is
//!   `list` or `read` (`itemId`, `fieldId` only for `read`).
//! - `ipc_answer(requestId, answer)`: `answer` is `{ items }` for `list`
//!   (refs only: a value in them is dropped, [`Ref`] has no place for one),
//!   `{ value }` for `read`, or `{ error }`. The value is wiped once written.
//! - `ipc_enable(on) -> { running, address, error }`; `ipc_show()` brings
//!   the window forward for a dialog.

mod approvals;
mod listener;

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use desktop_ipc::{ErrorCode, MAX_LINE, Ref, Rejected, Reply, Request as Line, Response};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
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
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    request_id: u64,
    op: &'static str,
    item_id: Option<String>,
    field_id: Option<String>,
    process: Peer,
}

/// The frontend's answer to one request.
#[derive(Default, Deserialize)]
pub struct Answer {
    error: Option<ErrorCode>,
    items: Option<Vec<Ref>>,
    value: Option<Zeroizing<String>>,
}

#[derive(Default)]
pub struct Ipc {
    account: Mutex<Option<Account>>,
    queue: Queue,
    pending: Pending<Answer>,
    running: Mutex<Option<listen::Running>>,
}

impl Ipc {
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
            self.pending.clear();
        }
        *current = account;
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
        }
    }

    fn unlocked(&self) -> Result<(), ErrorCode> {
        match &*self.account() {
            Some(account) if account.unlocked => Ok(()),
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
                    let result = approvals::handle(&ipc, &*frontend, &process, op).await;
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

/// Starts or stops the socket (async: binding needs the runtime). While it
/// runs, closing the window hides it into the tray.
#[tauri::command]
pub async fn ipc_enable(app: AppHandle, on: bool) -> Status {
    let ipc = app.state::<Arc<Ipc>>().inner().clone();
    let frontend: Arc<dyn Frontend> = Arc::new(app.clone());
    let status = listener::enable(&ipc, frontend, on);
    app.state::<Background>()
        .socket
        .store(status.running, Ordering::Relaxed);
    status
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
        let (ipc, fake) = (Arc::new(Ipc::default()), Arc::new(Fake::default()));
        let mut client = connect(&ipc, &fake);
        assert_eq!(
            roundtrip(&mut client, HELLO).await,
            json!({ "v": 1, "id": 1, "ok": true, "server": null, "userId": null, "unlocked": false })
        );
        ipc.set_account(account("u1", false));
        assert_eq!(
            roundtrip(&mut client, HELLO).await,
            json!({ "v": 1, "id": 1, "ok": true, "server": "https://vault.example", "userId": "u1", "unlocked": false })
        );
        ipc.set_account(account("u1", true));
        assert_eq!(roundtrip(&mut client, HELLO).await["unlocked"], true);
        assert!(fake.asked().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn list_and_read_while_locked_are_locked_at_once() {
        let (ipc, fake) = (Arc::new(Ipc::default()), Arc::new(Fake::default()));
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
        let (ipc, fake) = (Arc::new(Ipc::default()), Arc::new(Fake::default()));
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
            "vaultId": "v1", "itemId": "i1", "title": "Mail", "value": "secret-1",
            "fields": [{ "id": "password", "label": null, "type": "concealed", "value": "secret-2" }],
        }] });
        ipc.answer(
            request.request_id,
            serde_json::from_value(answer_json).unwrap(),
        );
        let got = answer(&mut client).await;
        assert_eq!(
            got,
            json!({ "v": 1, "id": 2, "ok": true, "items": [{
                "vaultId": "v1", "itemId": "i1", "title": "Mail",
                "fields": [{ "id": "password", "label": null, "type": "concealed" }],
            }] })
        );
        assert!(!got.to_string().contains("secret"));
    }

    #[tokio::test(start_paused = true)]
    async fn read_hands_on_the_one_value_or_the_frontends_error() {
        let (ipc, fake) = (Arc::new(Ipc::default()), Arc::new(Fake::default()));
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
    }

    #[tokio::test(start_paused = true)]
    async fn bad_lines_get_their_error_and_the_connection_goes_on() {
        let (ipc, fake) = (Arc::new(Ipc::default()), Arc::new(Fake::default()));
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
        let (ipc, fake) = (Arc::new(Ipc::default()), Arc::new(Fake::default()));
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
    async fn a_client_silent_for_60_s_is_closed() {
        let (ipc, fake) = (Arc::new(Ipc::default()), Arc::new(Fake::default()));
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
