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

impl KdfParams {
    pub const MIN: Self = Self {
        m: 19456,
        t: 2,
        p: 1,
    };
    pub const MAX: Self = Self {
        m: 262144,
        t: 10,
        p: 8,
    };

    /// Stored params are untrusted input; check them before Argon2 allocates `m` KiB.
    pub fn check(&self) -> Result<(), CoreError> {
        let (lo, hi) = (Self::MIN, Self::MAX);
        if (lo.m..=hi.m).contains(&self.m)
            && (lo.t..=hi.t).contains(&self.t)
            && (lo.p..=hi.p).contains(&self.p)
        {
            Ok(())
        } else {
            Err(CoreError::KdfParams)
        }
    }
}

/// Argon2 itself accepts 8 bytes.
const MIN_SALT_LEN: usize = 8;

/// The password is NFC-normalized first: macOS types NFD, Windows NFC, and the
/// same text must give the same key.
pub fn derive_key(password: &str, salt: &[u8], params: KdfParams) -> Result<Secret32, CoreError> {
    params.check()?;
    if salt.len() < MIN_SALT_LEN {
        return Err(CoreError::KdfParams);
    }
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
    use std::time::{Duration, Instant};

    #[test]
    fn nfc_and_nfd_passwords_derive_the_same_key() {
        let p = KdfParams::MIN;
        let salt = [7u8; 16];
        assert_eq!(
            *derive_key("Mu\u{0308}ller🔑", &salt, p).unwrap(),
            *derive_key("Müller🔑", &salt, p).unwrap()
        );
    }

    #[test]
    fn default_params_are_pinned() {
        assert_eq!(
            KdfParams::default(),
            KdfParams {
                m: 65536,
                t: 3,
                p: 1
            }
        );
    }

    #[test]
    fn params_below_minimum_are_rejected() {
        for p in [
            KdfParams {
                m: 19455,
                t: 2,
                p: 1,
            },
            KdfParams {
                m: 19456,
                t: 1,
                p: 1,
            },
            KdfParams {
                m: 19456,
                t: 2,
                p: 0,
            },
            KdfParams { m: 1, t: 0, p: 0 },
        ] {
            assert!(matches!(
                derive_key("x", &[0; 16], p),
                Err(CoreError::KdfParams)
            ));
        }
    }

    #[test]
    fn params_above_maximum_are_rejected_without_allocating() {
        for p in [
            KdfParams {
                m: 262145,
                t: 3,
                p: 1,
            },
            KdfParams {
                m: 65536,
                t: 11,
                p: 1,
            },
            KdfParams {
                m: 65536,
                t: 3,
                p: 9,
            },
        ] {
            let start = Instant::now();
            assert!(matches!(
                derive_key("x", &[0; 16], p),
                Err(CoreError::KdfParams)
            ));
            assert!(start.elapsed() < Duration::from_millis(5));
        }
    }

    #[test]
    fn bounds_themselves_are_accepted() {
        assert!(derive_key("x", &[0; 16], KdfParams::MIN).is_ok());
    }

    #[test]
    fn short_salt_is_kdf_params() {
        assert!(matches!(
            derive_key("x", &[0; 7], KdfParams::MIN),
            Err(CoreError::KdfParams)
        ));
    }
}
