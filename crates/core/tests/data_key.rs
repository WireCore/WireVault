// Vector for the wrapped user data key in vectors/recovery.json ("user_data_key"): fixed keys, ephemeral
// key and nonce through `testing::wrap_with` with `aad::user_data_key`; generated like the vectors in
// `recovery_wrap.rs` (print once, paste).
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::account::{unwrap_user_data_key, wrap_user_data_key};
use wirevault_core::crypto::vault::user_data_key;
use wirevault_core::crypto::{aad, generate_key_pair, public_key_of, random_key, testing};

fn arr<const N: usize>(v: &Value, k: &str) -> [u8; N] {
    hex::decode(v[k].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap()
}

#[test]
fn user_data_key_round_trip_wrong_user_or_key_id_fails() {
    let kp = generate_key_pair().unwrap();
    let dk = random_key().unwrap();
    let w = wrap_user_data_key(&dk, &kp.public, "u1", 1).unwrap();
    assert_eq!(
        *unwrap_user_data_key(&w, &kp.private, "u1", 1).unwrap(),
        *dk
    );
    for (u, k) in [("u2", 1), ("u1", 2)] {
        assert_eq!(
            unwrap_user_data_key(&w, &kp.private, u, k).unwrap_err(),
            CoreError::Decrypt
        );
    }
}

#[test]
fn wrapped_data_key_equals_derived_key_after_rewrap() {
    let old = random_key().unwrap();
    let derived = user_data_key(&old);
    let new = generate_key_pair().unwrap();
    let w = wrap_user_data_key(&derived, &new.public, "u1", 2).unwrap();
    assert_eq!(
        *unwrap_user_data_key(&w, &new.private, "u1", 2).unwrap(),
        *derived
    );
}

#[test]
fn vectors_user_data_key_json() {
    let v: Value = serde_json::from_str(include_str!("vectors/recovery.json")).unwrap();
    let c = &v["user_data_key"];
    let (user_id, key_id) = (
        c["user_id"].as_str().unwrap(),
        c["key_id"].as_u64().unwrap() as u32,
    );
    let aad_hex = hex::encode(aad::user_data_key(user_id, key_id));
    assert_eq!(aad_hex, c["aad_hex"].as_str().unwrap());
    let data_key: [u8; 32] = arr(c, "data_key_hex");
    let user_private: [u8; 32] = arr(c, "user_private_hex");
    let envelope = c["envelope"].as_str().unwrap();
    assert_eq!(
        testing::wrap_with(
            &data_key,
            &public_key_of(&user_private),
            &arr(c, "ephemeral_private_hex"),
            &arr(c, "nonce_hex"),
            &hex::decode(aad_hex).unwrap(),
        ),
        envelope
    );
    assert_eq!(
        *unwrap_user_data_key(envelope, &user_private, user_id, key_id).unwrap(),
        data_key
    );
}
