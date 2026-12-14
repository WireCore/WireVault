//! Single-item sharing (`ItemGrant`): the item key wrapped to a person's
//! membership or account key, or to a team key. A plain `wrap_key` envelope
//! (`wv1.x25519-xc20p`) with its own AAD domain.

use super::{KEY_LEN, Secret32, aad, unwrap_key, wrap_key};
use crate::CoreError;

pub fn wrap_item_grant(
    item_key: &[u8; KEY_LEN],
    recipient_public: &[u8; KEY_LEN],
    item_id: &str,
    item_key_version: u32,
) -> Result<String, CoreError> {
    wrap_key(
        item_key,
        recipient_public,
        &aad::item_grant(item_id, item_key_version),
    )
}

/// Another recipient, item or key version is `Decrypt`.
pub fn unwrap_item_grant(
    envelope: &str,
    recipient_private: &[u8; KEY_LEN],
    item_id: &str,
    item_key_version: u32,
) -> Result<Secret32, CoreError> {
    unwrap_key(
        envelope,
        recipient_private,
        &aad::item_grant(item_id, item_key_version),
    )
}
