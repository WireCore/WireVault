//! The built-in types added after the first five: server, database, wifi,
//! license, certificate, kubeconfig.

use serde_json::{Value, json};
use wirevault_core::CoreError;
use wirevault_core::item::{Item, Target, change_type, new_item, parse, to_json};

const TYPES: [(&str, &[(&str, &str)]); 6] = [
    (
        "server",
        &[
            ("host", "text"),
            ("port", "number"),
            ("username", "text"),
            ("password", "concealed"),
            ("sshKeyRef", "reference"),
            ("wireTermProfile", "text"),
            ("notes", "multiline"),
        ],
    ),
    (
        "database",
        &[
            ("dbType", "text"),
            ("host", "text"),
            ("port", "number"),
            ("database", "text"),
            ("username", "text"),
            ("password", "concealed"),
            ("connectionUrl", "concealed"),
            ("notes", "multiline"),
        ],
    ),
    (
        "wifi",
        &[
            ("ssid", "text"),
            ("password", "concealed"),
            ("security", "text"),
            ("notes", "multiline"),
        ],
    ),
    (
        "license",
        &[
            ("product", "text"),
            ("licenseKey", "concealed"),
            ("licensedTo", "text"),
            ("validUntil", "date"),
            ("notes", "multiline"),
        ],
    ),
    (
        "certificate",
        &[
            ("certificate", "multiline"),
            ("privateKey", "concealed"),
            ("chain", "multiline"),
            ("validUntil", "date"),
            ("notes", "multiline"),
        ],
    ),
    (
        "kubeconfig",
        &[
            ("context", "text"),
            ("kubeconfig", "concealed"),
            ("notes", "multiline"),
        ],
    ),
];

fn set(i: &mut Item, id: &str, v: Value) {
    i.sections[0]
        .fields
        .iter_mut()
        .find(|f| f.id == id)
        .unwrap()
        .value = Some(v);
}

fn get<'a>(i: &'a Item, id: &str) -> &'a Value {
    i.sections[0]
        .fields
        .iter()
        .find(|f| f.id == id)
        .unwrap()
        .value
        .as_ref()
        .unwrap()
}

#[test]
fn templates_have_the_documented_field_ids_and_types() {
    for (t, fields) in TYPES {
        let i = new_item(t).unwrap();
        assert_eq!(i.sections.len(), 1, "{t}");
        let got: Vec<_> = i.sections[0]
            .fields
            .iter()
            .map(|f| (f.id.as_str(), f.r#type.as_str()))
            .collect();
        assert_eq!(got, fields, "{t}");
        assert_eq!(parse(&to_json(&i).unwrap()).unwrap(), i, "{t}");
    }
}

#[test]
fn wrong_values_are_rejected() {
    for (t, id, bad) in [
        ("license", "validUntil", json!("2026-13-01")),
        ("certificate", "validUntil", json!("soon")),
        ("server", "port", json!(22)),
        ("kubeconfig", "kubeconfig", json!(["x"])),
        ("wifi", "security", json!(true)),
    ] {
        let mut i = new_item(t).unwrap();
        set(&mut i, id, bad);
        assert_eq!(to_json(&i), Err(CoreError::ItemInvalid), "{t}.{id}");
    }
    let mut ok = new_item("license").unwrap();
    set(&mut ok, "validUntil", json!("2027-02-28"));
    assert!(to_json(&ok).is_ok());
}

#[test]
fn type_change_to_and_from_login_keeps_matching_fields() {
    let mut login = new_item("login").unwrap();
    login.title = "Box".into();
    set(&mut login, "username", json!("root"));
    set(&mut login, "password", json!("pw"));
    set(&mut login, "url", json!("https://box"));
    set(&mut login, "notes", json!("n"));
    for t in ["server", "database", "wifi"] {
        let r = change_type(&login, Target::Builtin(t)).unwrap();
        assert_eq!(r.r#type, t);
        assert_eq!(get(&r, "password"), "pw", "{t}");
        assert_eq!(get(&r, "notes"), "n", "{t}");
        // The login's url (type url) has no field here and moves to `other`.
        assert!(r.sections.iter().any(|s| s.id == "other"), "{t}");
        let back = change_type(&r, Target::Builtin("login")).unwrap();
        assert_eq!(get(&back, "password"), "pw", "{t}");
        assert_eq!(get(&back, "url"), "https://box", "{t}");
        assert_eq!(parse(&to_json(&back).unwrap()).unwrap(), back);
    }
    let server = change_type(&login, Target::Builtin("server")).unwrap();
    assert_eq!(get(&server, "username"), "root");
    // Only the same-typed fields match: a license has none of them but notes.
    let lic = change_type(&login, Target::Builtin("license")).unwrap();
    assert_eq!(get(&lic, "notes"), "n");
    assert_eq!(get(&lic, "licenseKey"), "");
    for t in ["certificate", "kubeconfig"] {
        let r = change_type(&login, Target::Builtin(t)).unwrap();
        assert_eq!(parse(&to_json(&r).unwrap()).unwrap(), r, "{t}");
    }
}
