//! `wirevault item list` and `wirevault item get wv://<vault>/<item>`.
//!
//! - `list`: per item its title, id, vault, type (unknown in the desktop
//!   mode, whose `list` does not name it) and field names; never a value.
//!   A table, or JSON with `--json`.
//! - `get`: the item's fields with their values by the field rules of
//!   `read`: a passkey never (no value), an SSH key's private key only with
//!   `--reveal-private`, in the desktop mode each value after approval in
//!   the app (a `totp` field as its current code, an SSH key as its public
//!   key only). Attachments by name, size and id, never their content
//!   (`item attachment get`); the desktop mode does not list them. Control
//!   characters in a value (terminal escape sequences: a Reverse Send note
//!   comes from a stranger) are shown escaped, as is, only with `--raw`.

use serde::Serialize;
use zeroize::Zeroizing;

use crate::api::Error;
use crate::attachment::{self, Listed};
use crate::config::Config;
use crate::desktop;
use crate::mode::Mode;
use crate::read::{self, Source};
use crate::reference::{self, Reference};
use crate::sync::{Vault, View};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    id: String,
    title: String,
    vault_id: String,
    /// `<org>/<vault>` for an org vault.
    vault: String,
    r#type: Option<String>,
    fields: Vec<Name>,
}

#[derive(Serialize)]
struct Name {
    id: String,
    label: Option<String>,
    r#type: String,
}

struct Got {
    row: Row,
    /// Per field of `row.fields`; `None` for a value never shown.
    values: Vec<Option<Zeroizing<String>>>,
    attachments: Vec<Listed>,
}

pub fn vault_name(org: Option<&str>, name: Option<&str>, id: &str) -> String {
    let name = name.unwrap_or(id);
    org.map_or_else(|| name.to_owned(), |org| format!("{org}/{name}"))
}

pub fn vault_of(view: &View, vault_id: &str) -> String {
    let vault: Option<&Vault> = view.vaults().iter().find(|v| v.id == vault_id);
    vault.map_or_else(
        || vault_id.to_owned(),
        |v| vault_name(v.org_name.as_deref(), v.name.as_deref(), &v.id),
    )
}

pub fn list(
    config: &Config,
    json: bool,
    insecure_http: bool,
    forced: Option<Mode>,
) -> Result<(), Error> {
    let rows: Vec<Row> = match read::source(config, insecure_http, forced)? {
        Source::Desktop(mut attached) => attached
            .list()?
            .into_iter()
            .map(|r| Row {
                vault: vault_name(r.org_name.as_deref(), r.vault_name.as_deref(), &r.vault_id),
                id: r.item_id,
                title: r.title,
                vault_id: r.vault_id,
                r#type: None,
                fields: r
                    .fields
                    .into_iter()
                    .map(|f| Name {
                        id: f.id,
                        label: f.label,
                        r#type: f.kind,
                    })
                    .collect(),
            })
            .collect(),
        Source::Vaults(view, _session) => {
            let mut rows = Vec::new();
            let mut skipped = 0;
            for vault in view.vaults() {
                for dto in view.items(&vault.id) {
                    let Ok(item) = view.open_item(&dto.id) else {
                        skipped += 1;
                        continue;
                    };
                    rows.push(row(&view, dto.id.clone(), vault.id.clone(), item));
                }
            }
            if skipped > 0 {
                eprintln!("note: {skipped} item(s) could not be opened and are not listed");
            }
            rows
        }
    };
    if json {
        return print(&serde_json::to_string_pretty(&rows).expect("rows serialize"));
    }
    let table: Vec<[String; 5]> = rows
        .iter()
        .map(|r| {
            [
                clean(&r.title),
                clean(&r.vault),
                r.r#type.clone().unwrap_or_else(|| "-".into()),
                clean(&r.id),
                clean(
                    &r.fields
                        .iter()
                        .map(|f| f.label.as_deref().unwrap_or(&f.id))
                        .collect::<Vec<_>>()
                        .join(", "),
                ),
            ]
        })
        .collect();
    let head = ["TITLE", "VAULT", "TYPE", "ID", "FIELDS"].map(String::from);
    let widths: Vec<usize> = (0..5)
        .map(|c| {
            std::iter::once(&head)
                .chain(&table)
                .map(|r| r[c].chars().count())
                .max()
                .unwrap_or(0)
        })
        .collect();
    let mut text = String::new();
    for r in std::iter::once(&head).chain(&table) {
        let cells: Vec<String> = (0..5)
            .map(|c| format!("{:w$}", r[c], w = widths[c]))
            .collect();
        text.push_str(cells.join("  ").trim_end());
        text.push('\n');
    }
    print(&text)
}

fn row(view: &View, id: String, vault_id: String, mut item: wirevault_core::item::Item) -> Row {
    // Names only: the values are wiped before the item drops.
    read::wipe_item(&mut item);
    Row {
        vault: vault_of(view, &vault_id),
        id,
        title: item.title,
        vault_id,
        r#type: Some(item.r#type),
        fields: item
            .sections
            .into_iter()
            .flat_map(|s| s.fields)
            .map(|f| Name {
                id: f.id,
                label: f.label,
                r#type: f.r#type,
            })
            .collect(),
    }
}

pub fn get(
    config: &Config,
    text: &str,
    json: bool,
    reveal_private: bool,
    raw: bool,
    insecure_http: bool,
    forced: Option<Mode>,
) -> Result<(), Error> {
    let reference = Reference::parse_item(text)?;
    let got = match read::source(config, insecure_http, forced)? {
        Source::Desktop(mut attached) => {
            let refs = attached.list()?;
            let found = desktop_ipc::resolve_item(&refs, &reference)?;
            if reveal_private && found.fields.iter().any(|f| f.kind == "sshKey") {
                return Err(desktop::no_private_key());
            }
            let shown: Vec<bool> = found.fields.iter().map(|f| f.kind != "passkey").collect();
            let wanted: Vec<(String, String)> = found
                .fields
                .iter()
                .zip(&shown)
                .filter(|(_, shown)| **shown)
                .map(|(f, _)| (found.item_id.clone(), f.id.clone()))
                .collect();
            let row = Row {
                vault: vault_name(
                    found.org_name.as_deref(),
                    found.vault_name.as_deref(),
                    &found.vault_id,
                ),
                id: found.item_id.clone(),
                title: found.title.clone(),
                vault_id: found.vault_id.clone(),
                r#type: None,
                fields: found
                    .fields
                    .iter()
                    .map(|f| Name {
                        id: f.id.clone(),
                        label: f.label.clone(),
                        r#type: f.kind.clone(),
                    })
                    .collect(),
            };
            let mut read = attached.read_values(&wanted)?.into_iter();
            let values = shown
                .into_iter()
                .map(|shown| if shown { read.next() } else { None })
                .collect();
            Got {
                row,
                values,
                attachments: Vec::new(),
            }
        }
        Source::Vaults(view, _session) => {
            let (id, item) = reference::resolve_item(&view, &reference)?;
            let now = read::now();
            let values = item
                .sections
                .iter()
                .flat_map(|s| &s.fields)
                // A passkey, or a private key that is not there: no value.
                .map(|f| read::value_of(f, false, reveal_private, now).ok())
                .collect();
            let vault_id = view
                .vaults()
                .iter()
                .find(|v| view.items(&v.id).any(|i| i.id == id))
                .map(|v| v.id.clone())
                .unwrap_or_default();
            let attachments = view
                .item(&id)
                .map(|dto| attachment::list(&view, dto))
                .unwrap_or_default();
            Got {
                row: row(&view, id, vault_id, item),
                values,
                attachments,
            }
        }
    };
    if json {
        let fields: Vec<_> = got
            .row
            .fields
            .iter()
            .zip(&got.values)
            .map(|(f, v)| {
                serde_json::json!({
                    "id": f.id, "label": f.label, "type": f.r#type,
                    "value": v.as_deref().map(String::as_str),
                })
            })
            .collect();
        let mut out = serde_json::to_value(&got.row).expect("a row serializes");
        out["fields"] = serde_json::Value::Array(fields);
        out["attachments"] = got
            .attachments
            .iter()
            .map(|a| serde_json::json!({ "id": a.id, "name": a.name, "size": a.size, "mime": a.mime }))
            .collect();
        let text = Zeroizing::new(serde_json::to_string_pretty(&out).expect("json serializes"));
        read::wipe(&mut out);
        return print(&text);
    }
    let r = &got.row;
    let mut text = Zeroizing::new(format!(
        "{} ({}) in {}, {}\n",
        clean(&r.title),
        clean(&r.id),
        clean(&r.vault),
        r.r#type.as_deref().unwrap_or("-")
    ));
    for (f, value) in r.fields.iter().zip(&got.values) {
        let name = clean(f.label.as_deref().unwrap_or(&f.id));
        match value {
            Some(v) => {
                let v = if raw { v.clone() } else { escape(v) };
                text.push_str(&format!("{name}: "));
                for (i, line) in v.split('\n').enumerate() {
                    if i > 0 {
                        text.push_str("\n  ");
                    }
                    text.push_str(line);
                }
                text.push('\n');
            }
            None => text.push_str(&format!("{name}: (not shown)\n")),
        }
    }
    if !got.attachments.is_empty() {
        text.push_str("attachments:\n");
    }
    for a in &got.attachments {
        match (&a.name, a.size) {
            (Some(name), Some(size)) => text.push_str(&format!(
                "  {} ({size} bytes, {})\n",
                clean(name),
                clean(&a.id)
            )),
            _ => text.push_str(&format!("  (cannot be opened, {})\n", clean(&a.id))),
        }
    }
    print(&text)
}

/// No control characters from a title or name on the terminal, nor the
/// invisible ones that reorder or hide text (`a\u{202E}fdp.exe` would show
/// as `aexe.pdf`).
pub fn clean(text: &str) -> String {
    text.chars()
        .map(|c| {
            let invisible = matches!(c, '\u{061C}' | '\u{200B}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}');
            if c.is_control() || invisible { '?' } else { c }
        })
        .collect()
}

/// A value for the terminal: control characters (escape sequences, a
/// carriage return) escaped as `\u{1b}`, `\r`; line breaks and tabs kept.
fn escape(value: &str) -> Zeroizing<String> {
    let mut out = Zeroizing::new(String::with_capacity(value.len()));
    for c in value.chars() {
        if c.is_control() && c != '\n' && c != '\t' {
            out.extend(c.escape_debug());
        } else {
            out.push(c);
        }
    }
    out
}

fn print(text: &str) -> Result<(), Error> {
    use std::io::Write;
    let mut out = std::io::stdout().lock();
    out.write_all(text.as_bytes())
        .and_then(|()| {
            if text.ends_with('\n') {
                Ok(())
            } else {
                out.write_all(b"\n")
            }
        })
        .and_then(|()| out.flush())
        .map_err(|e| Error::Other(format!("cannot write the output: {}", e.kind())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_lose_escape_sequences_and_names_their_invisible_characters() {
        let hostile = "pw\u{1b}]8;;https://evil\u{7}x\u{1b}[2J\rok\u{9b}1m\n\tnext";
        assert_eq!(
            escape(hostile).as_str(),
            "pw\\u{1b}]8;;https://evil\\u{7}x\\u{1b}[2J\\rok\\u{9b}1m\n\tnext"
        );
        assert_eq!(escape("plain ü").as_str(), "plain ü");
        assert_eq!(clean("rechnung\u{202E}fdp.exe"), "rechnung?fdp.exe");
        assert_eq!(clean("a\u{200B}b\u{FEFF}\u{1b}"), "a?b??");
    }
}
