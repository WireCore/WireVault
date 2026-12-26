//! The Rust core for the React Native app (uniffi-bindgen-react-native,
//! jsi2): one request API like the web app's crypto worker
//! (`packages/client/src/crypto/crypto.worker.ts` over `core-wasm`), so the
//! client's stores run unchanged. No logic of its own, see `wirevault-core`.
//!
//! Wire format of [`dispatch`]:
//! - request: `{ "type": "<request>", "args": [...] }` as in the worker; a
//!   `Uint8Array` argument is `{ "$b64": "<standard base64, padded>" }`.
//! - answer: `{}` (the worker answers `undefined`), `{ "result": <JSON> }`
//!   (the value as is; user JSON such as items is never decoded),
//!   `{ "bytes": <JSON> }` (every `{ "$b64" }` in it is a `Uint8Array`) or
//!   `{ "error": "<core error code>" }`. Optional fields the worker leaves
//!   `undefined` are left out; `null` stays where core-wasm gives `null`.
//! - batch: `{ "type": "batch", "args": [[<request>, ...]] }` answers
//!   `{ "result": [<answer>, ...] }`, one answer per request in order, each
//!   in the form above, so one failing request fails alone. The app sends
//!   the requests of one JS turn this way: one bridge crossing instead of
//!   one per item when a vault loads. A `batch` inside it answers
//!   `{ "error": "INVALID_REQUEST" }`, as does a `batch` without its list.
//!
//! Keys stay behind `u32` handles in this library, as in core-wasm; no
//! request hands raw key bytes to JS (`importKey`/`exportKey` exist only
//! with the `test-keys` feature, for the parity tests). Every
//! request runs on one background thread, in order, like the worker: the
//! JS thread never waits for Argon2id.

mod dispatch;
mod state;

use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::task::{Poll, Waker};

use zeroize::Zeroizing;

pub use dispatch::{answer, stream_push};

uniffi::setup_scaffolding!();

/// One block of a file stream, or the error code.
#[derive(Debug, uniffi::Record)]
pub struct StreamReply {
    pub data: Vec<u8>,
    pub error: Option<String>,
}

type Job = Box<dyn FnOnce() + Send>;

/// The single worker thread, started on the first request.
fn queue() -> &'static Sender<Job> {
    static QUEUE: OnceLock<Sender<Job>> = OnceLock::new();
    QUEUE.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Job>();
        std::thread::Builder::new()
            .name("wirevault-core".into())
            .spawn(move || rx.into_iter().for_each(|job| job()))
            .expect("start the core thread");
        tx
    })
}

/// Runs `work` on the worker thread; the future resolves with its result
/// (`on_panic` if it panicked, so no call waits forever).
async fn on_worker<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static, on_panic: T) -> T {
    let slot = Arc::new(Mutex::new((None::<T>, None::<Waker>)));
    let done = slot.clone();
    let job: Job = Box::new(move || {
        let result =
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)).unwrap_or(on_panic);
        let mut slot = done.lock().unwrap_or_else(PoisonError::into_inner);
        slot.0 = Some(result);
        if let Some(waker) = slot.1.take() {
            waker.wake();
        }
    });
    queue()
        .send(job)
        .expect("the core thread runs as long as the process");
    std::future::poll_fn(move |cx| {
        let mut slot = slot.lock().unwrap_or_else(PoisonError::into_inner);
        match slot.0.take() {
            Some(result) => Poll::Ready(result),
            None => {
                slot.1 = Some(cx.waker().clone());
                Poll::Pending
            }
        }
    })
    .await
}

/// Answers one worker request (wire format: the crate docs). The request
/// text is wiped afterwards: it may hold passwords and plaintext.
#[uniffi::export]
pub async fn dispatch(request_json: String) -> String {
    let request = Zeroizing::new(request_json);
    on_worker(
        move || answer(&request),
        r#"{"error":"INTERNAL"}"#.to_owned(),
    )
    .await
}

/// `fileWriterPush(stream_id, data, last)` or `fileReaderPush(stream_id,
/// data)` (`push_type`) without JSON: the block as bytes both ways, so a
/// large file never goes through base64.
#[uniffi::export]
pub async fn dispatch_stream(
    push_type: String,
    stream_id: u32,
    data: Vec<u8>,
    last: bool,
) -> StreamReply {
    let data = Zeroizing::new(data);
    let failed = StreamReply {
        data: Vec::new(),
        error: Some("INTERNAL".into()),
    };
    on_worker(
        move || stream_push(&push_type, stream_id, &data, last),
        failed,
    )
    .await
}
