//! File block streams, Send, Reverse Send and attachment metadata. Keys stay
//! behind handles; only the Send link key comes out, because it goes into
//! the URL fragment.

use serde::Serialize;
use wasm_bindgen::prelude::*;
use wirevault_core::CoreError;
use wirevault_core::crypto::attachment::{self, AttachmentMeta};
use wirevault_core::crypto::block::{self, BlockKind};
use wirevault_core::crypto::{self, KdfParams, send};

use crate::vault::{insert_with_key, with_key};
use crate::{core_err, handles, key32, to_js, unknown_handle};

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
export type BlockKind = 'send' | 'attachment';
export interface AttachmentMetaJs { fileKeyHandle: number; name: string; size: number; mime: string }
"#;

fn kind(kind: &str) -> Result<BlockKind, JsError> {
    match kind {
        "send" => Ok(BlockKind::Send),
        "attachment" => Ok(BlockKind::Attachment),
        _ => Err(core_err(CoreError::InvalidInput)),
    }
}

/// Runs `f` with the keys behind two handles.
fn with_keys<T>(
    a: u32,
    b: u32,
    f: impl FnOnce(&[u8; 32], &[u8; 32]) -> Result<T, CoreError>,
) -> Result<T, JsError> {
    if !handles::contains(b) {
        return Err(unknown_handle());
    }
    with_key(a, |ka| {
        handles::with(b, |kb| f(ka, kb)).expect("checked above")
    })
}

/// Plaintext bytes per block (1 MiB).
#[wasm_bindgen(js_name = fileBlockSize)]
pub fn file_block_size() -> u32 {
    block::BLOCK_SIZE as u32
}

/// Bytes of a sealed full block: a reader splits the stream at this size.
#[wasm_bindgen(js_name = sealedFileBlockSize)]
pub fn sealed_file_block_size() -> u32 {
    block::SEALED_BLOCK_SIZE as u32
}

#[wasm_bindgen(js_name = sealFileBlock)]
pub fn seal_file_block(
    key_handle: u32,
    #[wasm_bindgen(unchecked_param_type = "BlockKind")] block_kind: &str,
    object_id: &str,
    index: u32,
    last: bool,
    plaintext: &[u8],
) -> Result<Vec<u8>, JsError> {
    let kind = kind(block_kind)?;
    with_key(key_handle, |k| {
        block::seal_block(k, kind, object_id, index, last, plaintext)
    })
}

/// `last`: the stream ends after this block.
#[wasm_bindgen(js_name = openFileBlock)]
pub fn open_file_block(
    key_handle: u32,
    #[wasm_bindgen(unchecked_param_type = "BlockKind")] block_kind: &str,
    object_id: &str,
    index: u32,
    last: bool,
    sealed: &[u8],
) -> Result<Vec<u8>, JsError> {
    let kind = kind(block_kind)?;
    with_key(key_handle, |k| {
        block::open_block(k, kind, object_id, index, last, sealed).map(|p| p.to_vec())
    })
}

#[wasm_bindgen(js_name = sealFileBlocks)]
pub fn seal_file_blocks(
    key_handle: u32,
    #[wasm_bindgen(unchecked_param_type = "BlockKind")] block_kind: &str,
    object_id: &str,
    plaintext: &[u8],
) -> Result<Vec<u8>, JsError> {
    let kind = kind(block_kind)?;
    with_key(key_handle, |k| {
        block::seal_blocks(k, kind, object_id, plaintext)
    })
}

#[wasm_bindgen(js_name = openFileBlocks)]
pub fn open_file_blocks(
    key_handle: u32,
    #[wasm_bindgen(unchecked_param_type = "BlockKind")] block_kind: &str,
    object_id: &str,
    stream: &[u8],
) -> Result<Vec<u8>, JsError> {
    let kind = kind(block_kind)?;
    with_key(key_handle, |k| {
        block::open_blocks(k, kind, object_id, stream).map(|p| p.to_vec())
    })
}

/// A fresh random link key for `/s/<id>#<key b64url>`.
#[wasm_bindgen(js_name = newSendLinkKey)]
pub fn new_send_link_key() -> Result<Vec<u8>, JsError> {
    Ok(crypto::random_key().map_err(core_err)?.to_vec())
}

/// Argon2id of the Send password (as the master password), behind a handle.
#[wasm_bindgen(js_name = sendPasswordKey)]
pub fn send_password_key(
    password: &str,
    salt: &[u8],
    m: u32,
    t: u32,
    p: u32,
) -> Result<u32, JsError> {
    let key = crypto::derive_key(password, salt, KdfParams { m, t, p }).map_err(core_err)?;
    Ok(handles::insert(key))
}

/// What the server checks before it serves a password Send.
#[wasm_bindgen(js_name = sendProof)]
pub fn send_proof(password_key_handle: u32) -> Result<Vec<u8>, JsError> {
    with_key(password_key_handle, |k| Ok(send::send_proof(k).to_vec()))
}

/// The content key of a Send from its link key and, for a password Send,
/// the password key handle.
#[wasm_bindgen(js_name = sendKey)]
pub fn send_key(link_key: &[u8], password_key_handle: Option<u32>) -> Result<u32, JsError> {
    let link = key32(link_key)?;
    let key = match password_key_handle {
        None => send::send_key(link, None),
        Some(h) => with_key(h, |pw| Ok(send::send_key(link, Some(pw))))?,
    };
    Ok(handles::insert(key))
}

/// Title and file name of a Send, or of a submission with the request id.
#[wasm_bindgen(js_name = sealSendMeta)]
pub fn seal_send_meta(key_handle: u32, id: &str, plaintext: &[u8]) -> Result<String, JsError> {
    with_key(key_handle, |k| send::seal_send_meta(k, id, plaintext))
}

#[wasm_bindgen(js_name = openSendMeta)]
pub fn open_send_meta(key_handle: u32, envelope: &str, id: &str) -> Result<Vec<u8>, JsError> {
    with_key(key_handle, |k| {
        send::open_send_meta(k, envelope, id).map(|p| p.to_vec())
    })
}

/// The Reverse Send request's private key sealed with the target vault key.
#[wasm_bindgen(js_name = sealSendRequestKey)]
pub fn seal_send_request_key(
    vault_key_handle: u32,
    request_key_handle: u32,
    request_id: &str,
) -> Result<String, JsError> {
    with_keys(vault_key_handle, request_key_handle, |vk, rk| {
        send::seal_send_request_key(vk, rk, request_id)
    })
}

#[wasm_bindgen(js_name = openSendRequestKey)]
pub fn open_send_request_key(
    vault_key_handle: u32,
    envelope: &str,
    request_id: &str,
) -> Result<u32, JsError> {
    insert_with_key(vault_key_handle, |k| {
        send::open_send_request_key(k, envelope, request_id)
    })
}

/// A submission's content key wrapped to the request's public key.
#[wasm_bindgen(js_name = wrapSubmissionKey)]
pub fn wrap_submission_key(
    content_key_handle: u32,
    request_public_key: &[u8],
    request_id: &str,
) -> Result<String, JsError> {
    let rp = key32(request_public_key)?;
    with_key(content_key_handle, |k| {
        send::wrap_submission_key(k, rp, request_id)
    })
}

#[wasm_bindgen(js_name = unwrapSubmissionKey)]
pub fn unwrap_submission_key(
    request_key_handle: u32,
    envelope: &str,
    request_id: &str,
) -> Result<u32, JsError> {
    insert_with_key(request_key_handle, |k| {
        send::unwrap_submission_key(envelope, k, request_id)
    })
}

/// The JS number `size` as a whole byte count.
fn byte_count(size: f64) -> Result<u64, JsError> {
    const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
    if size.fract() == 0.0 && (0.0..=MAX_SAFE).contains(&size) {
        Ok(size as u64)
    } else {
        Err(core_err(CoreError::InvalidInput))
    }
}

#[wasm_bindgen(js_name = sealAttachmentMeta)]
pub fn seal_attachment_meta(
    item_key_handle: u32,
    file_key_handle: u32,
    item_id: &str,
    attachment_id: &str,
    name: &str,
    size: f64,
    mime: &str,
) -> Result<String, JsError> {
    let size = byte_count(size)?;
    with_keys(item_key_handle, file_key_handle, |ik, fk| {
        let meta = AttachmentMeta {
            file_key: zeroize::Zeroizing::new(*fk),
            name: name.to_owned(),
            size,
            mime: mime.to_owned(),
        };
        attachment::seal_attachment_meta(ik, item_id, attachment_id, &meta)
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsAttachmentMeta {
    file_key_handle: u32,
    name: String,
    size: u64,
    mime: String,
}

/// The metadata, with the file key behind a new handle.
#[wasm_bindgen(js_name = openAttachmentMeta, unchecked_return_type = "AttachmentMetaJs")]
pub fn open_attachment_meta(
    item_key_handle: u32,
    envelope: &str,
    item_id: &str,
    attachment_id: &str,
) -> Result<JsValue, JsError> {
    let meta = with_key(item_key_handle, |k| {
        attachment::open_attachment_meta(k, envelope, item_id, attachment_id)
    })?;
    to_js(&JsAttachmentMeta {
        file_key_handle: handles::insert(meta.file_key),
        name: meta.name,
        size: meta.size,
        mime: meta.mime,
    })
}

/// Item key rotation: the metadata moves to the new item key.
#[wasm_bindgen(js_name = resealAttachmentMeta)]
pub fn reseal_attachment_meta(
    old_item_key_handle: u32,
    new_item_key_handle: u32,
    envelope: &str,
    item_id: &str,
    attachment_id: &str,
) -> Result<String, JsError> {
    with_keys(old_item_key_handle, new_item_key_handle, |old, new| {
        attachment::reseal_attachment_meta(old, new, envelope, item_id, attachment_id)
    })
}
