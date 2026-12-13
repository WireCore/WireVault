//! The shared unlock between the desktop app and the browser extension:
//! the pairing code and the account key wrapped from the app's pairing key
//! to the extension's. Keys stay behind handles.

use wasm_bindgen::prelude::*;
use wirevault_core::crypto::{self, aad};

use crate::handles;
use crate::vault::{insert_with_key, with_key};
use crate::{key32, unknown_handle};

/// The six digits both sides show while pairing.
#[wasm_bindgen(js_name = pairingCode)]
pub fn pairing_code(public_a: &[u8], public_b: &[u8], nonce: &[u8]) -> Result<String, JsError> {
    Ok(crypto::pairing_code(
        key32(public_a)?,
        key32(public_b)?,
        nonce,
    ))
}

/// The key behind `key_handle`, wrapped from `sender_handle` to
/// `recipient_public`, bound to `origin`, `user_id` and `nonce`.
#[wasm_bindgen(js_name = wrapExtensionUnlock)]
pub fn wrap_extension_unlock(
    key_handle: u32,
    sender_handle: u32,
    recipient_public: &[u8],
    origin: &str,
    user_id: &str,
    nonce: &[u8],
) -> Result<String, JsError> {
    let recipient = key32(recipient_public)?;
    if !handles::contains(sender_handle) {
        return Err(unknown_handle());
    }
    with_key(key_handle, |k| {
        handles::with(sender_handle, |s| {
            crypto::wrap_key_from(
                k,
                s,
                recipient,
                &aad::extension_unlock(origin, user_id, nonce),
            )
        })
        .expect("checked above")
    })
}

/// Opens it with `recipient_handle`, only from `sender_public`; the key
/// comes back behind a new handle.
#[wasm_bindgen(js_name = unwrapExtensionUnlock)]
pub fn unwrap_extension_unlock(
    recipient_handle: u32,
    envelope: &str,
    sender_public: &[u8],
    origin: &str,
    user_id: &str,
    nonce: &[u8],
) -> Result<u32, JsError> {
    let sender = key32(sender_public)?;
    insert_with_key(recipient_handle, |k| {
        crypto::unwrap_key_from(
            envelope,
            k,
            sender,
            &aad::extension_unlock(origin, user_id, nonce),
        )
    })
}
