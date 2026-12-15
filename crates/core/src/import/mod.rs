//! Import of foreign password-manager files into item v1.
//! Pure functions over bytes; the client talks to the server.

mod bitwarden;
mod bitwarden_crypto;
mod browser;
mod csv;
mod detect;
mod generic;
mod wirevault;

pub use wirevault::import_with_key as import_export_with_key;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use zeroize::Zeroizing;

use crate::CoreError;
use crate::crypto;
use crate::item::{self, Field, Item, Section, new_item};

pub use detect::{Detected, detect};
pub use generic::CsvMapping;

pub(crate) const MAX_FILE_BYTES: usize = 64 * 1024 * 1024;
pub(crate) const MAX_ITEMS: usize = 50_000;
pub(crate) const MAX_FOLDER_DEPTH: usize = 100;
const MAX_VALUE_CHARS: usize = 65_536;
const MAX_TITLE_CHARS: usize = 1000;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ImportOptions {
    pub password: Option<String>,
    pub mapping: Option<CsvMapping>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// Folder paths, `/` separates levels.
    pub folders: Vec<String>,
    pub items: Vec<ImportedItem>,
    pub warnings: Vec<ImportWarning>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedItem {
    pub item: Item,
    pub folder: Option<String>,
    pub tags: Vec<String>,
    pub favorite: bool,
    /// `trashed` and `history` come only from the WireVault export.
    pub trashed: bool,
    pub history: Vec<Item>,
    pub created_at: Option<String>,
    /// Only from a WireVault export in a ZIP container: the files are its
    /// entries, opened with the export key.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<crate::export::ExportAttachment>,
}

/// `row_or_index` is the physical start line (1-based, quoted newlines counted, header
/// = line 1) of the record in a CSV file, or the 1-based item position in a JSON file.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportWarning {
    pub row_or_index: usize,
    /// `SKIPPED_EMPTY`, `LINKED_FIELD`, `PASSKEY_NOT_IMPORTED`, `SSH_KEY_INVALID`,
    /// `FIELD_TRUNCATED`, `FIELD_INVALID`, `ITEM_TOO_LARGE`, `ITEM_INVALID`, `FOLDER_TRUNCATED`,
    /// `TYPE_UNSUPPORTED`.
    pub code: String,
    pub detail: String,
}

pub fn import(file: &[u8], options: ImportOptions) -> Result<ImportResult, CoreError> {
    match detect(file)? {
        Detected::WireVault => wirevault::import(file, options.password.as_deref()),
        Detected::BitwardenJson { .. } => bitwarden::import_json(file, options.password.as_deref()),
        Detected::BitwardenCsv => bitwarden::import_csv(file),
        Detected::ChromeCsv | Detected::FirefoxCsv => browser::import(file),
        Detected::GenericCsv { .. } => generic::import(file, options.mapping.as_ref()),
    }
}

/// Unique ids inside one import run: UUIDv4-shaped, one random seed plus a counter,
/// so they never collide with template ids ("username", "main", ...).
pub(crate) struct Ids {
    seed: [u8; 16],
    n: u32,
}

impl Ids {
    pub fn new() -> Result<Self, CoreError> {
        Ok(Self {
            seed: crypto::random_array()?,
            n: 0,
        })
    }

    pub fn next(&mut self) -> String {
        self.n += 1;
        let mut b = self.seed;
        for (x, c) in b[12..].iter_mut().zip(self.n.to_be_bytes()) {
            *x ^= c;
        }
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
        format!(
            "{}-{}-{}-{}-{}",
            &h[..8],
            &h[8..12],
            &h[12..16],
            &h[16..20],
            &h[20..]
        )
    }
}

pub(crate) fn field_mut<'a>(item: &'a mut Item, id: &str) -> &'a mut Field {
    item.sections
        .iter_mut()
        .flat_map(|s| &mut s.fields)
        .find(|f| f.id == id)
        .expect("template field")
}

pub(crate) fn set(item: &mut Item, id: &str, v: &str) {
    field_mut(item, id).value = Some(json!(v));
}

/// A new template item with `title` set.
pub(crate) fn blank(kind: &str, title: &str) -> Item {
    let mut i = new_item(kind).expect("builtin template");
    i.title = title.into();
    i
}

pub(crate) fn custom_field(ids: &mut Ids, ty: &str, label: &str, value: Value) -> Field {
    Field {
        id: ids.next(),
        r#type: ty.into(),
        role: None,
        label: Some(label.into()),
        value: Some(value),
        options: None,
        r#match: None,
        extra: Map::new(),
    }
}

pub(crate) fn add_field(item: &mut Item, f: Field) {
    item.sections[0].fields.push(f);
}

pub(crate) fn new_section(ids: &mut Ids, label: &str, fields: Vec<Field>) -> Section {
    Section {
        id: ids.next(),
        label: Some(label.into()),
        fields,
        extra: Map::new(),
    }
}

/// A login item; extra URLs become additional `url` fields.
pub(crate) fn login(
    ids: &mut Ids,
    title: &str,
    user: &str,
    pass: &str,
    urls: &[&str],
    totp: &str,
    notes: &str,
) -> Item {
    let mut i = blank("login", title);
    set(&mut i, "username", user);
    set(&mut i, "password", pass);
    set(&mut i, "totp", totp);
    set(&mut i, "notes", notes);
    let urls: Vec<&str> = urls.iter().copied().filter(|u| !u.is_empty()).collect();
    set(&mut i, "url", urls.first().copied().unwrap_or(""));
    for (n, u) in urls.iter().enumerate().skip(1) {
        add_field(
            &mut i,
            custom_field(ids, "url", &format!("URL {}", n + 1), json!(u)),
        );
    }
    i
}

fn blank_value(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::Bool(b) => !b,
        Value::String(s) => s.is_empty(),
        Value::Object(o) => o.values().all(blank_value),
        _ => false,
    }
}

fn truncate(s: &str, max: usize) -> Option<String> {
    s.char_indices().nth(max).map(|(i, _)| s[..i].to_string())
}

/// Truncates oversized values (warning), skips a completely empty entry (warning) and
/// validates with the item rules. `idx` is the 1-based row or position.
pub(crate) fn finish(
    mut item: Item,
    idx: usize,
    warnings: &mut Vec<ImportWarning>,
) -> Result<Option<Item>, CoreError> {
    let mut warn = |what: &str| {
        warnings.push(ImportWarning {
            row_or_index: idx,
            code: "FIELD_TRUNCATED".into(),
            detail: what.into(),
        })
    };
    if let Some(t) = truncate(&item.title, MAX_TITLE_CHARS) {
        item.title = t;
        warn("title");
    }
    for f in item.sections.iter_mut().flat_map(|s| &mut s.fields) {
        if let Some(Value::String(s)) = &mut f.value
            && let Some(t) = truncate(s, MAX_VALUE_CHARS)
        {
            *s = t;
            warn(f.label.as_deref().unwrap_or(&f.id));
        }
    }
    let empty = item.title.is_empty()
        && item
            .sections
            .iter()
            .flat_map(|s| &s.fields)
            .all(|f| f.value.as_ref().is_none_or(blank_value));
    if empty {
        warnings.push(ImportWarning {
            row_or_index: idx,
            code: "SKIPPED_EMPTY".into(),
            detail: String::new(),
        });
        return Ok(None);
    }
    // An entry the item rules reject is skipped; the rest of the file still imports.
    match item::to_json(&item) {
        Ok(json) => drop(Zeroizing::new(json)),
        Err(e) => {
            let code = if e == CoreError::ItemTooLarge {
                "ITEM_TOO_LARGE"
            } else {
                "ITEM_INVALID"
            };
            warnings.push(ImportWarning {
                row_or_index: idx,
                code: code.into(),
                detail: String::new(),
            });
            return Ok(None);
        }
    }
    Ok(Some(item))
}

/// Adds a folder path once; `seen` keeps the lookup O(1) for huge folder lists.
pub(crate) fn push_folder(folders: &mut Vec<String>, seen: &mut HashSet<String>, path: &str) {
    // `contains` first: no allocation for the (many) repeats.
    if !path.is_empty() && !seen.contains(path) {
        seen.insert(path.into());
        folders.push(path.into());
    }
}

pub(crate) const MAX_FOLDER_NAME: usize = 200;
const MAX_FOLDER_PATH: usize = 1000;

fn cut(s: &str, max: usize) -> &str {
    s.char_indices().nth(max).map_or(s, |(i, _)| &s[..i])
}

/// Each `/` level is cut to 200 chars and the whole path to 1000; a change is reported
/// as `FOLDER_TRUNCATED` at `idx`.
pub(crate) fn clamp_folder<'a>(
    path: &'a str,
    idx: usize,
    warnings: &mut Vec<ImportWarning>,
) -> std::borrow::Cow<'a, str> {
    if path.len() <= MAX_FOLDER_NAME {
        return path.into();
    }
    // Built lazily and stopped past the limit: millions of `/` must not become a Vec.
    // Empty levels (`a//b`) are kept as before.
    let mut out = String::new();
    let mut chars = 0;
    for (i, level) in path.split('/').enumerate() {
        if chars > MAX_FOLDER_PATH {
            break;
        }
        let level = cut(level, MAX_FOLDER_NAME);
        if i > 0 {
            out.push('/');
            chars += 1;
        }
        out.push_str(level);
        chars += level.chars().count();
    }
    let joined = cut(&out, MAX_FOLDER_PATH);
    if joined == path {
        return path.into();
    }
    warnings.push(ImportWarning {
        row_or_index: idx,
        code: "FOLDER_TRUNCATED".into(),
        detail: String::new(),
    });
    joined.to_string().into()
}

pub(crate) fn plain(
    item: Item,
    folder: &str,
    favorite: bool,
    created_at: Option<String>,
) -> ImportedItem {
    ImportedItem {
        item,
        folder: (!folder.is_empty()).then(|| folder.to_string()),
        tags: vec![],
        favorite,
        trashed: false,
        history: vec![],
        created_at,
        attachments: vec![],
    }
}
