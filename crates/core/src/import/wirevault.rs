use std::collections::{HashMap, HashSet};

use super::{
    ImportResult, ImportWarning, ImportedItem, MAX_FOLDER_DEPTH, MAX_FOLDER_NAME, MAX_ITEMS,
    clamp_folder,
};
use crate::CoreError;
use crate::export::{ExportFolder, ExportPayload, FolderIndex, open_export, open_export_with_key};

pub(crate) fn import(file: &[u8], password: Option<&str>) -> Result<ImportResult, CoreError> {
    // No password cannot decrypt anything.
    convert(open_export(password.ok_or(CoreError::Decrypt)?, file)?)
}

/// The export file of a ZIP container, with its key from
/// [`crate::export::open_export_key`]; the attachments stay listed.
pub fn import_with_key(key: &[u8; 32], file: &[u8]) -> Result<ImportResult, CoreError> {
    convert(open_export_with_key(key, file)?)
}

fn convert(p: ExportPayload) -> Result<ImportResult, CoreError> {
    if p.items.len() > MAX_ITEMS {
        return Err(CoreError::ImportTooLarge);
    }
    if p.folders.len() > MAX_ITEMS {
        return Err(CoreError::ImportTooLarge);
    }
    // Names are clamped first, then every folder's path is built once (bounded) and
    // cloned per item.
    let mut warnings = Vec::new();
    let clamped: Vec<ExportFolder> = p
        .folders
        .iter()
        .enumerate()
        .map(|(n, f)| ExportFolder {
            name: clamp_name(&f.name, n + 1, &mut warnings),
            ..f.clone()
        })
        .collect();
    let index = FolderIndex::new(&clamped);
    // Paths are built per level, so deep chains would grow quadratically: refuse them.
    let mut paths: HashMap<&str, String> = HashMap::new();
    let mut folders = Vec::new();
    let mut seen = HashSet::new();
    for (n, f) in clamped.iter().enumerate() {
        let full = index
            .path(Some(&f.id), MAX_FOLDER_DEPTH)
            .ok_or(CoreError::ImportTooLarge)?;
        let path = clamp_folder(&full, n + 1, &mut warnings).into_owned();
        super::push_folder(&mut folders, &mut seen, &path);
        paths.insert(&f.id, path);
    }
    let items = p
        .items
        .into_iter()
        .map(|e| {
            let folder = e.folder_id.as_deref().and_then(|id| paths.get(id)).cloned();
            Ok(ImportedItem {
                folder: folder.filter(|f| !f.is_empty()),
                tags: e.tags,
                favorite: e.favorite,
                trashed: e.trashed,
                history: e.history.into_iter().map(|h| h.item).collect(),
                created_at: Some(e.created_at),
                attachments: e.attachments,
                files: vec![],
                item: e.item,
            })
        })
        .collect::<Result<Vec<_>, CoreError>>()?;
    Ok(ImportResult {
        folders,
        items,
        warnings,
    })
}

/// A single folder name cut to 200 chars (WireVault names may contain `/`).
fn clamp_name(name: &str, idx: usize, warnings: &mut Vec<ImportWarning>) -> String {
    match name.char_indices().nth(MAX_FOLDER_NAME) {
        None => name.to_string(),
        Some((i, _)) => {
            warnings.push(ImportWarning {
                row_or_index: idx,
                code: "FOLDER_TRUNCATED".into(),
                detail: String::new(),
            });
            name[..i].to_string()
        }
    }
}
