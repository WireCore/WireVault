//! Writes tests/vectors/crypto-v1.json from fixed inputs. Run only when a format is
//! deliberately introduced: the vectors pin the formats for every platform.

use serde_json::{Value, json};
use wirevault_core::crypto::{KdfParams, aad, derive_key, public_key_of, testing};

fn seq<const N: usize>(start: u8) -> [u8; N] {
    std::array::from_fn(|i| start.wrapping_add(i as u8))
}

fn kdf_case(password: &str, salt: [u8; 16], p: KdfParams) -> Value {
    let key = derive_key(password, &salt, p).unwrap();
    json!({
        "password": password,
        "salt_hex": hex::encode(salt),
        "m": p.m, "t": p.t, "p": p.p,
        "key_hex": hex::encode(*key),
    })
}

fn aead_case(plaintext: Vec<u8>, aad: &[u8]) -> Value {
    let key = seq::<32>(0x10);
    let nonce = seq::<24>(0x40);
    json!({
        "key_hex": hex::encode(key),
        "nonce_hex": hex::encode(nonce),
        "aad_hex": hex::encode(aad),
        "plaintext_hex": hex::encode(&plaintext),
        "envelope": testing::seal_with_nonce(&key, &nonce, &plaintext, aad),
    })
}

fn main() {
    let small = KdfParams {
        m: 1024,
        t: 1,
        p: 1,
    };
    let kdf = [
        kdf_case("correct horse battery staple", seq(0x01), small),
        kdf_case("Mu\u{0308}ller🔑", seq(0x21), small),
        kdf_case(
            "correct horse battery staple",
            seq(0x31),
            KdfParams::default(),
        ),
    ];

    let kib: Vec<u8> = (0..1024).map(|i| (i * 7 % 256) as u8).collect();
    let aead = [
        aead_case(vec![], b""),
        aead_case(vec![], b"wirevault/test"),
        aead_case(kib.clone(), b""),
        aead_case(kib, b"wirevault/test"),
    ];

    let key = seq::<32>(0x80);
    let recipient_private = seq::<32>(0xa0);
    let recipient_public = public_key_of(&recipient_private);
    let ephemeral_private = seq::<32>(0xc0);
    let nonce = seq::<24>(0xe0);
    let wrap_aad = b"vault-1";
    let wrap = json!([{
        "key_hex": hex::encode(key),
        "recipient_private_hex": hex::encode(recipient_private),
        "recipient_public_hex": hex::encode(recipient_public),
        "ephemeral_private_hex": hex::encode(ephemeral_private),
        "nonce_hex": hex::encode(nonce),
        "aad_hex": hex::encode(wrap_aad),
        "envelope": testing::wrap_with(&key, &recipient_public, &ephemeral_private, &nonce, wrap_aad),
    }]);

    let aad = json!({
        "item_blob": [{
            "item_id": "i1", "item_key_version": 2, "schema_version": 1,
            "hex": hex::encode(aad::item_blob("i1", 2, 1)),
        }],
        "item_key": [{
            "vault_id": "v1", "vault_key_version": 3,
            "hex": hex::encode(aad::item_key("v1", 3)),
        }],
    });

    let doc = json!({ "kdf": kdf, "aead": aead, "wrap": wrap, "aad": aad });
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vectors/crypto-v1.json");
    std::fs::write(path, serde_json::to_string_pretty(&doc).unwrap() + "\n").unwrap();
}
