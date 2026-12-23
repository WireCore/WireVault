use serde::de::{IgnoredAny, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};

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
    /// 1Password `.1pux`.
    OnePux,
    /// KeePass KDBX 4; needs the password and/or key file.
    Kdbx,
}

pub(crate) const TOO_MANY: &str = "too many elements";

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

/// A JSON value kept only when it is a bool or a short string; anything else
/// (including big strings, arrays and objects) is skipped without being built.
enum Scalar {
    Bool(bool),
    Str(String),
    Other,
}

impl Scalar {
    fn is(&self, s: &str) -> bool {
        matches!(self, Scalar::Str(v) if v == s)
    }
}

impl<'de> Deserialize<'de> for Scalar {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Scalar;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_bool<E>(self, v: bool) -> Result<Scalar, E> {
                Ok(Scalar::Bool(v))
            }
            fn visit_str<E>(self, v: &str) -> Result<Scalar, E> {
                // Only short strings matter (format names); a long one is just "a string".
                Ok(Scalar::Str(if v.len() <= 32 {
                    v.into()
                } else {
                    String::from("\0long")
                }))
            }
            fn visit_unit<E>(self) -> Result<Scalar, E> {
                Ok(Scalar::Other)
            }
            fn visit_i64<E>(self, _: i64) -> Result<Scalar, E> {
                Ok(Scalar::Other)
            }
            fn visit_u64<E>(self, _: u64) -> Result<Scalar, E> {
                Ok(Scalar::Other)
            }
            fn visit_f64<E>(self, _: f64) -> Result<Scalar, E> {
                Ok(Scalar::Other)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut s: A) -> Result<Scalar, A::Error> {
                while s.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Scalar::Other)
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut m: A) -> Result<Scalar, A::Error> {
                while m.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Scalar::Other)
            }
        }
        d.deserialize_any(V)
    }
}

/// The top-level keys that decide the format, read without building the item tree.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Probe {
    format: Option<Scalar>,
    items: Option<Counted>,
    #[allow(dead_code)] // only read to enforce the count limit
    folders: Option<Counted>,
    data: Option<Scalar>,
    encrypted: Option<Scalar>,
    password_protected: Option<Scalar>,
}

impl Probe {
    pub(crate) fn password_protected(&self) -> bool {
        matches!(self.encrypted, Some(Scalar::Bool(true)))
            && matches!(self.password_protected, Some(Scalar::Bool(true)))
    }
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
    if super::kdbx::is_keepass(file) {
        super::kdbx::check_version(file)?;
        return Ok(Detected::Kdbx);
    }
    if file.starts_with(b"PK\x03\x04") {
        super::onepux::open(file)?;
        return Ok(Detected::OnePux);
    }
    let text = csv::text(file)?;
    if text.trim_start().starts_with('{') {
        let p = probe(text)?;
        if p.format.as_ref().is_some_and(|f| f.is("wirevault-export")) {
            return Ok(Detected::WireVault);
        }
        if p.items.is_some() || matches!(p.data, Some(Scalar::Str(_))) {
            return Ok(Detected::BitwardenJson {
                password_protected: p.password_protected(),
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
