//! 1Password `.1pux` export: a ZIP with `export.data` (JSON: accounts, vaults, items) and
//! each file as `files/<documentId>__<name>`. Vaults become folders.

use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use zip::ZipArchive;

use super::shape::{Shape, shaped};
use super::{
    Files, Ids, ImportResult, ImportWarning, MAX_ARCHIVE_BYTES, MAX_ITEMS, MAX_UNPACKED_BYTES,
    add_field, blank, blank_value, clamp_folder, custom_field, field_mut, finish, login,
    new_section, plain, push_folder, set, unix_date, unix_timestamp,
};
use crate::CoreError;
use crate::item::Item;
use crate::ssh;
use Shape::{Arr, Leaf, Obj};

const DATA: &str = "export.data";
type Zip<'a> = ZipArchive<Cursor<&'a [u8]>>;

/// More than `MAX_FIELDS` (500) fields makes the item invalid anyway, so 501 are kept.
const ARR: usize = 501;
/// Accounts, vaults and items: one more than allowed, so too many shows.
const MANY: usize = MAX_ITEMS + 1;
const FILE: Shape = Obj(&[("fileName", Leaf), ("documentId", Leaf)]);
const VALUE: Shape = Obj(&[
    ("concealed", Leaf),
    ("string", Leaf),
    ("totp", Leaf),
    ("phone", Leaf),
    ("url", Leaf),
    ("date", Leaf),
    ("monthYear", Leaf),
    ("creditCardNumber", Leaf),
    ("creditCardType", Leaf),
    ("menu", Leaf),
    ("gender", Leaf),
    ("email", Obj(&[("email_address", Leaf)])),
    (
        "address",
        Obj(&[
            ("street", Leaf),
            ("city", Leaf),
            ("zip", Leaf),
            ("state", Leaf),
            ("country", Leaf),
        ]),
    ),
    ("sshKey", Obj(&[("privateKey", Leaf)])),
    ("file", FILE),
    ("passkey", Obj(&[])),
]);
const FIELD: Shape = Obj(&[("title", Leaf), ("id", Leaf), ("value", VALUE)]);
const SECTION: Shape = Obj(&[("title", Leaf), ("fields", Arr(&FIELD, ARR))]);
const LOGIN_FIELD: Shape = Obj(&[
    ("value", Leaf),
    ("name", Leaf),
    ("fieldType", Leaf),
    ("designation", Leaf),
]);
const ITEM: Shape = Obj(&[
    ("favIndex", Leaf),
    ("createdAt", Leaf),
    ("state", Leaf),
    ("categoryUuid", Leaf),
    (
        "details",
        Obj(&[
            ("loginFields", Arr(&LOGIN_FIELD, ARR)),
            ("notesPlain", Leaf),
            ("password", Leaf),
            ("sections", Arr(&SECTION, ARR)),
            (
                "passwordHistory",
                Arr(&Obj(&[("value", Leaf), ("time", Leaf)]), ARR),
            ),
            ("documentAttributes", FILE),
            ("passkey", Obj(&[])),
        ]),
    ),
    (
        "overview",
        Obj(&[
            ("title", Leaf),
            ("url", Leaf),
            ("urls", Arr(&Obj(&[("url", Leaf)]), ARR)),
            ("tags", Arr(&Leaf, ARR)),
        ]),
    ),
]);
const VAULT: Shape = Obj(&[
    ("attrs", Obj(&[("name", Leaf)])),
    ("items", Arr(&ITEM, MANY)),
]);
static ROOT: Shape = Obj(&[(
    "accounts",
    Arr(&Obj(&[("vaults", Arr(&VAULT, MANY))]), MANY),
)]);

/// Central directory headers allowed: `export.data`, `export.attributes` and a few
/// more, plus one file per attachment of at most `MAX_ITEMS` items, twice over.
const MAX_ENTRIES: usize = 2 * MAX_ITEMS + 16;

pub(crate) fn is_zip(file: &[u8]) -> bool {
    file.starts_with(b"PK\x03\x04")
}

/// The archive, if it is one with `export.data`.
pub(crate) fn open(file: &[u8]) -> Result<Zip<'_>, CoreError> {
    if file.len() > MAX_ARCHIVE_BYTES {
        return Err(CoreError::ImportTooLarge);
    }
    // `ZipArchive::new` builds an entry for every central directory header; each
    // starts with this signature, so the count bounds them before anything is built.
    let headers = file.windows(4).filter(|w| w == b"PK\x01\x02").count();
    if headers > MAX_ENTRIES {
        return Err(CoreError::ImportTooLarge);
    }
    let zip = ZipArchive::new(Cursor::new(file)).map_err(|_| CoreError::ImportFormat(None))?;
    zip.index_for_name(DATA)
        .ok_or(CoreError::ImportFormat(None))?;
    Ok(zip)
}

/// The entry, or `None` when it unpacks to more than `max` bytes. The size in the
/// header is only a hint: reading stops after `max` bytes either way.
fn read(zip: &mut Zip, name: &str, max: usize) -> Result<Option<Vec<u8>>, CoreError> {
    let bad = |_| CoreError::ImportFormat(None);
    let f = zip.by_name(name).map_err(bad)?;
    if f.size() > max as u64 {
        return Ok(None);
    }
    let mut out = Vec::new();
    f.take(max as u64 + 1)
        .read_to_end(&mut out)
        .map_err(|_| CoreError::ImportFormat(None))?;
    Ok((out.len() <= max).then_some(out))
}

fn arr(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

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

pub(crate) fn import(file: &[u8], max_attachment: u64) -> Result<ImportResult, CoreError> {
    let mut zip = open(file)?;
    let data = read(&mut zip, DATA, MAX_UNPACKED_BYTES)?.ok_or(CoreError::ImportTooLarge)?;
    let text = std::str::from_utf8(&data).map_err(|_| CoreError::ImportFormat(None))?;
    let root = shaped(text, &ROOT)?;
    let accounts = root["accounts"]
        .as_array()
        .ok_or(CoreError::ImportFormat(None))?;
    let vaults: Vec<&Value> = accounts.iter().flat_map(|a| arr(&a["vaults"])).collect();
    let count: usize = vaults.iter().map(|v| arr(&v["items"]).len()).sum();
    if accounts.len() > MAX_ITEMS || vaults.len() > MAX_ITEMS || count > MAX_ITEMS {
        return Err(CoreError::ImportTooLarge);
    }
    // documentId -> entry name.
    let entries: HashMap<String, String> = zip
        .file_names()
        .filter_map(|n| {
            let n = n.ok()?;
            let (id, _) = n.strip_prefix("files/")?.split_once("__")?;
            Some((id.to_string(), n.to_string()))
        })
        .collect();

    let mut out = ImportResult {
        folders: vec![],
        items: vec![],
        warnings: vec![],
    };
    let (mut ids, mut seen) = (Ids::new()?, HashSet::new());
    let mut files = Files::new(max_attachment, data.len());
    let mut idx = 0;
    for vault in vaults {
        let folder = s(&vault["attrs"], "name");
        let mut folder_done = None;
        for it in arr(&vault["items"]) {
            idx += 1;
            let mut docs = vec![];
            let item = convert(it, idx, &mut ids, &mut out.warnings, &mut docs);
            let Some(item) = finish(item, idx, &mut out.warnings)? else {
                continue;
            };
            let folder = folder_done
                .get_or_insert_with(|| clamp_folder(folder, idx, &mut out.warnings).into_owned());
            push_folder(&mut out.folders, &mut seen, folder);
            let fav = it["favIndex"].as_i64().is_some_and(|n| n > 0);
            let created = it["createdAt"].as_i64().and_then(unix_timestamp);
            let mut imported = plain(item, folder, fav, created);
            imported.trashed = s(it, "state") == "archived";
            imported.tags = arr(&it["overview"]["tags"])
                .iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect();
            for (id, name) in docs {
                match entries.get(id) {
                    Some(entry) => {
                        let data = read(&mut zip, entry, files.room())?;
                        files.add(&mut imported, &mut out.warnings, idx, name, data);
                    }
                    None => warn(&mut out.warnings, idx, "ATTACHMENT_MISSING", name),
                }
            }
            out.items.push(imported);
        }
    }
    Ok(out)
}

/// Kind of item and which 1Password field ids fill which template field.
fn template(category: &str) -> (&'static str, &'static [(&'static str, &'static str)]) {
    match category {
        "001" | "005" => ("login", &[]),
        "002" => (
            "card",
            &[
                ("cardholder", "cardholder"),
                ("ccnum", "number"),
                ("cvv", "cvv"),
                ("expiry", "expiry"),
                ("pin", "pin"),
            ],
        ),
        "004" => (
            "identity",
            &[
                ("firstname", "firstName"),
                ("lastname", "lastName"),
                ("email", "email"),
                ("defphone", "phone"),
                ("cellphone", "phone"),
                ("address", "address"),
                ("birthdate", "birthDate"),
                ("company", "company"),
            ],
        ),
        "100" => (
            "license",
            &[
                ("reg_code", "licenseKey"),
                ("reg_name", "licensedTo"),
                ("expiry_date", "validUntil"),
            ],
        ),
        "102" => (
            "database",
            &[
                ("database_type", "dbType"),
                ("hostname", "host"),
                ("port", "port"),
                ("database", "database"),
                ("username", "username"),
                ("password", "password"),
            ],
        ),
        "109" => (
            "wifi",
            &[
                ("network_name", "ssid"),
                ("wireless_password", "password"),
                ("wireless_security", "security"),
            ],
        ),
        "110" => (
            "server",
            &[
                ("url", "host"),
                ("username", "username"),
                ("password", "password"),
            ],
        ),
        "112" => (
            "apiCredential",
            &[
                ("username", "username"),
                ("credential", "token"),
                ("hostname", "url"),
                ("expires", "expires"),
            ],
        ),
        "114" => ("sshKey", &[]),
        // Notes, documents and every other category keep their fields as custom fields.
        _ => ("note", &[]),
    }
}

/// A leaf as text; numbers keep their digits.
fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

/// A section field's value as (field type, value); `None` for files, passkeys and
/// kinds without a field.
fn value(v: &Value) -> Option<(&'static str, Value)> {
    let (kind, x) = v.as_object()?.iter().next()?;
    let t = text(x);
    let plain = |ty| Some((ty, json!(t)));
    match kind.as_str() {
        "concealed" | "creditCardNumber" => plain("concealed"),
        "string" | "creditCardType" | "menu" | "gender" if t.contains('\n') => plain("multiline"),
        "string" | "creditCardType" | "menu" | "gender" => plain("text"),
        "totp" => plain("totp"),
        "phone" => plain("phone"),
        "url" => plain("url"),
        "email" => Some(("email", json!(s(x, "email_address")))),
        "date" => match x.as_i64().and_then(unix_date) {
            Some(d) => Some(("date", json!(d))),
            None => plain("text"),
        },
        "monthYear" => match x.as_u64().map(|n| (n / 100, n % 100)) {
            Some((y, m)) if y <= 9999 && (1..=12).contains(&m) => {
                Some(("monthYear", json!(format!("{y:04}-{m:02}"))))
            }
            _ => plain("text"),
        },
        "address" => Some((
            "address",
            json!({"street": s(x, "street"), "city": s(x, "city"), "postalCode": s(x, "zip"),
                   "region": s(x, "state"), "country": s(x, "country")}),
        )),
        "sshKey" => Some(("concealed", json!(s(x, "privateKey")))),
        _ => None,
    }
}

/// The template field takes the value when still empty and of a matching type.
fn fits(item: &mut Item, id: &str, ty: &str, val: &Value) -> bool {
    let f = field_mut(item, id);
    let ok = match f.r#type.as_str() {
        "date" | "monthYear" | "address" => f.r#type == ty,
        // A secret never lands in a field that shows it.
        _ if ty == "concealed" => f.r#type == "concealed",
        _ => val.is_string(),
    };
    ok && f.value.as_ref().is_none_or(blank_value)
}

fn ssh_value(pk: &str, idx: usize, w: &mut Vec<ImportWarning>) -> Value {
    match ssh::import(pk.as_bytes(), None) {
        Ok(key) => json!({
            "privateKey": key.private_openssh.as_ref().map(|p| p.as_str()),
            "publicKey": key.public_openssh, "fingerprint": key.fingerprint_sha256,
            "keyType": key.algorithm, "comment": key.comment,
        }),
        Err(e) => {
            warn(w, idx, "SSH_KEY_INVALID", e.code());
            // Keep what the file says rather than dropping the key.
            json!({"privateKey": pk, "publicKey": "", "fingerprint": "", "keyType": "", "comment": ""})
        }
    }
}

/// `docs` gets the (documentId, file name) of every file of the item.
fn convert<'a>(
    it: &'a Value,
    idx: usize,
    ids: &mut Ids,
    w: &mut Vec<ImportWarning>,
    docs: &mut Vec<(&'a str, &'a str)>,
) -> Item {
    let (d, o) = (&it["details"], &it["overview"]);
    let title = s(o, "title");
    let (kind, map) = template(s(it, "categoryUuid"));
    let mut item = if kind == "login" {
        let fields = arr(&d["loginFields"]);
        let by = |des: &str| {
            fields
                .iter()
                .find(|f| s(f, "designation") == des)
                .map_or("", |f| s(f, "value"))
        };
        let pass = Some(by("password"))
            .filter(|p| !p.is_empty())
            .unwrap_or(s(d, "password"));
        let mut urls: Vec<&str> = arr(&o["urls"]).iter().map(|u| s(u, "url")).collect();
        if urls.is_empty() {
            urls.push(s(o, "url"));
        }
        let mut i = login(ids, title, by("username"), pass, &urls, "", "");
        for f in fields {
            if s(f, "designation").is_empty() && !s(f, "value").is_empty() {
                let ty = if s(f, "fieldType") == "P" {
                    "concealed"
                } else {
                    "text"
                };
                let cf = custom_field(ids, ty, s(f, "name"), json!(s(f, "value")));
                add_field(&mut i, cf);
            }
        }
        i
    } else {
        blank(kind, title)
    };
    set(&mut item, "notes", s(d, "notesPlain"));
    if kind == "license" {
        set(&mut item, "product", title);
    }
    let mut passkey = !d["passkey"].is_null();
    let doc = &d["documentAttributes"];
    if doc.is_object() {
        docs.push((s(doc, "documentId"), s(doc, "fileName")));
    }
    let (mut totp_free, mut key_free) = (kind == "login", kind == "sshKey");
    for sec in arr(&d["sections"]) {
        let mut extra = vec![];
        for f in arr(&sec["fields"]) {
            let v = &f["value"];
            if let Some(file) = v.get("file") {
                docs.push((s(file, "documentId"), s(file, "fileName")));
                continue;
            }
            if v.get("passkey").is_some() {
                passkey = true;
                continue;
            }
            if key_free && let Some(k) = v.get("sshKey") {
                field_mut(&mut item, "key").value = Some(ssh_value(s(k, "privateKey"), idx, w));
                key_free = false;
                continue;
            }
            let Some((ty, val)) = value(v) else {
                continue;
            };
            if ty == "totp" && totp_free {
                field_mut(&mut item, "totp").value = Some(val);
                totp_free = false;
                continue;
            }
            let id = map.iter().find(|(k, _)| *k == s(f, "id")).map(|m| m.1);
            if let Some(id) = id
                && fits(&mut item, id, ty, &val)
            {
                field_mut(&mut item, id).value = Some(val);
                continue;
            }
            extra.push(custom_field(ids, ty, s(f, "title"), val));
        }
        match s(sec, "title") {
            "" => item.sections[0].fields.extend(extra),
            t if !extra.is_empty() => item.sections.push(new_section(ids, t, extra)),
            _ => {}
        }
    }
    if kind == "wifi"
        && let Some(Value::String(v)) = &mut field_mut(&mut item, "security").value
    {
        // The QR payload's `T`: WPA, WEP or nopass.
        let l = v.to_ascii_lowercase();
        if l.contains("wpa") {
            *v = "WPA".into();
        } else if l.contains("wep") {
            *v = "WEP".into();
        } else if l == "none" {
            *v = "nopass".into();
        }
    }
    if passkey {
        warn(w, idx, "PASSKEY_NOT_IMPORTED", title);
    }
    let hist: Vec<_> = arr(&d["passwordHistory"])
        .iter()
        .map(|h| {
            let when = h["time"].as_i64().and_then(unix_date).unwrap_or_default();
            custom_field(ids, "concealed", &when, json!(s(h, "value")))
        })
        .collect();
    if !hist.is_empty() {
        let mut sec = new_section(ids, "Password history", hist);
        sec.id = "passwordHistory".into();
        item.sections.push(sec);
    }
    item
}
