//! Item model v1 (plaintext JSON inside the encrypted blob), built-in templates,
//! custom templates and field-level three-way merge. Platform neutral; the only
//! crypto is the check that a passkey's private key parses.

mod custom;
mod matching;
mod merge;
mod template;

use crate::CoreError;
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use p256::pkcs8::DecodePrivateKey;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;
use zeroize::Zeroizing;

pub use custom::{
    CollectionDef, DataRecord, Target, TemplateDef, TemplateDefField, TemplateDefSection,
    VaultFolder, VaultFolders, change_type, data_record_to_json, missing_required,
    new_item_from_template, parse_data_record, parse_vault_folders, reconcile, validate_template,
    vault_folders_to_json,
};
pub use matching::{MatchMode, PublicSuffix, is_http_downgrade, url_matches};
pub use merge::{MergeResult, merge};
pub use template::{Template, TemplateField, TemplateSection, new_item, templates};

pub const MAX_JSON_BYTES: usize = 196_608;
const MAX_SECTIONS: usize = 50;
const MAX_FIELDS: usize = 500;
const MAX_TITLE_CHARS: usize = 1000;
pub(crate) const MAX_VALUE_CHARS: usize = 65_536;
const MAX_PASSKEYS: usize = 8;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub r#type: String,
    pub template_version: u32,
    pub title: String,
    pub sections: Vec<Section>,
    /// Unknown keys of later clients, preserved verbatim.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub id: String,
    pub label: Option<String>,
    pub fields: Vec<Field>,
    /// Unknown keys of later clients, preserved verbatim.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub id: String,
    pub r#type: String,
    pub role: Option<String>,
    pub label: Option<String>,
    /// `None` only for unknown types of later clients that carry no value.
    #[serde(
        default,
        deserialize_with = "present_value",
        skip_serializing_if = "Option::is_none"
    )]
    pub value: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<String>>,
    /// Only on `url` fields; absent means `domain`.
    #[serde(default, rename = "match", skip_serializing_if = "Option::is_none")]
    pub r#match: Option<MatchMode>,
    /// Unknown keys of later clients, preserved verbatim.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Distinguishes an explicit `null` (kept) from an absent key (`None` via `default`).
fn present_value<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

/// Parses and validates item JSON (format and limits).
pub fn parse(json: &[u8]) -> Result<Item, CoreError> {
    if json.len() > MAX_JSON_BYTES {
        return Err(CoreError::ItemTooLarge);
    }
    let item: Item = serde_json::from_slice(json).map_err(|_| CoreError::ItemInvalid)?;
    validate(&item)?;
    Ok(item)
}

/// Serializes an item after validating it; rejects more than 192 KiB.
pub fn to_json(item: &Item) -> Result<Vec<u8>, CoreError> {
    let bytes = serde_json::to_vec(item).map_err(|_| CoreError::ItemInvalid)?;
    if bytes.len() > MAX_JSON_BYTES {
        return Err(CoreError::ItemTooLarge);
    }
    validate(item)?;
    Ok(bytes)
}

/// Length limits give `ItemTooLarge` (before any shape check), count and
/// shape limits give `ItemInvalid`, so `parse` and `to_json` agree.
fn validate(item: &Item) -> Result<(), CoreError> {
    let too_long = |v: &Value| match v {
        Value::String(s) => s.chars().count() > MAX_VALUE_CHARS,
        _ => v.to_string().chars().count() > MAX_VALUE_CHARS,
    };
    if item.title.chars().count() > MAX_TITLE_CHARS
        || item
            .sections
            .iter()
            .flat_map(|s| &s.fields)
            .any(|f| f.value.as_ref().is_some_and(too_long))
    {
        return Err(CoreError::ItemTooLarge);
    }
    let fields: usize = item.sections.iter().map(|s| s.fields.len()).sum();
    let passkeys = item
        .sections
        .iter()
        .flat_map(|s| &s.fields)
        .filter(|f| f.r#type == "passkey")
        .count();
    if item.r#type.is_empty()
        || item.sections.len() > MAX_SECTIONS
        || fields > MAX_FIELDS
        || passkeys > MAX_PASSKEYS
    {
        return Err(CoreError::ItemInvalid);
    }
    // Section and field ids share one namespace (`conflicts` mixes them).
    let mut ids = HashSet::new();
    for s in &item.sections {
        if s.id.is_empty() || !ids.insert(s.id.as_str()) {
            return Err(CoreError::ItemInvalid);
        }
        for f in &s.fields {
            if f.id.is_empty() || !ids.insert(f.id.as_str()) || !valid_value(f) {
                return Err(CoreError::ItemInvalid);
            }
        }
    }
    Ok(())
}

fn valid_value(f: &Field) -> bool {
    let v = f.value.as_ref().unwrap_or(&Value::Null);
    match f.r#match {
        None => {}
        Some(_) if f.r#type != "url" => return false,
        Some(MatchMode::Regex) => {
            return v
                .as_str()
                .is_some_and(|p| matching::compile_regex(p).is_some());
        }
        Some(_) => {}
    }
    let str_of = |v: &Value| v.as_str().map(str::to_owned);
    match f.r#type.as_str() {
        "text" | "concealed" | "url" | "email" | "phone" | "number" | "multiline" | "totp"
        | "reference" => v.is_string(),
        // An empty string means "not set" (fresh template items).
        "date" => str_of(v).is_some_and(|s| s.is_empty() || valid_date(&s)),
        "monthYear" => str_of(v).is_some_and(|s| s.is_empty() || valid_month_year(&s)),
        "boolean" => v.is_boolean(),
        "select" => v.is_string() && f.options.is_some(),
        "address" => v.as_object().is_some_and(|o| {
            o.len() == 5
                && ["street", "city", "postalCode", "region", "country"]
                    .iter()
                    .all(|k| o.get(*k).is_some_and(Value::is_string))
        }),
        // `certificate` (an OpenSSH certificate of the key) is optional.
        "sshKey" => v.as_object().is_some_and(|o| {
            o.len() == 5 + usize::from(o.contains_key("certificate"))
                && o.get("certificate").is_none_or(Value::is_string)
                && o.get("privateKey")
                    .is_some_and(|p| p.is_string() || p.is_null())
                && ["publicKey", "fingerprint", "keyType", "comment"]
                    .iter()
                    .all(|k| o.get(*k).is_some_and(Value::is_string))
        }),
        "passkey" => v.as_object().is_some_and(valid_passkey),
        _ => true, // unknown types are preserved, never rejected
    }
}

/// A WebAuthn credential the extension created; ES256 only. Keys beyond the
/// required ones (later WebAuthn fields) are allowed and kept.
fn valid_passkey(o: &Map<String, Value>) -> bool {
    let s = |k: &str| o.get(k).and_then(Value::as_str);
    let id = |k: &str| s(k).is_some_and(|x| URL_SAFE_NO_PAD.decode(x).is_ok_and(|b| !b.is_empty()));
    // The DER of the private key is wiped once checked.
    let key = s("privateKey")
        .and_then(|k| STANDARD.decode(k).ok())
        .map(Zeroizing::new)
        .is_some_and(|der| p256::SecretKey::from_pkcs8_der(&der).is_ok());
    id("credentialId")
        && id("userHandle")
        && s("rpId").is_some_and(|x| !x.is_empty())
        && s("userName").is_some()
        && s("userDisplayName").is_some()
        && key
        && o.get("algorithm").and_then(Value::as_i64) == Some(-7)
        && o.get("signCount")
            .and_then(Value::as_u64)
            .is_some_and(|n| n <= u64::from(u32::MAX))
        && s("createdAt").is_some_and(valid_timestamp)
        && o.get("discoverable").is_some_and(Value::is_boolean)
}

fn digits(s: &str) -> Option<u32> {
    s.bytes()
        .all(|b| b.is_ascii_digit())
        .then(|| s.parse().ok())
        .flatten()
}

fn valid_month_year(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 7
        && b[4] == b'-'
        && digits(&s[..4]).is_some()
        && digits(&s[5..]).is_some_and(|m| (1..=12).contains(&m))
}

fn valid_date(s: &str) -> bool {
    if s.len() != 10 || s.as_bytes()[7] != b'-' || !valid_month_year(&s[..7]) {
        return false;
    }
    let (y, m) = (digits(&s[..4]).unwrap(), digits(&s[5..7]).unwrap());
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let max = match m {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    digits(&s[8..]).is_some_and(|d| (1..=max).contains(&d))
}

/// RFC 3339 date-time: `2026-12-11T10:00:00(.123)?(Z|+01:00)`.
fn valid_timestamp(s: &str) -> bool {
    let b = s.as_bytes();
    let num =
        |t: &str, i: usize, max: u32| t.get(i..i + 2).and_then(digits).is_some_and(|n| n <= max);
    let time = b.len() >= 20
        && s.get(..10).is_some_and(valid_date)
        && matches!(b[10], b'T' | b't')
        && (b[13], b[16]) == (b':', b':')
        && num(s, 11, 23)
        && num(s, 14, 59)
        && num(s, 17, 60);
    if !time {
        return false;
    }
    let mut zone = &s[19..];
    if let Some(frac) = zone.strip_prefix('.') {
        let n = frac.bytes().take_while(u8::is_ascii_digit).count();
        if n == 0 {
            return false;
        }
        zone = &frac[n..];
    }
    let z = zone.as_bytes();
    matches!(zone, "Z" | "z")
        || (z.len() == 6
            && matches!(z[0], b'+' | b'-')
            && z[3] == b':'
            && num(zone, 1, 23)
            && num(zone, 4, 59))
}
