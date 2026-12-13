// The shared unlock with the browser extension: the sender-authenticated wrap
// (`wv1.x25519a-xc20p`), the AAD `extension-unlock` and the pairing code.
// Vectors in vectors/extension-unlock.json, written by
// `node scripts/vectors/extension-unlock.mjs` (Node's X25519 and HKDF,
// XChaCha20-Poly1305 from @noble/ciphers: independent of this crate).
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::crypto::{
    aad, generate_key_pair, pairing_code, public_key_of, random_key, testing, unwrap_key,
    unwrap_key_from, wrap_key, wrap_key_from,
};

fn vectors() -> Value {
    serde_json::from_str(include_str!("vectors/extension-unlock.json")).unwrap()
}

fn h(v: &Value, k: &str) -> Vec<u8> {
    hex::decode(v[k].as_str().unwrap()).unwrap()
}

fn arr<const N: usize>(v: &Value, k: &str) -> [u8; N] {
    h(v, k).try_into().unwrap()
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap()
}

#[test]
fn vectors_extension_unlock_json() {
    for c in vectors()["wrap"].as_array().unwrap() {
        let bound =
            aad::extension_unlock(s(c, "origin"), s(c, "user_id"), &h(c, "unlock_nonce_hex"));
        assert_eq!(hex::encode(&bound), s(c, "aad_hex"));
        let sender: [u8; 32] = arr(c, "sender_private_hex");
        let recipient: [u8; 32] = arr(c, "recipient_private_hex");
        assert_eq!(
            hex::encode(public_key_of(&sender)),
            s(c, "sender_public_hex")
        );
        assert_eq!(
            hex::encode(public_key_of(&recipient)),
            s(c, "recipient_public_hex")
        );
        let built = testing::wrap_from_with(
            &arr(c, "key_hex"),
            &sender,
            &arr(c, "recipient_public_hex"),
            &arr(c, "ephemeral_private_hex"),
            &arr(c, "nonce_hex"),
            &bound,
        );
        assert_eq!(built, s(c, "envelope"));
        let opened = unwrap_key_from(
            s(c, "envelope"),
            &recipient,
            &arr(c, "sender_public_hex"),
            &bound,
        )
        .unwrap();
        assert_eq!(opened.to_vec(), h(c, "key_hex"));
    }
    for c in vectors()["pairing"].as_array().unwrap() {
        let (a, b, nonce) = (
            arr(c, "a_public_hex"),
            arr(c, "b_public_hex"),
            h(c, "nonce_hex"),
        );
        assert_eq!(pairing_code(&a, &b, &nonce), s(c, "code"));
        assert_eq!(
            pairing_code(&b, &a, &nonce),
            s(c, "code"),
            "same on both sides"
        );
    }
}

fn bound(origin: &str, user: &str, nonce: u8) -> Vec<u8> {
    aad::extension_unlock(origin, user, &[nonce; 32])
}

#[test]
fn only_the_recipient_opens_it_and_only_from_the_paired_sender() {
    let desktop = generate_key_pair().unwrap();
    let extension = generate_key_pair().unwrap();
    let other = generate_key_pair().unwrap();
    let key = random_key().unwrap();
    let aad = bound("https://vault.example", "u1", 1);
    let envelope = wrap_key_from(&key, &desktop.private, &extension.public, &aad).unwrap();
    assert!(envelope.starts_with("wv1.x25519a-xc20p."));
    assert_eq!(
        *unwrap_key_from(&envelope, &extension.private, &desktop.public, &aad).unwrap(),
        *key
    );
    // Another sender (anyone who knows the extension's public key).
    let forged = wrap_key_from(&key, &other.private, &extension.public, &aad).unwrap();
    assert_eq!(
        unwrap_key_from(&forged, &extension.private, &desktop.public, &aad).unwrap_err(),
        CoreError::Decrypt
    );
    // An anonymous wrap is not one.
    let anonymous = wrap_key(&key, &extension.public, &aad).unwrap();
    assert_eq!(
        unwrap_key_from(&anonymous, &extension.private, &desktop.public, &aad).unwrap_err(),
        CoreError::InvalidEnvelope
    );
    assert_eq!(
        unwrap_key(&envelope, &extension.private, &aad).unwrap_err(),
        CoreError::InvalidEnvelope
    );
    // Another recipient, or the sender's key taken for the recipient's.
    for (private, sender) in [
        (&other.private, &desktop.public),
        (&extension.private, &extension.public),
        (&desktop.private, &desktop.public),
    ] {
        assert_eq!(
            unwrap_key_from(&envelope, private, sender, &aad).unwrap_err(),
            CoreError::Decrypt
        );
    }
}

#[test]
fn the_bound_origin_user_and_nonce_must_match() {
    let desktop = generate_key_pair().unwrap();
    let extension = generate_key_pair().unwrap();
    let key = random_key().unwrap();
    let envelope = wrap_key_from(
        &key,
        &desktop.private,
        &extension.public,
        &bound("https://vault.example", "u1", 1),
    )
    .unwrap();
    for aad in [
        bound("https://other.example", "u1", 1),
        bound("https://vault.example", "u2", 1),
        // A replay: the answer to an earlier request, with its nonce.
        bound("https://vault.example", "u1", 2),
    ] {
        assert_eq!(
            unwrap_key_from(&envelope, &extension.private, &desktop.public, &aad).unwrap_err(),
            CoreError::Decrypt
        );
    }
    // The fields are length-prefixed: shifting a byte between them changes the AAD.
    assert_ne!(
        aad::extension_unlock("ab", "c", &[1; 32]),
        aad::extension_unlock("a", "bc", &[1; 32])
    );
}

#[test]
fn broken_envelopes_and_low_order_keys_are_refused() {
    let desktop = generate_key_pair().unwrap();
    let extension = generate_key_pair().unwrap();
    let key = random_key().unwrap();
    let aad = bound("https://vault.example", "u1", 1);
    // A low-order point: all zero.
    let zero = [0u8; 32];
    assert_eq!(
        wrap_key_from(&key, &desktop.private, &zero, &aad).unwrap_err(),
        CoreError::InvalidPublicKey
    );
    let envelope = wrap_key_from(&key, &desktop.private, &extension.public, &aad).unwrap();
    assert_eq!(
        unwrap_key_from(&envelope, &extension.private, &zero, &aad).unwrap_err(),
        CoreError::InvalidPublicKey
    );
    let parts: Vec<&str> = envelope.split('.').collect();
    let with = |i: usize, part: &str| {
        let mut p = parts.clone();
        p[i] = part;
        p.join(".")
    };
    let zero_epk = with(2, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    assert_eq!(
        unwrap_key_from(&zero_epk, &extension.private, &desktop.public, &aad).unwrap_err(),
        CoreError::Decrypt
    );
    for broken in [
        with(1, "x25519-xc20p"),
        with(2, "short"),
        with(4, "AAAA"),
        parts[..4].join("."),
        format!("{envelope}.x"),
    ] {
        assert_eq!(
            unwrap_key_from(&broken, &extension.private, &desktop.public, &aad).unwrap_err(),
            CoreError::InvalidEnvelope,
            "{broken}"
        );
    }
}

#[test]
fn the_pairing_code_is_six_digits_and_changes_with_keys_and_nonce() {
    let [a, b, c] = [1u8, 2, 3].map(|n| public_key_of(&[n; 32]));
    let code = pairing_code(&a, &b, &[7; 64]);
    assert_eq!(code.len(), 6);
    assert!(code.bytes().all(|d| d.is_ascii_digit()));
    assert_eq!(pairing_code(&b, &a, &[7; 64]), code);
    assert_ne!(pairing_code(&a, &c, &[7; 64]), code);
    assert_ne!(pairing_code(&a, &b, &[8; 64]), code);
}
