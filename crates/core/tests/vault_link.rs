// Vectors in vectors/vault-link.json: fixed old and new vault keys (byte ramps) and nonce sealed
// through `testing::seal_with_nonce` with the AAD from `aad::vault_key_link`; generated once with
// a throwaway test that printed the AAD and envelope, then pasted. `vectors_vault_link_json`
// recomputes and compares.
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::crypto::vault::{open_vault_key_link, seal_item_key, seal_vault_key_link};
use wirevault_core::crypto::{aad, random_key, testing};

fn arr<const N: usize>(v: &Value, k: &str) -> [u8; N] {
    hex::decode(v[k].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap()
}

#[test]
fn aad_vault_key_link_encoding() {
    assert_eq!(
        hex::encode(aad::vault_key_link("v1", 1, 2)),
        "776972657661756c742f7661756c742d6b65792d6c696e6b2f76310000000002763100000004000000010000000400000002"
    );
}

#[test]
fn vault_key_link_round_trip_and_each_field_fails() {
    let (old, new) = (random_key().unwrap(), random_key().unwrap());
    let link = seal_vault_key_link(&old, &new, "v1", 1, 2).unwrap();
    assert_eq!(*open_vault_key_link(&old, &link, "v1", 1, 2).unwrap(), *new);
    let other = random_key().unwrap();
    for (k, id, from, to) in [
        (&new, "v1", 1, 2),
        (&other, "v1", 1, 2),
        (&old, "v2", 1, 2),
        (&old, "v1", 2, 2),
        (&old, "v1", 1, 3),
    ] {
        assert_eq!(
            open_vault_key_link(k, &link, id, from, to).unwrap_err(),
            CoreError::Decrypt
        );
    }
}

#[test]
fn vault_key_link_and_item_key_domains_do_not_mix() {
    let (old, new) = (random_key().unwrap(), random_key().unwrap());
    // An item key envelope under the old vault key is no link, even for 32 bytes.
    let item = seal_item_key(&old, &new, "v1", 1).unwrap();
    assert_eq!(
        open_vault_key_link(&old, &item, "v1", 1, 2).unwrap_err(),
        CoreError::Decrypt
    );
}

#[test]
fn vectors_vault_link_json() {
    let v: Value = serde_json::from_str(include_str!("vectors/vault-link.json")).unwrap();
    let (old, new): ([u8; 32], [u8; 32]) = (arr(&v, "old_key_hex"), arr(&v, "new_key_hex"));
    let (id, from, to) = (
        v["vault_id"].as_str().unwrap(),
        v["from_version"].as_u64().unwrap() as u32,
        v["to_version"].as_u64().unwrap() as u32,
    );
    let ad = aad::vault_key_link(id, from, to);
    assert_eq!(hex::encode(&ad), v["aad_hex"].as_str().unwrap());
    let envelope = v["envelope"].as_str().unwrap();
    assert_eq!(
        testing::seal_with_nonce(&old, &arr(&v, "nonce_hex"), &new, &ad),
        envelope
    );
    assert_eq!(
        *open_vault_key_link(&old, envelope, id, from, to).unwrap(),
        new
    );
}
