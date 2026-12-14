//! Automation service accounts: the token, the account key sealed to it,
//! and the account key's org wrap. Keys stay behind handles; the token
//! string comes out, because the user copies it.

use serde::Serialize;
use wasm_bindgen::prelude::*;
use wirevault_core::crypto::service;

use crate::vault::{insert_with_key, with_key};
use crate::{core_err, handles, key32, to_js};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsNewServiceToken {
    token: String,
    #[serde(with = "serde_bytes")]
    auth_key_hash: Vec<u8>,
    wrapped_key: String,
}

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
export interface NewServiceToken { token: string; authKeyHash: Uint8Array; wrappedKey: string }
"#;

/// A fresh token `token_id` (a UUID) for the account key behind `account_handle`.
#[wasm_bindgen(js_name = newServiceToken, unchecked_return_type = "NewServiceToken")]
pub fn new_service_token(account_handle: u32, token_id: &str) -> Result<JsValue, JsError> {
    let made = with_key(account_handle, |k| service::new_service_token(k, token_id))?;
    to_js(&JsNewServiceToken {
        token: made.token.to_string(),
        auth_key_hash: made.auth_key_hash.to_vec(),
        wrapped_key: made.wrapped_key,
    })
}

/// The account key sealed to `token`, behind a new handle.
#[wasm_bindgen(js_name = openServiceToken)]
pub fn open_service_token(token: &str, wrapped_key: &str) -> Result<u32, JsError> {
    let (token_id, secret) = service::parse_service_token(token).map_err(core_err)?;
    let (_, wrap_key) = service::service_token_keys(&secret);
    let key = service::open_service_key(wrapped_key, &wrap_key, &token_id).map_err(core_err)?;
    Ok(handles::insert(key))
}

#[wasm_bindgen(js_name = wrapServiceAccountKey)]
pub fn wrap_service_account_key(
    account_handle: u32,
    org_public_key: &[u8],
    org_id: &str,
    org_key_id: u32,
) -> Result<String, JsError> {
    let op = key32(org_public_key)?;
    with_key(account_handle, |k| {
        service::wrap_service_account_key(k, op, org_id, org_key_id)
    })
}

#[wasm_bindgen(js_name = unwrapServiceAccountKey)]
pub fn unwrap_service_account_key(
    org_handle: u32,
    envelope: &str,
    org_id: &str,
    org_key_id: u32,
) -> Result<u32, JsError> {
    insert_with_key(org_handle, |k| {
        service::unwrap_service_account_key(envelope, k, org_id, org_key_id)
    })
}

#[wasm_bindgen(js_name = wrapServiceMembershipKey)]
pub fn wrap_service_membership_key(
    membership_handle: u32,
    account_public_key: &[u8],
    org_id: &str,
    key_id: u32,
) -> Result<String, JsError> {
    let ap = key32(account_public_key)?;
    with_key(membership_handle, |k| {
        service::wrap_service_membership_key(k, ap, org_id, key_id)
    })
}
