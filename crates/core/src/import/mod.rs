//! Import of foreign password-manager files into item v1.
//! Pure functions over bytes; the client talks to the server.

mod bitwarden;
mod bitwarden_crypto;
mod browser;
mod csv;
mod detect;
mod generic;
mod kdbx;
mod onepux;
mod shape;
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
/// 1PUX and KDBX: the file, what it unpacks to and one attachment.
pub(crate) const MAX_ARCHIVE_BYTES: usize = 50 * 1024 * 1024;
pub(crate) const MAX_UNPACKED_BYTES: usize = 200 * 1024 * 1024;
pub(crate) const MAX_ATTACHMENT_BYTES: u64 = 100 * 1024 * 1024;
const MAX_TITLE_CHARS: usize = 1000;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ImportOptions {
    pub password: Option<String>,
    pub mapping: Option<CsvMapping>,
    /// KDBX key file, as KeePass reads it (XML v1/v2, 32 bytes, 64 hex, else its SHA-256).
    #[serde(with = "serde_bytes")]
    pub key_file: Option<Vec<u8>>,
    /// Larger attachments are left out (`ATTACHMENT_TOO_LARGE`); at most 100 MB.
    pub max_attachment_bytes: Option<u64>,
}

impl ImportOptions {
    fn max_attachment(&self) -> u64 {
        self.max_attachment_bytes
            .unwrap_or(MAX_ATTACHMENT_BYTES)
            .min(MAX_ATTACHMENT_BYTES)
    }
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
    /// Only from 1PUX and KDBX: files to upload as attachments of the item.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<ImportedFile>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedFile {
    pub name: String,
    pub mime: String,
    #[serde(with = "serde_bytes")]
    pub data: Vec<u8>,
}

/// `row_or_index` is the physical start line (1-based, quoted newlines counted, header
/// = line 1) of the record in a CSV file, or the 1-based item position in a JSON file.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportWarning {
    pub row_or_index: usize,
    /// `SKIPPED_EMPTY`, `LINKED_FIELD`, `PASSKEY_NOT_IMPORTED`, `SSH_KEY_INVALID`,
    /// `FIELD_TRUNCATED`, `FIELD_INVALID`, `ITEM_TOO_LARGE`, `ITEM_INVALID`, `FOLDER_TRUNCATED`,
    /// `TYPE_UNSUPPORTED`, `ATTACHMENT_TOO_LARGE`, `ATTACHMENT_MISSING`.
    pub code: String,
    pub detail: String,
}

pub fn import(file: &[u8], options: ImportOptions) -> Result<ImportResult, CoreError> {
    // `detect` would open the archive a second time.
    if onepux::is_zip(file) {
        return onepux::import(file, options.max_attachment());
    }
    match detect(file)? {
        Detected::WireVault => wirevault::import(file, options.password.as_deref()),
        Detected::BitwardenJson { .. } => bitwarden::import_json(file, options.password.as_deref()),
        Detected::BitwardenCsv => bitwarden::import_csv(file),
        Detected::ChromeCsv | Detected::FirefoxCsv => browser::import(file),
        Detected::GenericCsv { .. } => generic::import(file, options.mapping.as_ref()),
        Detected::OnePux => unreachable!("handled above"),
        Detected::Kdbx => kdbx::import(
            file,
            options.password.as_deref(),
            options.key_file.as_deref(),
            options.max_attachment(),
        ),
    }
}

/// The attachments handed out. Each file is at most `max`, and with the unpacked
/// document (`used`) all stay within `MAX_UNPACKED_BYTES`; a file beyond either is
/// only reported (`ATTACHMENT_TOO_LARGE`).
pub(crate) struct Files {
    max: usize,
    used: usize,
}

impl Files {
    /// `max` is at most `MAX_ATTACHMENT_BYTES` (`ImportOptions::max_attachment`).
    pub fn new(max: u64, used: usize) -> Self {
        Self {
            max: max as usize,
            used,
        }
    }

    /// The most bytes the next file may have.
    pub fn room(&self) -> usize {
        self.max.min(MAX_UNPACKED_BYTES.saturating_sub(self.used))
    }

    /// `data` is `None` when the file was larger than `room()` (not read).
    pub fn add(
        &mut self,
        item: &mut ImportedItem,
        w: &mut Vec<ImportWarning>,
        idx: usize,
        name: &str,
        data: Option<Vec<u8>>,
    ) {
        let Some(data) = data.filter(|d| d.len() <= self.room()) else {
            w.push(ImportWarning {
                row_or_index: idx,
                code: "ATTACHMENT_TOO_LARGE".into(),
                detail: name.into(),
            });
            return;
        };
        self.used += data.len();
        item.files.push(ImportedFile {
            name: name.into(),
            // shortcut: no type sniffing; the client may guess from the name.
            mime: "application/octet-stream".into(),
            data,
        });
    }
}

/// Days since 1970-01-01 as (year, month, day), proleptic Gregorian (H. Hinnant).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// `YYYY-MM-DD` of a Unix time, `None` outside the years 0..=9999.
pub(crate) fn unix_date(secs: i64) -> Option<String> {
    let (y, m, d) = civil(secs.div_euclid(86_400));
    (0..=9999)
        .contains(&y)
        .then(|| format!("{y:04}-{m:02}-{d:02}"))
}

/// RFC 3339 (UTC) of a Unix time, `None` outside the years 0..=9999.
pub(crate) fn unix_timestamp(secs: i64) -> Option<String> {
    let t = secs.rem_euclid(86_400);
    unix_date(secs).map(|d| format!("{d}T{:02}:{:02}:{:02}Z", t / 3600, t / 60 % 60, t % 60))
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

pub(crate) fn blank_value(v: &Value) -> bool {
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
        files: vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachments_beyond_the_unpacked_budget_are_counted_not_fatal() {
        let mut item = plain(blank("note", "n"), "", false, None);
        let mut w = vec![];
        let mut files = Files::new(100, MAX_UNPACKED_BYTES - 150);
        for (name, n) in [("a", 60), ("b", 60), ("c", 60), ("big", 101)] {
            files.add(&mut item, &mut w, 1, name, Some(vec![0; n]));
        }
        assert_eq!(item.files.len(), 2);
        let skipped: Vec<(&str, &str)> = w
            .iter()
            .map(|x| (x.code.as_str(), x.detail.as_str()))
            .collect();
        assert_eq!(
            skipped,
            [
                ("ATTACHMENT_TOO_LARGE", "c"),
                ("ATTACHMENT_TOO_LARGE", "big")
            ]
        );
    }
}
