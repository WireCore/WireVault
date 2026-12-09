//! Bitwarden JSON (unencrypted) and CSV exports.

use serde_json::{Value, json};

use super::{
    Ids, ImportResult, ImportWarning, add_field, blank, custom_field, finish, login, new_section,
    plain, push_folder, set,
};
use crate::CoreError;
use crate::item::Item;
use crate::ssh;

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}

fn warn(w: &mut Vec<ImportWarning>, idx: usize, code: &str, detail: &str) {
    w.push(ImportWarning {
        row_or_index: idx,
        code: code.into(),
        detail: detail.into(),
    });
}

/// `YYYY-MM` from Bitwarden's separate month and year strings.
fn expiry(m: &str, y: &str) -> Option<String> {
    let (m, y) = (m.trim().parse::<u32>().ok()?, y.trim());
    (1..=12).contains(&m).then_some(())?;
    (y.len() == 4 && y.bytes().all(|b| b.is_ascii_digit())).then(|| format!("{y}-{m:02}"))
}

pub(crate) fn import_json(file: &[u8]) -> Result<ImportResult, CoreError> {
    let text = super::csv::text(file)?;
    let root: Value = serde_json::from_str(text).map_err(|_| CoreError::ImportFormat(None))?;
    // Account-bound and password-protected exports are both encrypted.
    if root["encrypted"] == true {
        return Err(CoreError::ImportUnsupported);
    }
    let items = root["items"]
        .as_array()
        .ok_or(CoreError::ImportFormat(None))?;
    if items.len() > super::MAX_ITEMS {
        return Err(CoreError::ImportTooLarge);
    }
    let folder_names = |id: &str| {
        root["folders"]
            .as_array()
            .and_then(|a| a.iter().find(|f| s(f, "id") == id))
            .map(|f| s(f, "name").to_string())
            .unwrap_or_default()
    };
    let mut out = ImportResult {
        folders: vec![],
        items: vec![],
        warnings: vec![],
    };
    for f in root["folders"].as_array().into_iter().flatten() {
        push_folder(&mut out.folders, s(f, "name"));
    }
    let mut ids = Ids::new()?;
    for (n, b) in items.iter().enumerate() {
        let idx = n + 1;
        let item = convert(b, idx, &mut ids, &mut out.warnings)?;
        if let Some(item) = finish(item, idx, &mut out.warnings)? {
            let folder = folder_names(s(b, "folderId"));
            push_folder(&mut out.folders, &folder);
            let created = b["creationDate"].as_str().map(str::to_string);
            out.items
                .push(plain(item, &folder, b["favorite"] == true, created));
        }
    }
    Ok(out)
}

fn convert(
    b: &Value,
    idx: usize,
    ids: &mut Ids,
    w: &mut Vec<ImportWarning>,
) -> Result<Item, CoreError> {
    let (title, notes) = (s(b, "name"), s(b, "notes"));
    let mut item = match b["type"].as_u64() {
        Some(1) => {
            let l = &b["login"];
            let uris: Vec<&str> = l["uris"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|u| s(u, "uri"))
                .collect();
            login(
                ids,
                title,
                s(l, "username"),
                s(l, "password"),
                &uris,
                s(l, "totp"),
                notes,
            )
        }
        Some(2) => {
            let mut i = blank("note", title);
            set(&mut i, "notes", notes);
            i
        }
        Some(3) => {
            let c = &b["card"];
            let mut i = blank("card", title);
            set(&mut i, "cardholder", s(c, "cardholderName"));
            set(&mut i, "number", s(c, "number"));
            set(&mut i, "cvv", s(c, "code"));
            set(&mut i, "notes", notes);
            let (m, y) = (s(c, "expMonth"), s(c, "expYear"));
            if !m.is_empty() || !y.is_empty() {
                match expiry(m, y) {
                    Some(e) => set(&mut i, "expiry", &e),
                    None => warn(w, idx, "FIELD_INVALID", "card expiry"),
                }
            }
            if !s(c, "brand").is_empty() {
                add_field(
                    &mut i,
                    custom_field(ids, "text", "Brand", json!(s(c, "brand"))),
                );
            }
            i
        }
        Some(4) => identity(b, title, notes, ids),
        Some(5) => ssh_item(b, title, notes, idx, w),
        _ => return Err(CoreError::ImportFormat(Some(idx))),
    };
    for f in b["fields"].as_array().into_iter().flatten() {
        let (name, val) = (s(f, "name"), s(f, "value"));
        let cf = match f["type"].as_u64() {
            Some(1) => custom_field(ids, "concealed", name, json!(val)),
            Some(2) => custom_field(ids, "boolean", name, json!(val == "true")),
            Some(3) => {
                warn(w, idx, "LINKED_FIELD", name);
                continue;
            }
            _ => custom_field(ids, "text", name, json!(val)),
        };
        add_field(&mut item, cf);
    }
    if b["login"]["fido2Credentials"]
        .as_array()
        .is_some_and(|a| !a.is_empty())
    {
        warn(w, idx, "PASSKEY_NOT_IMPORTED", s(b, "name"));
    }
    let hist: Vec<_> = b["passwordHistory"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|h| {
            custom_field(
                ids,
                "concealed",
                s(h, "lastUsedDate"),
                json!(s(h, "password")),
            )
        })
        .collect();
    if !hist.is_empty() {
        let mut sec = new_section(ids, "Password history", hist);
        sec.id = "passwordHistory".into();
        item.sections.push(sec);
    }
    Ok(item)
}

fn identity(b: &Value, title: &str, notes: &str, ids: &mut Ids) -> Item {
    let c = &b["identity"];
    let mut i = blank("identity", title);
    for (id, key) in [
        ("firstName", "firstName"),
        ("lastName", "lastName"),
        ("email", "email"),
        ("phone", "phone"),
        ("company", "company"),
    ] {
        set(&mut i, id, s(c, key));
    }
    set(&mut i, "notes", notes);
    let street: Vec<&str> = ["address1", "address2", "address3"]
        .iter()
        .map(|k| s(c, k))
        .filter(|v| !v.is_empty())
        .collect();
    super::field_mut(&mut i, "address").value = Some(json!({
        "street": street.join("\n"), "city": s(c, "city"), "postalCode": s(c, "postalCode"),
        "region": s(c, "state"), "country": s(c, "country"),
    }));
    // Bitwarden-only columns without a template field are kept as custom fields.
    for (key, label, ty) in [
        ("title", "Title", "text"),
        ("middleName", "Middle name", "text"),
        ("username", "Username", "text"),
        ("ssn", "Social security number", "concealed"),
        ("passportNumber", "Passport number", "concealed"),
        ("licenseNumber", "License number", "concealed"),
    ] {
        if !s(c, key).is_empty() {
            add_field(&mut i, custom_field(ids, ty, label, json!(s(c, key))));
        }
    }
    i
}

fn ssh_item(b: &Value, title: &str, notes: &str, idx: usize, w: &mut Vec<ImportWarning>) -> Item {
    let k = &b["sshKey"];
    let mut i = blank("sshKey", title);
    set(&mut i, "notes", notes);
    let value = match ssh::import(s(k, "privateKey").as_bytes(), None) {
        Ok(key) => json!({
            "privateKey": key.private_openssh.as_ref().map(|p| p.as_str()),
            "publicKey": key.public_openssh, "fingerprint": key.fingerprint_sha256,
            "keyType": key.algorithm, "comment": key.comment,
        }),
        Err(e) => {
            warn(w, idx, "SSH_KEY_INVALID", e.code());
            // Keep what the file says rather than dropping the key.
            let pk = s(k, "privateKey");
            json!({
                "privateKey": (!pk.is_empty()).then_some(pk),
                "publicKey": s(k, "publicKey"), "fingerprint": s(k, "keyFingerprint"),
                "keyType": "", "comment": "",
            })
        }
    };
    super::field_mut(&mut i, "key").value = Some(value);
    i
}

pub(crate) fn import_csv(file: &[u8]) -> Result<ImportResult, CoreError> {
    let (header, rows) = super::csv::read_all(super::csv::text(file)?)?;
    let col = |n: &str| header.iter().position(|h| h.trim().eq_ignore_ascii_case(n));
    let mut out = ImportResult {
        folders: vec![],
        items: vec![],
        warnings: vec![],
    };
    let mut ids = Ids::new()?;
    for (n, rec) in rows {
        let get = |c: &str| col(c).and_then(|i| rec.get(i)).map_or("", String::as_str);
        let uris: Vec<&str> = get("login_uri").lines().collect();
        let mut item = if get("type") == "login" {
            login(
                &mut ids,
                get("name"),
                get("login_username"),
                get("login_password"),
                &uris,
                get("login_totp"),
                get("notes"),
            )
        } else {
            let mut i = blank("note", get("name"));
            set(&mut i, "notes", get("notes"));
            i
        };
        for line in get("fields").lines().filter(|l| !l.is_empty()) {
            // Split at the LAST ": " so a label may contain one.
            let (name, val) = line.rsplit_once(": ").unwrap_or((line, ""));
            add_field(&mut item, custom_field(&mut ids, "text", name, json!(val)));
        }
        if let Some(item) = finish(item, n, &mut out.warnings)? {
            push_folder(&mut out.folders, get("folder"));
            out.items
                .push(plain(item, get("folder"), get("favorite") == "1", None));
        }
    }
    Ok(out)
}
