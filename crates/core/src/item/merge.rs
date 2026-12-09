//! Three-way merge on title, type, sections (by id) and fields (by id).

use super::{Item, Section};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MergeResult {
    pub item: Item,
    /// Ids (or `title` / `type`) changed differently on both sides; `mine` won.
    pub conflicts: Vec<String>,
}

/// One-sided change wins; both changed differently: mine wins, flagged.
fn pick<T: PartialEq + Clone>(base: &T, mine: &T, theirs: &T) -> (T, bool) {
    if mine == theirs || theirs == base {
        (mine.clone(), false)
    } else if mine == base {
        (theirs.clone(), false)
    } else {
        (mine.clone(), true)
    }
}

/// Merges id-keyed lists: theirs' order first, then mine's additional entries.
/// `both(base, mine, theirs)` merges an entry present on both sides; `base` is
/// `None` when both sides added it.
/// shortcut: a field moved between sections is treated as delete + add per section,
/// so it can end up twice; handle when the editor can move fields.
fn merge_keyed<T: Clone + PartialEq>(
    base: &[T],
    mine: &[T],
    theirs: &[T],
    id: fn(&T) -> &str,
    both: &mut dyn FnMut(Option<&T>, &T, &T) -> T,
) -> Vec<T> {
    let find = |list: &'_ [T], k: &str| list.iter().find(|x| id(x) == k).cloned();
    let keys = theirs
        .iter()
        .map(id)
        .chain(mine.iter().map(id).filter(|k| find(theirs, k).is_none()));
    let mut out = Vec::new();
    for k in keys {
        let b = find(base, k);
        match (find(mine, k), find(theirs, k)) {
            (Some(m), Some(t)) => out.push(both(b.as_ref(), &m, &t)),
            // One side deleted: the deletion only wins over an unchanged entry.
            (Some(x), None) | (None, Some(x)) if b.as_ref() != Some(&x) => out.push(x),
            _ => {}
        }
    }
    out
}

pub fn merge(base: &Item, mine: &Item, theirs: &Item) -> MergeResult {
    let mut conflicts = Vec::new();
    let mut flag = |(v, c): (_, bool), name: &str| {
        if c {
            conflicts.push(name.to_string());
        }
        v
    };
    let title = flag(pick(&base.title, &mine.title, &theirs.title), "title");
    let r#type = flag(pick(&base.r#type, &mine.r#type, &theirs.r#type), "type");
    let (template_version, _) = pick(
        &base.template_version,
        &mine.template_version,
        &theirs.template_version,
    );
    let mut conflicts_sections = Vec::new();
    let sections = merge_keyed(
        &base.sections,
        &mine.sections,
        &theirs.sections,
        |s| &s.id,
        &mut |b, m, t| {
            let empty = Section {
                id: m.id.clone(),
                label: None,
                fields: vec![],
            };
            let b = b.unwrap_or(&empty);
            let (label, c) = pick(&b.label, &m.label, &t.label);
            if c {
                conflicts_sections.push(m.id.clone());
            }
            let fields = merge_keyed(
                &b.fields,
                &m.fields,
                &t.fields,
                |f| &f.id,
                &mut |b, m, t| {
                    let (f, c) = pick(b.unwrap_or(m), m, t);
                    if c {
                        conflicts_sections.push(m.id.clone());
                    }
                    f
                },
            );
            Section {
                id: m.id.clone(),
                label,
                fields,
            }
        },
    );
    conflicts.extend(conflicts_sections);
    MergeResult {
        item: Item {
            r#type,
            template_version,
            title,
            sections,
        },
        conflicts,
    }
}
