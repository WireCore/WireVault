// Vectors in vectors/team.json: fixed keys (byte ramps), ephemeral key and nonce wrapped through
// `testing::wrap_with` with the AAD from `aad::team_key`; generated once with a throwaway test
// that printed the AAD and envelope, then pasted. `vectors_team_json` recomputes and compares.
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::crypto::org::{
    unwrap_membership_key, unwrap_org_key, wrap_membership_key, wrap_org_key,
};
use wirevault_core::crypto::team::{unwrap_team_key, wrap_team_key};
use wirevault_core::crypto::{aad, generate_key_pair, public_key_of, random_key, testing};

fn arr<const N: usize>(v: &Value, k: &str) -> [u8; N] {
    hex::decode(v[k].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap()
}

#[test]
fn aad_team_key_encoding() {
    assert_eq!(
        hex::encode(aad::team_key("t1", 2, "member", "m1")),
        "776972657661756c742f7465616d2d6b65792f7631000000000274310000000400000002000000066d656d626572000000026d31"
    );
}

#[test]
fn team_key_round_trip_member_and_org_and_wrong_fields_fail() {
    let grantee = generate_key_pair().unwrap();
    let t = random_key().unwrap();
    for (gt, gid) in [("member", "m1"), ("org", "o1")] {
        let w = wrap_team_key(&t, &grantee.public, "t1", 1, gt, gid).unwrap();
        assert_eq!(
            *unwrap_team_key(&w, &grantee.private, "t1", 1, gt, gid).unwrap(),
            *t
        );
        let other_type = if gt == "member" { "org" } else { "member" };
        for (team, k, ty, id) in [
            ("t2", 1, gt, gid),
            ("t1", 2, gt, gid),
            ("t1", 1, other_type, gid),
            ("t1", 1, gt, "x9"),
        ] {
            assert_eq!(
                unwrap_team_key(&w, &grantee.private, team, k, ty, id).unwrap_err(),
                CoreError::Decrypt
            );
        }
    }
}

#[test]
fn team_key_rejects_unknown_grantee_type() {
    let kp = generate_key_pair().unwrap();
    let t = random_key().unwrap();
    assert_eq!(
        wrap_team_key(&t, &kp.public, "t1", 1, "user", "m1").unwrap_err(),
        CoreError::InvalidInput
    );
    let w = wrap_team_key(&t, &kp.public, "t1", 1, "member", "m1").unwrap();
    assert_eq!(
        unwrap_team_key(&w, &kp.private, "t1", 1, "", "m1").unwrap_err(),
        CoreError::InvalidInput
    );
}

#[test]
fn team_key_and_org_key_domains_do_not_mix() {
    let kp = generate_key_pair().unwrap();
    let k = random_key().unwrap();
    let tw = wrap_team_key(&k, &kp.public, "x1", 1, "member", "m1").unwrap();
    let ow = wrap_org_key(&k, &kp.public, "x1", 1, "m1").unwrap();
    let mw = wrap_membership_key(&k, &kp.public, "m1", "x1", 1).unwrap();
    // team -> org, team -> membership
    assert!(unwrap_org_key(&tw, &kp.private, "x1", 1, "m1").is_err());
    assert!(unwrap_membership_key(&tw, &kp.private, "m1", "x1", 1).is_err());
    // org -> team, membership -> team
    assert!(unwrap_team_key(&ow, &kp.private, "x1", 1, "member", "m1").is_err());
    assert!(unwrap_team_key(&mw, &kp.private, "x1", 1, "member", "m1").is_err());
}

#[test]
fn vectors_team_json() {
    let v: Value = serde_json::from_str(include_str!("vectors/team.json")).unwrap();
    for name in ["member", "org"] {
        let c = &v[name];
        let (team_id, key_id, gt, gid) = (
            c["team_id"].as_str().unwrap(),
            c["key_id"].as_u64().unwrap() as u32,
            c["grantee_type"].as_str().unwrap(),
            c["grantee_id"].as_str().unwrap(),
        );
        let aad_hex = hex::encode(aad::team_key(team_id, key_id, gt, gid));
        assert_eq!(aad_hex, c["aad_hex"].as_str().unwrap());
        let team_private: [u8; 32] = arr(c, "team_private_hex");
        let grantee_private: [u8; 32] = arr(c, "grantee_private_hex");
        let envelope = c["envelope"].as_str().unwrap();
        assert_eq!(
            testing::wrap_with(
                &team_private,
                &public_key_of(&grantee_private),
                &arr(c, "ephemeral_private_hex"),
                &arr(c, "nonce_hex"),
                &hex::decode(aad_hex).unwrap(),
            ),
            envelope
        );
        let opened = unwrap_team_key(envelope, &grantee_private, team_id, key_id, gt, gid).unwrap();
        assert_eq!(*opened, team_private);
    }
}
