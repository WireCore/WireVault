// Single-item sharing and emergency access: plain `wv1.x25519-xc20p` wraps
// with the AADs `item-grant` and `emergency`.
// Vectors in vectors/grant.json and vectors/emergency.json, written by
// `node scripts/vectors/grant.mjs` and `node scripts/vectors/emergency.mjs`
// (Node's X25519 and HKDF, XChaCha20-Poly1305 from @noble/ciphers:
// independent of this crate).
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::crypto::emergency::{
    EmergencyKind, unwrap_emergency_account_key, unwrap_emergency_vault_key,
    wrap_emergency_account_key, wrap_emergency_vault_key,
};
use wirevault_core::crypto::grant::{unwrap_item_grant, wrap_item_grant};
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

/// The envelope rebuilt with the fixed ephemeral key and nonce.
fn rebuild(c: &Value, bound: &[u8]) -> String {
    assert_eq!(hex::encode(bound), s(c, "aad_hex"));
    let recipient = h32(c, "recipient_private_hex");
    assert_eq!(
        hex::encode(public_key_of(&recipient)),
        s(c, "recipient_public_hex")
    );
    testing::wrap_with(
        &h32(c, "key_hex"),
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
        let (id, version) = (
            s(c, "item_id"),
            c["item_key_version"].as_u64().unwrap() as u32,
        );
        assert_eq!(rebuild(c, &aad::item_grant(id, version)), s(c, "envelope"));
        let opened = unwrap_item_grant(
            s(c, "envelope"),
            &h32(c, "recipient_private_hex"),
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
        let (kind, opened) = match s(c, "kind") {
            "view" => (
                EmergencyKind::View,
                unwrap_emergency_vault_key(s(c, "envelope"), &trustee, contact).unwrap(),
            ),
            _ => (
                EmergencyKind::Takeover,
                unwrap_emergency_account_key(
                    s(c, "envelope"),
                    &trustee,
                    contact,
                    &h32(c, "key_public_hex"),
                )
                .unwrap(),
            ),
        };
        assert_eq!(rebuild(c, &aad::emergency(contact, kind)), s(c, "envelope"));
        assert_eq!(*opened, h32(c, "key_hex"));
    }
}

#[test]
fn an_item_grant_opens_for_its_recipient_item_and_version_only() {
    let (recipient, other) = (generate_key_pair().unwrap(), generate_key_pair().unwrap());
    let item_key = random_key().unwrap();
    let w = wrap_item_grant(&item_key, &recipient.public, "i1", 2).unwrap();
    assert!(w.starts_with("wv1.x25519-xc20p."));
    assert_eq!(
        *unwrap_item_grant(&w, &recipient.private, "i1", 2).unwrap(),
        *item_key
    );
    for (key, id, version) in [
        (&other.private, "i1", 2),
        (&recipient.private, "i2", 2),
        (&recipient.private, "i1", 3),
    ] {
        assert_eq!(
            unwrap_item_grant(&w, key, id, version).unwrap_err(),
            CoreError::Decrypt
        );
    }
}

#[test]
fn emergency_wraps_keep_their_kind_contact_and_owner() {
    let (owner, trustee) = (generate_key_pair().unwrap(), generate_key_pair().unwrap());
    let vault_key = random_key().unwrap();
    let view = wrap_emergency_vault_key(&vault_key, &trustee.public, "c1").unwrap();
    let takeover = wrap_emergency_account_key(&owner.private, &trustee.public, "c1").unwrap();
    assert_eq!(
        *unwrap_emergency_vault_key(&view, &trustee.private, "c1").unwrap(),
        *vault_key
    );
    assert_eq!(
        *unwrap_emergency_account_key(&takeover, &trustee.private, "c1", &owner.public).unwrap(),
        *owner.private
    );
    // A view wrap is no takeover wrap and the other way round.
    assert_eq!(
        unwrap_emergency_account_key(&view, &trustee.private, "c1", &owner.public).unwrap_err(),
        CoreError::Decrypt
    );
    assert_eq!(
        unwrap_emergency_vault_key(&takeover, &trustee.private, "c1").unwrap_err(),
        CoreError::Decrypt
    );
    assert_eq!(
        unwrap_emergency_vault_key(&view, &trustee.private, "c2").unwrap_err(),
        CoreError::Decrypt
    );
    assert_eq!(
        unwrap_emergency_vault_key(&view, &owner.private, "c1").unwrap_err(),
        CoreError::Decrypt
    );
    // Another key than the owner's, wrapped as a takeover.
    let stranger = generate_key_pair().unwrap();
    let forged = wrap_emergency_account_key(&stranger.private, &trustee.public, "c1").unwrap();
    assert_eq!(
        unwrap_emergency_account_key(&forged, &trustee.private, "c1", &owner.public).unwrap_err(),
        CoreError::KeyMismatch
    );
}
