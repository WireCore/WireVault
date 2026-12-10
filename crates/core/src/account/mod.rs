//! Account keys: one X25519 private key, wrapped under the master password and under
//! eight recovery codes. The server only ever sees the wraps and the public key.

pub mod recovery;

use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::CoreError;
use crate::crypto::{
    KdfParams, Secret32, aad, derive_key, generate_key_pair, open, public_key_of, random_array,
    random_salt, seal_with_nonce,
};

pub const RECOVERY_CODE_COUNT: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WrapKind {
    Password,
    RecoveryCode,
}

impl WrapKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::RecoveryCode => "recovery_code",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretWrap {
    #[serde(with = "serde_bytes")]
    pub kdf_salt: [u8; 16],
    pub kdf_params: KdfParams,
    pub envelope: String,
}

pub struct RecoveryCode {
    pub code: Zeroizing<String>,
    pub label: String,
    pub wrap: SecretWrap,
}

pub struct AccountSetup {
    pub public_key: [u8; 32],
    pub private_key: Secret32,
    pub password: SecretWrap,
    pub recovery: Vec<RecoveryCode>,
}

/// Recovery codes are normalized before the KDF; passwords are NFC-normalized by `derive_key`.
fn derive(
    kind: WrapKind,
    secret: &str,
    salt: &[u8],
    params: KdfParams,
) -> Result<Secret32, CoreError> {
    match kind {
        WrapKind::Password => derive_key(secret, salt, params),
        WrapKind::RecoveryCode => derive_key(&recovery::normalize(secret), salt, params),
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_wrap(
    user_id: &str,
    key_id: u32,
    kind: WrapKind,
    secret: &str,
    private_key: &[u8; 32],
    kdf_salt: [u8; 16],
    kdf_params: KdfParams,
    nonce: &[u8; 24],
) -> Result<SecretWrap, CoreError> {
    let key = derive(kind, secret, &kdf_salt, kdf_params)?;
    let envelope = seal_with_nonce(
        &key,
        nonce,
        private_key,
        &aad::user_key(user_id, key_id, kind),
    );
    Ok(SecretWrap {
        kdf_salt,
        kdf_params,
        envelope,
    })
}

/// Fresh salt, fresh nonce, default KDF params.
pub fn wrap_private_key(
    user_id: &str,
    key_id: u32,
    kind: WrapKind,
    secret: &str,
    private_key: &[u8; 32],
) -> Result<SecretWrap, CoreError> {
    build_wrap(
        user_id,
        key_id,
        kind,
        secret,
        private_key,
        random_salt()?,
        KdfParams::default(),
        &random_array()?,
    )
}

pub fn new_recovery_codes(
    user_id: &str,
    key_id: u32,
    private_key: &[u8; 32],
) -> Result<Vec<RecoveryCode>, CoreError> {
    let mut labels: Vec<String> = Vec::with_capacity(RECOVERY_CODE_COUNT);
    (0..RECOVERY_CODE_COUNT)
        .map(|_| {
            // Labels (20 bits) identify the wrap; re-roll on a collision.
            let code = loop {
                let c = recovery::new_code()?;
                let l = recovery::label(&c);
                if !labels.contains(&l) {
                    labels.push(l);
                    break c;
                }
            };
            let wrap =
                wrap_private_key(user_id, key_id, WrapKind::RecoveryCode, &code, private_key)?;
            Ok(RecoveryCode {
                label: labels.last().cloned().expect("pushed above"),
                code,
                wrap,
            })
        })
        .collect()
}

pub fn setup(user_id: &str, key_id: u32, master_password: &str) -> Result<AccountSetup, CoreError> {
    let pair = generate_key_pair()?;
    let password = wrap_private_key(
        user_id,
        key_id,
        WrapKind::Password,
        master_password,
        &pair.private,
    )?;
    let recovery = new_recovery_codes(user_id, key_id, &pair.private)?;
    Ok(AccountSetup {
        public_key: pair.public,
        private_key: pair.private,
        password,
        recovery,
    })
}

/// Checks the stored KDF params, derives, opens, and compares the result with the
/// public key the server claims: a swapped wrap never yields a silently wrong key.
pub fn unlock(
    user_id: &str,
    key_id: u32,
    kind: WrapKind,
    secret: &str,
    wrap: &SecretWrap,
    expected_public_key: &[u8; 32],
) -> Result<Secret32, CoreError> {
    wrap.kdf_params.check()?;
    let key = derive(kind, secret, &wrap.kdf_salt, wrap.kdf_params)?;
    let plain = open(&key, &wrap.envelope, &aad::user_key(user_id, key_id, kind))?;
    let mut private = Zeroizing::new([0u8; 32]);
    if plain.len() != private.len() {
        return Err(CoreError::KeyLength);
    }
    private.copy_from_slice(&plain);
    if public_key_of(&private) != *expected_public_key {
        return Err(CoreError::KeyMismatch);
    }
    Ok(private)
}

const USER_DATA_KEY_WRAP_INFO: &[u8] = b"wirevault/user-data-key-wrap/v1";

/// Symmetric key that seals the user data key: only the holder of the account private key has it,
/// so the server cannot plant a data key of its own (an X25519 wrap to the public key could).
fn user_data_key_seal_key(user_private: &[u8; 32]) -> Secret32 {
    let mut out = Zeroizing::new([0u8; 32]);
    Hkdf::<Sha256>::new(None, user_private)
        .expand(USER_DATA_KEY_WRAP_INFO, out.as_mut())
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    out
}

pub(crate) fn wrap_user_data_key_with(
    data_key: &[u8; 32],
    user_private: &[u8; 32],
    user_id: &str,
    key_id: u32,
    nonce: &[u8; 24],
) -> String {
    seal_with_nonce(
        &user_data_key_seal_key(user_private),
        nonce,
        data_key,
        &aad::user_data_key(user_id, key_id),
    )
}

/// The user data key sealed under a key derived from the account private key (used to carry it
/// over to a new account key).
pub fn wrap_user_data_key(
    data_key: &[u8; 32],
    user_private: &[u8; 32],
    user_id: &str,
    key_id: u32,
) -> Result<String, CoreError> {
    Ok(wrap_user_data_key_with(
        data_key,
        user_private,
        user_id,
        key_id,
        &random_array()?,
    ))
}

pub fn unwrap_user_data_key(
    envelope: &str,
    user_private: &[u8; 32],
    user_id: &str,
    key_id: u32,
) -> Result<Secret32, CoreError> {
    let plain = open(
        &user_data_key_seal_key(user_private),
        envelope,
        &aad::user_data_key(user_id, key_id),
    )?;
    let mut key = Zeroizing::new([0u8; 32]);
    if plain.len() != key.len() {
        return Err(CoreError::KeyLength);
    }
    key.copy_from_slice(&plain);
    Ok(key)
}
