// Vector "membership_recovery" in vectors/recovery.json: fixed keys (byte ramps), ephemeral key and
// nonce wrapped through `testing::wrap_with` with the AAD from `aad::membership_recovery` (the
// "user_data_key" vector is a symmetric seal, see `data_key.rs`).
// Generation: a throwaway test computed `hex::encode(aad::...)` and `testing::wrap_with(...)` for the
// inputs below and printed them; the output was pasted into the JSON. `vectors_recovery_json` recomputes
// and compares, so a changed encoding fails loudly.
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::crypto::org::{
    unwrap_membership_key, unwrap_membership_recovery, unwrap_org_key, wrap_membership_key,
    wrap_membership_recovery, wrap_org_key,
};
use wirevault_core::crypto::{aad, generate_key_pair, public_key_of, random_key, testing};

fn arr<const N: usize>(v: &Value, k: &str) -> [u8; N] {
    hex::decode(v[k].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap()
}

#[test]
fn aad_membership_recovery_and_user_data_key_encoding() {
    assert_eq!(
        hex::encode(aad::membership_recovery("o1", 2, "m1", 3)),
        "776972657661756c742f6d656d626572736869702d7265636f766572792f763100000000026f310000000400000002000000026d310000000400000003"
    );
    assert_eq!(
        hex::encode(aad::user_data_key("u1", 2)),
        "776972657661756c742f757365722d646174612d6b65792f7631000000000275310000000400000002"
    );
}

#[test]
fn membership_recovery_round_trip_and_each_wrong_field_fails() {
    let org = generate_key_pair().unwrap();
    let m = random_key().unwrap();
    let w = wrap_membership_recovery(&m, &org.public, "o1", 1, "m1", 2).unwrap();
    assert_eq!(
        *unwrap_membership_recovery(&w, &org.private, "o1", 1, "m1", 2).unwrap(),
        *m
    );
    for (o, ok, mem, mk) in [
        ("o2", 1, "m1", 2),
        ("o1", 9, "m1", 2),
        ("o1", 1, "m9", 2),
        ("o1", 1, "m1", 9),
    ] {
        assert_eq!(
            unwrap_membership_recovery(&w, &org.private, o, ok, mem, mk).unwrap_err(),
            CoreError::Decrypt
        );
    }
}

#[test]
fn membership_recovery_and_membership_key_and_org_key_domains_do_not_mix() {
    let kp = generate_key_pair().unwrap();
    let k = random_key().unwrap();
    let rw = wrap_membership_recovery(&k, &kp.public, "x1", 1, "m1", 1).unwrap();
    let mw = wrap_membership_key(&k, &kp.public, "m1", "x1", 1).unwrap();
    let ow = wrap_org_key(&k, &kp.public, "x1", 1, "m1").unwrap();
    let d = CoreError::Decrypt;
    assert_eq!(
        unwrap_membership_key(&rw, &kp.private, "m1", "x1", 1).unwrap_err(),
        d
    );
    assert_eq!(
        unwrap_org_key(&rw, &kp.private, "x1", 1, "m1").unwrap_err(),
        d
    );
    assert_eq!(
        unwrap_membership_recovery(&mw, &kp.private, "x1", 1, "m1", 1).unwrap_err(),
        d
    );
    assert_eq!(
        unwrap_membership_recovery(&ow, &kp.private, "x1", 1, "m1", 1).unwrap_err(),
        d
    );
}

#[test]
fn vectors_recovery_json() {
    let v: Value = serde_json::from_str(include_str!("vectors/recovery.json")).unwrap();
    let c = &v["membership_recovery"];
    let (org_id, org_key_id, member_id, mk_id) = (
        c["org_id"].as_str().unwrap(),
        c["org_key_id"].as_u64().unwrap() as u32,
        c["member_id"].as_str().unwrap(),
        c["membership_key_id"].as_u64().unwrap() as u32,
    );
    let aad_hex = hex::encode(aad::membership_recovery(
        org_id, org_key_id, member_id, mk_id,
    ));
    assert_eq!(aad_hex, c["aad_hex"].as_str().unwrap());
    let membership_private: [u8; 32] = arr(c, "membership_private_hex");
    let org_private: [u8; 32] = arr(c, "org_private_hex");
    let envelope = c["envelope"].as_str().unwrap();
    assert_eq!(
        testing::wrap_with(
            &membership_private,
            &public_key_of(&org_private),
            &arr(c, "ephemeral_private_hex"),
            &arr(c, "nonce_hex"),
            &hex::decode(aad_hex).unwrap(),
        ),
        envelope
    );
    let opened =
        unwrap_membership_recovery(envelope, &org_private, org_id, org_key_id, member_id, mk_id)
            .unwrap();
    assert_eq!(*opened, membership_private);
}
