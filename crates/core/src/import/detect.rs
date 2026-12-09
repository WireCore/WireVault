use serde::Serialize;
use serde_json::Value;

use super::csv;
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

pub fn detect(file: &[u8]) -> Result<Detected, CoreError> {
    let text = csv::text(file)?;
    if text.trim_start().starts_with('{') {
        let v: Value = serde_json::from_str(text).map_err(|_| CoreError::ImportFormat(None))?;
        if v["format"] == "wirevault-export" {
            return Ok(Detected::WireVault);
        }
        if v["items"].is_array() || v["data"].is_string() {
            return Ok(Detected::BitwardenJson {
                password_protected: v["encrypted"] == true && v["passwordProtected"] == true,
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
