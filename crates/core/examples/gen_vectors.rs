//! Writes tests/vectors/crypto-v1.json from fixed inputs. Run only when a format is
//! deliberately introduced: the vectors pin the formats for every platform.

use serde_json::{Value, json};
use wirevault_core::account::WrapKind;
use wirevault_core::crypto::{KdfParams, aad, derive_key, proof, public_key_of, testing, vault};
use wirevault_core::export::{ExportFolder, ExportHistory, ExportItem, ExportPayload};
use wirevault_core::item::new_item;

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
        "vault_key": [{
            "vault_id": "v1", "version": 3,
            "hex": hex::encode(aad::vault_key("v1", 3)),
        }],
        "vault_name": [{
            "vault_id": "v1", "version": 3,
            "hex": hex::encode(aad::vault_name("v1", 3)),
        }],
        "vault_icon": [{
            "vault_id": "v1", "version": 3,
            "hex": hex::encode(aad::vault_icon("v1", 3)),
        }],
        "vault_folders": [{
            "vault_id": "v1", "version": 3,
            "hex": hex::encode(aad::vault_folders("v1", 3)),
        }],
        "folder": [{
            "user_id": "u1", "id": "f1",
            "hex": hex::encode(aad::folder("u1", "f1")),
        }],
        "item_meta": [{
            "user_id": "u1", "id": "i1",
            "hex": hex::encode(aad::item_meta("u1", "i1")),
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

    // Possession proof and personal data key share the account private key 0x20.
    let user_private = seq::<32>(0x20);
    let server_epk_private = seq::<32>(0x40);
    let server_epk = public_key_of(&server_epk_private);
    let proof_nonce = seq::<32>(0x60);
    let proof = json!({
        "user_private_hex": hex::encode(user_private),
        "user_public_hex": hex::encode(public_key_of(&user_private)),
        "server_epk_private_hex": hex::encode(server_epk_private),
        "server_epk_hex": hex::encode(server_epk),
        "nonce_hex": hex::encode(proof_nonce),
        "tag_hex": hex::encode(proof::possession_tag(&user_private, &server_epk, &proof_nonce).unwrap()),
    });
    let user_data_key = json!({
        "private_hex": hex::encode(user_private),
        "key_hex": hex::encode(*vault::user_data_key(&user_private)),
    });

    // Export file: fixed salt and nonce; the payload is one login with a history entry.
    let mut login = new_item("login").unwrap();
    login.title = "Mail".into();
    let mut older = login.clone();
    older.title = "Mail (old)".into();
    let export_payload = ExportPayload {
        exported_at: "2026-12-09T10:00:00Z".into(),
        folders: vec![ExportFolder {
            id: "f1".into(),
            parent_id: None,
            name: "Work".into(),
        }],
        items: vec![ExportItem {
            item: login,
            folder_id: Some("f1".into()),
            tags: vec!["work".into()],
            favorite: true,
            trashed: false,
            created_at: "2026-01-01T00:00:00Z".into(),
            updated_at: "2026-01-02T00:00:00Z".into(),
            history: vec![ExportHistory {
                item: older,
                created_at: "2025-12-01T00:00:00Z".into(),
            }],
            attachments: vec![],
        }],
    };
    let export_salt = seq::<16>(0x70);
    let export_nonce = seq::<24>(0x90);
    let export = json!({
        "password": "export password",
        "salt_hex": hex::encode(export_salt),
        "m": small.m, "t": small.t, "p": small.p,
        "nonce_hex": hex::encode(export_nonce),
        "payload_json": serde_json::to_string(&export_payload).unwrap(),
        "file": testing::seal_export_with("export password", &export_payload, small, export_salt, &export_nonce),
    });

    // A folder tree outside the format of this version: a rotation carries it unread.
    let tree = r#"{"folders":[{"id":"a","name":""}],"later":1}"#;
    let tree_nonce = seq::<24>(0xa0);
    let vault_folders = json!({
        "key_hex": hex::encode(seq::<32>(0x10)),
        "nonce_hex": hex::encode(tree_nonce),
        "vault_id": "v1", "version": 3,
        "plaintext_hex": hex::encode(tree),
        "envelope": testing::seal_with_nonce(
            &seq::<32>(0x10), &tree_nonce, tree.as_bytes(), &aad::vault_folders("v1", 3)),
    });

    let doc = json!({
        "kdf": kdf, "aead": aead, "wrap": wrap, "aad": aad, "account": account,
        "proof": proof, "user_data_key": user_data_key, "export": export,
        "vault_folders": vault_folders,
    });
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vectors/crypto-v1.json");
    std::fs::write(path, serde_json::to_string_pretty(&doc).unwrap() + "\n").unwrap();
}
