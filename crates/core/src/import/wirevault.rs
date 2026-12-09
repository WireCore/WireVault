use super::{ImportResult, ImportedItem, MAX_FOLDER_DEPTH, MAX_ITEMS};
use crate::CoreError;
use crate::export::{FolderIndex, open_export};

pub(crate) fn import(file: &[u8], password: Option<&str>) -> Result<ImportResult, CoreError> {
    // No password cannot decrypt anything.
    let p = open_export(password.ok_or(CoreError::Decrypt)?, file)?;
    if p.items.len() > MAX_ITEMS {
        return Err(CoreError::ImportTooLarge);
    }
    if p.folders.len() > MAX_ITEMS {
        return Err(CoreError::ImportTooLarge);
    }
    let index = FolderIndex::new(&p.folders);
    // Paths are built per level, so deep chains would grow quadratically: refuse them.
    let path = |id: Option<&str>| {
        index
            .path(id, MAX_FOLDER_DEPTH)
            .ok_or(CoreError::ImportTooLarge)
    };
    let mut folders = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for f in &p.folders {
        super::push_folder(&mut folders, &mut seen, &path(Some(&f.id))?);
    }
    let items = p
        .items
        .into_iter()
        .map(|e| {
            let folder = path(e.folder_id.as_deref())?;
            Ok(ImportedItem {
                folder: (!folder.is_empty()).then_some(folder),
                tags: e.tags,
                favorite: e.favorite,
                trashed: e.trashed,
                history: e.history.into_iter().map(|h| h.item).collect(),
                created_at: Some(e.created_at),
                item: e.item,
            })
        })
        .collect::<Result<Vec<_>, CoreError>>()?;
    Ok(ImportResult {
        folders,
        items,
        warnings: vec![],
    })
}
