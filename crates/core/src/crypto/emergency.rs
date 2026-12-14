//! Emergency access: the owner's client wraps, to the trusted person's
//! account key, the vault keys of the owner's private vaults (`view`) or the
//! owner's account private key (`takeover`). Authenticated `wrap_key_from`
//! envelopes (`wv1.x25519a-xc20p`) from the owner's account key, bound to
//! `aad::emergency_view` or `aad::emergency_takeover`. The waiting period is
//! the server's to enforce, not the cryptography's.

use super::{KEY_LEN, Secret32, aad, public_key_of, unwrap_key_from, wrap_key_from};
use crate::CoreError;

/// The vault key `vault_id` / `vault_key_version` for a `view` contact.
pub fn wrap_emergency_vault_key(
    vault_key: &[u8; KEY_LEN],
    owner_private: &[u8; KEY_LEN],
    trustee_public: &[u8; KEY_LEN],
    contact_id: &str,
    vault_id: &str,
    vault_key_version: u32,
) -> Result<String, CoreError> {
    wrap_key_from(
        vault_key,
        owner_private,
        trustee_public,
        &aad::emergency_view(contact_id, vault_id, vault_key_version),
    )
}

/// Another owner, trustee, contact, vault or version is `Decrypt`.
pub fn unwrap_emergency_vault_key(
    envelope: &str,
    trustee_private: &[u8; KEY_LEN],
    owner_public: &[u8; KEY_LEN],
    contact_id: &str,
    vault_id: &str,
    vault_key_version: u32,
) -> Result<Secret32, CoreError> {
    unwrap_key_from(
        envelope,
        trustee_private,
        owner_public,
        &aad::emergency_view(contact_id, vault_id, vault_key_version),
    )
}

/// The owner's account private key (version `account_key_version`) for a
/// `takeover` contact; the owner's key is also the sender.
pub fn wrap_emergency_account_key(
    account_private: &[u8; KEY_LEN],
    trustee_public: &[u8; KEY_LEN],
    contact_id: &str,
    account_key_version: u32,
) -> Result<String, CoreError> {
    wrap_key_from(
        account_private,
        account_private,
        trustee_public,
        &aad::emergency_takeover(contact_id, account_key_version),
    )
}

/// `Decrypt` for another owner, trustee, contact or version; `KeyMismatch`
/// unless the opened key belongs to `owner_public`.
pub fn unwrap_emergency_account_key(
    envelope: &str,
    trustee_private: &[u8; KEY_LEN],
    owner_public: &[u8; KEY_LEN],
    contact_id: &str,
    account_key_version: u32,
) -> Result<Secret32, CoreError> {
    let key = unwrap_key_from(
        envelope,
        trustee_private,
        owner_public,
        &aad::emergency_takeover(contact_id, account_key_version),
    )?;
    if public_key_of(&key) != *owner_public {
        return Err(CoreError::KeyMismatch);
    }
    Ok(key)
}
