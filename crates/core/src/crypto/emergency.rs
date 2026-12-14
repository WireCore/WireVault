//! Emergency access: the owner's client wraps, to the trusted person's
//! account key, the vault keys of the owner's private vaults (`view`) or the
//! owner's account private key (`takeover`). Plain `wrap_key` envelopes
//! (`wv1.x25519-xc20p`) bound to `aad::emergency(contact_id, kind)`. The
//! waiting period is the server's to enforce, not the cryptography's.

use super::{KEY_LEN, Secret32, aad, public_key_of, unwrap_key, wrap_key};
use crate::CoreError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EmergencyKind {
    View,
    Takeover,
}

impl EmergencyKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::View => "view",
            Self::Takeover => "takeover",
        }
    }
}

/// A vault key for a `view` contact. The AAD does not name the vault: a
/// swapped wrap opens to a key whose item keys do not open.
pub fn wrap_emergency_vault_key(
    vault_key: &[u8; KEY_LEN],
    trustee_public: &[u8; KEY_LEN],
    contact_id: &str,
) -> Result<String, CoreError> {
    wrap_key(
        vault_key,
        trustee_public,
        &aad::emergency(contact_id, EmergencyKind::View),
    )
}

pub fn unwrap_emergency_vault_key(
    envelope: &str,
    trustee_private: &[u8; KEY_LEN],
    contact_id: &str,
) -> Result<Secret32, CoreError> {
    unwrap_key(
        envelope,
        trustee_private,
        &aad::emergency(contact_id, EmergencyKind::View),
    )
}

/// The owner's account private key for a `takeover` contact.
pub fn wrap_emergency_account_key(
    account_private: &[u8; KEY_LEN],
    trustee_public: &[u8; KEY_LEN],
    contact_id: &str,
) -> Result<String, CoreError> {
    wrap_key(
        account_private,
        trustee_public,
        &aad::emergency(contact_id, EmergencyKind::Takeover),
    )
}

/// `KeyMismatch` unless the opened key belongs to `owner_public`.
pub fn unwrap_emergency_account_key(
    envelope: &str,
    trustee_private: &[u8; KEY_LEN],
    contact_id: &str,
    owner_public: &[u8; KEY_LEN],
) -> Result<Secret32, CoreError> {
    let key = unwrap_key(
        envelope,
        trustee_private,
        &aad::emergency(contact_id, EmergencyKind::Takeover),
    )?;
    if public_key_of(&key) != *owner_public {
        return Err(CoreError::KeyMismatch);
    }
    Ok(key)
}
