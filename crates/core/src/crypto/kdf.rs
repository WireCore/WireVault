use argon2::{Algorithm, Argon2, Params, Version};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;
use zeroize::Zeroizing;

use super::{KEY_LEN, Secret32};
use crate::CoreError;

/// Argon2id parameters; they travel with the stored data so they can be raised later.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct KdfParams {
    pub m: u32,
    pub t: u32,
    pub p: u32,
}

impl Default for KdfParams {
    fn default() -> Self {
        Self {
            m: 65536,
            t: 3,
            p: 1,
        }
    }
}

/// The password is NFC-normalized first: macOS types NFD, Windows NFC, and the
/// same text must give the same key.
pub fn derive_key(password: &str, salt: &[u8], params: KdfParams) -> Result<Secret32, CoreError> {
    let config = Params::new(params.m, params.t, params.p, Some(KEY_LEN))
        .map_err(|_| CoreError::KdfParams)?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, config);

    let normalized = Zeroizing::new(password.nfc().collect::<String>());
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    argon
        .hash_password_into(normalized.as_bytes(), salt, out.as_mut())
        .map_err(|_| CoreError::Kdf)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nfc_and_nfd_passwords_derive_the_same_key() {
        let p = KdfParams {
            m: 1024,
            t: 1,
            p: 1,
        };
        let salt = [7u8; 16];
        assert_eq!(
            *derive_key("Mu\u{0308}ller🔑", &salt, p).unwrap(),
            *derive_key("Müller🔑", &salt, p).unwrap()
        );
    }

    #[test]
    fn kdf_rejects_unusable_params() {
        assert!(matches!(
            derive_key("x", &[0; 16], KdfParams { m: 1, t: 0, p: 0 }),
            Err(CoreError::KdfParams)
        ));
    }
}
