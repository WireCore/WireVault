use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use hkdf::Hkdf;
use sha2::Sha256;
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

use super::aead::{decode_nonce, open_raw, seal_raw};
use super::{KEY_LEN, NONCE_LEN, Secret32, random_array};
use crate::CoreError;

const PREFIX: &str = "wv1.x25519-xc20p";
const INFO: &[u8] = b"wirevault/wrap/v1";

pub struct KeyPair {
    pub private: Secret32,
    pub public: [u8; KEY_LEN],
}

pub fn generate_key_pair() -> Result<KeyPair, CoreError> {
    let private = Zeroizing::new(random_array::<KEY_LEN>()?);
    let public = public_key_of(&private);
    Ok(KeyPair { private, public })
}

pub fn public_key_of(private: &[u8; KEY_LEN]) -> [u8; KEY_LEN] {
    PublicKey::from(&StaticSecret::from(*private)).to_bytes()
}

/// HKDF-SHA256(salt = empty, ikm = DH, info = INFO || epk || recipient_pk).
fn derive_wrap_key(
    private: &[u8; KEY_LEN],
    peer_public: &[u8; KEY_LEN],
    epk: &[u8; KEY_LEN],
    recipient: &[u8; KEY_LEN],
) -> Result<Secret32, CoreError> {
    let shared = StaticSecret::from(*private).diffie_hellman(&PublicKey::from(*peer_public));
    // A low-order peer key gives an all-zero secret that anyone could compute.
    if !shared.was_contributory() {
        return Err(CoreError::InvalidPublicKey);
    }
    let mut info = Vec::with_capacity(INFO.len() + 2 * KEY_LEN);
    info.extend_from_slice(INFO);
    info.extend_from_slice(epk);
    info.extend_from_slice(recipient);
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    Hkdf::<Sha256>::new(None, shared.as_bytes())
        .expand(&info, out.as_mut())
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    Ok(out)
}

pub(crate) fn wrap_with(
    key: &[u8; KEY_LEN],
    recipient_public: &[u8; KEY_LEN],
    ephemeral_private: &[u8; KEY_LEN],
    nonce: &[u8; NONCE_LEN],
    aad: &[u8],
) -> Result<String, CoreError> {
    let epk = public_key_of(ephemeral_private);
    let wk = derive_wrap_key(ephemeral_private, recipient_public, &epk, recipient_public)?;
    let ct = seal_raw(&wk, nonce, key, aad);
    Ok(format!(
        "{PREFIX}.{}.{}.{}",
        B64.encode(epk),
        B64.encode(nonce),
        B64.encode(ct)
    ))
}

/// Returns `wv1.x25519-xc20p.<epk>.<nonce>.<ciphertext>`; needs no private key of the sender.
pub fn wrap_key(
    key: &[u8; KEY_LEN],
    recipient_public: &[u8; KEY_LEN],
    aad: &[u8],
) -> Result<String, CoreError> {
    let eph = Zeroizing::new(random_array::<KEY_LEN>()?);
    wrap_with(key, recipient_public, &eph, &random_array()?, aad)
}

pub fn unwrap_key(
    envelope: &str,
    private: &[u8; KEY_LEN],
    aad: &[u8],
) -> Result<Secret32, CoreError> {
    let parts: Vec<&str> = envelope.split('.').collect();
    let ["wv1", "x25519-xc20p", epk, nonce, ct] = parts[..] else {
        return Err(CoreError::InvalidEnvelope);
    };
    let epk: [u8; KEY_LEN] = B64
        .decode(epk)
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or(CoreError::InvalidEnvelope)?;
    let nonce = decode_nonce(nonce)?;
    let ct = B64.decode(ct).map_err(|_| CoreError::InvalidEnvelope)?;

    // A wrap is 32 key bytes plus the 16-byte tag.
    if ct.len() != KEY_LEN + 16 {
        return Err(CoreError::InvalidEnvelope);
    }
    // A low-order epk is a forged envelope, not a bad recipient key.
    let wk = derive_wrap_key(private, &epk, &epk, &public_key_of(private))
        .map_err(|_| CoreError::Decrypt)?;
    let opened = Zeroizing::new(open_raw(&wk, &nonce, &ct, aad)?);
    let bytes: [u8; KEY_LEN] = opened
        .as_slice()
        .try_into()
        .map_err(|_| CoreError::KeyLength)?;
    Ok(Zeroizing::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::random_key;

    #[test]
    fn wrap_unwrap_roundtrip() {
        let kp = generate_key_pair().unwrap();
        let k = random_key().unwrap();
        let w = wrap_key(&k, &kp.public, b"vault-1").unwrap();
        assert!(w.starts_with("wv1.x25519-xc20p."));
        assert_eq!(*unwrap_key(&w, &kp.private, b"vault-1").unwrap(), *k);
    }

    #[test]
    fn unwrap_with_wrong_private_key_fails() {
        let kp = generate_key_pair().unwrap();
        let other = generate_key_pair().unwrap();
        let k = random_key().unwrap();
        let w = wrap_key(&k, &kp.public, b"v").unwrap();
        assert!(matches!(
            unwrap_key(&w, &other.private, b"v"),
            Err(CoreError::Decrypt)
        ));
    }

    #[test]
    fn unwrap_with_other_aad_fails() {
        let kp = generate_key_pair().unwrap();
        let k = random_key().unwrap();
        let w = wrap_key(&k, &kp.public, b"a").unwrap();
        assert!(matches!(
            unwrap_key(&w, &kp.private, b"b"),
            Err(CoreError::Decrypt)
        ));
    }
}
