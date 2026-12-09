use super::{ImportResult, ImportedItem, MAX_ITEMS};
use crate::CoreError;
use crate::export::{folder_path, open_export};

pub(crate) fn import(file: &[u8], password: Option<&str>) -> Result<ImportResult, CoreError> {
    // No password cannot decrypt anything.
    let p = open_export(password.ok_or(CoreError::Decrypt)?, file)?;
    if p.items.len() > MAX_ITEMS {
        return Err(CoreError::ImportTooLarge);
    }
    let mut folders = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for f in &p.folders {
        super::push_folder(
            &mut folders,
            &mut seen,
            &folder_path(&p.folders, Some(&f.id)),
        );
    }
    let items = p
        .items
        .into_iter()
        .map(|e| {
            let folder = folder_path(&p.folders, e.folder_id.as_deref());
            ImportedItem {
                folder: (!folder.is_empty()).then_some(folder),
                tags: e.tags,
                favorite: e.favorite,
                trashed: e.trashed,
                history: e.history.into_iter().map(|h| h.item).collect(),
                created_at: Some(e.created_at),
                item: e.item,
            }
        })
        .collect();
    Ok(ImportResult {
        folders,
        items,
        warnings: vec![],
    })
}
