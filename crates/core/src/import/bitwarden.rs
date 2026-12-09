//! Bitwarden JSON (unencrypted) and CSV exports.

use serde::Deserialize;
use serde::de::{DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value, json};
use std::cell::Cell;
use std::collections::{HashMap, HashSet};

use super::bitwarden_crypto::decrypt_protected;
use super::{
    Ids, ImportResult, ImportWarning, add_field, blank, clamp_folder, custom_field, finish, login,
    new_section, plain, push_folder, set,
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

/// `YYYY-MM` from the separate month/year strings, also accepting `MM/YY`, `MM/YYYY`
/// and `YYYY-MM` in one string and 2-digit years (YY becomes 20YY).
fn expiry(m: &str, y: &str) -> Option<String> {
    let (mut m, mut y) = (m.trim(), y.trim());
    if y.is_empty() {
        (m, y) = m.split_once(['/', '-'])?;
    }
    if m.len() == 4 {
        (m, y) = (y, m); // YYYY-MM order
    }
    let (m, y) = (m.trim().parse::<u32>().ok()?, y.trim());
    if !(1..=12).contains(&m) || !y.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    match y.len() {
        4 => Some(format!("{y}-{m:02}")),
        2 => Some(format!("20{y}-{m:02}")),
        _ => None,
    }
}

/// The part of the Bitwarden file that is read; everything else is skipped unbuilt, so
/// junk keys or huge nested arrays cost no memory.
enum Shape {
    Leaf,
    /// Like `Leaf`, but a scalar keeps its exact JSON text (numbers beyond 2^53, `1.50`).
    Raw,
    Obj(&'static [(&'static str, Shape)]),
    /// Element shape and the most elements kept (the rest is skipped).
    Arr(&'static Shape, usize),
}

use Shape::{Arr, Leaf, Obj, Raw};

/// More than `MAX_FIELDS` (500) fields makes the item invalid anyway, so 501 are kept.
const ITEM_ARR: usize = 501;
static FIELD: Shape = Obj(&[("name", Leaf), ("value", Raw), ("type", Leaf)]);
static URI: Shape = Obj(&[("uri", Leaf)]);
static HIST: Shape = Obj(&[("password", Leaf), ("lastUsedDate", Leaf)]);
static FOLDER: Shape = Obj(&[("id", Leaf), ("name", Leaf)]);
static ITEM: Shape = Obj(&[
    ("type", Leaf),
    ("name", Leaf),
    ("notes", Leaf),
    ("favorite", Leaf),
    ("folderId", Leaf),
    ("creationDate", Leaf),
    ("fields", Arr(&FIELD, ITEM_ARR)),
    (
        "login",
        Obj(&[
            ("username", Leaf),
            ("password", Leaf),
            ("totp", Leaf),
            ("uris", Arr(&URI, ITEM_ARR)),
            ("fido2Credentials", Arr(&Leaf, 1)),
        ]),
    ),
    (
        "card",
        Obj(&[
            ("cardholderName", Leaf),
            ("brand", Leaf),
            ("number", Leaf),
            ("expMonth", Leaf),
            ("expYear", Leaf),
            ("code", Leaf),
        ]),
    ),
    (
        "identity",
        Obj(&[
            ("title", Leaf),
            ("firstName", Leaf),
            ("middleName", Leaf),
            ("lastName", Leaf),
            ("address1", Leaf),
            ("address2", Leaf),
            ("address3", Leaf),
            ("city", Leaf),
            ("state", Leaf),
            ("postalCode", Leaf),
            ("country", Leaf),
            ("company", Leaf),
            ("email", Leaf),
            ("phone", Leaf),
            ("ssn", Leaf),
            ("username", Leaf),
            ("passportNumber", Leaf),
            ("licenseNumber", Leaf),
        ]),
    ),
    (
        "sshKey",
        Obj(&[
            ("privateKey", Leaf),
            ("publicKey", Leaf),
            ("keyFingerprint", Leaf),
        ]),
    ),
    ("passwordHistory", Arr(&HIST, ITEM_ARR)),
]);
static ROOT: Shape = Obj(&[
    ("encrypted", Leaf),
    ("folders", Arr(&FOLDER, super::MAX_ITEMS)),
    ("items", Arr(&ITEM, super::MAX_ITEMS)),
]);

/// Values built over the whole file; bounds memory however the arrays are spread.
const MAX_NODES: usize = 2_000_000;

#[derive(Clone, Copy)]
struct Seed<'a>(&'static Shape, &'a Cell<usize>);

impl<'de> DeserializeSeed<'de> for Seed<'_> {
    type Value = Value;
    fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> Result<Value, D::Error> {
        let n = self.1.get() + 1;
        self.1.set(n);
        if n > MAX_NODES {
            return Err(serde::de::Error::custom(super::detect::TOO_MANY));
        }
        if matches!(self.0, Raw) {
            let raw = Box::<serde_json::value::RawValue>::deserialize(d)?;
            let text = raw.get();
            return Ok(match text.as_bytes()[0] {
                b'"' => serde_json::from_str(text).map_err(serde::de::Error::custom)?,
                b'{' | b'[' | b'n' => Value::Null,
                _ => Value::String(text.into()),
            });
        }
        d.deserialize_any(ShapeVisitor(self.0, self.1))
    }
}

struct ShapeVisitor<'a>(&'static Shape, &'a Cell<usize>);

impl<'de> Visitor<'de> for ShapeVisitor<'_> {
    type Value = Value;
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("any JSON value")
    }
    // Scalars are kept where a value is expected, dropped (null) elsewhere.
    fn visit_bool<E>(self, v: bool) -> Result<Value, E> {
        Ok(self.leaf(Value::Bool(v)))
    }
    fn visit_i64<E>(self, v: i64) -> Result<Value, E> {
        Ok(self.leaf(v.into()))
    }
    fn visit_u64<E>(self, v: u64) -> Result<Value, E> {
        Ok(self.leaf(v.into()))
    }
    fn visit_f64<E>(self, v: f64) -> Result<Value, E> {
        Ok(self.leaf(json!(v)))
    }
    fn visit_str<E>(self, v: &str) -> Result<Value, E> {
        Ok(self.leaf(Value::String(v.into())))
    }
    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_map<A: MapAccess<'de>>(self, mut m: A) -> Result<Value, A::Error> {
        let mut out = Map::new();
        while let Some(k) = m.next_key::<String>()? {
            match self.0 {
                Obj(keys) => match keys.iter().find(|(n, _)| *n == k) {
                    Some((_, shape)) => {
                        out.insert(k, m.next_value_seed(Seed(shape, self.1))?);
                    }
                    None => {
                        m.next_value::<IgnoredAny>()?;
                    }
                },
                _ => {
                    m.next_value::<IgnoredAny>()?;
                }
            }
        }
        Ok(Value::Object(out))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut s: A) -> Result<Value, A::Error> {
        let mut out = Vec::new();
        if let Arr(elem, cap) = self.0 {
            while out.len() < *cap {
                match s.next_element_seed(Seed(elem, self.1))? {
                    Some(v) => out.push(v),
                    None => return Ok(Value::Array(out)),
                }
            }
        }
        while s.next_element::<IgnoredAny>()?.is_some() {}
        Ok(Value::Array(out))
    }
}

impl ShapeVisitor<'_> {
    fn leaf(&self, v: Value) -> Value {
        if matches!(self.0, Leaf) {
            v
        } else {
            Value::Null
        }
    }
}

fn shaped(text: &str) -> Result<Value, CoreError> {
    let mut de = serde_json::Deserializer::from_str(text);
    let nodes = Cell::new(0);
    let v = Seed(&ROOT, &nodes).deserialize(&mut de).map_err(|e| {
        if e.to_string().contains(super::detect::TOO_MANY) {
            CoreError::ImportTooLarge
        } else {
            CoreError::ImportFormat(None)
        }
    })?;
    de.end().map_err(|_| CoreError::ImportFormat(None))?;
    Ok(v)
}

pub(crate) fn import_json(file: &[u8], password: Option<&str>) -> Result<ImportResult, CoreError> {
    let text = super::csv::text(file)?;
    if super::detect::probe(text)?.password_protected() {
        let protected = serde_json::from_str(text).map_err(|_| CoreError::ImportFormat(None))?;
        let plain = decrypt_protected(password.ok_or(CoreError::Decrypt)?, &protected)?;
        // The plaintext is a regular export and goes through the same bounded path.
        let plain = std::str::from_utf8(&plain).map_err(|_| CoreError::ImportFormat(None))?;
        return import_text(plain);
    }
    import_text(text)
}

fn import_text(text: &str) -> Result<ImportResult, CoreError> {
    // Counts items and folders before anything is built.
    super::detect::probe(text)?;
    let root = shaped(text)?;
    // Account-bound exports (and a protected export nested in one) are not supported.
    if root["encrypted"] == true {
        return Err(CoreError::ImportUnsupported);
    }
    let items = root["items"]
        .as_array()
        .ok_or(CoreError::ImportFormat(None))?;
    let mut out = ImportResult {
        folders: vec![],
        items: vec![],
        warnings: vec![],
    };
    let mut seen = HashSet::new();
    // Each folder is clamped once; items then copy the bounded string.
    let mut folder_names: HashMap<&str, String> = HashMap::new();
    for (n, f) in root["folders"].as_array().into_iter().flatten().enumerate() {
        let name = clamp_folder(s(f, "name"), n + 1, &mut out.warnings).into_owned();
        push_folder(&mut out.folders, &mut seen, &name);
        folder_names.insert(s(f, "id"), name);
    }
    let mut ids = Ids::new()?;
    for (n, b) in items.iter().enumerate() {
        let idx = n + 1;
        let Some(item) = convert(b, idx, &mut ids, &mut out.warnings) else {
            continue;
        };
        if let Some(item) = finish(item, idx, &mut out.warnings)? {
            let folder = folder_names
                .get(s(b, "folderId"))
                .map_or("", String::as_str);
            push_folder(&mut out.folders, &mut seen, folder);
            let created = b["creationDate"].as_str().map(str::to_string);
            out.items
                .push(plain(item, folder, b["favorite"] == true, created));
        }
    }
    Ok(out)
}

fn convert(b: &Value, idx: usize, ids: &mut Ids, w: &mut Vec<ImportWarning>) -> Option<Item> {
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
                    None => {
                        // Keep what the file says rather than dropping it.
                        let raw = format!("{m}/{y}");
                        add_field(&mut i, custom_field(ids, "text", "Expiry", json!(raw)));
                        warn(w, idx, "FIELD_INVALID", "card expiry");
                    }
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
        _ => {
            warn(w, idx, "TYPE_UNSUPPORTED", &b["type"].to_string());
            return None;
        }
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
    Some(item)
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
    // Column positions are looked up once, not per cell.
    let names = [
        "folder",
        "favorite",
        "type",
        "name",
        "notes",
        "fields",
        "login_uri",
        "login_username",
        "login_password",
        "login_totp",
    ];
    let c: Vec<Option<usize>> = names.iter().map(|n| col(n)).collect();
    let mut seen = HashSet::new();
    let mut out = ImportResult {
        folders: vec![],
        items: vec![],
        warnings: vec![],
    };
    let mut ids = Ids::new()?;
    for (n, rec) in rows {
        let get = |n: &str| {
            let k = names.iter().position(|x| *x == n).expect("known column");
            c[k].and_then(|i| rec.get(i)).map_or("", String::as_str)
        };
        // Bitwarden joins several URIs with ","; also accept newlines.
        let uris: Vec<&str> = get("login_uri")
            .split([',', '\r', '\n'])
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .collect();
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
            let folder = clamp_folder(get("folder"), n, &mut out.warnings);
            push_folder(&mut out.folders, &mut seen, &folder);
            out.items
                .push(plain(item, &folder, get("favorite") == "1", None));
        }
    }
    Ok(out)
}
