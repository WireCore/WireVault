//! Records of a data vault (custom item templates and collections) and the
//! items of custom types: creation, reconciliation with a newer template,
//! type change and required fields.

use super::template::empty_value;
use super::{Field, Item, MAX_JSON_BYTES, MAX_VALUE_CHARS, Section, new_item};
use crate::CoreError;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;

/// Field types a template may use (`FIELD_TYPES` of the web editor).
const TEMPLATE_FIELD_TYPES: [&str; 15] = [
    "text",
    "concealed",
    "url",
    "email",
    "phone",
    "number",
    "multiline",
    "totp",
    "reference",
    "date",
    "monthYear",
    "boolean",
    "select",
    "address",
    "sshKey",
];
const MAX_TEMPLATE_SECTIONS: usize = 20;
const MAX_TEMPLATE_FIELDS: usize = 100;
const MAX_VAULT_FOLDERS: usize = 1000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum DataRecord {
    Template(TemplateDef),
    Collection(CollectionDef),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateDef {
    pub name: String,
    pub icon: String,
    pub version: u32,
    pub sections: Vec<TemplateDefSection>,
    /// Unknown keys of later clients, preserved verbatim.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateDefSection {
    pub id: String,
    pub label: Option<String>,
    pub fields: Vec<TemplateDefField>,
    /// Unknown keys of later clients, preserved verbatim.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateDefField {
    pub id: String,
    pub r#type: String,
    pub label: String,
    pub role: Option<String>,
    pub required: bool,
    pub default: Option<Value>,
    pub options: Option<Vec<String>>,
    /// Unknown keys of later clients, preserved verbatim.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionDef {
    pub name: String,
    /// The collection it lies in; absent at the top level.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    /// Unknown keys of later clients, preserved verbatim.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The folder tree of a vault, sealed with its vault key.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VaultFolders {
    pub folders: Vec<VaultFolder>,
    /// Unknown keys of later clients, preserved verbatim.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultFolder {
    pub id: String,
    /// `None` at the top level.
    pub parent_id: Option<String>,
    pub name: String,
    /// Unknown keys of later clients, preserved verbatim.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The type an item changes to.
#[derive(Debug, Clone, Copy)]
pub enum Target<'a> {
    Builtin(&'a str),
    Custom { id: &'a str, def: &'a TemplateDef },
}

/// Parses and validates a data record; more than 192 KiB is `ItemTooLarge`,
/// anything else outside the format `ItemInvalid`.
pub fn parse_data_record(json: &[u8]) -> Result<DataRecord, CoreError> {
    if json.len() > MAX_JSON_BYTES {
        return Err(CoreError::ItemTooLarge);
    }
    let r: DataRecord = serde_json::from_slice(json).map_err(|_| CoreError::ItemInvalid)?;
    validate(&r)?;
    Ok(r)
}

pub fn data_record_to_json(r: &DataRecord) -> Result<Vec<u8>, CoreError> {
    let bytes = serde_json::to_vec(r).map_err(|_| CoreError::ItemInvalid)?;
    if bytes.len() > MAX_JSON_BYTES {
        return Err(CoreError::ItemTooLarge);
    }
    validate(r)?;
    Ok(bytes)
}

/// Parses and validates a folder tree; anything outside the format is
/// `ItemInvalid`.
pub fn parse_vault_folders(json: &[u8]) -> Result<VaultFolders, CoreError> {
    let t: VaultFolders = serde_json::from_slice(json).map_err(|_| CoreError::ItemInvalid)?;
    validate_vault_folders(&t)?;
    Ok(t)
}

pub fn vault_folders_to_json(t: &VaultFolders) -> Result<Vec<u8>, CoreError> {
    validate_vault_folders(t)?;
    serde_json::to_vec(t).map_err(|_| CoreError::ItemInvalid)
}

/// Depth, missing parents and circles are left to the clients: a circle that
/// someone else wrote must not make the tree unreadable.
fn validate_vault_folders(t: &VaultFolders) -> Result<(), CoreError> {
    let mut ids = HashSet::new();
    let valid = t.folders.len() <= MAX_VAULT_FOLDERS
        && t.folders.iter().all(|f| {
            chars(&f.id, 64)
                && ids.insert(f.id.as_str())
                && valid_parent(&f.parent_id)
                && chars(&f.name, 200)
        });
    valid.then_some(()).ok_or(CoreError::ItemInvalid)
}

fn valid_parent(id: &Option<String>) -> bool {
    id.as_deref().is_none_or(|id| chars(id, 64))
}

fn chars(s: &str, max: usize) -> bool {
    (1..=max).contains(&s.chars().count())
}

fn validate(r: &DataRecord) -> Result<(), CoreError> {
    match r {
        DataRecord::Collection(c) => (chars(&c.name, 100) && valid_parent(&c.parent_id))
            .then_some(())
            .ok_or(CoreError::ItemInvalid),
        DataRecord::Template(t) => validate_template(t),
    }
}

/// The checks of a stored template, for callers that got a `TemplateDef` from
/// elsewhere (the wasm binding): a default longer than a field value may be is
/// `ItemTooLarge` (every new item would be), anything else `ItemInvalid`.
pub fn validate_template(t: &TemplateDef) -> Result<(), CoreError> {
    let too_long = t
        .sections
        .iter()
        .flat_map(|s| &s.fields)
        .filter_map(|f| f.default.as_ref()?.as_str())
        .any(|d| d.chars().count() > MAX_VALUE_CHARS);
    if too_long {
        return Err(CoreError::ItemTooLarge);
    }
    valid_template(t)
        .then_some(())
        .ok_or(CoreError::ItemInvalid)
}

fn valid_template(t: &TemplateDef) -> bool {
    let fields: usize = t.sections.iter().map(|s| s.fields.len()).sum();
    if !chars(&t.name, 100)
        || !chars(&t.icon, 32)
        || !t
            .icon
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        || t.version < 1
        || t.sections.len() > MAX_TEMPLATE_SECTIONS
        || fields > MAX_TEMPLATE_FIELDS
    {
        return false;
    }
    // One namespace for section and field ids, as in the item.
    let mut ids = HashSet::new();
    for s in &t.sections {
        if !chars(&s.id, 64)
            || !ids.insert(s.id.as_str())
            || s.label.as_deref().is_some_and(|l| !chars(l, 200))
        {
            return false;
        }
        for f in &s.fields {
            if !chars(&f.id, 64) || !ids.insert(f.id.as_str()) || !valid_field(f) {
                return false;
            }
        }
    }
    true
}

fn valid_field(f: &TemplateDefField) -> bool {
    let t = f.r#type.as_str();
    let role = match f.role.as_deref() {
        None => true,
        Some("username") => matches!(t, "text" | "email"),
        Some("password") => t == "concealed",
        Some(_) => false,
    };
    let options = match &f.options {
        None => t != "select",
        Some(o) => t == "select" && (1..=50).contains(&o.len()) && o.iter().all(|x| chars(x, 200)),
    };
    let default = match (&f.default, t) {
        (None, _) => true,
        (Some(Value::String(_)), "text" | "url" | "email" | "phone" | "number" | "multiline") => {
            true
        }
        (Some(Value::String(s)), "select") => f.options.as_ref().is_some_and(|o| o.contains(s)),
        (Some(Value::Bool(_)), "boolean") => true,
        _ => false,
    };
    TEMPLATE_FIELD_TYPES.contains(&t) && chars(&f.label, 200) && role && options && default
}

fn field_from(tf: &TemplateDefField) -> Field {
    Field {
        id: tf.id.clone(),
        r#type: tf.r#type.clone(),
        role: tf.role.clone(),
        label: Some(tf.label.clone()),
        value: Some(
            tf.default
                .clone()
                .unwrap_or_else(|| empty_value(&tf.r#type)),
        ),
        options: tf.options.clone(),
        r#match: None,
        extra: Map::new(),
    }
}

fn section_from(ts: &TemplateDefSection, fields: Vec<Field>) -> Section {
    Section {
        id: ts.id.clone(),
        label: ts.label.clone(),
        fields,
        extra: Map::new(),
    }
}

fn all_ids(item: &Item) -> HashSet<String> {
    item.sections
        .iter()
        .flat_map(|s| std::iter::once(&s.id).chain(s.fields.iter().map(|f| &f.id)))
        .cloned()
        .collect()
}

/// A new item of the custom type `t:<template_id>`; the fields carry the
/// template's ids and labels and its defaults (or the empty value).
pub fn new_item_from_template(template_id: &str, t: &TemplateDef) -> Item {
    Item {
        r#type: format!("t:{template_id}"),
        template_version: t.version,
        title: String::new(),
        sections: t
            .sections
            .iter()
            .map(|s| section_from(s, s.fields.iter().map(field_from).collect()))
            .collect(),
        extra: Map::new(),
    }
}

/// Brings an item of a custom type up to its (newer) template: missing
/// template fields are added, same-type fields take the template's label and
/// options, nothing is removed or retyped. The caller makes sure that `t` is
/// the template of the item; an item that is no custom type comes back as is.
pub fn reconcile(item: &Item, t: &TemplateDef) -> Item {
    let mut out = item.clone();
    if !item.r#type.starts_with("t:") {
        return out;
    }
    out.template_version = t.version;
    let mut taken = all_ids(item);
    // New sections and fields go right after their template predecessor.
    let mut spos = 0;
    for ts in &t.sections {
        let si = match out.sections.iter().position(|s| s.id == ts.id) {
            Some(i) => i,
            // The id names a field of the item: nowhere to put these fields.
            None if taken.contains(&ts.id) => continue,
            None => {
                taken.insert(ts.id.clone());
                out.sections.insert(spos, section_from(ts, Vec::new()));
                spos
            }
        };
        spos = si + 1;
        let mut pos = 0;
        for tf in &ts.fields {
            if let Some(i) = out.sections[si].fields.iter().position(|f| f.id == tf.id) {
                pos = i + 1;
            } else if taken.insert(tf.id.clone()) {
                out.sections[si].fields.insert(pos, field_from(tf));
                pos += 1;
            }
            // else: the field lives in another section of the item.
        }
    }
    let defs: Vec<&TemplateDefField> = t.sections.iter().flat_map(|s| &s.fields).collect();
    for f in out.sections.iter_mut().flat_map(|s| &mut s.fields) {
        if let Some(tf) = defs.iter().find(|d| d.id == f.id && d.r#type == f.r#type) {
            f.label = Some(tf.label.clone());
            f.options = tf.options.clone();
        }
    }
    out
}

/// The label a field is matched by; built-in fields have none and go by id.
fn match_label(f: &Field) -> String {
    f.label.as_deref().unwrap_or(&f.id).to_lowercase()
}

/// `<base>`, else `<base>-2`, `<base>-3` …, whichever is free; marks it taken.
fn unique_id(base: &str, taken: &mut HashSet<String>) -> String {
    let id = (1..)
        .map(|n| match n {
            1 => base.to_string(),
            n => format!("{base}-{n}"),
        })
        .find(|id| !taken.contains(id))
        .expect("an unbounded range always has a free id");
    taken.insert(id.clone());
    id
}

/// Nothing entered: no value, `""`, or an object of nothing else. A boolean
/// or number is never blank.
fn is_blank(f: &Field) -> bool {
    match &f.value {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.is_empty(),
        Some(Value::Object(o)) => o
            .values()
            .all(|v| v.is_null() || v.as_str().is_some_and(str::is_empty)),
        Some(_) => false,
    }
}

/// The item as a new item of `target`, with the title, unknown keys and the
/// values of matching fields; the other fields move to a section `other`,
/// blank ones are left behind.
/// Unknown keys of a matched field and its `match` mode come along; a key the
/// target field has already stays the target's. An unknown built-in type is
/// `ItemInvalid`.
pub fn change_type(item: &Item, target: Target) -> Result<Item, CoreError> {
    let mut out = match target {
        Target::Builtin(t) => new_item(t)?,
        Target::Custom { id, def } => new_item_from_template(id, def),
    };
    out.title = item.title.clone();
    out.extra = item.extra.clone();
    let source: Vec<&Field> = item.sections.iter().flat_map(|s| &s.fields).collect();
    let mut used = vec![false; source.len()];
    let mut matched = HashSet::new();
    let rules: [fn(&Field, &Field) -> bool; 3] = [
        |s, t| s.id == t.id,
        |s, t| s.role.is_some() && s.role == t.role,
        |s, t| match_label(s) == match_label(t),
    ];
    for rule in rules {
        for tf in out.sections.iter_mut().flat_map(|s| &mut s.fields) {
            if matched.contains(&tf.id) {
                continue;
            }
            let hit = (0..source.len())
                .find(|&i| !used[i] && source[i].r#type == tf.r#type && rule(source[i], tf));
            if let Some(i) = hit {
                used[i] = true;
                tf.value = source[i].value.clone();
                for (key, value) in &source[i].extra {
                    tf.extra.entry(key).or_insert_with(|| value.clone());
                }
                tf.r#match = source[i].r#match;
                matched.insert(tf.id.clone());
            }
        }
    }
    let mut taken = all_ids(&out);
    let other_id = unique_id("other", &mut taken);
    let rest: Vec<Field> = source
        .iter()
        .zip(&used)
        .filter(|(f, used)| !**used && !is_blank(f))
        .map(|(f, _)| Field {
            id: unique_id(&f.id, &mut taken),
            role: None,
            label: Some(f.label.clone().unwrap_or_else(|| f.id.clone())),
            ..(*f).clone()
        })
        .collect();
    if !rest.is_empty() {
        out.sections.push(Section {
            id: other_id,
            label: None,
            fields: rest,
            extra: Map::new(),
        });
    }
    Ok(out)
}

/// Ids of the required template fields whose value in the item is empty:
/// missing, `null`, `""`, an address whose parts are all `""` or an SSH key
/// without public key. A boolean is never empty. Template fields `reconcile`
/// could not add (their id, or their section's, is taken by the item) are
/// skipped: the user cannot fill them.
pub fn missing_required(item: &Item, t: &TemplateDef) -> Vec<String> {
    let fields: Vec<&Field> = item.sections.iter().flat_map(|s| &s.fields).collect();
    let taken_by_field = |id: &str| fields.iter().any(|f| f.id == id);
    let taken_by_section = |id: &str| item.sections.iter().any(|s| s.id == id);
    t.sections
        .iter()
        .filter(|s| taken_by_section(&s.id) || !taken_by_field(&s.id))
        .flat_map(|s| &s.fields)
        .filter(|tf| tf.required)
        .filter(|tf| taken_by_field(&tf.id) || !taken_by_section(&tf.id))
        .filter(|tf| {
            let field = fields.iter().find(|f| f.id == tf.id);
            match field.map(|f| (f.r#type.as_str(), f.value.as_ref())) {
                None | Some((_, None | Some(Value::Null))) => true,
                Some((_, Some(Value::String(s)))) => s.is_empty(),
                Some(("address", Some(Value::Object(o)))) => {
                    o.values().all(|v| v.as_str() == Some(""))
                }
                Some(("sshKey", Some(Value::Object(o)))) => o
                    .get("publicKey")
                    .and_then(Value::as_str)
                    .is_none_or(str::is_empty),
                Some(_) => false,
            }
        })
        .map(|tf| tf.id.clone())
        .collect()
}
