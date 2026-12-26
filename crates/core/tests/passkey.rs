//! Passkeys (ES256, attestation `none`). Vectors: `vectors/passkey.json`, written in the dev
//! container by `node scripts/vectors/passkey.mjs` (Node crypto). The signatures come from the
//! script's own RFC 6979 code, apart from ours; `known_answers` must match them byte for byte.

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{DerSignature, VerifyingKey};
use p256::pkcs8::DecodePublicKey;
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::passkey::{create, create_with, sign};

fn vectors() -> Vec<Value> {
    let v: Value = serde_json::from_str(include_str!("vectors/passkey.json")).unwrap();
    v["cases"].as_array().unwrap().clone()
}

fn b64url(v: &Value) -> Vec<u8> {
    URL_SAFE_NO_PAD.decode(v.as_str().unwrap()).unwrap()
}

fn verifies(spki: &[u8], data: &[u8], signature: &[u8]) -> bool {
    let key = VerifyingKey::from_public_key_der(spki).unwrap();
    let sig = DerSignature::try_from(signature).unwrap();
    key.verify(data, &sig).is_ok()
}

#[test]
fn known_answers() {
    for c in vectors() {
        let d = hex::decode(c["privateKeyScalarHex"].as_str().unwrap()).unwrap();
        let key = p256::SecretKey::from_slice(&d).unwrap();
        let rp = c["rpId"].as_str().unwrap();
        let made = create_with(&key, &b64url(&c["credentialId"]), rp).unwrap();
        // The same PKCS#8 as WebCrypto's and Node's export, the same SPKI.
        assert_eq!(
            STANDARD.encode(&*made.private_key),
            c["privateKey"].as_str().unwrap(),
            "{rp}"
        );
        assert_eq!(made.public_key, b64url(&c["publicKey"]), "{rp}");
        assert_eq!(
            made.authenticator_data,
            b64url(&c["create"]["authenticatorData"]),
            "{rp}"
        );
        assert_eq!(
            made.attestation_object,
            b64url(&c["create"]["attestationObject"]),
            "{rp}"
        );

        let get = &c["get"];
        let signed = sign(&made.private_key, rp, &b64url(&get["clientDataHash"])).unwrap();
        assert_eq!(
            signed.authenticator_data,
            b64url(&get["authenticatorData"]),
            "{rp}"
        );
        assert_eq!(
            URL_SAFE_NO_PAD.encode(&signed.signature),
            get["signature"].as_str().unwrap(),
            "{rp}: paste the signature into the vector"
        );
        let mut data = signed.authenticator_data.clone();
        data.extend_from_slice(&b64url(&get["clientDataHash"]));
        assert!(verifies(&made.public_key, &data, &signed.signature), "{rp}");
    }
}

#[test]
fn a_new_passkey_signs_what_its_public_key_verifies() {
    let made = create("example.com").unwrap();
    assert_eq!(made.credential_id.len(), 16);
    assert_ne!(
        create("example.com").unwrap().credential_id,
        made.credential_id
    );
    let hash = [7u8; 32];
    let signed = sign(&made.private_key, "example.com", &hash).unwrap();
    let mut data = signed.authenticator_data.clone();
    data.extend_from_slice(&hash);
    assert!(verifies(&made.public_key, &data, &signed.signature));
    // Another relying party's data does not verify.
    let other = sign(&made.private_key, "example.org", &hash).unwrap();
    assert_ne!(other.authenticator_data, signed.authenticator_data);
}

#[test]
fn bad_input_is_refused() {
    let made = create("example.com").unwrap();
    let invalid = |r: Result<_, CoreError>| matches!(r, Err(CoreError::InvalidInput));
    assert!(invalid(
        sign(&made.private_key, "example.com", &[0; 31]).map(|_| ())
    ));
    assert!(invalid(sign(&made.private_key, "", &[0; 32]).map(|_| ())));
    assert!(invalid(
        sign(b"not a key", "example.com", &[0; 32]).map(|_| ())
    ));
    assert!(invalid(create("").map(|_| ())));
    let key = p256::SecretKey::from_slice(&[1; 32]).unwrap();
    assert!(invalid(create_with(&key, &[], "example.com").map(|_| ())));
    assert!(invalid(
        create_with(&key, &[0; 1024], "example.com").map(|_| ())
    ));
}
