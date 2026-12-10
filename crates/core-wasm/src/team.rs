//! Team key wraps. Keys stay behind handles.

use wasm_bindgen::prelude::*;
use wirevault_core::crypto::team;

use crate::key32;
use crate::vault::{insert_with_key, with_key};

#[wasm_bindgen(js_name = wrapTeamKey)]
pub fn wrap_team_key(
    team_handle: u32,
    recipient_public_key: &[u8],
    team_id: &str,
    key_id: u32,
    grantee_type: &str,
    grantee_id: &str,
) -> Result<String, JsError> {
    let rp = key32(recipient_public_key)?;
    with_key(team_handle, |k| {
        team::wrap_team_key(k, rp, team_id, key_id, grantee_type, grantee_id)
    })
}

#[wasm_bindgen(js_name = unwrapTeamKey)]
pub fn unwrap_team_key(
    recipient_handle: u32,
    envelope: &str,
    team_id: &str,
    key_id: u32,
    grantee_type: &str,
    grantee_id: &str,
) -> Result<u32, JsError> {
    insert_with_key(recipient_handle, |k| {
        team::unwrap_team_key(envelope, k, team_id, key_id, grantee_type, grantee_id)
    })
}
