//! Account keys: one X25519 private key, wrapped under the master password and under
//! eight recovery codes. The server only ever sees the wraps and the public key.

pub mod recovery;

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::CoreError;
use crate::crypto::{
    KdfParams, Secret32, aad, derive_key, generate_key_pair, open, public_key_of, random_array,
    random_salt, seal_with_nonce, unwrap_key, wrap_key,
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

/// The user data key wrapped to an account public key (used to re-wrap it to a new account key).
pub fn wrap_user_data_key(
    data_key: &[u8; 32],
    user_public: &[u8; 32],
    user_id: &str,
    key_id: u32,
) -> Result<String, CoreError> {
    wrap_key(data_key, user_public, &aad::user_data_key(user_id, key_id))
}

pub fn unwrap_user_data_key(
    envelope: &str,
    user_private: &[u8; 32],
    user_id: &str,
    key_id: u32,
) -> Result<Secret32, CoreError> {
    unwrap_key(envelope, user_private, &aad::user_data_key(user_id, key_id))
}
