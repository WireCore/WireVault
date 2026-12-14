//! Single-item sharing and emergency access wraps (authenticated, from the
//! sharer's or owner's key). Keys stay behind handles.

use wasm_bindgen::prelude::*;
use wirevault_core::crypto::{emergency, grant};

use crate::key32;
use crate::vault::{insert_with_key, with_key, with_keys};

/// `sender_handle`: the sharer's membership key inside an org, else the
/// account key.
#[wasm_bindgen(js_name = wrapItemGrant)]
pub fn wrap_item_grant(
    item_key_handle: u32,
    sender_handle: u32,
    recipient_public_key: &[u8],
    item_id: &str,
    item_key_version: u32,
) -> Result<String, JsError> {
    let rp = key32(recipient_public_key)?;
    with_keys(item_key_handle, sender_handle, |k, sender| {
        grant::wrap_item_grant(k, sender, rp, item_id, item_key_version)
    })
}

#[wasm_bindgen(js_name = unwrapItemGrant)]
pub fn unwrap_item_grant(
    recipient_handle: u32,
    envelope: &str,
    sender_public_key: &[u8],
    item_id: &str,
    item_key_version: u32,
) -> Result<u32, JsError> {
    let sp = key32(sender_public_key)?;
    insert_with_key(recipient_handle, |k| {
        grant::unwrap_item_grant(envelope, k, sp, item_id, item_key_version)
    })
}

/// A vault key for a `view` emergency contact, from the owner's account key.
#[wasm_bindgen(js_name = wrapEmergencyVaultKey)]
pub fn wrap_emergency_vault_key(
    vault_key_handle: u32,
    owner_handle: u32,
    trustee_public_key: &[u8],
    contact_id: &str,
    vault_id: &str,
    vault_key_version: u32,
) -> Result<String, JsError> {
    let tp = key32(trustee_public_key)?;
    with_keys(vault_key_handle, owner_handle, |k, owner| {
        emergency::wrap_emergency_vault_key(k, owner, tp, contact_id, vault_id, vault_key_version)
    })
}

#[wasm_bindgen(js_name = unwrapEmergencyVaultKey)]
pub fn unwrap_emergency_vault_key(
    trustee_handle: u32,
    envelope: &str,
    owner_public_key: &[u8],
    contact_id: &str,
    vault_id: &str,
    vault_key_version: u32,
) -> Result<u32, JsError> {
    let op = key32(owner_public_key)?;
    insert_with_key(trustee_handle, |k| {
        emergency::unwrap_emergency_vault_key(
            envelope,
            k,
            op,
            contact_id,
            vault_id,
            vault_key_version,
        )
    })
}

/// The owner's account private key for a `takeover` emergency contact.
#[wasm_bindgen(js_name = wrapEmergencyAccountKey)]
pub fn wrap_emergency_account_key(
    account_handle: u32,
    trustee_public_key: &[u8],
    contact_id: &str,
    account_key_version: u32,
) -> Result<String, JsError> {
    let tp = key32(trustee_public_key)?;
    with_key(account_handle, |k| {
        emergency::wrap_emergency_account_key(k, tp, contact_id, account_key_version)
    })
}

/// `KEY_MISMATCH` unless the opened key belongs to `owner_public_key`.
#[wasm_bindgen(js_name = unwrapEmergencyAccountKey)]
pub fn unwrap_emergency_account_key(
    trustee_handle: u32,
    envelope: &str,
    owner_public_key: &[u8],
    contact_id: &str,
    account_key_version: u32,
) -> Result<u32, JsError> {
    let op = key32(owner_public_key)?;
    insert_with_key(trustee_handle, |k| {
        emergency::unwrap_emergency_account_key(envelope, k, op, contact_id, account_key_version)
    })
}
