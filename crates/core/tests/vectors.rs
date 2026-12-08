use serde_json::Value;
use wirevault_core::crypto::{KdfParams, aad, derive_key, open, testing, unwrap_key};

fn vectors() -> Value {
    let raw = include_str!("vectors/crypto-v1.json");
    serde_json::from_str(raw).unwrap()
}

fn h(v: &Value, k: &str) -> Vec<u8> {
    hex::decode(v[k].as_str().unwrap()).unwrap()
}

fn arr<const N: usize>(v: &Value, k: &str) -> [u8; N] {
    h(v, k).try_into().unwrap()
}

#[test]
fn kdf_vectors() {
    for c in vectors()["kdf"].as_array().unwrap() {
        let params = KdfParams {
            m: c["m"].as_u64().unwrap() as u32,
            t: c["t"].as_u64().unwrap() as u32,
            p: c["p"].as_u64().unwrap() as u32,
        };
        let key = derive_key(c["password"].as_str().unwrap(), &h(c, "salt_hex"), params).unwrap();
        assert_eq!(key.as_slice(), h(c, "key_hex"));
    }
}

#[test]
fn aead_vectors() {
    for c in vectors()["aead"].as_array().unwrap() {
        let (key, nonce, aad, pt) = (
            arr(c, "key_hex"),
            arr(c, "nonce_hex"),
            h(c, "aad_hex"),
            h(c, "plaintext_hex"),
        );
        let envelope = c["envelope"].as_str().unwrap();
        assert_eq!(testing::seal_with_nonce(&key, &nonce, &pt, &aad), envelope);
        assert_eq!(open(&key, envelope, &aad).unwrap().as_slice(), pt);
    }
}

#[test]
fn wrap_vectors() {
    for c in vectors()["wrap"].as_array().unwrap() {
        let key: [u8; 32] = arr(c, "key_hex");
        let aad = h(c, "aad_hex");
        let envelope = c["envelope"].as_str().unwrap();
        let built = testing::wrap_with(
            &key,
            &arr(c, "recipient_public_hex"),
            &arr(c, "ephemeral_private_hex"),
            &arr(c, "nonce_hex"),
            &aad,
        );
        assert_eq!(built, envelope);
        let opened = unwrap_key(envelope, &arr(c, "recipient_private_hex"), &aad).unwrap();
        assert_eq!(*opened, key);
    }
}

#[test]
fn aad_vectors() {
    let v = vectors();
    for c in v["aad"]["item_blob"].as_array().unwrap() {
        let got = aad::item_blob(
            c["item_id"].as_str().unwrap(),
            c["item_key_version"].as_u64().unwrap() as u32,
            c["schema_version"].as_u64().unwrap() as u32,
        );
        assert_eq!(hex::encode(got), c["hex"].as_str().unwrap());
    }
    for c in v["aad"]["item_key"].as_array().unwrap() {
        let got = aad::item_key(
            c["vault_id"].as_str().unwrap(),
            c["vault_key_version"].as_u64().unwrap() as u32,
        );
        assert_eq!(hex::encode(got), c["hex"].as_str().unwrap());
    }
}
