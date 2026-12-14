// The CLI's unlock between calls: the account key sealed with the random
// session key (`WIREVAULT_SESSION`) under the AAD `cli-session`.
// Vectors in vectors/cli-session.json, written by
// `node scripts/vectors/cli-session.mjs` (XChaCha20-Poly1305 from
// @noble/ciphers: independent of this crate).
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::crypto::{aad, open_cli_session, random_key, seal_cli_session, testing};

fn vectors() -> Value {
    serde_json::from_str(include_str!("vectors/cli-session.json")).unwrap()
}

fn h(v: &Value, k: &str) -> Vec<u8> {
    hex::decode(v[k].as_str().unwrap()).unwrap()
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap()
}

fn key(v: &Value, k: &str) -> [u8; 32] {
    h(v, k).try_into().unwrap()
}

#[test]
fn vectors_cli_session_json() {
    for c in vectors()["seal"].as_array().unwrap() {
        let bound = aad::cli_session(s(c, "origin"), s(c, "user_id"));
        assert_eq!(hex::encode(&bound), s(c, "aad_hex"));
        let built = testing::seal_with_nonce(
            &key(c, "session_key_hex"),
            &h(c, "nonce_hex").try_into().unwrap(),
            &h(c, "key_hex"),
            &bound,
        );
        assert_eq!(built, s(c, "envelope"));
        let opened = open_cli_session(
            s(c, "envelope"),
            &key(c, "session_key_hex"),
            s(c, "origin"),
            s(c, "user_id"),
        )
        .unwrap();
        assert_eq!(opened.to_vec(), h(c, "key_hex"));
    }
}

#[test]
fn it_opens_only_with_the_same_session_key_origin_and_account() {
    let account = random_key().unwrap();
    let session = random_key().unwrap();
    let envelope = seal_cli_session(&account, &session, "https://vault.example", "u1").unwrap();
    assert!(envelope.starts_with("wv1.xc20p."));
    assert_eq!(
        *open_cli_session(&envelope, &session, "https://vault.example", "u1").unwrap(),
        *account
    );
    let other = random_key().unwrap();
    for (key, origin, user) in [
        (&other, "https://vault.example", "u1"),
        (&session, "https://other.example", "u1"),
        (&session, "https://vault.example", "u2"),
    ] {
        assert_eq!(
            open_cli_session(&envelope, key, origin, user).unwrap_err(),
            CoreError::Decrypt
        );
    }
    // The fields are length-prefixed: shifting a byte between them changes the AAD.
    assert_ne!(aad::cli_session("ab", "c"), aad::cli_session("a", "bc"));
    // Not the domain of the Windows Hello seal over the same fields.
    assert_ne!(aad::cli_session("a", "b"), aad::biometric_unlock("a", "b"));
}

#[test]
fn something_else_than_a_32_byte_key_is_refused() {
    let session = [7u8; 32];
    let bound = aad::cli_session("https://vault.example", "u1");
    let short = testing::seal_with_nonce(&session, &[1; 24], &[9; 31], &bound);
    assert_eq!(
        open_cli_session(&short, &session, "https://vault.example", "u1").unwrap_err(),
        CoreError::KeyLength
    );
    assert_eq!(
        open_cli_session("wv1.xc20p.x", &session, "https://vault.example", "u1").unwrap_err(),
        CoreError::InvalidEnvelope
    );
}
