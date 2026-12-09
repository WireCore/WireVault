use serde::Deserialize;

use std::collections::HashSet;

use super::{ImportResult, clamp_folder, login, plain, push_folder};
use crate::CoreError;

/// Column indices (0-based) of the source file; `None` leaves the field empty.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CsvMapping {
    pub title: Option<usize>,
    pub username: Option<usize>,
    pub password: Option<usize>,
    pub url: Option<usize>,
    pub totp: Option<usize>,
    pub notes: Option<usize>,
    pub folder: Option<usize>,
}

pub(crate) fn import(file: &[u8], mapping: Option<&CsvMapping>) -> Result<ImportResult, CoreError> {
    let m = mapping.ok_or(CoreError::ImportFormat(None))?;
    let (header, rows) = super::csv::read_all(super::csv::text(file)?)?;
    let cols = [
        m.title, m.username, m.password, m.url, m.totp, m.notes, m.folder,
    ];
    if cols.iter().flatten().any(|&c| c >= header.len()) {
        return Err(CoreError::ImportFormat(None));
    }
    let mut out = ImportResult {
        folders: vec![],
        items: vec![],
        warnings: vec![],
    };
    let mut ids = super::Ids::new()?;
    let mut seen = HashSet::new();
    for (n, rec) in rows {
        let get = |c: Option<usize>| c.and_then(|i| rec.get(i)).map_or("", |s| s.as_str());
        let item = login(
            &mut ids,
            get(m.title),
            get(m.username),
            get(m.password),
            &[get(m.url)],
            get(m.totp),
            get(m.notes),
        );
        if let Some(item) = super::finish(item, n, &mut out.warnings)? {
            let folder = clamp_folder(get(m.folder), n, &mut out.warnings);
            push_folder(&mut out.folders, &mut seen, &folder);
            out.items.push(plain(item, &folder, false, None));
        }
    }
    Ok(out)
}
