//! Automation service accounts: a token `wvs_<tokenId>_<secret>` (32 random
//! bytes, base64url) gives an auth key, whose SHA-256 the server keeps, and a
//! wrap key that seals the account key per token. The account key is also
//! wrapped to the org key, so owners and admins can seal it to further tokens.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use hkdf::Hkdf;
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use super::{
    KEY_LEN, NONCE_LEN, Secret32, aad, open, random_array, random_key, seal, seal_with_nonce,
    unwrap_key, wrap_key,
};
use crate::CoreError;

const PREFIX: &str = "wvs_";
const ID_LEN: usize = 36;
const AUTH_INFO: &[u8] = b"wirevault/service-token/auth/v1";
const WRAP_INFO: &[u8] = b"wirevault/service-token/wrap/v1";

/// HKDF-SHA256(salt = empty, ikm = `secret`) with the info strings
/// `wirevault/service-token/auth/v1` and `wirevault/service-token/wrap/v1`:
/// `(auth_key, wrap_key)`.
pub fn service_token_keys(secret: &[u8; KEY_LEN]) -> (Secret32, Secret32) {
    let hk = Hkdf::<Sha256>::new(None, secret);
    let expand = |info: &[u8]| {
        let mut out = Zeroizing::new([0u8; KEY_LEN]);
        hk.expand(info, out.as_mut())
            .expect("32 bytes is a valid HKDF-SHA256 output length");
        out
    };
    (expand(AUTH_INFO), expand(WRAP_INFO))
}

/// `wv1.xc20p` envelope of the account key under the token's wrap key, bound
/// to `aad::service_token(token_id)`.
pub fn seal_service_key(
    account_key: &[u8; KEY_LEN],
    wrap_key: &[u8; KEY_LEN],
    token_id: &str,
) -> Result<String, CoreError> {
    seal(wrap_key, account_key, &aad::service_token(token_id))
}

/// Another wrap key or token id is `Decrypt`.
pub fn open_service_key(
    envelope: &str,
    wrap_key: &[u8; KEY_LEN],
    token_id: &str,
) -> Result<Secret32, CoreError> {
    let opened = open(wrap_key, envelope, &aad::service_token(token_id))?;
    let bytes: [u8; KEY_LEN] = opened
        .as_slice()
        .try_into()
        .map_err(|_| CoreError::KeyLength)?;
    Ok(Zeroizing::new(bytes))
}

/// A UUID in its 8-4-4-4-12 hex form, either case.
fn is_uuid(id: &str) -> bool {
    id.len() == ID_LEN
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// `wvs_<token_id>_<secret base64url>`; `InvalidInput` unless `token_id` is a UUID.
pub fn format_service_token(
    token_id: &str,
    secret: &[u8; KEY_LEN],
) -> Result<Zeroizing<String>, CoreError> {
    if !is_uuid(token_id) {
        return Err(CoreError::InvalidInput);
    }
    let mut out = Zeroizing::new(String::with_capacity(PREFIX.len() + ID_LEN + 1 + 43));
    out.push_str(PREFIX);
    out.push_str(token_id);
    out.push('_');
    B64.encode_string(secret, &mut out);
    Ok(out)
}

/// `(token_id, secret)` of a token exactly as `format_service_token` writes
/// it (no whitespace, no padding, canonical base64url); else `InvalidInput`.
pub fn parse_service_token(token: &str) -> Result<(String, Secret32), CoreError> {
    let rest = token.strip_prefix(PREFIX).ok_or(CoreError::InvalidInput)?;
    // The id has a fixed length: the secret may hold `_` itself.
    let id = rest.get(..ID_LEN).ok_or(CoreError::InvalidInput)?;
    let encoded = rest[ID_LEN..]
        .strip_prefix('_')
        .ok_or(CoreError::InvalidInput)?;
    if !is_uuid(id) {
        return Err(CoreError::InvalidInput);
    }
    let decoded = Zeroizing::new(B64.decode(encoded).map_err(|_| CoreError::InvalidInput)?);
    let secret: [u8; KEY_LEN] = decoded
        .as_slice()
        .try_into()
        .map_err(|_| CoreError::InvalidInput)?;
    Ok((id.to_owned(), Zeroizing::new(secret)))
}

/// What the creating client sends (`auth_key_hash`, `wrapped_key`) and shows
/// once (`token`).
pub struct NewServiceToken {
    pub token: Zeroizing<String>,
    pub auth_key_hash: [u8; KEY_LEN],
    pub wrapped_key: String,
}

/// A fresh secret for the token `token_id` (a UUID the client chose).
pub fn new_service_token(
    account_key: &[u8; KEY_LEN],
    token_id: &str,
) -> Result<NewServiceToken, CoreError> {
    let secret = random_key()?;
    new_service_token_with(account_key, token_id, &secret, &random_array()?)
}

pub(crate) fn new_service_token_with(
    account_key: &[u8; KEY_LEN],
    token_id: &str,
    secret: &[u8; KEY_LEN],
    nonce: &[u8; NONCE_LEN],
) -> Result<NewServiceToken, CoreError> {
    let token = format_service_token(token_id, secret)?;
    let (auth_key, wrap_key) = service_token_keys(secret);
    Ok(NewServiceToken {
        token,
        auth_key_hash: Sha256::digest(*auth_key).into(),
        wrapped_key: seal_with_nonce(&wrap_key, nonce, account_key, &aad::service_token(token_id)),
    })
}

/// The account key wrapped to the org key `org_key_id` (`orgWrap`).
pub fn wrap_service_account_key(
    account_key: &[u8; KEY_LEN],
    org_public: &[u8; KEY_LEN],
    org_id: &str,
    org_key_id: u32,
) -> Result<String, CoreError> {
    wrap_key(
        account_key,
        org_public,
        &aad::service_account_key(org_id, org_key_id),
    )
}

/// The caller checks the opened key against the account's public key: the
/// AAD does not name the account.
pub fn unwrap_service_account_key(
    envelope: &str,
    org_private: &[u8; KEY_LEN],
    org_id: &str,
    org_key_id: u32,
) -> Result<Secret32, CoreError> {
    unwrap_key(
        envelope,
        org_private,
        &aad::service_account_key(org_id, org_key_id),
    )
}

/// The membership key's `privateWrap`, to the account public key.
pub fn wrap_service_membership_key(
    membership_private: &[u8; KEY_LEN],
    account_public: &[u8; KEY_LEN],
    org_id: &str,
    key_id: u32,
) -> Result<String, CoreError> {
    wrap_key(
        membership_private,
        account_public,
        &aad::service_membership_key(org_id, key_id),
    )
}

pub fn unwrap_service_membership_key(
    envelope: &str,
    account_private: &[u8; KEY_LEN],
    org_id: &str,
    key_id: u32,
) -> Result<Secret32, CoreError> {
    unwrap_key(
        envelope,
        account_private,
        &aad::service_membership_key(org_id, key_id),
    )
}
