//! Three-way merge on title, type, sections (by id) and fields (by id).

use super::{Field, Item, Section};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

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

/// Unknown keys: each key is merged like a scalar, no conflict reporting.
fn merge_extra(
    base: &Map<String, Value>,
    mine: &Map<String, Value>,
    theirs: &Map<String, Value>,
) -> Map<String, Value> {
    let keys: HashSet<&String> = base
        .keys()
        .chain(mine.keys())
        .chain(theirs.keys())
        .collect();
    let mut out = Map::new();
    for k in keys {
        let (v, _) = pick(
            &base.get(k).cloned(),
            &mine.get(k).cloned(),
            &theirs.get(k).cloned(),
        );
        if let Some(v) = v {
            out.insert(k.clone(), v);
        }
    }
    out
}

/// Merges sections by id: theirs' order first, then mine's additional ones.
/// Fields are merged separately (see `merge_fields`), so they are left empty here.
fn merge_sections(
    base: &Item,
    mine: &Item,
    theirs: &Item,
    conflicts: &mut Vec<String>,
) -> Vec<Section> {
    let find = |i: &'_ Item, k: &str| i.sections.iter().find(|s| s.id == k).cloned();
    let keys = theirs.sections.iter().map(|s| &s.id).chain(
        mine.sections
            .iter()
            .map(|s| &s.id)
            .filter(|k| find(theirs, k).is_none()),
    );
    let mut out = Vec::new();
    for k in keys {
        let b = find(base, k);
        let mut s = match (find(mine, k), find(theirs, k)) {
            (Some(m), Some(t)) => {
                let empty = Section {
                    id: k.clone(),
                    label: None,
                    fields: vec![],
                    extra: Map::new(),
                };
                let b = b.as_ref().unwrap_or(&empty);
                let (label, c) = pick(&b.label, &m.label, &t.label);
                if c {
                    conflicts.push(k.clone());
                }
                Section {
                    id: k.clone(),
                    label,
                    fields: vec![],
                    extra: merge_extra(&b.extra, &m.extra, &t.extra),
                }
            }
            // One side deleted: the deletion only wins over an unchanged section.
            (Some(x), None) | (None, Some(x)) if b.as_ref() != Some(&x) => x,
            _ => continue,
        };
        s.fields.clear();
        out.push(s);
    }
    out
}

/// Merges all fields by id, independent of the section they sit in, so a moved
/// field appears exactly once: in theirs' section if theirs moved it, else in mine's.
fn merge_fields(
    base: &Item,
    mine: &Item,
    theirs: &Item,
    sections: &mut [Section],
    conflicts: &mut Vec<String>,
) {
    let index = |i: &'_ Item| -> HashMap<String, (String, Field)> {
        i.sections
            .iter()
            .flat_map(|s| {
                s.fields
                    .iter()
                    .map(move |f| (f.id.clone(), (s.id.clone(), f.clone())))
            })
            .collect()
    };
    let (bi, mi, ti) = (index(base), index(mine), index(theirs));
    let mut resolved: HashMap<&str, (&str, Field)> = HashMap::new();
    let ids = ti.keys().chain(mi.keys().filter(|k| !ti.contains_key(*k)));
    for id in ids {
        let b = bi.get(id);
        match (mi.get(id), ti.get(id)) {
            (Some((ms, m)), Some((ts, t))) => {
                // A field added on both sides has no base: compare as absent.
                let (f, c) = pick(&b.map(|x| &x.1), &Some(m), &Some(t));
                let f = f.unwrap_or(m).clone();
                if c {
                    conflicts.push(id.clone());
                }
                let sec = if b.map(|x| &x.0) != Some(ts) { ts } else { ms };
                resolved.insert(id, (sec, f));
            }
            // One side deleted: the deletion only wins over an unchanged field.
            (Some((s, x)), None) | (None, Some((s, x))) if b.map(|y| &y.1) != Some(x) => {
                resolved.insert(id, (s, x.clone()));
            }
            _ => {}
        }
    }
    let mut seen = HashSet::new();
    #[allow(clippy::collapsible_if)] // collapsing would insert into `seen` for every field
    for s in sections {
        let from = |i: &'_ Item| {
            i.sections
                .iter()
                .find(|x| x.id == s.id)
                .map(|x| x.fields.clone())
                .unwrap_or_default()
        };
        for f in from(theirs).into_iter().chain(from(mine)) {
            let here = resolved.get(f.id.as_str()).filter(|(sec, _)| *sec == s.id);
            if let Some((_, merged)) = here {
                if seen.insert(f.id.clone()) {
                    s.fields.push(merged.clone());
                }
            }
        }
    }
}

pub fn merge(base: &Item, mine: &Item, theirs: &Item) -> MergeResult {
    let mut conflicts = Vec::new();
    let (title, c) = pick(&base.title, &mine.title, &theirs.title);
    if c {
        conflicts.push("title".to_string());
    }
    let (r#type, c) = pick(&base.r#type, &mine.r#type, &theirs.r#type);
    if c {
        conflicts.push("type".to_string());
    }
    let (template_version, _) = pick(
        &base.template_version,
        &mine.template_version,
        &theirs.template_version,
    );
    let mut sections = merge_sections(base, mine, theirs, &mut conflicts);
    merge_fields(base, mine, theirs, &mut sections, &mut conflicts);
    // The order must not depend on how the sides are laid out.
    conflicts.sort();
    MergeResult {
        item: Item {
            r#type,
            template_version,
            title,
            sections,
            extra: merge_extra(&base.extra, &mine.extra, &theirs.extra),
        },
        conflicts,
    }
}
