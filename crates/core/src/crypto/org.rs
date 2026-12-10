//! Organisation keys: a membership key (wrapped to the user key) and an org key
//! (wrapped to each membership key). Both are X25519 key pairs; the wraps are
//! plain `wrap_key` envelopes with their own AAD domains.

use sha2::{Digest, Sha256};

use super::{KEY_LEN, Secret32, aad, unwrap_key, wrap_key};
use crate::CoreError;

pub fn wrap_membership_key(
    private: &[u8; KEY_LEN],
    user_public: &[u8; KEY_LEN],
    user_id: &str,
    org_id: &str,
    key_id: u32,
) -> Result<String, CoreError> {
    wrap_key(
        private,
        user_public,
        &aad::membership_key(user_id, org_id, key_id),
    )
}

pub fn unwrap_membership_key(
    envelope: &str,
    user_private: &[u8; KEY_LEN],
    user_id: &str,
    org_id: &str,
    key_id: u32,
) -> Result<Secret32, CoreError> {
    unwrap_key(
        envelope,
        user_private,
        &aad::membership_key(user_id, org_id, key_id),
    )
}

pub fn wrap_org_key(
    private: &[u8; KEY_LEN],
    member_public: &[u8; KEY_LEN],
    org_id: &str,
    key_id: u32,
    member_id: &str,
) -> Result<String, CoreError> {
    wrap_key(
        private,
        member_public,
        &aad::org_key(org_id, key_id, member_id),
    )
}

pub fn unwrap_org_key(
    envelope: &str,
    member_private: &[u8; KEY_LEN],
    org_id: &str,
    key_id: u32,
    member_id: &str,
) -> Result<Secret32, CoreError> {
    unwrap_key(
        envelope,
        member_private,
        &aad::org_key(org_id, key_id, member_id),
    )
}

/// The membership private key wrapped to the org public key, so org admins can
/// recover a member's membership key.
pub fn wrap_membership_recovery(
    membership_private: &[u8; KEY_LEN],
    org_public: &[u8; KEY_LEN],
    org_id: &str,
    org_key_id: u32,
    member_id: &str,
    membership_key_id: u32,
) -> Result<String, CoreError> {
    wrap_key(
        membership_private,
        org_public,
        &aad::membership_recovery(org_id, org_key_id, member_id, membership_key_id),
    )
}

pub fn unwrap_membership_recovery(
    envelope: &str,
    org_private: &[u8; KEY_LEN],
    org_id: &str,
    org_key_id: u32,
    member_id: &str,
    membership_key_id: u32,
) -> Result<Secret32, CoreError> {
    unwrap_key(
        envelope,
        org_private,
        &aad::membership_recovery(org_id, org_key_id, member_id, membership_key_id),
    )
}

/// First 16 bytes of `SHA-256("wirevault/fingerprint/v1" || 0x00 || public)` as
/// 8 lowercase hex groups of 4, separated by spaces.
pub fn fingerprint(public: &[u8; KEY_LEN]) -> String {
    let mut h = Sha256::new();
    h.update(b"wirevault/fingerprint/v1\0");
    h.update(public);
    let digest = h.finalize();
    digest[..16]
        .chunks(2)
        .map(|c| format!("{:02x}{:02x}", c[0], c[1]))
        .collect::<Vec<_>>()
        .join(" ")
}
