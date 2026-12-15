use serde_json::{Value, json};
use wirevault_core::CoreError;
use wirevault_core::crypto::{KdfParams, testing};
use wirevault_core::export::{
    ExportFolder, ExportHistory, ExportItem, ExportPayload, open_export, seal_export,
    to_bitwarden_csv,
};
use wirevault_core::item::{Item, new_item};

const PW: &str = "correct horse battery staple";

fn set(item: &mut Item, id: &str, v: Value) {
    let f = item
        .sections
        .iter_mut()
        .flat_map(|s| &mut s.fields)
        .find(|f| f.id == id)
        .unwrap();
    f.value = Some(v);
}

fn entry(item: Item) -> ExportItem {
    ExportItem {
        item,
        folder_id: None,
        tags: vec![],
        favorite: false,
        trashed: false,
        created_at: "2026-01-01T00:00:00Z".into(),
        updated_at: "2026-01-02T00:00:00Z".into(),
        history: vec![],
        attachments: vec![],
    }
}

fn login(title: &str) -> Item {
    let mut i = new_item("login").unwrap();
    i.title = title.into();
    i
}

fn sample() -> ExportPayload {
    let mut a = login("Mail");
    set(&mut a, "username", json!("me@example.com"));
    set(&mut a, "password", json!("pw1"));
    let mut old = a.clone();
    set(&mut old, "password", json!("old"));
    let mut a = entry(a);
    a.folder_id = Some("f2".into());
    a.tags = vec!["work".into()];
    a.favorite = true;
    a.history = vec![ExportHistory {
        item: old,
        created_at: "2025-12-01T00:00:00Z".into(),
    }];
    let mut b = entry(login("Gone"));
    b.trashed = true;
    ExportPayload {
        exported_at: "2026-12-09T10:00:00Z".into(),
        folders: vec![
            ExportFolder {
                id: "f1".into(),
                parent_id: None,
                name: "Work".into(),
            },
            ExportFolder {
                id: "f2".into(),
                parent_id: Some("f1".into()),
                name: "Sub".into(),
            },
        ],
        items: vec![a, b],
    }
}

#[test]
fn export_roundtrip_keeps_items_history_trash_folders_tags_favorites() {
    let p = sample();
    let file = seal_export(PW, &p, KdfParams::MIN).unwrap();
    assert_eq!(open_export(PW, file.as_bytes()).unwrap(), p);
}

#[test]
fn wrong_password_is_decrypt_failed() {
    let file = seal_export(PW, &sample(), KdfParams::MIN).unwrap();
    assert_eq!(
        open_export("nope", file.as_bytes()),
        Err(CoreError::Decrypt)
    );
}

#[test]
fn kdf_params_out_of_bounds_are_rejected_before_derivation() {
    let file = seal_export(PW, &sample(), KdfParams::MIN).unwrap();
    let mut v: Value = serde_json::from_str(&file).unwrap();
    v["kdf"]["m"] = json!(1u64 << 30);
    let bad = serde_json::to_vec(&v).unwrap();
    assert_eq!(open_export(PW, &bad), Err(CoreError::KdfParams));
    let big = KdfParams {
        m: 1 << 30,
        ..KdfParams::MIN
    };
    assert_eq!(seal_export(PW, &sample(), big), Err(CoreError::KdfParams));
}

#[test]
fn unknown_format_or_version_is_export_invalid() {
    let file = seal_export(PW, &sample(), KdfParams::MIN).unwrap();
    for (k, val) in [("format", json!("other")), ("version", json!(2))] {
        let mut v: Value = serde_json::from_str(&file).unwrap();
        v[k] = val;
        let bad = serde_json::to_vec(&v).unwrap();
        assert_eq!(open_export(PW, &bad), Err(CoreError::ExportInvalid));
    }
    assert_eq!(open_export(PW, b"not json"), Err(CoreError::ExportInvalid));
}

#[test]
fn invalid_item_in_payload_is_export_invalid() {
    let mut p = sample();
    p.items[0].history[0].item.r#type = String::new();
    // Seal the raw payload bypassing validation: a hand-made file from another client.
    let file = testing::seal_export_unchecked(PW, &p, KdfParams::MIN);
    assert_eq!(
        open_export(PW, file.as_bytes()),
        Err(CoreError::ExportInvalid)
    );
}

#[test]
fn export_vector_matches() {
    let raw = include_str!("vectors/crypto-v1.json");
    let v: Value = serde_json::from_str(raw).unwrap();
    let c = &v["export"];
    let salt: [u8; 16] = hex::decode(c["salt_hex"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let nonce: [u8; 24] = hex::decode(c["nonce_hex"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let params = KdfParams {
        m: c["m"].as_u64().unwrap() as u32,
        t: c["t"].as_u64().unwrap() as u32,
        p: c["p"].as_u64().unwrap() as u32,
    };
    let password = c["password"].as_str().unwrap();
    let payload: ExportPayload = serde_json::from_str(c["payload_json"].as_str().unwrap()).unwrap();
    let file = c["file"].as_str().unwrap();
    assert_eq!(
        testing::seal_export_with(password, &payload, params, salt, &nonce),
        file
    );
    assert_eq!(open_export(password, file.as_bytes()).unwrap(), payload);
}

fn rows(csv: &str) -> Vec<&str> {
    csv.split("\r\n").filter(|l| !l.is_empty()).collect()
}

#[test]
fn csv_has_bitwarden_header_and_quotes_commas_quotes_newlines() {
    let mut i = login("a,b \"q\"");
    set(&mut i, "notes", json!("l1\nl2"));
    set(&mut i, "username", json!("=SUM(A1)"));
    let mut e = entry(i);
    e.folder_id = Some("f2".into());
    e.favorite = true;
    let mut p = sample();
    p.items = vec![e];
    let csv = to_bitwarden_csv(&p);
    assert!(csv.starts_with(
        "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\r\n"
    ));
    assert_eq!(
        csv.split_once("\r\n").unwrap().1,
        "Work/Sub,1,login,\"a,b \"\"q\"\"\",\"l1\nl2\",,0,,=SUM(A1),,\r\n"
    );
}

#[test]
fn csv_maps_non_login_types_to_notes_with_fields() {
    let mut c = new_item("card").unwrap();
    c.title = "Visa".into();
    set(&mut c, "cardholder", json!("Ann"));
    let mut p = sample();
    p.items = vec![entry(c)];
    let csv = to_bitwarden_csv(&p);
    let line = rows(&csv)[1];
    assert_eq!(line, ",,note,Visa,,cardholder: Ann,0,,,,");
}

#[test]
fn csv_skips_trash_and_history() {
    let csv = to_bitwarden_csv(&sample());
    let r = rows(&csv);
    assert_eq!(r.len(), 2);
    assert!(r[1].contains("Mail") && r[1].contains("pw1") && !r[1].contains("old"));
    assert!(!csv.contains("Gone"));
}

// ---- Attachments in the ZIP container (vector: export-attachment.json).

fn attachment_vector() -> Value {
    serde_json::from_str(include_str!("vectors/export-attachment.json")).unwrap()
}

fn hex_bytes(v: &Value) -> Vec<u8> {
    hex::decode(v.as_str().unwrap()).unwrap()
}

#[test]
fn an_export_with_attachments_opens_and_its_stream_opens_with_the_export_key() {
    use wirevault_core::crypto::block::{BlockKind, BlockReader};
    use wirevault_core::export::{open_export_key, open_export_with_key};

    let v = attachment_vector();
    let password = v["password"].as_str().unwrap();
    let file = v["file"].as_str().unwrap().as_bytes();
    let want: ExportPayload = serde_json::from_value(v["payload"].clone()).unwrap();
    assert_eq!(open_export(password, file).unwrap(), want);
    let att = &want.items[0].attachments[0];
    assert_eq!(att.name, "deploy.pem");

    let key = open_export_key(password, file).unwrap();
    assert_eq!(key.to_vec(), hex_bytes(&v["export_key_hex"]));
    assert_eq!(open_export_with_key(&key, file).unwrap(), want);
    let mut reader = BlockReader::new(&key, BlockKind::Attachment, &att.id);
    let plain = reader
        .push(&hex_bytes(&v["attachment"]["stream_hex"]))
        .unwrap();
    reader.finish().unwrap();
    assert_eq!(*plain, hex_bytes(&v["attachment"]["plaintext_hex"]));
    assert_eq!(plain.len() as u64, att.size);
    // The import keeps the list: the client uploads each file.
    let imported = wirevault_core::import::import_export_with_key(&key, file).unwrap();
    assert_eq!(imported.items[0].attachments, want.items[0].attachments);
    // A wrong password derives another key: the payload does not open.
    let other = open_export_key("nope", file).unwrap();
    assert_eq!(open_export_with_key(&other, file), Err(CoreError::Decrypt));
}

#[test]
fn a_new_export_key_seals_a_file_its_password_opens_and_attachments_survive() {
    use wirevault_core::export::{export_key, seal_export_with_key};

    let mut p = sample();
    p.items[0].attachments = serde_json::from_value(json!([
        { "id": "a1", "name": "x.bin", "size": 3, "mime": "application/octet-stream" }
    ]))
    .unwrap();
    let key = export_key(PW, KdfParams::MIN).unwrap();
    let file = seal_export_with_key(&key, &p).unwrap();
    assert_eq!(open_export(PW, file.as_bytes()).unwrap(), p);
    // Without attachments the payload has no `attachments` key: files of
    // older versions and this one read the same.
    let plain = serde_json::to_value(sample()).unwrap();
    assert!(plain["items"][0].get("attachments").is_none());
}
