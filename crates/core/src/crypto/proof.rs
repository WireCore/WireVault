//! Proof of possession of a user private key: a tag only the holder of the
//! private key (or of the server's ephemeral key) can compute.

use hkdf::Hkdf;
use sha2::Sha256;
use x25519_dalek::{PublicKey, StaticSecret};

use super::{KEY_LEN, public_key_of};
use crate::CoreError;

const INFO: &[u8] = b"wirevault/proof/v1";

/// `HKDF-SHA256(ikm = X25519(private, server_epk), salt = nonce, info = INFO || server_epk || user_public)`.
pub fn possession_tag(
    private: &[u8; KEY_LEN],
    server_epk: &[u8; KEY_LEN],
    nonce: &[u8; 32],
) -> Result<[u8; KEY_LEN], CoreError> {
    let shared = StaticSecret::from(*private).diffie_hellman(&PublicKey::from(*server_epk));
    // A low-order epk gives an all-zero secret that anyone could compute.
    if !shared.was_contributory() {
        return Err(CoreError::InvalidPublicKey);
    }
    let mut info = Vec::with_capacity(INFO.len() + 2 * KEY_LEN);
    info.extend_from_slice(INFO);
    info.extend_from_slice(server_epk);
    info.extend_from_slice(&public_key_of(private));
    let mut tag = [0u8; KEY_LEN];
    Hkdf::<Sha256>::new(Some(nonce), shared.as_bytes())
        .expand(&info, &mut tag)
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    Ok(tag)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::generate_key_pair;

    #[test]
    fn possession_tag_rejects_low_order_epk() {
        let kp = generate_key_pair().unwrap();
        assert!(matches!(
            possession_tag(&kp.private, &[0; 32], &[1; 32]),
            Err(CoreError::InvalidPublicKey)
        ));
    }

    #[test]
    fn possession_tag_differs_per_nonce_and_per_key() {
        let (a, b, server) = (
            generate_key_pair().unwrap(),
            generate_key_pair().unwrap(),
            generate_key_pair().unwrap(),
        );
        let t = possession_tag(&a.private, &server.public, &[1; 32]).unwrap();
        assert_eq!(
            t,
            possession_tag(&a.private, &server.public, &[1; 32]).unwrap()
        );
        assert_ne!(
            t,
            possession_tag(&a.private, &server.public, &[2; 32]).unwrap()
        );
        assert_ne!(
            t,
            possession_tag(&b.private, &server.public, &[1; 32]).unwrap()
        );
    }

    #[test]
    fn server_side_computes_the_same_tag() {
        let (user, server) = (generate_key_pair().unwrap(), generate_key_pair().unwrap());
        let nonce = [7u8; 32];
        // The server holds the ephemeral private key and the user's public key.
        let client = possession_tag(&user.private, &server.public, &nonce).unwrap();
        let shared =
            StaticSecret::from(*server.private).diffie_hellman(&PublicKey::from(user.public));
        let mut info = INFO.to_vec();
        info.extend_from_slice(&server.public);
        info.extend_from_slice(&user.public);
        let mut tag = [0u8; 32];
        Hkdf::<Sha256>::new(Some(&nonce), shared.as_bytes())
            .expand(&info, &mut tag)
            .unwrap();
        assert_eq!(client, tag);
    }
}
