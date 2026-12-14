//! Single-item sharing (`ItemGrant`): the item key wrapped to a person's
//! membership or account key, or to a team key, from the sharer's key
//! (the membership key inside an org, the account key otherwise). An
//! authenticated `wrap_key_from` envelope (`wv1.x25519a-xc20p`) with its own
//! AAD domain: it opens only with the sharer's public key.

use super::{KEY_LEN, Secret32, aad, unwrap_key_from, wrap_key_from};
use crate::CoreError;

pub fn wrap_item_grant(
    item_key: &[u8; KEY_LEN],
    sender_private: &[u8; KEY_LEN],
    recipient_public: &[u8; KEY_LEN],
    item_id: &str,
    item_key_version: u32,
) -> Result<String, CoreError> {
    wrap_key_from(
        item_key,
        sender_private,
        recipient_public,
        &aad::item_grant(item_id, item_key_version),
    )
}

/// Another sender, recipient, item or key version is `Decrypt`.
pub fn unwrap_item_grant(
    envelope: &str,
    recipient_private: &[u8; KEY_LEN],
    sender_public: &[u8; KEY_LEN],
    item_id: &str,
    item_key_version: u32,
) -> Result<Secret32, CoreError> {
    unwrap_key_from(
        envelope,
        recipient_private,
        sender_public,
        &aad::item_grant(item_id, item_key_version),
    )
}
