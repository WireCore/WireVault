//! Bitwarden password-protected JSON exports: KDF, key stretching, EncString type 2.
//! Format per the Bitwarden clients (`password-protected-kdf-config.ts`,
//! `default-key-generation.service.ts`) and the Bitwarden SDK (`keys/kdf.rs`).

use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine, engine::general_purpose::STANDARD};
use cbc::cipher::{BlockModeDecrypt, KeyIvInit, block_padding::Pkcs7};
use hkdf::Hkdf;
use hmac::{Hmac, KeyInit, Mac};
use serde::de::{IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use zeroize::Zeroizing;

use crate::CoreError;
use crate::crypto::Secret32;

// Bounds checked before any derivation. The floors are the ones Bitwarden clients enforce
// for imports, the caps protect against hostile files.
const PBKDF2_ITERATIONS: (u64, u64) = (5_000, 10_000_000);
const ARGON_MEMORY_MIB: (u64, u64) = (16, 1024);
const ARGON_ITERATIONS: (u64, u64) = (2, 10);
const ARGON_PARALLELISM: (u64, u64) = (1, 16);

/// A JSON number kept only when it is a non-negative integer; every other value
/// (float, string, null, nested) becomes `None` and is skipped unbuilt.
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Uint(Option<u64>);

impl<'de> Deserialize<'de> for Uint {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Uint;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_u64<E>(self, v: u64) -> Result<Uint, E> {
                Ok(Uint(Some(v)))
            }
            fn visit_i64<E>(self, _: i64) -> Result<Uint, E> {
                Ok(Uint(None))
            }
            fn visit_f64<E>(self, _: f64) -> Result<Uint, E> {
                Ok(Uint(None))
            }
            fn visit_bool<E>(self, _: bool) -> Result<Uint, E> {
                Ok(Uint(None))
            }
            fn visit_str<E>(self, _: &str) -> Result<Uint, E> {
                Ok(Uint(None))
            }
            fn visit_unit<E>(self) -> Result<Uint, E> {
                Ok(Uint(None))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut s: A) -> Result<Uint, A::Error> {
                while s.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Uint(None))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut m: A) -> Result<Uint, A::Error> {
                while m.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Uint(None))
            }
        }
        d.deserialize_any(V)
    }
}

/// The top-level fields of a password-protected export; unknown keys are skipped.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BitwardenProtected<'a> {
    #[serde(borrow)]
    salt: Cow<'a, str>,
    #[serde(default)]
    kdf_type: Uint,
    #[serde(default)]
    kdf_iterations: Uint,
    #[serde(default)]
    kdf_memory: Uint,
    #[serde(default)]
    kdf_parallelism: Uint,
    #[serde(borrow, rename = "encKeyValidation_DO_NOT_EDIT")]
    enc_key_validation: Cow<'a, str>,
    #[serde(borrow)]
    data: Cow<'a, str>,
}

enum Kdf {
    Pbkdf2 { iterations: u32 },
    Argon2id { m_kib: u32, t: u32, p: u32 },
}

fn within(v: Uint, (lo, hi): (u64, u64)) -> Result<u32, CoreError> {
    match v.0 {
        Some(n) if (lo..=hi).contains(&n) => u32::try_from(n).map_err(|_| CoreError::KdfParams),
        _ => Err(CoreError::KdfParams),
    }
}

impl BitwardenProtected<'_> {
    fn kdf(&self) -> Result<Kdf, CoreError> {
        match self.kdf_type.0 {
            Some(0) => Ok(Kdf::Pbkdf2 {
                iterations: within(self.kdf_iterations, PBKDF2_ITERATIONS)?,
            }),
            Some(1) => Ok(Kdf::Argon2id {
                // The file stores MiB, Argon2 wants KiB.
                m_kib: within(self.kdf_memory, ARGON_MEMORY_MIB)? * 1024,
                t: within(self.kdf_iterations, ARGON_ITERATIONS)?,
                p: within(self.kdf_parallelism, ARGON_PARALLELISM)?,
            }),
            _ => Err(CoreError::KdfParams),
        }
    }
}

/// `2.<iv>|<ct>|<mac>`, all base64.
struct EncString {
    iv: [u8; 16],
    ct: Vec<u8>,
    mac: [u8; 32],
}

impl EncString {
    fn parse(s: &str) -> Result<Self, CoreError> {
        let bad = || CoreError::Decrypt;
        let rest = s.strip_prefix("2.").ok_or_else(bad)?;
        let mut parts = rest
            .split('|')
            .map(|p| STANDARD.decode(p).map_err(|_| bad()));
        let (iv, ct, mac) = (parts.next(), parts.next(), parts.next());
        let (Some(iv), Some(ct), Some(mac), None) = (iv, ct, mac, parts.next()) else {
            return Err(bad());
        };
        Ok(Self {
            iv: iv?.try_into().map_err(|_| bad())?,
            ct: ct?,
            mac: mac?.try_into().map_err(|_| bad())?,
        })
    }

    /// The MAC is verified (constant time) before anything is decrypted.
    fn decrypt(self, enc: &Secret32, mac_key: &Secret32) -> Result<Zeroizing<Vec<u8>>, CoreError> {
        Hmac::<Sha256>::new_from_slice(mac_key.as_ref())
            .map_err(|_| CoreError::Decrypt)?
            .chain_update(self.iv)
            .chain_update(&self.ct)
            .verify_slice(&self.mac)
            .map_err(|_| CoreError::Decrypt)?;
        let mut buf = Zeroizing::new(self.ct);
        let n = cbc::Decryptor::<aes::Aes256>::new_from_slices(enc.as_ref(), &self.iv)
            .map_err(|_| CoreError::Decrypt)?
            .decrypt_padded::<Pkcs7>(&mut buf)
            .map_err(|_| CoreError::Decrypt)?
            .len();
        buf.truncate(n);
        Ok(buf)
    }
}

/// Derives the key (password and salt as raw UTF-8, no normalization, as Bitwarden does),
/// then stretches it with HKDF-Expand into the encryption and MAC key.
fn stretched_keys(
    password: &str,
    salt: &str,
    kdf: &Kdf,
) -> Result<(Secret32, Secret32), CoreError> {
    let mut key = Zeroizing::new([0u8; 32]);
    match *kdf {
        Kdf::Pbkdf2 { iterations } => pbkdf2::pbkdf2_hmac::<Sha256>(
            password.as_bytes(),
            salt.as_bytes(),
            iterations,
            &mut *key,
        ),
        Kdf::Argon2id { m_kib, t, p } => {
            // Bitwarden salts Argon2id with SHA-256 of the salt string.
            let salt_hash = Sha256::digest(salt.as_bytes());
            let params = Params::new(m_kib, t, p, Some(32)).map_err(|_| CoreError::KdfParams)?;
            Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
                .hash_password_into(password.as_bytes(), &salt_hash, &mut *key)
                .map_err(|_| CoreError::Kdf)?;
        }
    }
    let hkdf = Hkdf::<Sha256>::from_prk(&*key).map_err(|_| CoreError::Kdf)?;
    let expand = |info: &[u8]| -> Result<Secret32, CoreError> {
        let mut out = Zeroizing::new([0u8; 32]);
        hkdf.expand(info, &mut *out).map_err(|_| CoreError::Kdf)?;
        Ok(out)
    };
    Ok((expand(b"enc")?, expand(b"mac")?))
}

/// Decrypts `data` of a password-protected export. KDF bounds and the EncString shape are
/// checked before any derivation; a wrong password fails on the validation string.
pub(crate) fn decrypt_protected(
    password: &str,
    file: &BitwardenProtected,
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    let kdf = file.kdf()?;
    let validation = EncString::parse(&file.enc_key_validation)?;
    let data = EncString::parse(&file.data)?;
    if password.is_empty() {
        return Err(CoreError::Decrypt);
    }
    let (enc, mac) = stretched_keys(password, &file.salt, &kdf)?;
    validation.decrypt(&enc, &mac)?;
    data.decrypt(&enc, &mac)
}
