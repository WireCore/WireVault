// The Windows Hello unlock of the desktop app: the wrap key from the Hello
// key's signature, the AAD `biometric-unlock` and the sealed account key.
// Vectors in vectors/biometric-unlock.json, written by
// `node scripts/vectors/biometric-unlock.mjs` (Node's HKDF,
// XChaCha20-Poly1305 from @noble/ciphers: independent of this crate).
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::crypto::{
    aad, biometric_key, open_biometric, random_key, seal_biometric, testing,
};

fn vectors() -> Value {
    serde_json::from_str(include_str!("vectors/biometric-unlock.json")).unwrap()
}

fn h(v: &Value, k: &str) -> Vec<u8> {
    hex::decode(v[k].as_str().unwrap()).unwrap()
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap()
}

#[test]
fn vectors_biometric_unlock_json() {
    for c in vectors()["seal"].as_array().unwrap() {
        let signature = h(c, "signature_hex");
        let wrap_key = biometric_key(&signature);
        assert_eq!(hex::encode(*wrap_key), s(c, "wrap_key_hex"));
        let bound = aad::biometric_unlock(s(c, "origin"), s(c, "user_id"));
        assert_eq!(hex::encode(&bound), s(c, "aad_hex"));
        let built = testing::seal_with_nonce(
            &wrap_key,
            &h(c, "nonce_hex").try_into().unwrap(),
            &h(c, "key_hex"),
            &bound,
        );
        assert_eq!(built, s(c, "envelope"));
        let opened = open_biometric(
            s(c, "envelope"),
            &signature,
            s(c, "origin"),
            s(c, "user_id"),
        )
        .unwrap();
        assert_eq!(opened.to_vec(), h(c, "key_hex"));
    }
}

#[test]
fn it_opens_only_with_the_same_signature_origin_and_account() {
    let key = random_key().unwrap();
    let signature = [7u8; 256];
    let envelope = seal_biometric(&key, &signature, "https://vault.example", "u1").unwrap();
    assert!(envelope.starts_with("wv1.xc20p."));
    assert_eq!(
        *open_biometric(&envelope, &signature, "https://vault.example", "u1").unwrap(),
        *key
    );
    let mut other = signature;
    other[255] ^= 1;
    for (signature, origin, user) in [
        (&other, "https://vault.example", "u1"),
        (&signature, "https://other.example", "u1"),
        (&signature, "https://vault.example", "u2"),
    ] {
        assert_eq!(
            open_biometric(&envelope, signature, origin, user).unwrap_err(),
            CoreError::Decrypt
        );
    }
    // The fields are length-prefixed: shifting a byte between them changes the AAD.
    assert_ne!(
        aad::biometric_unlock("ab", "c"),
        aad::biometric_unlock("a", "bc")
    );
}

#[test]
fn something_else_than_a_32_byte_key_is_refused() {
    let signature = [7u8; 256];
    let wrap_key = biometric_key(&signature);
    let bound = aad::biometric_unlock("https://vault.example", "u1");
    let short = testing::seal_with_nonce(&wrap_key, &[1; 24], &[9; 31], &bound);
    assert_eq!(
        open_biometric(&short, &signature, "https://vault.example", "u1").unwrap_err(),
        CoreError::KeyLength
    );
    assert_eq!(
        open_biometric("wv1.xc20p.x", &signature, "https://vault.example", "u1").unwrap_err(),
        CoreError::InvalidEnvelope
    );
}
