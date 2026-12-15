//! File block streams, Send, Reverse Send and attachment metadata. Keys stay
//! behind handles; only the Send link key comes out, because it goes into
//! the URL fragment.

use serde::Serialize;
use wasm_bindgen::prelude::*;
use wirevault_core::CoreError;
use wirevault_core::crypto::attachment::{self, AttachmentMeta};
use wirevault_core::crypto::block::{self, BlockKind};
use wirevault_core::crypto::{self, KdfParams, send};

use crate::vault::{insert_with_key, with_key, with_keys};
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

/// Seals a stream block by block (the index counts itself). Takes a copy of
/// the key; it refuses to write once that key's handle is released.
#[wasm_bindgen]
pub struct FileBlockWriter {
    handle: u32,
    inner: block::BlockWriter,
}

#[wasm_bindgen]
impl FileBlockWriter {
    #[wasm_bindgen(constructor)]
    pub fn new(
        key_handle: u32,
        #[wasm_bindgen(unchecked_param_type = "BlockKind")] block_kind: &str,
        object_id: &str,
    ) -> Result<FileBlockWriter, JsError> {
        let kind = kind(block_kind)?;
        let inner = with_key(key_handle, |k| {
            Ok(block::BlockWriter::new(k, kind, object_id))
        })?;
        Ok(Self {
            handle: key_handle,
            inner,
        })
    }

    /// The next sealed block: exactly `fileBlockSize()` bytes unless `last`.
    pub fn push(&mut self, plaintext: &[u8], last: bool) -> Result<Vec<u8>, JsError> {
        if !handles::contains(self.handle) {
            return Err(unknown_handle());
        }
        self.inner.push(plaintext, last).map_err(core_err)
    }

    /// `INVALID_INPUT` unless the last block was written.
    pub fn finish(&self) -> Result<(), JsError> {
        self.inner.finish().map_err(core_err)
    }
}

/// Opens a stream block by block: whole sealed blocks in order, cut at
/// `sealedFileBlockSize()`. It finds the last block itself. The plaintext
/// is verified as complete only once `finish()` succeeds. Takes a copy of
/// the key; it refuses to read once that key's handle is released.
#[wasm_bindgen]
pub struct FileBlockReader {
    handle: u32,
    inner: block::BlockReader,
}

#[wasm_bindgen]
impl FileBlockReader {
    #[wasm_bindgen(constructor)]
    pub fn new(
        key_handle: u32,
        #[wasm_bindgen(unchecked_param_type = "BlockKind")] block_kind: &str,
        object_id: &str,
    ) -> Result<FileBlockReader, JsError> {
        let kind = kind(block_kind)?;
        let inner = with_key(key_handle, |k| {
            Ok(block::BlockReader::new(k, kind, object_id))
        })?;
        Ok(Self {
            handle: key_handle,
            inner,
        })
    }

    pub fn push(&mut self, sealed: &[u8]) -> Result<Vec<u8>, JsError> {
        if !handles::contains(self.handle) {
            return Err(unknown_handle());
        }
        self.inner
            .push(sealed)
            .map(|p| p.to_vec())
            .map_err(core_err)
    }

    /// `DECRYPT_FAILED` unless the last block was opened: the stream was cut.
    pub fn finish(&self) -> Result<(), JsError> {
        self.inner.finish().map_err(core_err)
    }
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

/// What the server checks (as SHA-256) before it serves a password Send.
#[wasm_bindgen(js_name = sendProof)]
pub fn send_proof(link_key: &[u8], password_key_handle: u32) -> Result<Vec<u8>, JsError> {
    let link = key32(link_key)?;
    with_key(password_key_handle, |k| {
        Ok(send::send_proof(link, k).to_vec())
    })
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

/// A Send's title or a request's label, for its owner only: sealed with the
/// user data key.
#[wasm_bindgen(js_name = sealSendOwnerMeta)]
pub fn seal_send_owner_meta(
    key_handle: u32,
    id: &str,
    plaintext: &[u8],
) -> Result<String, JsError> {
    with_key(key_handle, |k| send::seal_send_owner_meta(k, id, plaintext))
}

#[wasm_bindgen(js_name = openSendOwnerMeta)]
pub fn open_send_owner_meta(key_handle: u32, envelope: &str, id: &str) -> Result<Vec<u8>, JsError> {
    with_key(key_handle, |k| {
        send::open_send_owner_meta(k, envelope, id).map(|p| p.to_vec())
    })
}

/// The Reverse Send request's private key sealed with `key_handle` (the
/// owner's user data key).
#[wasm_bindgen(js_name = sealSendRequestKey)]
pub fn seal_send_request_key(
    key_handle: u32,
    request_key_handle: u32,
    request_id: &str,
) -> Result<String, JsError> {
    with_keys(key_handle, request_key_handle, |k, rk| {
        send::seal_send_request_key(k, rk, request_id)
    })
}

#[wasm_bindgen(js_name = openSendRequestKey)]
pub fn open_send_request_key(
    key_handle: u32,
    envelope: &str,
    request_id: &str,
) -> Result<u32, JsError> {
    insert_with_key(key_handle, |k| {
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

/// The largest integer a JS number holds exactly (2^53 - 1).
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// The JS number `size` as a whole byte count.
fn byte_count(size: f64) -> Result<u64, JsError> {
    if size.fract() == 0.0 && (0.0..=MAX_SAFE_INTEGER as f64).contains(&size) {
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
    // Checked before the handle exists, so a bad size leaves none behind.
    if meta.size > MAX_SAFE_INTEGER {
        return Err(core_err(CoreError::InvalidEnvelope));
    }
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
