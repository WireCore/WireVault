// Single-item sharing and emergency access: authenticated
// `wv1.x25519a-xc20p` wraps with the AADs `item-grant` and `emergency`.
// Vectors in vectors/grant.json and vectors/emergency.json, written by
// `node scripts/vectors/grant.mjs` and `node scripts/vectors/emergency.mjs`
// (Node's X25519 and HKDF, XChaCha20-Poly1305 from @noble/ciphers:
// independent of this crate).
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::crypto::emergency::{
    unwrap_emergency_account_key, unwrap_emergency_vault_key, wrap_emergency_account_key,
    wrap_emergency_vault_key,
};
use wirevault_core::crypto::grant::{unwrap_item_grant, wrap_item_grant};
use wirevault_core::crypto::vault::{UserDataKind, open_user_data, seal_user_data};
use wirevault_core::crypto::{aad, generate_key_pair, public_key_of, random_key, testing};

fn h(v: &Value, k: &str) -> Vec<u8> {
    hex::decode(v[k].as_str().unwrap()).unwrap()
}

fn h32(v: &Value, k: &str) -> [u8; 32] {
    h(v, k).try_into().unwrap()
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap()
}

fn u(v: &Value, k: &str) -> u32 {
    v[k].as_u64().unwrap() as u32
}

/// The envelope rebuilt with the fixed ephemeral key and nonce.
fn rebuild(c: &Value, bound: &[u8]) -> String {
    assert_eq!(hex::encode(bound), s(c, "aad_hex"));
    let (sender, recipient) = (
        h32(c, "sender_private_hex"),
        h32(c, "recipient_private_hex"),
    );
    assert_eq!(
        hex::encode(public_key_of(&sender)),
        s(c, "sender_public_hex")
    );
    assert_eq!(
        hex::encode(public_key_of(&recipient)),
        s(c, "recipient_public_hex")
    );
    testing::wrap_from_with(
        &h32(c, "key_hex"),
        &sender,
        &public_key_of(&recipient),
        &h32(c, "ephemeral_private_hex"),
        &h(c, "nonce_hex").try_into().unwrap(),
        bound,
    )
}

#[test]
fn vectors_grant_json() {
    let v: Value = serde_json::from_str(include_str!("vectors/grant.json")).unwrap();
    for c in v["grants"].as_array().unwrap() {
        let (id, version) = (s(c, "item_id"), u(c, "item_key_version"));
        assert_eq!(rebuild(c, &aad::item_grant(id, version)), s(c, "envelope"));
        let opened = unwrap_item_grant(
            s(c, "envelope"),
            &h32(c, "recipient_private_hex"),
            &h32(c, "sender_public_hex"),
            id,
            version,
        )
        .unwrap();
        assert_eq!(*opened, h32(c, "key_hex"));
    }
}

#[test]
fn vectors_emergency_json() {
    let v: Value = serde_json::from_str(include_str!("vectors/emergency.json")).unwrap();
    for c in v["wraps"].as_array().unwrap() {
        let contact = s(c, "contact_id");
        let trustee = h32(c, "recipient_private_hex");
        let owner = h32(c, "sender_public_hex");
        let (bound, opened) = match s(c, "kind") {
            "view" => {
                let (vault, version) = (s(c, "vault_id"), u(c, "vault_key_version"));
                (
                    aad::emergency_view(contact, vault, version),
                    unwrap_emergency_vault_key(
                        s(c, "envelope"),
                        &trustee,
                        &owner,
                        contact,
                        vault,
                        version,
                    )
                    .unwrap(),
                )
            }
            _ => {
                let version = u(c, "account_key_version");
                (
                    aad::emergency_takeover(contact, version),
                    unwrap_emergency_account_key(
                        s(c, "envelope"),
                        &trustee,
                        &owner,
                        contact,
                        version,
                    )
                    .unwrap(),
                )
            }
        };
        assert_eq!(rebuild(c, &bound), s(c, "envelope"));
        assert_eq!(*opened, h32(c, "key_hex"));
    }
}

#[test]
fn vectors_emergency_pin() {
    let v: Value = serde_json::from_str(include_str!("vectors/emergency.json")).unwrap();
    for c in v["pins"].as_array().unwrap() {
        let (user, contact, key) = (s(c, "user_id"), s(c, "contact_id"), h32(c, "data_key_hex"));
        let bound = aad::emergency_pin(user, contact);
        assert_eq!(hex::encode(&bound), s(c, "aad_hex"));
        let plain = s(c, "plaintext").as_bytes();
        let nonce: [u8; 24] = h(c, "nonce_hex").try_into().unwrap();
        assert_eq!(
            testing::seal_with_nonce(&key, &nonce, plain, &bound),
            s(c, "envelope")
        );
        let pin = UserDataKind::EmergencyPin;
        assert_eq!(
            &*open_user_data(&key, pin, user, contact, s(c, "envelope")).unwrap(),
            plain
        );
        // Bound to the owner, the contact and its kind.
        for (u, id) in [("u2", contact), (user, "other")] {
            assert!(open_user_data(&key, pin, u, id, s(c, "envelope")).is_err());
        }
        assert!(
            open_user_data(&key, UserDataKind::Folder, user, contact, s(c, "envelope")).is_err()
        );
        let sealed = seal_user_data(&key, pin, user, contact, plain).unwrap();
        assert_eq!(
            &*open_user_data(&key, pin, user, contact, &sealed).unwrap(),
            plain
        );
    }
}

#[test]
fn an_item_grant_opens_for_its_sender_recipient_item_and_version_only() {
    let (sender, recipient, other) = (
        generate_key_pair().unwrap(),
        generate_key_pair().unwrap(),
        generate_key_pair().unwrap(),
    );
    let item_key = random_key().unwrap();
    let w = wrap_item_grant(&item_key, &sender.private, &recipient.public, "i1", 2).unwrap();
    assert!(w.starts_with("wv1.x25519a-xc20p."));
    assert_eq!(
        *unwrap_item_grant(&w, &recipient.private, &sender.public, "i1", 2).unwrap(),
        *item_key
    );
    for (key, from, id, version) in [
        (&other.private, &sender.public, "i1", 2),
        (&recipient.private, &other.public, "i1", 2),
        (&recipient.private, &sender.public, "i2", 2),
        (&recipient.private, &sender.public, "i1", 3),
    ] {
        assert_eq!(
            unwrap_item_grant(&w, key, from, id, version).unwrap_err(),
            CoreError::Decrypt
        );
    }
    // The same key re-wrapped by another sender does not pass as the sharer's.
    let forged = wrap_item_grant(&item_key, &other.private, &recipient.public, "i1", 2).unwrap();
    assert_eq!(
        unwrap_item_grant(&forged, &recipient.private, &sender.public, "i1", 2).unwrap_err(),
        CoreError::Decrypt
    );
}

#[test]
fn a_view_wrap_opens_for_its_owner_contact_vault_and_version_only() {
    let (owner, trustee, stranger) = (
        generate_key_pair().unwrap(),
        generate_key_pair().unwrap(),
        generate_key_pair().unwrap(),
    );
    let vault_key = random_key().unwrap();
    let view = wrap_emergency_vault_key(&vault_key, &owner.private, &trustee.public, "c1", "v1", 2)
        .unwrap();
    assert!(view.starts_with("wv1.x25519a-xc20p."));
    let open = |env: &str, from: &[u8; 32], contact: &str, vault: &str, version: u32| {
        unwrap_emergency_vault_key(env, &trustee.private, from, contact, vault, version)
    };
    assert_eq!(
        *open(&view, &owner.public, "c1", "v1", 2).unwrap(),
        *vault_key
    );
    // Moved to another vault, another key version or another contact; or
    // opened with another sender key.
    for (from, contact, vault, version) in [
        (&owner.public, "c1", "v2", 2),
        (&owner.public, "c1", "v1", 3),
        (&owner.public, "c2", "v1", 2),
        (&stranger.public, "c1", "v1", 2),
    ] {
        assert_eq!(
            open(&view, from, contact, vault, version).unwrap_err(),
            CoreError::Decrypt
        );
    }
    let forged = wrap_emergency_vault_key(
        &vault_key,
        &stranger.private,
        &trustee.public,
        "c1",
        "v1",
        2,
    )
    .unwrap();
    assert_eq!(
        open(&forged, &owner.public, "c1", "v1", 2).unwrap_err(),
        CoreError::Decrypt
    );
}

#[test]
fn a_takeover_wrap_opens_for_its_owner_contact_and_version_only() {
    let (owner, trustee, stranger) = (
        generate_key_pair().unwrap(),
        generate_key_pair().unwrap(),
        generate_key_pair().unwrap(),
    );
    let takeover = wrap_emergency_account_key(&owner.private, &trustee.public, "c1", 1).unwrap();
    assert_eq!(
        *unwrap_emergency_account_key(&takeover, &trustee.private, &owner.public, "c1", 1).unwrap(),
        *owner.private
    );
    for (from, contact, version) in [
        (&owner.public, "c1", 2),
        (&owner.public, "c2", 1),
        (&stranger.public, "c1", 1),
    ] {
        assert_eq!(
            unwrap_emergency_account_key(&takeover, &trustee.private, from, contact, version)
                .unwrap_err(),
            CoreError::Decrypt
        );
    }
    // A takeover wrap is no view wrap.
    assert_eq!(
        unwrap_emergency_vault_key(&takeover, &trustee.private, &owner.public, "c1", "v1", 1)
            .unwrap_err(),
        CoreError::Decrypt
    );
    // Another sender's own key, re-made as a takeover wrap, fails as the owner's.
    let forged = wrap_emergency_account_key(&stranger.private, &trustee.public, "c1", 1).unwrap();
    assert_eq!(
        unwrap_emergency_account_key(&forged, &trustee.private, &owner.public, "c1", 1)
            .unwrap_err(),
        CoreError::Decrypt
    );
    // From the owner, but not the owner's key.
    let odd = testing::wrap_from_with(
        &stranger.private,
        &owner.private,
        &trustee.public,
        &[7; 32],
        &[8; 24],
        &aad::emergency_takeover("c1", 1),
    );
    assert_eq!(
        unwrap_emergency_account_key(&odd, &trustee.private, &owner.public, "c1", 1).unwrap_err(),
        CoreError::KeyMismatch
    );
}
