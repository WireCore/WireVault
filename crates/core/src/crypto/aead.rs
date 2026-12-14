use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use zeroize::Zeroizing;

use super::{KEY_LEN, NONCE_LEN, random_array};
use crate::CoreError;

const PREFIX: &str = "wv1.xc20p";
pub(crate) const TAG_LEN: usize = 16;

pub(crate) fn seal_raw(
    key: &[u8; KEY_LEN],
    nonce: &[u8; NONCE_LEN],
    plaintext: &[u8],
    aad: &[u8],
) -> Vec<u8> {
    XChaCha20Poly1305::new(key.into())
        .encrypt(
            &XNonce::from(*nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .expect("XChaCha20Poly1305 encryption cannot fail for in-memory input")
}

pub(crate) fn open_raw(
    key: &[u8; KEY_LEN],
    nonce: &[u8; NONCE_LEN],
    ciphertext: &[u8],
    aad: &[u8],
) -> Result<Vec<u8>, CoreError> {
    if ciphertext.len() < TAG_LEN {
        return Err(CoreError::InvalidEnvelope);
    }
    XChaCha20Poly1305::new(key.into())
        .decrypt(
            &XNonce::from(*nonce),
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .map_err(|_| CoreError::Decrypt)
}

pub(crate) fn seal_with_nonce(
    key: &[u8; KEY_LEN],
    nonce: &[u8; NONCE_LEN],
    plaintext: &[u8],
    aad: &[u8],
) -> String {
    let ct = seal_raw(key, nonce, plaintext, aad);
    format!("{PREFIX}.{}.{}", B64.encode(nonce), B64.encode(ct))
}

/// Returns `wv1.xc20p.<nonce>.<ciphertext>` with a fresh random nonce.
pub fn seal(key: &[u8; KEY_LEN], plaintext: &[u8], aad: &[u8]) -> Result<String, CoreError> {
    Ok(seal_with_nonce(key, &random_array()?, plaintext, aad))
}

pub(crate) fn decode_nonce(s: &str) -> Result<[u8; NONCE_LEN], CoreError> {
    B64.decode(s)
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or(CoreError::InvalidEnvelope)
}

/// Fails with `Decrypt` for a wrong key, altered ciphertext or different AAD alike.
pub fn open(
    key: &[u8; KEY_LEN],
    envelope: &str,
    aad: &[u8],
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    let parts: Vec<&str> = envelope.split('.').collect();
    let ["wv1", "xc20p", nonce, ct] = parts[..] else {
        return Err(CoreError::InvalidEnvelope);
    };
    let nonce = decode_nonce(nonce)?;
    let ct = B64.decode(ct).map_err(|_| CoreError::InvalidEnvelope)?;
    open_raw(key, &nonce, &ct, aad).map(Zeroizing::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::random_key;

    #[test]
    fn seal_open_roundtrip() {
        let k = random_key().unwrap();
        let e = seal(&k, b"hello", b"ctx").unwrap();
        assert!(e.starts_with("wv1.xc20p."));
        assert_eq!(&*open(&k, &e, b"ctx").unwrap(), b"hello");
    }

    #[test]
    fn open_rejects_other_aad() {
        let k = random_key().unwrap();
        let e = seal(&k, b"hello", b"a").unwrap();
        assert!(matches!(open(&k, &e, b"b"), Err(CoreError::Decrypt)));
    }

    #[test]
    fn open_rejects_tampered_ciphertext() {
        let k = random_key().unwrap();
        let e = seal(&k, b"hello", b"a").unwrap();
        let (head, ct) = e.rsplit_once('.').unwrap();
        let mut bytes = B64.decode(ct).unwrap();
        bytes[0] ^= 1;
        let bad = format!("{head}.{}", B64.encode(bytes));
        assert!(matches!(open(&k, &bad, b"a"), Err(CoreError::Decrypt)));
    }

    #[test]
    fn open_rejects_unknown_version() {
        let k = random_key().unwrap();
        assert!(matches!(
            open(&k, "wv2.xc20p.AA.AA", b""),
            Err(CoreError::InvalidEnvelope)
        ));
    }
}
