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

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

fn b64(bytes: &[u8]) -> Value {
    json!({ "$b64": base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes) })
}

/// core-wasm has no biometric requests, so the core's vectors stand in for
/// the parity transcript.
#[test]
fn the_biometric_unlock_opens_the_vectors_and_its_own_seal() {
    let text = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../core/tests/vectors/biometric-unlock.json"
    ))
    .unwrap();
    let vectors: Value = serde_json::from_str(&text).unwrap();
    for v in vectors["seal"].as_array().unwrap() {
        let key: [u8; 32] = unhex(v["key_hex"].as_str().unwrap()).try_into().unwrap();
        let public = b64(&wirevault_core::crypto::public_key_of(&key));
        let secret = b64(&unhex(v["signature_hex"].as_str().unwrap()));
        let (origin, user) = (&v["origin"], &v["user_id"]);
        let open = |envelope: &Value, secret: &Value, public: &Value| {
            call(json!({
                "type": "openBiometric",
                "args": [envelope, secret, origin, user, public],
            }))
        };

        let handle = open(&v["envelope"], &secret, &public)["result"].clone();
        assert!(handle.is_u64(), "{handle}");
        assert_eq!(
            call(json!({ "type": "publicKeyOf", "args": [handle] }))["bytes"],
            public
        );
        let sealed = call(json!({
            "type": "sealBiometric",
            "args": [handle, secret, origin, user],
        }))["result"]
            .clone();
        assert!(open(&sealed, &secret, &public)["result"].is_u64());

        let other = b64(&[7; 32]);
        assert_eq!(
            open(&sealed, &other, &public),
            json!({ "error": "DECRYPT_FAILED" })
        );
        assert_eq!(
            open(&sealed, &secret, &other),
            json!({ "error": "KEY_MISMATCH" })
        );
        assert_eq!(
            open(&sealed, &b64(&[7; 31]), &public),
            json!({ "error": "KEY_LENGTH" })
        );
    }
}

/// core-wasm has no passkey requests (the extension signs with WebCrypto),
/// so the core's vectors stand in here too: the vector's sign-in answers
/// byte for byte, and a new passkey's key signs.
#[test]
fn passkeys_sign_the_vectors_and_their_own_keys() {
    let text = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../core/tests/vectors/passkey.json"
    ))
    .unwrap();
    let vectors: Value = serde_json::from_str(&text).unwrap();
    let url = |v: &Value| {
        use base64::Engine;
        let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(v.as_str().unwrap())
            .unwrap();
        b64(&raw)
    };
    for c in vectors["cases"].as_array().unwrap() {
        let get = &c["get"];
        let answer = call(json!({
            "type": "passkeySign",
            "args": [c["privateKey"], c["rpId"], url(&get["clientDataHash"])],
        }));
        assert_eq!(
            answer["result"]["authenticatorData"],
            get["authenticatorData"]
        );
        assert_eq!(answer["result"]["signature"], get["signature"]);
    }

    let made = call(json!({ "type": "passkeyCreate", "args": ["example.com"] }))["result"].clone();
    for key in [
        "credentialId",
        "privateKey",
        "authenticatorData",
        "attestationObject",
        "publicKey",
    ] {
        assert!(made[key].as_str().is_some_and(|s| !s.is_empty()), "{key}");
    }
    let hash = b64(&[9; 32]);
    let signed = call(json!({
        "type": "passkeySign",
        "args": [made["privateKey"], "example.com", hash],
    }));
    assert!(signed["result"]["signature"].is_string(), "{signed}");
    assert_eq!(
        call(json!({ "type": "passkeySign", "args": ["%%", "example.com", hash] })),
        json!({ "error": "INVALID_INPUT" })
    );
    assert_eq!(
        call(json!({ "type": "passkeyCreate", "args": [""] })),
        json!({ "error": "INVALID_INPUT" })
    );
}

/// 3.5 MiB through the byte path, block by block as the client pushes them,
/// against the core's whole-stream functions in both directions.
#[test]
fn a_file_of_several_blocks_streams_both_ways() {
    use wirevault_core::crypto::block::{
        BLOCK_SIZE, BlockKind, SEALED_BLOCK_SIZE, open_blocks, seal_blocks,
    };
    let file: Vec<u8> = (0..BLOCK_SIZE * 7 / 2).map(|i| (i % 251) as u8).collect();
    let k = key(11);
    let open = |ty: &str| {
        call(json!({ "type": ty, "args": [k, "attachment", "a3"] }))["result"]
            .as_u64()
            .unwrap() as u32
    };

    let writer = open("fileWriterOpen");
    let chunks: Vec<&[u8]> = file.chunks(BLOCK_SIZE).collect();
    let mut sealed = Vec::new();
    for (i, chunk) in chunks.iter().enumerate() {
        let reply = stream_push("fileWriterPush", writer, chunk, i + 1 == chunks.len());
        assert_eq!(reply.error, None, "block {i}");
        sealed.extend(reply.data);
    }
    assert_eq!(
        call(json!({ "type": "fileStreamFinish", "args": [writer] })),
        json!({})
    );
    let opened = open_blocks(&[11; 32], BlockKind::Attachment, "a3", &sealed).unwrap();
    assert!(*opened == file);

    let theirs = seal_blocks(&[11; 32], BlockKind::Attachment, "a3", &file).unwrap();
    let reader = open("fileReaderOpen");
    let mut plain = Vec::new();
    for block in theirs.chunks(SEALED_BLOCK_SIZE) {
        let reply = stream_push("fileReaderPush", reader, block, false);
        assert_eq!(reply.error, None);
        plain.extend(reply.data);
    }
    assert!(plain == file);
    assert_eq!(
        call(json!({ "type": "fileStreamFinish", "args": [reader] })),
        json!({})
    );

    // A stream cut after a full block does not finish.
    let cut = open("fileReaderOpen");
    assert_eq!(
        stream_push("fileReaderPush", cut, &theirs[..SEALED_BLOCK_SIZE], false).error,
        None
    );
    assert_eq!(
        call(json!({ "type": "fileStreamFinish", "args": [cut] })),
        json!({ "error": "DECRYPT_FAILED" })
    );
}

fn batch(requests: Value) -> Value {
    call(json!({ "type": "batch", "args": [requests] }))
}

#[test]
fn batch_answers_each_request_in_order() {
    let vault = key(21);
    let item_key = key(22);
    let item = call(json!({ "type": "newItem", "args": ["note"] }))["result"].clone();
    let sealed = batch(json!([
        { "type": "newSymmetricKey", "args": [] },
        { "type": "sealItemKey", "args": [vault, item_key, "v1", 1] },
        { "type": "sealItem", "args": [item_key, "i1", 1, item] },
        { "type": "newSymmetricKey", "args": [] },
    ]))["result"]
        .clone();
    let sealed = sealed.as_array().unwrap();
    assert_eq!(sealed.len(), 4);
    let (envelope, blob) = (&sealed[1]["result"], &sealed[2]["result"]);
    assert!(envelope.is_string() && blob.is_string(), "{sealed:?}");
    // A new handle per request, as alone.
    assert_ne!(sealed[0]["result"], sealed[3]["result"]);

    let single = call(json!({ "type": "openItem", "args": [item_key, blob, "i1", 1, 1] }));
    let opened = batch(json!([
        { "type": "openItemKey", "args": [vault, envelope, "v1", 1] },
        { "type": "openItem", "args": [item_key, blob, "i1", 1, 1] },
        { "type": "releaseKey", "args": [sealed[0]["result"]] },
    ]))["result"]
        .clone();
    let reopened = opened[0]["result"].as_u64().unwrap();
    assert_ne!(reopened, u64::from(item_key));
    assert_eq!(
        call(json!({ "type": "exportKey", "args": [reopened] })),
        call(json!({ "type": "exportKey", "args": [item_key] }))
    );
    assert_eq!(opened[1], single);
    assert_eq!(opened[2], json!({}));
}

#[test]
fn a_failing_request_in_a_batch_fails_alone() {
    let k = key(23);
    let item = call(json!({ "type": "newItem", "args": ["note"] }))["result"].clone();
    let blob = call(json!({ "type": "sealItem", "args": [k, "i1", 1, item] }))["result"].clone();
    let mut broken = blob.as_str().unwrap().to_owned();
    broken.replace_range(broken.len() - 4.., "AAAA");
    let open = |b: &str| json!({ "type": "openItem", "args": [k, b, "i1", 1, 1] });
    let answers = batch(json!([
        open(blob.as_str().unwrap()),
        open(&broken),
        open(blob.as_str().unwrap()),
    ]));
    let single = call(open(blob.as_str().unwrap()));
    assert_eq!(
        answers,
        json!({ "result": [single, { "error": "DECRYPT_FAILED" }, single] })
    );
}

#[test]
fn a_batch_inside_a_batch_is_refused() {
    assert_eq!(
        batch(json!([
            { "type": "batch", "args": [[{ "type": "newItem", "args": ["note"] }]] },
            { "type": "breachCount", "args": ["", ""] },
        ])),
        json!({ "result": [{ "error": "INVALID_REQUEST" }, { "result": 0 }] })
    );
}

#[test]
fn a_batch_without_a_list_is_invalid() {
    for args in [json!([]), json!([{}]), json!(["x"])] {
        assert_eq!(
            call(json!({ "type": "batch", "args": args })),
            json!({ "error": "INVALID_REQUEST" })
        );
    }
    assert_eq!(
        call(json!({ "type": "batch" })),
        json!({ "error": "INVALID_REQUEST" })
    );
}
