use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::crypto::org::{
    fingerprint, unwrap_membership_key, unwrap_org_key, wrap_membership_key, wrap_org_key,
};
use wirevault_core::crypto::{aad, generate_key_pair, public_key_of, random_key, testing};

fn vectors() -> Value {
    serde_json::from_str(include_str!("vectors/org.json")).unwrap()
}

fn arr<const N: usize>(v: &Value, k: &str) -> [u8; N] {
    hex::decode(v[k].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap()
}

#[test]
fn membership_key_round_trip_and_wrong_aad_fails() {
    let user = generate_key_pair().unwrap();
    let m = random_key().unwrap();
    let w = wrap_membership_key(&m, &user.public, "u1", "o1", 1).unwrap();
    assert_eq!(
        *unwrap_membership_key(&w, &user.private, "u1", "o1", 1).unwrap(),
        *m
    );
    for (u, o, k) in [("u2", "o1", 1), ("u1", "o2", 1), ("u1", "o1", 2)] {
        assert!(matches!(
            unwrap_membership_key(&w, &user.private, u, o, k),
            Err(CoreError::Decrypt)
        ));
    }
}

#[test]
fn org_key_round_trip_and_wrong_member_fails() {
    let member = generate_key_pair().unwrap();
    let o = random_key().unwrap();
    let w = wrap_org_key(&o, &member.public, "o1", 1, "m1").unwrap();
    assert_eq!(
        *unwrap_org_key(&w, &member.private, "o1", 1, "m1").unwrap(),
        *o
    );
    for (org, k, m) in [("o2", 1, "m1"), ("o1", 2, "m1"), ("o1", 1, "m2")] {
        assert!(matches!(
            unwrap_org_key(&w, &member.private, org, k, m),
            Err(CoreError::Decrypt)
        ));
    }
    // A membership wrap is not an org wrap.
    let mw = wrap_membership_key(&o, &member.public, "o1", "m1", 1).unwrap();
    assert!(unwrap_org_key(&mw, &member.private, "o1", 1, "m1").is_err());
}

#[test]
fn fingerprint_vector() {
    let shape = |s: &str| {
        s.len() == 39
            && s.split(' ').count() == 8
            && s.split(' ').all(|g| {
                g.len() == 4
                    && g.bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
    };
    for c in vectors()["fingerprint"].as_array().unwrap() {
        let got = fingerprint(&arr(c, "public_hex"));
        assert!(shape(&got));
        assert_eq!(got, c["fingerprint"].as_str().unwrap());
    }
    assert!(shape(&fingerprint(&generate_key_pair().unwrap().public)));
}

#[test]
fn vectors_org_json() {
    let v = vectors();
    let c = &v["membership_key"];
    let (user_id, org_id, key_id) = (
        c["user_id"].as_str().unwrap(),
        c["org_id"].as_str().unwrap(),
        c["key_id"].as_u64().unwrap() as u32,
    );
    let aad_hex = hex::encode(aad::membership_key(user_id, org_id, key_id));
    assert_eq!(aad_hex, c["aad_hex"].as_str().unwrap());
    let user_private: [u8; 32] = arr(c, "user_private_hex");
    let membership_private: [u8; 32] = arr(c, "membership_private_hex");
    let envelope = c["envelope"].as_str().unwrap();
    assert_eq!(
        testing::wrap_with(
            &membership_private,
            &public_key_of(&user_private),
            &arr(c, "ephemeral_private_hex"),
            &arr(c, "nonce_hex"),
            &hex::decode(aad_hex).unwrap(),
        ),
        envelope
    );
    let opened = unwrap_membership_key(envelope, &user_private, user_id, org_id, key_id).unwrap();
    assert_eq!(*opened, membership_private);

    let c = &v["org_key"];
    let (org_id, key_id, member_id) = (
        c["org_id"].as_str().unwrap(),
        c["key_id"].as_u64().unwrap() as u32,
        c["member_id"].as_str().unwrap(),
    );
    let aad_hex = hex::encode(aad::org_key(org_id, key_id, member_id));
    assert_eq!(aad_hex, c["aad_hex"].as_str().unwrap());
    let org_private: [u8; 32] = arr(c, "org_private_hex");
    let envelope = c["envelope"].as_str().unwrap();
    assert_eq!(
        testing::wrap_with(
            &org_private,
            &public_key_of(&membership_private),
            &arr(c, "ephemeral_private_hex"),
            &arr(c, "nonce_hex"),
            &hex::decode(aad_hex).unwrap(),
        ),
        envelope
    );
    let opened = unwrap_org_key(envelope, &membership_private, org_id, key_id, member_id).unwrap();
    assert_eq!(*opened, org_private);
}
