use serde_json::Value;
use wirevault_core::account::{SecretWrap, WrapKind, unlock};
use wirevault_core::crypto::{
    KdfParams, aad, derive_key, open, proof, public_key_of, testing, unwrap_key, vault,
};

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

#[test]
fn account_vectors() {
    assert!(
        vectors()["account"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["kind"] == "recovery_code"),
        "recovery_code vector missing"
    );
    for c in vectors()["account"].as_array().unwrap() {
        let (user_id, key_id) = (
            c["user_id"].as_str().unwrap(),
            c["key_id"].as_u64().unwrap() as u32,
        );
        let kind = match c["kind"].as_str().unwrap() {
            "password" => WrapKind::Password,
            "recovery_code" => WrapKind::RecoveryCode,
            other => panic!("unknown kind {other}"),
        };
        let params = KdfParams {
            m: c["m"].as_u64().unwrap() as u32,
            t: c["t"].as_u64().unwrap() as u32,
            p: c["p"].as_u64().unwrap() as u32,
        };
        let private: [u8; 32] = arr(c, "private_key_hex");
        let built = testing::account_wrap_with(
            user_id,
            key_id,
            kind,
            c["password"].as_str().unwrap(),
            &private,
            arr(c, "salt_hex"),
            params,
            &arr(c, "nonce_hex"),
        );
        assert_eq!(built.envelope, c["envelope"].as_str().unwrap());
        let wrap = SecretWrap {
            kdf_salt: arr(c, "salt_hex"),
            kdf_params: params,
            envelope: built.envelope,
        };
        let k = unlock(
            user_id,
            key_id,
            kind,
            c["password"].as_str().unwrap(),
            &wrap,
            &arr(c, "public_key_hex"),
        )
        .unwrap();
        assert_eq!(*k, private);
        assert_eq!(
            hex::encode(aad::user_key(user_id, key_id, kind)),
            c["user_key_aad_hex"].as_str().unwrap()
        );
    }
}

#[test]
fn proof_vector() {
    let c = &vectors()["proof"];
    let (user, epk_priv): ([u8; 32], [u8; 32]) =
        (arr(c, "user_private_hex"), arr(c, "server_epk_private_hex"));
    assert_eq!(public_key_of(&user).as_slice(), h(c, "user_public_hex"));
    assert_eq!(public_key_of(&epk_priv).as_slice(), h(c, "server_epk_hex"));
    let tag =
        proof::possession_tag(&user, &arr(c, "server_epk_hex"), &arr(c, "nonce_hex")).unwrap();
    assert_eq!(tag.as_slice(), h(c, "tag_hex"));
}

#[test]
fn user_data_key_vector() {
    let c = &vectors()["user_data_key"];
    let key = vault::user_data_key(&arr(c, "private_hex"));
    assert_eq!(key.as_slice(), h(c, "key_hex"));
}

#[test]
fn aad_new_domain_vectors() {
    let v = vectors();
    let a = &v["aad"];
    for c in a["vault_key"].as_array().unwrap() {
        let got = aad::vault_key(
            c["vault_id"].as_str().unwrap(),
            c["version"].as_u64().unwrap() as u32,
        );
        assert_eq!(hex::encode(got), c["hex"].as_str().unwrap());
    }
    for c in a["vault_name"].as_array().unwrap() {
        let got = aad::vault_name(
            c["vault_id"].as_str().unwrap(),
            c["version"].as_u64().unwrap() as u32,
        );
        assert_eq!(hex::encode(got), c["hex"].as_str().unwrap());
    }
    for c in a["folder"].as_array().unwrap() {
        let got = aad::folder(c["user_id"].as_str().unwrap(), c["id"].as_str().unwrap());
        assert_eq!(hex::encode(got), c["hex"].as_str().unwrap());
    }
    for c in a["item_meta"].as_array().unwrap() {
        let got = aad::item_meta(c["user_id"].as_str().unwrap(), c["id"].as_str().unwrap());
        assert_eq!(hex::encode(got), c["hex"].as_str().unwrap());
    }
}

/// Prints the new vector entries: `cargo test -p wirevault-core --test vectors print_new_vectors -- --ignored --nocapture`.
#[test]
#[ignore]
fn print_new_vectors() {
    let user: [u8; 32] = core::array::from_fn(|i| 0x20 + i as u8);
    let epk_priv: [u8; 32] = core::array::from_fn(|i| 0x40 + i as u8);
    let nonce: [u8; 32] = core::array::from_fn(|i| 0x60 + i as u8);
    let epk = public_key_of(&epk_priv);
    let tag = proof::possession_tag(&user, &epk, &nonce).unwrap();
    println!(
        "proof: {}",
        serde_json::json!({
            "user_private_hex": hex::encode(user),
            "user_public_hex": hex::encode(public_key_of(&user)),
            "server_epk_private_hex": hex::encode(epk_priv),
            "server_epk_hex": hex::encode(epk),
            "nonce_hex": hex::encode(nonce),
            "tag_hex": hex::encode(tag),
        })
    );
    println!(
        "user_data_key: {}",
        serde_json::json!({
            "private_hex": hex::encode(user),
            "key_hex": hex::encode(vault::user_data_key(&user).as_slice()),
        })
    );
    println!("vault_key: {}", hex::encode(aad::vault_key("v1", 3)));
    println!("vault_name: {}", hex::encode(aad::vault_name("v1", 3)));
    println!("folder: {}", hex::encode(aad::folder("u1", "f1")));
    println!("item_meta: {}", hex::encode(aad::item_meta("u1", "i1")));
}
