use serde_json::Value;
use wirevault_core::account::{SecretWrap, WrapKind, unlock};
use wirevault_core::crypto::{
    KdfParams, aad, derive_key, open, proof, public_key_of, seal, testing, unwrap_key, vault,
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
    for c in a["vault_icon"].as_array().unwrap() {
        let got = aad::vault_icon(
            c["vault_id"].as_str().unwrap(),
            c["version"].as_u64().unwrap() as u32,
        );
        assert_eq!(hex::encode(got), c["hex"].as_str().unwrap());
    }
    for c in a["vault_folders"].as_array().unwrap() {
        let got = aad::vault_folders(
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

#[test]
fn vault_folders_reseal_vector() {
    let v = &vectors()["vault_folders"];
    let (old, new) = (arr::<32>(v, "key_hex"), [9; 32]);
    let (plain, sealed) = (h(v, "plaintext_hex"), v["envelope"].as_str().unwrap());
    // Outside the format of this version, as a later client may write it:
    // it moves byte for byte, without being read.
    assert!(wirevault_core::item::parse_vault_folders(&plain).is_err());
    let moved = vault::reseal_vault_folders(&old, &new, sealed, "v1", 3, 4).unwrap();
    assert_eq!(moved.len(), sealed.len());
    assert_eq!(
        *vault::open_vault_folders(&new, &moved, "v1", 4).unwrap(),
        plain
    );
    for (key, id, from) in [(&new, "v1", 3), (&old, "v2", 3), (&old, "v1", 2)] {
        assert_eq!(
            vault::reseal_vault_folders(key, &new, sealed, id, from, 4).unwrap_err(),
            wirevault_core::CoreError::Decrypt
        );
    }
    // No size limit either.
    let big = vec![b'x'; vault::MAX_SEALED_VAULT_FOLDERS];
    let sealed = seal(&old, &big, &aad::vault_folders("v1", 3)).unwrap();
    let moved = vault::reseal_vault_folders(&old, &new, &sealed, "v1", 3, 4).unwrap();
    assert_eq!(moved.len(), sealed.len());
}

#[test]
fn item_org_meta_aad_vector() {
    let v: Value = serde_json::from_str(include_str!("vectors/item-org-meta.json")).unwrap();
    let c = &v["item_org_meta_aad"];
    let got = aad::item_org_meta(
        c["item_id"].as_str().unwrap(),
        c["item_key_version"].as_u64().unwrap() as u32,
    );
    assert_eq!(hex::encode(got), c["hex"].as_str().unwrap());
}
