//! Writes tests/vectors/crypto-v1.json from fixed inputs. Run only when a format is
//! deliberately introduced: the vectors pin the formats for every platform.

use serde_json::{Value, json};
use wirevault_core::account::WrapKind;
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
    let small = KdfParams::MIN;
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

    let account_case = |kind: WrapKind, kind_name: &str, secret: &str, start: u8| {
        let private = seq::<32>(start);
        let salt = seq::<16>(start + 0x40);
        let nonce = seq::<24>(start + 0x50);
        let acc_wrap =
            testing::account_wrap_with("u1", 1, kind, secret, &private, salt, small, &nonce);
        json!({
            "user_id": "u1", "key_id": 1, "kind": kind_name, "password": secret,
            "private_key_hex": hex::encode(private),
            "public_key_hex": hex::encode(public_key_of(&private)),
            "salt_hex": hex::encode(salt),
            "m": small.m, "t": small.t, "p": small.p,
            "nonce_hex": hex::encode(nonce),
            "envelope": acc_wrap.envelope,
            "user_key_aad_hex": hex::encode(aad::user_key("u1", 1, kind)),
        })
    };
    // The recovery input is deliberately messy (lower case, spaces, "o" for "0"); it pins the
    // normalized KDF input "7KQ2-9XFD-M3HT-0VWB-C4ZR-GN8J".
    let account = [
        account_case(WrapKind::Password, "password", "correct horse", 0x20),
        account_case(
            WrapKind::RecoveryCode,
            "recovery_code",
            "7kq2 9xfd m3ht ovwb c4zr gn8j",
            0x28,
        ),
    ];

    let doc = json!({ "kdf": kdf, "aead": aead, "wrap": wrap, "aad": aad, "account": account });
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vectors/crypto-v1.json");
    std::fs::write(path, serde_json::to_string_pretty(&doc).unwrap() + "\n").unwrap();
}
