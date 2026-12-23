//! The native entry points beyond the transcript (`parity.rs`): the async
//! exports, the byte path of the block streams, what the app does not need,
//! and requests the wire cannot carry.

use std::future::Future;
use std::sync::Arc;
use std::task::{Context, Poll, Wake, Waker};

use serde_json::{Value, json};
use wirevault_core_native::{answer, dispatch, dispatch_stream, stream_push};

fn call(request: Value) -> Value {
    serde_json::from_str(&answer(&request.to_string())).unwrap()
}

fn block_on<F: Future>(f: F) -> F::Output {
    struct Unpark(std::thread::Thread);
    impl Wake for Unpark {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
    }
    let waker = Waker::from(Arc::new(Unpark(std::thread::current())));
    let mut cx = Context::from_waker(&waker);
    let mut f = std::pin::pin!(f);
    loop {
        if let Poll::Ready(v) = f.as_mut().poll(&mut cx) {
            return v;
        }
        std::thread::park();
    }
}

fn key(byte: u8) -> u32 {
    let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, [byte; 32]);
    call(json!({ "type": "importKey", "args": [{ "$b64": b64 }] }))["result"]
        .as_u64()
        .unwrap() as u32
}

#[test]
fn the_import_worker_requests_are_unsupported() {
    for ty in [
        "detectImport",
        "importFile",
        "previewCsv",
        "sealExport",
        "exportCsv",
    ] {
        assert_eq!(
            call(json!({ "type": ty, "args": [] })),
            json!({ "error": "UNSUPPORTED" })
        );
    }
    assert_eq!(
        call(json!({ "type": "toString", "args": [] })),
        json!({ "error": "unknown request toString" })
    );
    assert_eq!(answer("not json"), r#"{"error":"INVALID_REQUEST"}"#);
    assert_eq!(
        call(json!({ "type": "publicKeyOf", "args": ["1"] })),
        json!({ "error": "INVALID_ARGUMENT 0: u32" })
    );
}

#[test]
fn an_item_field_that_looks_like_bytes_stays_json() {
    let k = key(7);
    let mut item = call(json!({ "type": "newItem", "args": ["note"] }))["result"].clone();
    item["later"] = json!({ "$b64": "AAAA" });
    let blob = call(json!({ "type": "sealItem", "args": [k, "i1", 1, item] }));
    let opened = call(json!({ "type": "openItem", "args": [k, blob["result"], "i1", 1, 1] }));
    // `result`, not `bytes`: the client never turns it into a Uint8Array.
    assert_eq!(opened["result"]["later"], json!({ "$b64": "AAAA" }));
}

#[test]
fn the_async_exports_resolve_with_the_answer() {
    let request = json!({ "type": "sha256", "args": [{ "$b64": "YWJj" }] }).to_string();
    assert_eq!(
        block_on(dispatch(request)),
        r#"{"bytes":{"$b64":"ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0="}}"#
    );
    let reply = block_on(dispatch_stream(
        "fileWriterPush".into(),
        999_999,
        vec![1],
        true,
    ));
    assert_eq!(reply.error.as_deref(), Some("UNKNOWN_STREAM"));
}

#[test]
fn blocks_take_the_byte_path_like_the_json_path() {
    let k = key(9);
    let open = |ty: &str| {
        call(json!({ "type": ty, "args": [k, "attachment", "a1"] }))["result"]
            .as_u64()
            .unwrap() as u32
    };
    let writer = open("fileWriterOpen");
    let sealed = stream_push("fileWriterPush", writer, b"hello", true);
    assert_eq!(sealed.error, None);
    // A reader stream does not take a writer's push, as in fileStreams.ts.
    let reader = open("fileReaderOpen");
    assert_eq!(
        stream_push("fileWriterPush", reader, b"x", true)
            .error
            .as_deref(),
        Some("UNKNOWN_STREAM")
    );
    let opened = stream_push("fileReaderPush", reader, &sealed.data, false);
    assert_eq!(opened.data, b"hello");
    assert_eq!(
        call(json!({ "type": "fileStreamFinish", "args": [reader] })),
        json!({})
    );
    assert_eq!(
        stream_push("fileSeal", writer, b"x", true).error.as_deref(),
        Some("unknown request fileSeal")
    );
    // The JSON path opens what the byte path sealed.
    let reader = open("fileReaderOpen");
    let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &sealed.data);
    assert_eq!(
        call(json!({ "type": "fileReaderPush", "args": [reader, { "$b64": b64 }] })),
        json!({ "bytes": { "$b64": "aGVsbG8=" } })
    );
}
