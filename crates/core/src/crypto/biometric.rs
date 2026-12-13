//! The desktop app's Windows Hello unlock: the account key sealed with a key
//! derived from the signature of a Windows Hello key over a fixed challenge.
//! Hello keys are RSA with PKCS#1 v1.5 signatures, which are deterministic:
//! the same key over the same challenge gives the same wrap key every time.

use hkdf::Hkdf;
use sha2::Sha256;
use zeroize::Zeroizing;

use super::{KEY_LEN, Secret32, aad, open, seal};
use crate::CoreError;

const INFO: &[u8] = b"wirevault/biometric/v1";

/// HKDF-SHA256(salt = empty, ikm = `signature`, info = `wirevault/biometric/v1`).
pub fn biometric_key(signature: &[u8]) -> Secret32 {
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    Hkdf::<Sha256>::new(None, signature)
        .expand(INFO, out.as_mut())
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    out
}

/// `wv1.xc20p` envelope of the account key under [`biometric_key`], bound to
/// `aad::biometric_unlock(origin, user_id)`.
pub fn seal_biometric(
    account_key: &[u8; KEY_LEN],
    signature: &[u8],
    origin: &str,
    user_id: &str,
) -> Result<String, CoreError> {
    seal(
        &biometric_key(signature),
        account_key,
        &aad::biometric_unlock(origin, user_id),
    )
}

/// Another signature, origin or account is `Decrypt`.
pub fn open_biometric(
    envelope: &str,
    signature: &[u8],
    origin: &str,
    user_id: &str,
) -> Result<Secret32, CoreError> {
    let opened = open(
        &biometric_key(signature),
        envelope,
        &aad::biometric_unlock(origin, user_id),
    )?;
    let bytes: [u8; KEY_LEN] = opened
        .as_slice()
        .try_into()
        .map_err(|_| CoreError::KeyLength)?;
    Ok(Zeroizing::new(bytes))
}
