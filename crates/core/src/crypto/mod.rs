//! Crypto primitives. The formats here are permanent once data is stored.

pub mod aad;
mod aead;
pub mod attachment;
mod biometric;
pub mod block;
mod cli_session;
pub mod emergency;
pub mod grant;
mod kdf;
pub mod org;
mod pairing;
pub mod proof;
pub mod send;
pub mod service;
pub mod team;
#[doc(hidden)]
pub mod testing;
pub mod vault;
mod wrap;

use zeroize::Zeroizing;

use crate::CoreError;

pub(crate) use aead::seal_with_nonce;
pub use aead::{open, seal};
pub use biometric::{biometric_key, open_biometric, seal_biometric};
pub use cli_session::{open_cli_session, seal_cli_session};
pub use kdf::{KdfParams, derive_key};
pub use pairing::pairing_code;
pub use wrap::{
    KeyPair, generate_key_pair, public_key_of, unwrap_key, unwrap_key_from, wrap_key, wrap_key_from,
};

pub type Secret32 = Zeroizing<[u8; 32]>;

pub(crate) const KEY_LEN: usize = 32;
pub(crate) const NONCE_LEN: usize = 24;

pub(crate) fn random_array<const N: usize>() -> Result<[u8; N], CoreError> {
    let mut out = [0u8; N];
    getrandom::fill(&mut out).map_err(|_| CoreError::Random)?;
    Ok(out)
}

pub fn random_key() -> Result<Secret32, CoreError> {
    Ok(Zeroizing::new(random_array()?))
}

pub fn random_salt() -> Result<[u8; 16], CoreError> {
    random_array()
}

/// SHA-256 (FIPS 180-4) of `data`, e.g. the Reverse Send request's public
/// key the server compares (`publicKeyHash`).
pub fn sha256(data: &[u8]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    Sha256::digest(data).into()
}
