use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use wirevault_core::CoreError;
use wirevault_core::crypto::KdfParams;
use wirevault_core::export::{
    ExportFolder, ExportHistory, ExportItem, ExportPayload, seal_export, to_bitwarden_csv,
};
use wirevault_core::import::{
    CsvMapping, Detected, ImportOptions, ImportResult, ImportedItem, detect, import,
};
use wirevault_core::item::{self, Item, new_item};

fn fixture(name: &str) -> Vec<u8> {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/import")
        .join(name);
    fs::read(&p).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn run(name: &str) -> ImportResult {
    import(&fixture(name), ImportOptions::default()).unwrap()
}

fn field<'a>(i: &'a Item, id: &str) -> &'a Value {
    i.sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|f| f.id == id)
        .unwrap_or_else(|| panic!("no field {id}"))
        .value
        .as_ref()
        .unwrap()
}

fn by_title<'a>(r: &'a ImportResult, t: &str) -> &'a ImportedItem {
    r.items.iter().find(|i| i.item.title == t).unwrap()
}

fn labelled<'a>(i: &'a Item, label: &str) -> Option<&'a item::Field> {
    i.sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|f| f.label.as_deref() == Some(label))
}

#[test]
fn detects_every_supported_format_and_rejects_random_bytes() {
    assert_eq!(
        detect(&fixture("bitwarden.json")).unwrap(),
        Detected::BitwardenJson {
            password_protected: false
        }
    );
    assert_eq!(
        detect(&fixture("bitwarden_protected.json")).unwrap(),
        Detected::BitwardenJson {
            password_protected: true
        }
    );
    assert_eq!(
        detect(&fixture("bitwarden.csv")).unwrap(),
        Detected::BitwardenCsv
    );
    assert_eq!(detect(&fixture("chrome.csv")).unwrap(), Detected::ChromeCsv);
    assert_eq!(
        detect(&fixture("edge_semicolon_bom.csv")).unwrap(),
        Detected::ChromeCsv
    );
    assert_eq!(
        detect(&fixture("firefox.csv")).unwrap(),
        Detected::FirefoxCsv
    );
    assert_eq!(
        detect(&fixture("generic.csv")).unwrap(),
        Detected::GenericCsv {
            headers: [
                "Konto",
                "Benutzer",
                "Kennwort",
                "Adresse",
                "Ordner",
                "Kommentar"
            ]
            .map(String::from)
            .to_vec(),
            delimiter: ','
        }
    );
    let file = seal_export("pw", &payload(vec![]), KdfParams::MIN).unwrap();
    assert_eq!(detect(file.as_bytes()).unwrap(), Detected::WireVault);

    assert_eq!(
        detect(&[0x80, 0x81, 0xfe, 0x00, 0x13]),
        Err(CoreError::ImportFormat(None))
    );
    assert_eq!(detect(b""), Err(CoreError::ImportFormat(None)));
    assert_eq!(detect(b"{\"foo\": 1}"), Err(CoreError::ImportFormat(None)));
    assert_eq!(
        detect(b"just one column"),
        Err(CoreError::ImportFormat(None))
    );
}

#[test]
fn bitwarden_json_maps_all_types_fields_folders_favorites() {
    let r = run("bitwarden.json");
    assert_eq!(r.folders, ["Work", "Work/Servers"]);
    assert_eq!(r.items.len(), 7); // the completely empty login is skipped

    let mail = by_title(&r, "Mail");
    assert_eq!(mail.item.r#type, "login");
    assert!(mail.favorite && !mail.trashed && mail.history.is_empty());
    assert_eq!(mail.folder.as_deref(), Some("Work"));
    assert_eq!(mail.created_at.as_deref(), Some("2025-01-01T10:00:00.000Z"));
    assert_eq!(field(&mail.item, "username"), "me@example.com");
    assert_eq!(field(&mail.item, "password"), "pw-1");
    assert_eq!(field(&mail.item, "totp"), "JBSWY3DPEHPK3PXP");
    assert_eq!(field(&mail.item, "url"), "https://mail.example.com");
    assert_eq!(field(&mail.item, "notes"), "my notes");
    let alt = labelled(&mail.item, "URL 2").unwrap();
    assert_eq!(
        (alt.r#type.as_str(), alt.value.as_ref().unwrap()),
        ("url", &json!("https://alt.example.com"))
    );
    let pin = labelled(&mail.item, "Pin").unwrap();
    assert_eq!(pin.r#type, "concealed");
    assert_eq!(labelled(&mail.item, "Region").unwrap().r#type, "text");
    let agreed = labelled(&mail.item, "Agreed").unwrap();
    assert_eq!(
        (agreed.r#type.as_str(), agreed.value.as_ref().unwrap()),
        ("boolean", &json!(true))
    );

    let memo = by_title(&r, "Memo");
    assert_eq!(memo.item.r#type, "note");
    assert_eq!(field(&memo.item, "notes"), "secret memo");
    assert_eq!(memo.folder, None);

    let visa = by_title(&r, "Visa");
    assert_eq!(visa.item.r#type, "card");
    assert_eq!(visa.folder.as_deref(), Some("Work/Servers"));
    assert_eq!(field(&visa.item, "cardholder"), "A Tester");
    assert_eq!(field(&visa.item, "number"), "4111111111111111");
    assert_eq!(field(&visa.item, "expiry"), "2030-03");
    assert_eq!(field(&visa.item, "cvv"), "123");

    let me = by_title(&r, "Me");
    assert_eq!(me.item.r#type, "identity");
    assert_eq!(field(&me.item, "firstName"), "Ada");
    assert_eq!(field(&me.item, "email"), "ada@example.com");
    assert_eq!(field(&me.item, "company"), "ACME");
    assert_eq!(
        field(&me.item, "address"),
        &json!({"street":"1 Main St\nApt 2","city":"London","postalCode":"N1","region":"LDN","country":"UK"})
    );

    let ssh = by_title(&r, "Deploy key");
    assert!(ssh.favorite);
    let key = field(&ssh.item, "key");
    assert_eq!(key["keyType"], "ssh-ed25519");
    assert_eq!(
        key["fingerprint"],
        "SHA256:xmxrzpJvmVTpgM5VBPf4hrA8rEVGSSSbO2VLQpAZ/OU"
    );
    assert!(
        key["privateKey"]
            .as_str()
            .unwrap()
            .contains("OPENSSH PRIVATE KEY")
    );

    let bad = by_title(&r, "Broken key");
    assert_eq!(bad.item.r#type, "sshKey");
    assert!(r.warnings.iter().any(|w| w.code == "SSH_KEY_INVALID"));
}

#[test]
fn bitwarden_linked_fields_and_passkeys_become_warnings() {
    let r = run("bitwarden.json");
    let mail = by_title(&r, "Mail");
    assert!(labelled(&mail.item, "Linked").is_none());
    let codes: Vec<_> = r.warnings.iter().map(|w| w.code.as_str()).collect();
    for c in ["LINKED_FIELD", "PASSKEY_NOT_IMPORTED", "SKIPPED_EMPTY"] {
        assert!(codes.contains(&c), "{c} missing in {codes:?}");
    }
    let bad_exp = r.warnings.iter().find(|w| w.code == "FIELD_INVALID");
    assert!(bad_exp.is_some(), "invalid card expiry must warn");
    assert_eq!(field(&by_title(&r, "BadExp").item, "expiry"), "");
}

#[test]
fn bitwarden_password_history_becomes_a_concealed_section() {
    let r = run("bitwarden.json");
    let mail = by_title(&r, "Mail");
    let s = mail
        .item
        .sections
        .iter()
        .find(|s| s.id == "passwordHistory")
        .unwrap();
    assert_eq!(s.fields.len(), 1);
    assert_eq!(s.fields[0].r#type, "concealed");
    assert_eq!(s.fields[0].value, Some(json!("old-pw")));
    assert_eq!(
        s.fields[0].label.as_deref(),
        Some("2025-01-01T00:00:00.000Z")
    );
}

#[test]
fn bitwarden_account_exports_are_unsupported() {
    assert_eq!(
        import(&fixture("bitwarden_account.json"), ImportOptions::default()).err(),
        Some(CoreError::ImportUnsupported)
    );
}

fn with_pw(f: &[u8], pw: Option<&str>) -> Result<ImportResult, CoreError> {
    let options = ImportOptions {
        password: pw.map(str::to_string),
        ..Default::default()
    };
    import(f, options)
}

// Real export from the Bitwarden clients test data (PBKDF2, 100000 iterations).
#[test]
fn protected_pbkdf2_export_imports_with_the_right_password() {
    let f = fixture("bitwarden-protected-pbkdf2.json");
    assert_eq!(
        detect(&f).unwrap(),
        Detected::BitwardenJson {
            password_protected: true
        }
    );
    let r = with_pw(&f, Some("pass")).unwrap();
    assert_eq!(r.items.len(), 2);
    let i = &by_title(&r, "Item name").item;
    assert_eq!(field(i, "username"), &json!("jdoe"));
    assert_eq!(field(i, "password"), &json!("myp@ssword123"));
    assert_eq!(field(i, "totp"), &json!("JBSWY3DPEHPK3PXP"));
}

// Generated by scripts/vectors/bitwarden-protected.mjs (Node crypto.argon2Sync).
#[test]
fn protected_argon2id_export_imports_with_the_right_password() {
    let f = fixture("bitwarden-protected-argon2id.json");
    let r = with_pw(&f, Some("correct horse battery")).unwrap();
    assert_eq!(r.folders, vec!["Work/Email".to_string()]);
    let m = by_title(&r, "Mail");
    assert!(m.favorite);
    assert_eq!(m.folder.as_deref(), Some("Work/Email"));
    assert_eq!(field(&m.item, "password"), &json!("s3cret-é"));
    assert_eq!(by_title(&r, "Note").item.title, "Note");
}

#[test]
fn wrong_or_missing_password_is_decrypt_failed() {
    for f in [
        "bitwarden-protected-pbkdf2.json",
        "bitwarden-protected-argon2id.json",
    ] {
        for pw in [Some("wrong"), Some(""), None] {
            assert_eq!(
                with_pw(&fixture(f), pw).err(),
                Some(CoreError::Decrypt),
                "{f} {pw:?}"
            );
        }
    }
}

fn edited(name: &str, f: impl FnOnce(&mut Value)) -> Vec<u8> {
    let mut v: Value = serde_json::from_slice(&fixture(name)).unwrap();
    f(&mut v);
    serde_json::to_vec(&v).unwrap()
}

#[test]
fn tampered_mac_is_decrypt_failed_before_decryption() {
    // Flip the last MAC byte of `data`. The validation string stays valid, so only the
    // data MAC can reject this; the password is right.
    let f = edited("bitwarden-protected-pbkdf2.json", |v| {
        let d = v["data"].as_str().unwrap();
        let (head, mac) = d.rsplit_once('|').unwrap();
        let mut b = mac.to_string().into_bytes();
        b[0] = if b[0] == b'A' { b'B' } else { b'A' };
        v["data"] = json!(format!("{head}|{}", String::from_utf8(b).unwrap()));
    });
    assert_eq!(with_pw(&f, Some("pass")).err(), Some(CoreError::Decrypt));
}

#[test]
fn malformed_enc_strings_are_decrypt_failed() {
    // Garbage EncStrings fail before any key is derived.
    let t = Instant::now();
    let r = with_pw(&fixture("bitwarden_protected.json"), Some("x"));
    assert_eq!(r.err(), Some(CoreError::Decrypt));
    assert!(t.elapsed() < Duration::from_millis(100));
}

#[test]
fn kdf_iterations_above_cap_are_kdf_params_without_deriving() {
    let t = Instant::now();
    let f = edited("bitwarden-protected-pbkdf2.json", |v| {
        v["kdfIterations"] = json!(1_000_000_000u64);
    });
    assert_eq!(with_pw(&f, Some("pass")).err(), Some(CoreError::KdfParams));
    assert!(
        t.elapsed() < Duration::from_millis(100),
        "{:?}",
        t.elapsed()
    );
}

#[test]
fn out_of_range_kdf_params_are_kdf_params() {
    let cases: [(&str, Value); 8] = [
        ("kdfIterations", json!(0)),
        ("kdfIterations", json!(4999)),
        ("kdfIterations", json!(-1)),
        ("kdfIterations", json!(1.5)),
        ("kdfType", json!(2)),
        ("kdfType", json!(null)),
        ("kdfIterations", json!("100000")),
        ("kdfIterations", json!(null)),
    ];
    for (k, val) in cases {
        let f = edited("bitwarden-protected-pbkdf2.json", |v| v[k] = val.clone());
        assert_eq!(
            with_pw(&f, Some("pass")).err(),
            Some(CoreError::KdfParams),
            "{k}={val}"
        );
    }
    let argon: [(&str, Value); 9] = [
        ("kdfMemory", json!(1025)),
        ("kdfMemory", json!(999_999)),
        ("kdfMemory", json!(15)),
        ("kdfMemory", json!(null)),
        ("kdfIterations", json!(11)),
        ("kdfIterations", json!(1)),
        ("kdfParallelism", json!(17)),
        ("kdfParallelism", json!(0)),
        ("kdfParallelism", json!(null)),
    ];
    for (k, val) in argon {
        let t = Instant::now();
        let f = edited("bitwarden-protected-argon2id.json", |v| v[k] = val.clone());
        assert_eq!(
            with_pw(&f, Some("x")).err(),
            Some(CoreError::KdfParams),
            "{k}={val}"
        );
        assert!(t.elapsed() < Duration::from_millis(100));
    }
}

#[test]
fn protected_export_with_a_missing_salt_or_data_is_a_format_error() {
    for k in ["salt", "data", "encKeyValidation_DO_NOT_EDIT"] {
        let f = edited("bitwarden-protected-pbkdf2.json", |v| {
            v.as_object_mut().unwrap().remove(k);
        });
        assert_eq!(
            with_pw(&f, Some("pass")).err(),
            Some(CoreError::ImportFormat(None)),
            "{k}"
        );
    }
}

#[test]
fn bitwarden_csv_and_browser_csvs_import_logins() {
    let r = run("bitwarden.csv");
    assert_eq!(r.items.len(), 3);
    let mail = by_title(&r, "Mail");
    assert_eq!(mail.item.r#type, "login");
    assert!(mail.favorite);
    assert_eq!(mail.folder.as_deref(), Some("Work"));
    assert_eq!(field(&mail.item, "notes"), "line one\nline two");
    assert_eq!(field(&mail.item, "url"), "https://mail.example.com");
    assert_eq!(
        labelled(&mail.item, "URL 2").unwrap().value,
        Some(json!("https://alt.example.com"))
    );
    assert_eq!(
        labelled(&mail.item, "Pin").unwrap().value,
        Some(json!("1234"))
    );
    // split at the LAST ": "
    assert_eq!(
        labelled(&mail.item, "Note: a").unwrap().value,
        Some(json!("b"))
    );
    assert_eq!(by_title(&r, "Memo").item.r#type, "note");
    assert_eq!(by_title(&r, "").item.r#type, "login");

    let r = run("chrome.csv");
    assert_eq!(r.items.len(), 2);
    let ex = by_title(&r, "Example");
    assert_eq!(field(&ex.item, "url"), "https://example.com/login");
    assert_eq!(field(&ex.item, "username"), "alice");
    assert_eq!(field(&ex.item, "notes"), "say \"hi\"");
    assert_eq!(by_title(&r, "").item.title, "");

    let r = run("edge_semicolon_bom.csv");
    assert_eq!(field(&by_title(&r, "Edge Site").item, "username"), "carol");

    let r = run("firefox.csv");
    assert_eq!(r.items.len(), 1);
    let ff = &r.items[0].item;
    assert_eq!(ff.title, "");
    assert_eq!(field(ff, "url"), "https://ff.example.com");
    assert_eq!(field(ff, "password"), "pw-d");
}

#[test]
fn generic_csv_uses_the_mapping() {
    let m = CsvMapping {
        title: Some(0),
        username: Some(1),
        password: Some(2),
        url: Some(3),
        folder: Some(4),
        notes: Some(5),
        totp: None,
    };
    let r = import(
        &fixture("generic.csv"),
        ImportOptions {
            mapping: Some(m.clone()),
            ..Default::default()
        },
    )
    .unwrap();
    let i = &r.items[0];
    assert_eq!(i.item.title, "Bank");
    assert_eq!(field(&i.item, "username"), "erika");
    assert_eq!(field(&i.item, "url"), "https://bank.example.com");
    assert_eq!(field(&i.item, "notes"), "hello");
    assert_eq!(i.folder.as_deref(), Some("Finance"));
    assert_eq!(r.folders, ["Finance"]);

    assert_eq!(
        import(&fixture("generic.csv"), ImportOptions::default()).err(),
        Some(CoreError::ImportFormat(None))
    );
    let oob = CsvMapping {
        title: Some(99),
        ..m
    };
    assert!(matches!(
        import(
            &fixture("generic.csv"),
            ImportOptions {
                mapping: Some(oob),
                ..Default::default()
            }
        ),
        Err(CoreError::ImportFormat(_))
    ));
}

#[test]
fn csv_handles_bom_semicolons_quoted_newlines_and_escaped_quotes() {
    // BOM + semicolons: edge_semicolon_bom.csv; quotes and newlines:
    let csv = "name,url,username,password,note\r\n\"A, \"\"B\"\"\",u,x,p,\"l1\r\nl2\"\r\n\r\nC,u2,x2,p2,\r\n";
    let r = import(csv.as_bytes(), ImportOptions::default()).unwrap();
    assert_eq!(r.items.len(), 2);
    assert_eq!(r.items[0].item.title, "A, \"B\"");
    assert_eq!(field(&r.items[0].item, "notes"), "l1\r\nl2");
    assert_eq!(r.items[1].item.title, "C");
}

#[test]
fn csv_unterminated_quote_is_import_format_with_row() {
    assert_eq!(
        import(&fixture("broken_quote.csv"), ImportOptions::default()).err(),
        Some(CoreError::ImportFormat(Some(3)))
    );
}

#[test]
fn utf16_is_import_encoding() {
    assert_eq!(
        import(&fixture("utf16le.csv"), ImportOptions::default()).err(),
        Some(CoreError::ImportEncoding)
    );
    let mut be = vec![0xfe, 0xff];
    be.extend("name".encode_utf16().flat_map(u16::to_be_bytes));
    assert_eq!(detect(&be), Err(CoreError::ImportEncoding));
    // NUL pattern without BOM
    assert_eq!(
        detect(b"n\0a\0m\0e\0,\0u\0"),
        Err(CoreError::ImportEncoding)
    );
}

#[test]
fn sixty_thousand_rows_is_import_too_large_quickly() {
    let mut s = String::from("name,url,username,password,note\n");
    for i in 0..60_000 {
        s.push_str(&format!("n{i},https://e.example,u,p,\n"));
    }
    let t = Instant::now();
    assert_eq!(
        import(s.as_bytes(), ImportOptions::default()).err(),
        Some(CoreError::ImportTooLarge)
    );
    assert!(t.elapsed() < Duration::from_secs(2), "{:?}", t.elapsed());
    // 50000 rows are still fine
    let ok: String = s.lines().take(50_001).collect::<Vec<_>>().join("\n");
    assert_eq!(
        import(ok.as_bytes(), ImportOptions::default())
            .unwrap()
            .items
            .len(),
        50_000
    );
}

#[test]
fn files_over_64_mib_are_too_large() {
    let big = vec![b'a'; 64 * 1024 * 1024 + 1];
    assert_eq!(detect(&big), Err(CoreError::ImportTooLarge));
    assert_eq!(
        import(&big, ImportOptions::default()).err(),
        Some(CoreError::ImportTooLarge)
    );
    assert_eq!(
        wirevault_core::export::open_export("pw", &big).err(),
        Some(CoreError::ImportTooLarge)
    );
}

fn payload(items: Vec<ExportItem>) -> ExportPayload {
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
        items,
    }
}

fn exp(item: Item) -> ExportItem {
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

fn login(title: &str, pw: &str) -> Item {
    let mut i = new_item("login").unwrap();
    i.title = title.into();
    i.sections[0].fields[1].value = Some(json!(pw));
    i
}

#[test]
fn wirevault_export_restores_history_trash_tags_favorites() {
    let mut a = exp(login("Mail", "new"));
    a.folder_id = Some("f2".into());
    a.tags = vec!["work".into()];
    a.favorite = true;
    a.history = vec![ExportHistory {
        item: login("Mail", "old"),
        created_at: "2025-01-01T00:00:00Z".into(),
    }];
    let mut b = exp(login("Gone", "x"));
    b.trashed = true;
    let file = seal_export("pw", &payload(vec![a, b]), KdfParams::MIN).unwrap();

    let opts = |p: Option<&str>| ImportOptions {
        password: p.map(Into::into),
        ..Default::default()
    };
    assert_eq!(
        import(file.as_bytes(), opts(Some("bad"))).err(),
        Some(CoreError::Decrypt)
    );
    assert_eq!(
        import(file.as_bytes(), opts(None)).err(),
        Some(CoreError::Decrypt)
    );
    let r = import(file.as_bytes(), opts(Some("pw"))).unwrap();
    assert_eq!(r.folders, ["Work", "Work/Sub"]);
    let mail = by_title(&r, "Mail");
    assert_eq!(mail.folder.as_deref(), Some("Work/Sub"));
    assert_eq!(mail.tags, ["work"]);
    assert!(mail.favorite && !mail.trashed);
    assert_eq!(mail.created_at.as_deref(), Some("2026-01-01T00:00:00Z"));
    assert_eq!(mail.history.len(), 1);
    assert_eq!(field(&mail.history[0], "password"), "old");
    assert!(by_title(&r, "Gone").trashed);
}

#[test]
fn every_imported_item_passes_item_parse() {
    for f in [
        "bitwarden.json",
        "bitwarden.csv",
        "chrome.csv",
        "edge_semicolon_bom.csv",
        "firefox.csv",
    ] {
        for i in run(f).items {
            let json = item::to_json(&i.item).unwrap();
            assert_eq!(item::parse(&json).unwrap(), i.item, "{f}");
        }
    }
}

#[test]
fn oversized_values_are_truncated_with_a_warning() {
    let csv = format!(
        "name,url,username,password,note\nT,u,x,p,{}\n",
        "a".repeat(70_000)
    );
    let r = import(csv.as_bytes(), ImportOptions::default()).unwrap();
    assert_eq!(
        field(&r.items[0].item, "notes")
            .as_str()
            .unwrap()
            .chars()
            .count(),
        65_536
    );
    assert!(r.warnings.iter().any(|w| w.code == "FIELD_TRUNCATED"));
}

#[test]
fn bitwarden_csv_export_roundtrips_multiline_and_colon_values_via_notes() {
    let mut i = login("Mail", "pw");
    i.sections[0].fields.push(item::Field {
        id: "x1".into(),
        r#type: "multiline".into(),
        role: None,
        label: Some("Recovery".into()),
        value: Some(json!("a\nb")),
        options: None,
        r#match: None,
        extra: Default::default(),
    });
    i.sections[0].fields.push(item::Field {
        id: "x2".into(),
        r#type: "text".into(),
        role: None,
        label: Some("Q".into()),
        value: Some(json!("who: me")),
        options: None,
        r#match: None,
        extra: Default::default(),
    });
    let csv = to_bitwarden_csv(&payload(vec![exp(i)]));
    let r = import(csv.as_bytes(), ImportOptions::default()).unwrap();
    let notes = field(&r.items[0].item, "notes")
        .as_str()
        .unwrap()
        .to_string();
    assert!(notes.contains("Recovery:\na\nb"), "{notes:?}");
    assert!(notes.contains("Q:\nwho: me"), "{notes:?}");
}

fn json_import(v: Value) -> Result<ImportResult, CoreError> {
    import(v.to_string().as_bytes(), ImportOptions::default())
}

#[test]
fn binary_files_are_import_format_not_encoding() {
    let zip = b"PK\x03\x04\x14\x00\x00\x00\x08\x00\xff\xfe\x80\x81";
    assert_eq!(detect(zip), Err(CoreError::ImportFormat(None)));
    assert_eq!(
        import(zip, ImportOptions::default()).err(),
        Some(CoreError::ImportFormat(None))
    );
}

#[test]
fn unknown_bitwarden_type_is_skipped_with_a_warning() {
    let r = json_import(json!({"encrypted": false, "folders": [], "items": [
        {"type": 6, "name": "Future"},
        {"type": 2, "name": "Memo", "notes": "n"}
    ]}))
    .unwrap();
    assert_eq!(r.items.len(), 1);
    let w = &r.warnings[0];
    assert_eq!((w.code.as_str(), w.row_or_index), ("TYPE_UNSUPPORTED", 1));
}

#[test]
fn bitwarden_csv_login_uri_splits_on_comma_and_newline() {
    let csv = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,A,,,0,\"https://a.example, https://b.example,,\nhttps://c.example\",u,p,\n";
    let r = import(csv.as_bytes(), ImportOptions::default()).unwrap();
    let i = &r.items[0].item;
    assert_eq!(field(i, "url"), "https://a.example");
    assert_eq!(
        labelled(i, "URL 2").unwrap().value,
        Some(json!("https://b.example"))
    );
    assert_eq!(
        labelled(i, "URL 3").unwrap().value,
        Some(json!("https://c.example"))
    );
}

fn card(m: &str, y: &str) -> ImportResult {
    json_import(json!({"encrypted": false, "folders": [], "items": [
        {"type": 3, "name": "C", "card": {"number": "1", "expMonth": m, "expYear": y}}
    ]}))
    .unwrap()
}

#[test]
fn card_expiry_accepts_short_years_and_keeps_unparseable_values() {
    for (m, y, want) in [
        ("3", "30", "2030-03"),
        ("03", "2030", "2030-03"),
        ("3/30", "", "2030-03"),
        ("03/2031", "", "2031-03"),
        ("2032-04", "", "2032-04"),
    ] {
        let r = card(m, y);
        assert_eq!(field(&r.items[0].item, "expiry"), want, "{m} {y}");
        assert!(r.warnings.is_empty(), "{m} {y}");
    }
    let r = card("soon", "ish");
    let i = &r.items[0].item;
    assert_eq!(field(i, "expiry"), "");
    assert_eq!(
        labelled(i, "Expiry").unwrap().value,
        Some(json!("soon/ish"))
    );
    assert!(r.warnings.iter().any(|w| w.code == "FIELD_INVALID"));
}

#[test]
fn oversized_or_invalid_entries_are_skipped_not_fatal() {
    let cjk = "漢".repeat(65_536);
    let csv = format!("name,url,username,password,note\nBig,u,x,p,{cjk}\nOk,u,x,p,\n");
    let r = import(csv.as_bytes(), ImportOptions::default()).unwrap();
    assert_eq!(r.items.len(), 1);
    assert_eq!(r.items[0].item.title, "Ok");
    let w = r
        .warnings
        .iter()
        .find(|w| w.code == "ITEM_TOO_LARGE")
        .unwrap();
    assert_eq!(w.row_or_index, 2);

    let fields: Vec<_> = (0..501)
        .map(|n| json!({"name": format!("f{n}"), "value": "v", "type": 0}))
        .collect();
    let r = json_import(json!({"encrypted": false, "folders": [], "items": [
        {"type": 2, "name": "Many", "fields": fields},
        {"type": 2, "name": "Fine", "notes": "x"}
    ]}))
    .unwrap();
    assert_eq!(r.items.len(), 1);
    let w = r
        .warnings
        .iter()
        .find(|w| w.code == "ITEM_INVALID")
        .unwrap();
    assert_eq!(w.row_or_index, 1);
}

#[test]
fn row_numbers_are_physical_start_lines() {
    let csv = "name,url,username,password,note\nA,u,x,p,\"l1\nl2\nl3\"\n,,,,\nB,u,x,p,\n";
    let r = import(csv.as_bytes(), ImportOptions::default()).unwrap();
    let w = r
        .warnings
        .iter()
        .find(|w| w.code == "SKIPPED_EMPTY")
        .unwrap();
    assert_eq!(w.row_or_index, 5);
    let bad = "name,url,username,password,note\nA,u,x,p,\"l1\nl2\"\nB,u,x,p,\"open\n";
    assert_eq!(
        import(bad.as_bytes(), ImportOptions::default()).err(),
        Some(CoreError::ImportFormat(Some(4)))
    );
}

fn timed<T>(limit: Duration, f: impl FnOnce() -> T) -> T {
    let t = Instant::now();
    let out = f();
    let e = t.elapsed();
    eprintln!("elapsed {e:?}");
    assert!(e < limit, "{e:?}");
    out
}

#[test]
fn hostile_files_are_rejected_fast() {
    // 2 million folders
    let mut j = String::from("{\"encrypted\":false,\"folders\":[");
    for i in 0..2_000_000 {
        if i > 0 {
            j.push(',');
        }
        j.push_str(&format!("{{\"id\":\"{i}\",\"name\":\"f\"}}"));
    }
    j.push_str("],\"items\":[]}");
    assert!(j.len() < 64 * 1024 * 1024);
    let r = timed(Duration::from_secs(5), || {
        import(j.as_bytes(), ImportOptions::default())
    });
    assert_eq!(r.err(), Some(CoreError::ImportTooLarge));

    // one header line with a million columns
    let h = format!("{}\n", ",".repeat(1_000_000));
    let r = timed(Duration::from_secs(2), || {
        import(h.as_bytes(), ImportOptions::default())
    });
    assert_eq!(r.err(), Some(CoreError::ImportFormat(Some(1))));
    assert_eq!(detect(h.as_bytes()), Err(CoreError::ImportFormat(Some(1))));

    // 50 000 distinct folders: must cost about the same as 50 000 rows in one folder
    // (a quadratic dedupe would be many times slower).
    let csv_with = |dir: &dyn Fn(usize) -> String| {
        let mut c = String::from(
            "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n",
        );
        for i in 0..50_000 {
            c.push_str(&format!("{},,login,n{i},,,0,,u,p,\n", dir(i)));
        }
        c
    };
    let (same, distinct) = (
        csv_with(&|_| "dir".into()),
        csv_with(&|i| format!("dir{i}")),
    );
    let t = Instant::now();
    let base = import(same.as_bytes(), ImportOptions::default()).unwrap();
    let base_t = t.elapsed();
    assert_eq!(base.folders.len(), 1);
    let r = timed(base_t * 2 + Duration::from_secs(1), || {
        import(distinct.as_bytes(), ImportOptions::default())
    })
    .unwrap();
    eprintln!("baseline {base_t:?}");
    assert_eq!((r.items.len(), r.folders.len()), (50_000, 50_000));
}

#[test]
fn wide_csv_hits_the_cell_budget_quickly() {
    let mut s = String::from("name,url,username,password,note\n");
    let row = format!("{}\n", ",".repeat(999));
    for _ in 0..50_001 {
        s.push_str(&row);
    }
    let r = timed(Duration::from_secs(3), || {
        import(s.as_bytes(), ImportOptions::default())
    });
    assert_eq!(r.err(), Some(CoreError::ImportTooLarge));
}

fn folders(n: usize, parent: impl Fn(usize) -> Option<usize>) -> Vec<ExportFolder> {
    (0..n)
        .map(|i| ExportFolder {
            id: format!("f{i}"),
            parent_id: parent(i).map(|p| format!("f{p}")),
            name: "d".into(),
        })
        .collect()
}

fn export_with(folders: Vec<ExportFolder>, items: usize) -> String {
    let n = folders.len().max(1);
    let items = (0..items)
        .map(|i| {
            let mut e = exp(login("x", "p"));
            e.folder_id = Some(format!("f{}", i % n));
            e
        })
        .collect();
    let mut p = payload(items);
    p.folders = folders;
    seal_export("pw", &p, KdfParams::MIN).unwrap()
}

#[test]
#[ignore = "slow: run with --ignored before release"]
fn wirevault_import_handles_many_folders_and_refuses_deep_or_too_many() {
    let opts = || ImportOptions {
        password: Some("pw".into()),
        ..Default::default()
    };
    // 50 000 folders (depth <= 3) and 50 000 items must cost about the same as the
    // same items in one folder: the folder lookups are not super-linear.
    let base_file = export_with(folders(1, |_| None), 50_000);
    let t0 = Instant::now();
    import(base_file.as_bytes(), opts()).unwrap();
    let base_t = t0.elapsed();
    drop(base_file);
    let file = export_with(folders(50_000, |i| (i >= 3).then_some(i % 3)), 50_000);
    let r = timed(base_t * 2 + Duration::from_secs(2), || {
        import(file.as_bytes(), opts())
    })
    .unwrap();
    eprintln!("baseline {base_t:?}");
    assert_eq!(r.items.len(), 50_000);
    // a single chain 50 000 deep: paths would grow quadratically, so it is refused
    let file = export_with(folders(50_000, |i| i.checked_sub(1)), 10);
    let r = timed(Duration::from_secs(8), || import(file.as_bytes(), opts()));
    assert_eq!(r.err(), Some(CoreError::ImportTooLarge));
    // 50 001 folders
    let file = export_with(folders(50_001, |_| None), 1);
    assert_eq!(
        import(file.as_bytes(), opts()).err(),
        Some(CoreError::ImportTooLarge)
    );
}

#[test]
#[ignore = "slow: run with --ignored before release"]
fn bitwarden_junk_is_skipped_without_building_it() {
    let junk = "0,".repeat(30 * 1024 * 1024);
    let top = format!(
        "{{\"encrypted\":false,\"folders\":[],\"junk\":[{junk}0],\"items\":[{{\"type\":2,\"name\":\"N\",\"notes\":\"n\"}}]}}"
    );
    assert!(top.len() < 64 * 1024 * 1024);
    let r = timed(Duration::from_secs(40), || {
        import(top.as_bytes(), ImportOptions::default())
    })
    .unwrap();
    assert_eq!(r.items.len(), 1);
    // 64 MiB under `data` (a probe key)
    let data = format!("{{\"items\":[],\"data\":[{junk}0]}}");
    timed(Duration::from_secs(40), || detect(data.as_bytes())).unwrap();
    // junk inside an item
    let inner = format!(
        "{{\"encrypted\":false,\"items\":[{{\"type\":2,\"name\":\"N\",\"extra\":[{junk}0]}}]}}"
    );
    let r = timed(Duration::from_secs(40), || {
        import(inner.as_bytes(), ImportOptions::default())
    })
    .unwrap();
    assert_eq!(r.items[0].item.title, "N");
    // 100 000 field entries: kept to 501, the item is skipped as invalid
    let many = format!(
        "{{\"items\":[{{\"type\":2,\"name\":\"N\",\"fields\":[{}{{}}]}}]}}",
        "{\"name\":\"a\",\"value\":\"b\",\"type\":0},".repeat(100_000)
    );
    let r = import(many.as_bytes(), ImportOptions::default()).unwrap();
    assert!(r.items.is_empty() && r.warnings.iter().any(|w| w.code == "ITEM_INVALID"));
}

#[test]
fn junk_in_probe_keys_is_not_built() {
    // `data` is only inspected for being a string; an array there must be skipped unbuilt.
    let junk = "0,".repeat(4 * 1024 * 1024);
    let doc = format!("{{\"items\":[],\"data\":[{junk}0]}}");
    let r = timed(Duration::from_secs(10), || detect(doc.as_bytes()));
    assert_eq!(
        r.unwrap(),
        Detected::BitwardenJson {
            password_protected: false
        }
    );
}

#[test]
fn bitwarden_node_budget_rejects_many_small_arrays_quickly() {
    let entries = "{\"name\":0},".repeat(99) + "{\"name\":0}";
    let item = format!("{{\"type\":2,\"name\":\"n\",\"fields\":[{entries}]}}");
    let items = vec![item; 30_000].join(",");
    let doc = format!("{{\"items\":[{items}]}}");
    let r = timed(Duration::from_secs(10), || {
        import(doc.as_bytes(), ImportOptions::default())
    });
    assert_eq!(r.err(), Some(CoreError::ImportTooLarge));
}

#[test]
fn huge_folder_names_are_truncated_once_and_stay_bounded() {
    let name = "a".repeat(20 * 1024 * 1024);
    let items = vec![r#"{"type":2,"name":"n","notes":"x","folderId":"f1"}"#; 50_000].join(",");
    let doc =
        format!("{{\"folders\":[{{\"id\":\"f1\",\"name\":\"{name}\"}}],\"items\":[{items}]}}");
    let r = timed(Duration::from_secs(15), || {
        import(doc.as_bytes(), ImportOptions::default())
    })
    .unwrap();
    assert_eq!(r.items.len(), 50_000);
    assert!(
        r.items
            .iter()
            .all(|i| i.folder.as_deref().unwrap().chars().count() == 200)
    );
    assert_eq!(r.folders.len(), 1);
    assert_eq!(
        r.warnings
            .iter()
            .filter(|w| w.code == "FOLDER_TRUNCATED")
            .count(),
        1
    );
    // multi-level path: each level 200, whole path 1000
    let path = vec!["b".repeat(300); 10].join("/");
    let csv = format!(
        "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n{path},,note,N,x,,0,,,,\n"
    );
    let r = import(csv.as_bytes(), ImportOptions::default()).unwrap();
    let f = r.items[0].folder.as_deref().unwrap();
    assert!(
        f.chars().count() <= 1000 && f.split('/').all(|l| l.len() <= 200),
        "{}",
        f.len()
    );
    assert!(r.warnings.iter().any(|w| w.code == "FOLDER_TRUNCATED"));
}

#[test]
fn folder_names_of_millions_of_slashes_stay_bounded() {
    const MIB: usize = 1024 * 1024;
    for (name, expected) in [
        ("/".repeat(32 * MIB), "/".repeat(1000)),
        ("a/".repeat(16 * MIB), "a/".repeat(500)),
    ] {
        let json = format!(
            "{{\"folders\":[{{\"id\":\"f1\",\"name\":\"{name}\"}}],\"items\":[{{\"type\":2,\"name\":\"n\",\"notes\":\"x\",\"folderId\":\"f1\"}}]}}"
        );
        let csv = format!(
            "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n{name},,note,N,x,,0,,,,\n"
        );
        for file in [json, csv] {
            let r = timed(Duration::from_secs(5), || {
                import(file.as_bytes(), ImportOptions::default())
            })
            .unwrap();
            assert_eq!(r.items[0].folder.as_deref(), Some(expected.as_str()));
            assert!(r.warnings.iter().any(|w| w.code == "FOLDER_TRUNCATED"));
        }
    }
}

#[test]
fn wirevault_folder_names_and_paths_are_clamped() {
    let mut fs = folders(100, |i| i.checked_sub(1));
    for f in &mut fs {
        f.name = "é".repeat(100_000);
    }
    let file = export_with(fs, 2000);
    let opts = ImportOptions {
        password: Some("pw".into()),
        ..Default::default()
    };
    let r = timed(Duration::from_secs(15), || import(file.as_bytes(), opts)).unwrap();
    assert_eq!(r.items.len(), 2000);
    assert!(
        r.items
            .iter()
            .all(|i| i.folder.as_deref().unwrap().chars().count() <= 1000)
    );
    assert!(r.folders.iter().all(|f| f.chars().count() <= 1000));
    assert!(r.warnings.iter().any(|w| w.code == "FOLDER_TRUNCATED"));
}

#[test]
fn bitwarden_scalar_custom_field_values_are_kept_as_text() {
    let big = "12345678901234567890123456789"; // far beyond 2^53 and u64
    let doc = format!(
        r#"{{"encrypted":false,"folders":[],"items":[{{"type":1,"name":"A","login":{{"username":"u"}},
        "fields":[
          {{"name":"n","value":42,"type":0}},
          {{"name":"big","value":{big},"type":0}},
          {{"name":"dec","value":1.50,"type":0}},
          {{"name":"yes","value":true,"type":2}},
          {{"name":"no","value":false,"type":0}},
          {{"name":"obj","value":{{"a":1}},"type":0}}
        ]}}]}}"#
    );
    let r = import(doc.as_bytes(), ImportOptions::default()).unwrap();
    let i = &r.items[0].item;
    let v = |l: &str| labelled(i, l).unwrap().value.clone().unwrap();
    assert_eq!(v("n"), json!("42"));
    assert_eq!(v("big"), json!(big));
    assert_eq!(v("dec"), json!("1.50"));
    assert_eq!(v("yes"), json!(true));
    assert_eq!(v("no"), json!("false"));
    assert_eq!(v("obj"), json!(""));
}
