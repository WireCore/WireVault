// Vector for the sealed user data key in vectors/recovery.json ("user_data_key"): fixed data key,
// account private key and nonce through `testing::user_data_key_wrap_with` (seal key HKDF-SHA256 of
// the account private key, info "wirevault/user-data-key-wrap/v1", AAD `aad::user_data_key`).
// Generation: a throwaway test printed `hex::encode(aad::user_data_key(..))` and the envelope for
// the inputs below; the output was pasted into the JSON. `vectors_user_data_key_json` recomputes and
// compares, so a changed derivation or encoding fails loudly.
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::account::{unwrap_user_data_key, wrap_user_data_key};
use wirevault_core::crypto::vault::user_data_key;
use wirevault_core::crypto::{aad, generate_key_pair, random_key, testing};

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
    let w = wrap_user_data_key(&dk, &kp.private, "u1", 1).unwrap();
    assert!(w.starts_with("wv1.xc20p."));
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
fn a_wrap_made_with_another_private_key_does_not_open() {
    // Whoever knows only the public key (the server) cannot make a wrap that opens.
    let account = generate_key_pair().unwrap();
    let other = generate_key_pair().unwrap();
    let dk = random_key().unwrap();
    let forged = wrap_user_data_key(&dk, &other.private, "u1", 1).unwrap();
    assert_eq!(
        unwrap_user_data_key(&forged, &account.private, "u1", 1).unwrap_err(),
        CoreError::Decrypt
    );
}

#[test]
fn wrapped_data_key_equals_derived_key_after_rewrap() {
    let old = random_key().unwrap();
    let derived = user_data_key(&old);
    let new = generate_key_pair().unwrap();
    let w = wrap_user_data_key(&derived, &new.private, "u1", 2).unwrap();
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
    assert_eq!(
        hex::encode(aad::user_data_key(user_id, key_id)),
        c["aad_hex"].as_str().unwrap()
    );
    let data_key: [u8; 32] = arr(c, "data_key_hex");
    let user_private: [u8; 32] = arr(c, "user_private_hex");
    let envelope = c["envelope"].as_str().unwrap();
    assert_eq!(
        testing::user_data_key_wrap_with(
            &data_key,
            &user_private,
            user_id,
            key_id,
            &arr(c, "nonce_hex"),
        ),
        envelope
    );
    assert_eq!(
        *unwrap_user_data_key(envelope, &user_private, user_id, key_id).unwrap(),
        data_key
    );
}
