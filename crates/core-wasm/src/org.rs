//! Membership key, org key and key fingerprints. Keys stay behind handles.

use serde::Serialize;
use wasm_bindgen::prelude::*;
use wirevault_core::account;
use wirevault_core::crypto::{self, org};

use crate::vault::{insert_with_key, with_key};
use crate::{core_err, handles, key32, to_js, unknown_handle};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsNewKeyPair {
    handle: u32,
    #[serde(with = "serde_bytes")]
    public_key: Vec<u8>,
}

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
export interface NewKeyPair { handle: number; publicKey: Uint8Array }
"#;

#[wasm_bindgen(js_name = newKeyPair, unchecked_return_type = "NewKeyPair")]
pub fn new_key_pair() -> Result<JsValue, JsError> {
    let kp = crypto::generate_key_pair().map_err(core_err)?;
    to_js(&JsNewKeyPair {
        public_key: kp.public.to_vec(),
        handle: handles::insert(kp.private),
    })
}

#[wasm_bindgen(js_name = wrapMembershipKey)]
pub fn wrap_membership_key(
    membership_handle: u32,
    user_public_key: &[u8],
    user_id: &str,
    org_id: &str,
    key_id: u32,
) -> Result<String, JsError> {
    let up = key32(user_public_key)?;
    with_key(membership_handle, |k| {
        org::wrap_membership_key(k, up, user_id, org_id, key_id)
    })
}

#[wasm_bindgen(js_name = unwrapMembershipKey)]
pub fn unwrap_membership_key(
    account_handle: u32,
    envelope: &str,
    user_id: &str,
    org_id: &str,
    key_id: u32,
) -> Result<u32, JsError> {
    insert_with_key(account_handle, |k| {
        org::unwrap_membership_key(envelope, k, user_id, org_id, key_id)
    })
}

#[wasm_bindgen(js_name = wrapOrgKey)]
pub fn wrap_org_key(
    org_handle: u32,
    member_public_key: &[u8],
    org_id: &str,
    key_id: u32,
    member_id: &str,
) -> Result<String, JsError> {
    let mp = key32(member_public_key)?;
    with_key(org_handle, |k| {
        org::wrap_org_key(k, mp, org_id, key_id, member_id)
    })
}

#[wasm_bindgen(js_name = unwrapOrgKey)]
pub fn unwrap_org_key(
    membership_handle: u32,
    envelope: &str,
    org_id: &str,
    key_id: u32,
    member_id: &str,
) -> Result<u32, JsError> {
    insert_with_key(membership_handle, |k| {
        org::unwrap_org_key(envelope, k, org_id, key_id, member_id)
    })
}

#[wasm_bindgen]
pub fn fingerprint(public_key: &[u8]) -> Result<String, JsError> {
    Ok(org::fingerprint(key32(public_key)?))
}

#[wasm_bindgen(js_name = wrapMembershipRecovery)]
pub fn wrap_membership_recovery(
    membership_handle: u32,
    org_public_key: &[u8],
    org_id: &str,
    org_key_id: u32,
    member_id: &str,
    membership_key_id: u32,
) -> Result<String, JsError> {
    let op = key32(org_public_key)?;
    with_key(membership_handle, |k| {
        org::wrap_membership_recovery(k, op, org_id, org_key_id, member_id, membership_key_id)
    })
}

#[wasm_bindgen(js_name = unwrapMembershipRecovery)]
pub fn unwrap_membership_recovery(
    org_handle: u32,
    envelope: &str,
    org_id: &str,
    org_key_id: u32,
    member_id: &str,
    membership_key_id: u32,
) -> Result<u32, JsError> {
    insert_with_key(org_handle, |k| {
        org::unwrap_membership_recovery(
            envelope,
            k,
            org_id,
            org_key_id,
            member_id,
            membership_key_id,
        )
    })
}

/// Seals the user data key under a key derived from the account private key (`user_handle`).
#[wasm_bindgen(js_name = wrapUserDataKey)]
pub fn wrap_user_data_key(
    data_key_handle: u32,
    user_handle: u32,
    user_id: &str,
    key_id: u32,
) -> Result<String, JsError> {
    if !handles::contains(user_handle) {
        return Err(unknown_handle());
    }
    with_key(data_key_handle, |k| {
        handles::with(user_handle, |up| {
            account::wrap_user_data_key(k, up, user_id, key_id)
        })
        .expect("checked above")
    })
}

#[wasm_bindgen(js_name = unwrapUserDataKey)]
pub fn unwrap_user_data_key(
    user_handle: u32,
    envelope: &str,
    user_id: &str,
    key_id: u32,
) -> Result<u32, JsError> {
    insert_with_key(user_handle, |k| {
        account::unwrap_user_data_key(envelope, k, user_id, key_id)
    })
}
