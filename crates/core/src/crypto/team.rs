//! Team keys: the private team key wrapped to a membership key (`member`) or to
//! the org key (`org`). Plain `wrap_key` envelopes with their own AAD domain.

use super::{KEY_LEN, Secret32, aad, unwrap_key, wrap_key};
use crate::CoreError;

fn check(grantee_type: &str) -> Result<(), CoreError> {
    match grantee_type {
        "member" | "org" => Ok(()),
        _ => Err(CoreError::InvalidInput),
    }
}

pub fn wrap_team_key(
    private: &[u8; KEY_LEN],
    recipient_public: &[u8; KEY_LEN],
    team_id: &str,
    key_id: u32,
    grantee_type: &str,
    grantee_id: &str,
) -> Result<String, CoreError> {
    check(grantee_type)?;
    wrap_key(
        private,
        recipient_public,
        &aad::team_key(team_id, key_id, grantee_type, grantee_id),
    )
}

pub fn unwrap_team_key(
    envelope: &str,
    recipient_private: &[u8; KEY_LEN],
    team_id: &str,
    key_id: u32,
    grantee_type: &str,
    grantee_id: &str,
) -> Result<Secret32, CoreError> {
    check(grantee_type)?;
    unwrap_key(
        envelope,
        recipient_private,
        &aad::team_key(team_id, key_id, grantee_type, grantee_id),
    )
}
