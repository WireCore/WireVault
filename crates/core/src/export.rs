//! Encrypted export file (`wirevault-export` v1) and the Bitwarden-style CSV export.
//!
//! With attachments the file goes into a ZIP container (built by the client)
//! next to each attachment as a block stream ([`crate::crypto::block`], kind
//! `Attachment`, the id the payload names) under the export key itself: the
//! [`ExportKey`] functions keep that key for the streams.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::CoreError;
use crate::crypto::{self, KdfParams, Secret32, aad, derive_key, random_salt};
use crate::item::{self, Item};

const FORMAT: &str = "wirevault-export";
const VERSION: u32 = 1;
const SALT_LEN: usize = 16;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPayload {
    pub exported_at: String,
    pub folders: Vec<ExportFolder>,
    pub items: Vec<ExportItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFolder {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportItem {
    pub item: Item,
    pub folder_id: Option<String>,
    pub tags: Vec<String>,
    pub favorite: bool,
    pub trashed: bool,
    pub created_at: String,
    pub updated_at: String,
    pub history: Vec<ExportHistory>,
    /// Only in a ZIP container; absent (empty) otherwise.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<ExportAttachment>,
}

/// An attachment of an exported item: its file is the container's entry
/// `attachments/<id>`, a block stream (kind `Attachment`, object id `id`)
/// under the export key. `size`: plaintext bytes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportAttachment {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub mime: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportHistory {
    pub item: Item,
    pub created_at: String,
}

#[derive(Serialize, Deserialize)]
struct FileKdf {
    alg: String,
    m: u32,
    t: u32,
    p: u32,
    salt: String,
}

#[derive(Serialize, Deserialize)]
struct ExportFile {
    format: String,
    version: u32,
    kdf: FileKdf,
    payload: String,
}

/// Every item (also in the history) must be a valid item v1.
fn check_items(payload: &ExportPayload) -> Result<(), CoreError> {
    let all = payload
        .items
        .iter()
        .flat_map(|e| std::iter::once(&e.item).chain(e.history.iter().map(|h| &h.item)));
    for it in all {
        // The copy holds secrets: wipe it right away.
        let json = item::to_json(it).map_err(|_| CoreError::ExportInvalid)?;
        drop(Zeroizing::new(json));
    }
    Ok(())
}

/// The whole file as a JSON string; `password` is NFC-normalized by `derive_key`.
pub fn seal_export(
    password: &str,
    payload: &ExportPayload,
    params: KdfParams,
) -> Result<String, CoreError> {
    seal_export_with(
        password,
        payload,
        params,
        random_salt()?,
        &crypto::random_array()?,
    )
}

pub(crate) fn seal_export_with(
    password: &str,
    payload: &ExportPayload,
    params: KdfParams,
    salt: [u8; SALT_LEN],
    nonce: &[u8; crypto::NONCE_LEN],
) -> Result<String, CoreError> {
    check_items(payload)?;
    seal_file(password, payload, params, salt, nonce)
}

/// Seals without item validation (test helper for foreign files).
pub(crate) fn seal_file(
    password: &str,
    payload: &ExportPayload,
    params: KdfParams,
    salt: [u8; SALT_LEN],
    nonce: &[u8; crypto::NONCE_LEN],
) -> Result<String, CoreError> {
    let key = derive_key(password, &salt, params)?;
    seal_payload(&key, payload, params, salt, nonce)
}

/// The key of a new export file, derived once: it seals the payload and the
/// attachment streams of the container.
pub struct ExportKey {
    pub key: Secret32,
    salt: [u8; SALT_LEN],
    params: KdfParams,
}

/// Argon2id of `password` with a fresh salt.
pub fn export_key(password: &str, params: KdfParams) -> Result<ExportKey, CoreError> {
    let salt = random_salt()?;
    Ok(ExportKey {
        key: derive_key(password, &salt, params)?,
        salt,
        params,
    })
}

/// [`seal_export`] with a key from [`export_key`].
pub fn seal_export_with_key(key: &ExportKey, payload: &ExportPayload) -> Result<String, CoreError> {
    check_items(payload)?;
    seal_payload(
        &key.key,
        payload,
        key.params,
        key.salt,
        &crypto::random_array()?,
    )
}

fn seal_payload(
    key: &[u8; crypto::KEY_LEN],
    payload: &ExportPayload,
    params: KdfParams,
    salt: [u8; SALT_LEN],
    nonce: &[u8; crypto::NONCE_LEN],
) -> Result<String, CoreError> {
    let plain = Zeroizing::new(serde_json::to_vec(payload).map_err(|_| CoreError::ExportInvalid)?);
    let file = ExportFile {
        format: FORMAT.into(),
        version: VERSION,
        kdf: FileKdf {
            alg: "argon2id".into(),
            m: params.m,
            t: params.t,
            p: params.p,
            salt: B64.encode(salt),
        },
        payload: crypto::seal_with_nonce(key, nonce, &plain, &aad::export(VERSION)),
    };
    serde_json::to_string(&file).map_err(|_| CoreError::ExportInvalid)
}

/// Wrong password gives `Decrypt`; a broken file or invalid items give `ExportInvalid`.
pub fn open_export(password: &str, file: &[u8]) -> Result<ExportPayload, CoreError> {
    let key = open_export_key(password, file)?;
    open_export_with_key(&key, file)
}

fn read_file(file: &[u8]) -> Result<ExportFile, CoreError> {
    if file.len() > crate::import::MAX_FILE_BYTES {
        return Err(CoreError::ImportTooLarge);
    }
    let f: ExportFile = serde_json::from_slice(file).map_err(|_| CoreError::ExportInvalid)?;
    if f.format != FORMAT || f.version != VERSION || f.kdf.alg != "argon2id" {
        return Err(CoreError::ExportInvalid);
    }
    Ok(f)
}

/// The export key of `file` from `password` (Argon2id with the file's
/// salt and parameters, checked against the bounds first). Whether it is
/// the right one shows only when the payload opens.
pub fn open_export_key(password: &str, file: &[u8]) -> Result<Secret32, CoreError> {
    let f = read_file(file)?;
    let params = KdfParams {
        m: f.kdf.m,
        t: f.kdf.t,
        p: f.kdf.p,
    };
    params.check()?;
    let salt = B64
        .decode(&f.kdf.salt)
        .ok()
        .filter(|s| s.len() == SALT_LEN)
        .ok_or(CoreError::ExportInvalid)?;
    derive_key(password, &salt, params)
}

/// [`open_export`] with the key from [`open_export_key`].
pub fn open_export_with_key(
    key: &[u8; crypto::KEY_LEN],
    file: &[u8],
) -> Result<ExportPayload, CoreError> {
    let f = read_file(file)?;
    let plain = crypto::open(key, &f.payload, &aad::export(f.version)).map_err(|e| match e {
        CoreError::InvalidEnvelope => CoreError::ExportInvalid,
        e => e,
    })?;
    let payload: ExportPayload =
        serde_json::from_slice(&plain).map_err(|_| CoreError::ExportInvalid)?;
    check_items(&payload)?;
    Ok(payload)
}

const CSV_HEADER: &str = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp";

/// RFC 4180 quoting. Values starting with `=`, `+`, `-` or `@` are deliberately NOT
/// altered (that would corrupt passwords); the UI warns about spreadsheet formula injection.
fn csv_cell(out: &mut String, v: &str) {
    if v.contains([',', '"', '\r', '\n']) {
        out.push('"');
        out.push_str(&v.replace('"', "\"\""));
        out.push('"');
    } else {
        out.push_str(v);
    }
}

/// id -> (name, parent) built once, so every path lookup is O(depth).
pub(crate) struct FolderIndex<'a>(std::collections::HashMap<&'a str, (&'a str, Option<&'a str>)>);

impl<'a> FolderIndex<'a> {
    pub fn new(folders: &'a [ExportFolder]) -> Self {
        Self(
            folders
                .iter()
                .map(|f| (f.id.as_str(), (f.name.as_str(), f.parent_id.as_deref())))
                .collect(),
        )
    }

    /// `/`-joined path; `None` when it is more than `max_depth` levels deep.
    pub fn path(&self, id: Option<&str>, max_depth: usize) -> Option<String> {
        let mut names = Vec::new();
        let mut cur = id;
        while let Some(fid) = cur {
            if names.len() >= max_depth {
                return None;
            }
            // The size bound stops cycles in a hand-made file.
            if names.len() > self.0.len() {
                break;
            }
            let Some(&(name, parent)) = self.0.get(fid) else {
                break;
            };
            names.push(name);
            cur = parent;
        }
        names.reverse();
        Some(names.join("/"))
    }
}

fn value_text(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// Unencrypted CSV in Bitwarden's column layout. Trash and history are left out.
pub fn to_bitwarden_csv(payload: &ExportPayload) -> String {
    let mut out = String::from(CSV_HEADER);
    out.push_str("\r\n");
    let folders = FolderIndex::new(&payload.folders);
    for e in payload.items.iter().filter(|e| !e.trashed) {
        let is_login = e.item.r#type == "login";
        let (mut notes, mut uri, mut user, mut pass, mut totp) = (
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            String::new(),
        );
        let mut extra = Vec::new();
        let mut blocks = Vec::new();
        for f in e.item.sections.iter().flat_map(|s| &s.fields) {
            let text = f.value.as_ref().map(value_text).unwrap_or_default();
            let slot = match (f.id.as_str(), f.role.as_deref()) {
                ("notes", _) => Some(&mut notes),
                (_, Some("username")) if is_login => Some(&mut user),
                (_, Some("password")) if is_login => Some(&mut pass),
                ("url", _) if is_login && f.r#type == "url" && uri.is_empty() => Some(&mut uri),
                ("totp", _) if is_login => Some(&mut totp),
                _ => None,
            };
            match slot {
                Some(s) => *s = text,
                None if !text.is_empty() => {
                    let label = f.label.as_deref().unwrap_or(&f.id);
                    // A newline or ": " would break the `fields` column: use a notes block.
                    if text.contains(['\r', '\n'])
                        || text.contains(": ")
                        || label.contains(['\r', '\n'])
                    {
                        blocks.push(format!("{label}:\n{text}"));
                    } else {
                        extra.push(format!("{label}: {text}"));
                    }
                }
                None => {}
            }
        }
        for b in blocks {
            if !notes.is_empty() {
                notes.push_str("\n\n");
            }
            notes.push_str(&b);
        }
        let cells = [
            folders
                .path(e.folder_id.as_deref(), usize::MAX)
                .unwrap_or_default(),
            if e.favorite { "1" } else { "" }.into(),
            if is_login { "login" } else { "note" }.into(),
            e.item.title.clone(),
            notes,
            extra.join("\n"),
            "0".into(),
            uri,
            user,
            pass,
            totp,
        ];
        for (i, c) in cells.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            csv_cell(&mut out, c);
        }
        out.push_str("\r\n");
    }
    out
}
