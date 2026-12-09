use serde::de::{IgnoredAny, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{MAX_ITEMS, csv};
use crate::CoreError;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Detected {
    WireVault,
    #[serde(rename_all = "camelCase")]
    BitwardenJson {
        password_protected: bool,
    },
    BitwardenCsv,
    ChromeCsv,
    FirefoxCsv,
    GenericCsv {
        headers: Vec<String>,
        delimiter: char,
    },
}

const TOO_MANY: &str = "too many elements";

/// Array that is only counted, never stored; fails as soon as it exceeds `MAX_ITEMS`.
struct Counted;

impl<'de> Deserialize<'de> for Counted {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Counted;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("an array")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Counted, A::Error> {
                let mut n = 0;
                while seq.next_element::<IgnoredAny>()?.is_some() {
                    n += 1;
                    if n > MAX_ITEMS {
                        return Err(serde::de::Error::custom(TOO_MANY));
                    }
                }
                Ok(Counted)
            }
        }
        d.deserialize_seq(V)
    }
}

/// The top-level keys that decide the format, read without building the item tree.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Probe {
    format: Option<Value>,
    items: Option<Counted>,
    #[allow(dead_code)] // only read to enforce the count limit
    folders: Option<Counted>,
    data: Option<Value>,
    encrypted: Option<Value>,
    password_protected: Option<Value>,
}

/// Rejects hostile JSON (more than `MAX_ITEMS` items or folders) before it is parsed.
pub(crate) fn probe(text: &str) -> Result<Probe, CoreError> {
    serde_json::from_str(text).map_err(|e| {
        if e.to_string().contains(TOO_MANY) {
            CoreError::ImportTooLarge
        } else {
            CoreError::ImportFormat(None)
        }
    })
}

pub fn detect(file: &[u8]) -> Result<Detected, CoreError> {
    let text = csv::text(file)?;
    if text.trim_start().starts_with('{') {
        let p = probe(text)?;
        if p.format == Some(Value::from("wirevault-export")) {
            return Ok(Detected::WireVault);
        }
        if p.items.is_some() || p.data.as_ref().is_some_and(Value::is_string) {
            return Ok(Detected::BitwardenJson {
                password_protected: p.encrypted == Some(Value::Bool(true))
                    && p.password_protected == Some(Value::Bool(true)),
            });
        }
        return Err(CoreError::ImportFormat(None));
    }
    let mut r = csv::Reader::new(text);
    let headers = r.next_record()?.ok_or(CoreError::ImportFormat(None))?;
    let has = |cols: &[&str]| {
        cols.iter()
            .all(|c| headers.iter().any(|h| h.trim().eq_ignore_ascii_case(c)))
    };
    if has(&[
        "folder",
        "favorite",
        "type",
        "name",
        "login_uri",
        "login_username",
        "login_password",
    ]) {
        Ok(Detected::BitwardenCsv)
    } else if has(&["url", "username", "password", "httpRealm", "guid"]) {
        Ok(Detected::FirefoxCsv)
    } else if has(&["name", "url", "username", "password"]) {
        Ok(Detected::ChromeCsv)
    } else if headers.len() >= 2 {
        Ok(Detected::GenericCsv {
            headers,
            delimiter: r.delim() as char,
        })
    } else {
        Err(CoreError::ImportFormat(None))
    }
}
