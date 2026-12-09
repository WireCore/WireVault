//! Chrome/Edge (`name,url,username,password,note`) and Firefox exports.

use super::{ImportResult, login, plain};
use crate::CoreError;

/// The columns differ only by presence (Firefox has no name/note), so one reader fits both.
pub(crate) fn import(file: &[u8]) -> Result<ImportResult, CoreError> {
    let (header, rows) = super::csv::read_all(super::csv::text(file)?)?;
    let col = |n: &str| header.iter().position(|h| h.trim().eq_ignore_ascii_case(n));
    let (name, url, user, pass, note) = (
        col("name"),
        col("url"),
        col("username"),
        col("password"),
        col("note"),
    );
    let mut out = ImportResult {
        folders: vec![],
        items: vec![],
        warnings: vec![],
    };
    let mut ids = super::Ids::new()?;
    for (n, rec) in rows {
        let get = |c: Option<usize>| c.and_then(|i| rec.get(i)).map_or("", String::as_str);
        let item = login(
            &mut ids,
            get(name),
            get(user),
            get(pass),
            &[get(url)],
            "",
            get(note),
        );
        if let Some(item) = super::finish(item, n, &mut out.warnings)? {
            out.items.push(plain(item, "", false, None));
        }
    }
    Ok(out)
}
