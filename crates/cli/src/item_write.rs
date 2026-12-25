//! `wirevault item create|edit|delete`: writing, in the standalone mode only,
//! as the web app writes (`stores/items.ts`), with the same core calls.
//!
//! - `create`: a new item of a built-in type (core `new_item`) with its
//!   fields set, checked by the core (`to_json`), sealed under a new item key
//!   (`seal_item_key` to the vault's current key, `seal_item_blob` bound to
//!   the item id and item key version 1), `POST /vaults/:id/items` under a
//!   new UUIDv7. Prints the id.
//! - `edit`: only the title and the named fields change; every other field,
//!   unknown keys and unknown field types stay as they are. `PUT /items/:id`
//!   with `If-Match`; on `409 S-CF` the core's three-way merge of the item as
//!   read, the edit and the server's `current`, saved once more with its
//!   revision (as the app: the edit wins a field both changed, named on
//!   stderr). A second 409 writes nothing more.
//! - `delete`: to the trash, `POST /items/:id/trash` with `If-Match`, after
//!   a confirmation on a terminal or with `--yes`.
//!
//! Fields: `<name>=<value>` sets the field whose id, else label, is `<name>`
//! (as in a reference); `<name>:<type>=<value>` adds a field labelled
//! `<name>`. `<value>` `-` is read from a hidden prompt or stdin. A passkey
//! is never set. Writing needs the role `write` or `manage` on the vault.

use std::io::{BufRead, IsTerminal, Read};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::{Map, Value, json};
use wirevault_core::crypto::random_key;
use wirevault_core::crypto::vault as cv;
use wirevault_core::item::{self, Field, Item, Section};
use wirevault_core::ssh::{self, SshError};
use zeroize::Zeroizing;

use crate::api::{self, Api, Error};
use crate::breach::read_secret;
use crate::config::Config;
use crate::item::{clean, vault_of};
use crate::keys::Unlocked;
use crate::mode::{self, Chosen, Mode};
use crate::read;
use crate::reference::{self, Candidate, Reference};
use crate::session;
use crate::sync::{self, ItemDto, Vault, View};

/// The field types the web editor lets a user set (`FIELD_TYPES` in
/// `editorModel.ts`); `file` and `passkey` are not among them.
const FIELD_TYPES: [&str; 15] = [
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

/// Values of several lines: never from the one-line hidden prompt.
const MULTI_LINE: [&str; 2] = ["multiline", "sshKey"];

/// Values the web app hides: a warning when one is given on the command line.
const SECRET_TYPES: [&str; 3] = ["concealed", "totp", "sshKey"];

const BUILT_IN: &str = "login, note, card, identity, sshKey or apiCredential";

/// One change of a field.
struct Change {
    name: String,
    /// `<name>:<type>`: a new field of this type.
    add: Option<String>,
    value: Input,
}

enum Input {
    /// Given on the command line.
    Argv(String),
    /// `-`: read once the field's type is known.
    Stdin,
    /// Read from a prompt or stdin.
    Read(Zeroizing<String>),
    /// From `--json`.
    Json(Value),
}

/// The standalone mode, or exit code 6 with what to do instead.
fn standalone(forced: Option<Mode>) -> Result<(), Error> {
    let desktop = || {
        Error::Denied(
            "writing is not available through the desktop app; use `--mode standalone`".into(),
        )
    };
    let token = || Error::Denied("service accounts are read-only".into());
    match forced {
        Some(Mode::Desktop) => return Err(desktop()),
        Some(Mode::Token) => return Err(token()),
        _ => {}
    }
    match mode::choose(forced)? {
        Chosen::Standalone => Ok(()),
        Chosen::Desktop(_) => Err(desktop()),
        Chosen::Token(_) => Err(token()),
    }
}

/// `<name>[:<type>]`: the type only if it is one the CLI knows.
fn split_name(left: &str) -> (String, Option<String>) {
    match left.rsplit_once(':') {
        Some((name, kind)) if FIELD_TYPES.contains(&kind) || kind == "passkey" => {
            (name.to_owned(), Some(kind.to_owned()))
        }
        _ => (left.to_owned(), None),
    }
}

/// The changes of `--field` flags or of the `--json` document (`-`: stdin).
fn changes(fields: &[String], json: Option<&Path>) -> Result<Vec<Change>, Error> {
    let usage = |text: String| Error::Config(text);
    if let Some(path) = json {
        let mut text = Zeroizing::new(String::new());
        let read = if path == Path::new("-") {
            std::io::stdin().read_to_string(&mut text)
        } else {
            std::fs::File::open(path).and_then(|mut f| f.read_to_string(&mut text))
        };
        read.map_err(|e| usage(format!("cannot read {}: {}", path.display(), e.kind())))?;
        // serde_json's message may quote a value: only where.
        let doc: Map<String, Value> = serde_json::from_str(&text).map_err(|e| {
            usage(format!(
                "{} is not a JSON object of fields (line {}, column {})",
                path.display(),
                e.line(),
                e.column()
            ))
        })?;
        return Ok(json_changes(doc));
    }
    let parsed = fields
        .iter()
        .map(|arg| {
            let (left, value) = arg
                .split_once('=')
                .filter(|(left, _)| !left.is_empty())
                .ok_or_else(|| {
                    // Never the argument itself: it may hold a value.
                    usage("--field takes <name>=<value> or <name>:<type>=<value>".into())
                })?;
            let (name, add) = split_name(left);
            Ok((name, add, value))
        })
        .collect::<Result<Vec<_>, Error>>()?;
    let from_stdin = parsed.iter().filter(|(_, _, v)| *v == "-").count();
    if from_stdin > 1 && !std::io::stdin().is_terminal() {
        return Err(usage(
            "only one value can come from stdin; use a terminal or --json".into(),
        ));
    }
    parsed
        .into_iter()
        .map(|(name, add, value)| {
            let value = if value == "-" {
                Input::Stdin
            } else {
                Input::Argv(value.to_owned())
            };
            Change { name, add, value }
        })
        .map(Ok)
        .collect()
}

/// The changes of a `--json` document: `"<name>[:<type>]": <value>`.
fn json_changes(doc: Map<String, Value>) -> Vec<Change> {
    doc.into_iter()
        .map(|(key, value)| {
            let (name, add) = split_name(&key);
            Change {
                name,
                add,
                value: Input::Json(value),
            }
        })
        .collect()
}

/// A new UUIDv7 in lowercase, the id format the server requires (`uuidv7`
/// in `lib/uuid.ts`).
fn uuid_v7() -> Result<String, Error> {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let random = random_key().map_err(|_| Error::Other("no random numbers".into()))?;
    let mut b = [0u8; 16];
    b[..6].copy_from_slice(&ms.to_be_bytes()[2..]);
    b[6..].copy_from_slice(&random[..10]);
    b[6] = 0x70 | (b[6] & 0x0f);
    b[8] = 0x80 | (b[8] & 0x3f);
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

/// Applies `changes` to `item` in order.
fn apply(item: &mut Item, changes: Vec<Change>) -> Result<(), Error> {
    for Change { name, add, value } in changes {
        let field = match add {
            Some(kind) => {
                if kind == "passkey" {
                    return Err(passkey());
                }
                if kind == "select" {
                    return Err(Error::Config(
                        "a select field needs its options: add it in the web app".into(),
                    ));
                }
                if item.sections.is_empty() {
                    item.sections.push(Section {
                        id: uuid_v7()?,
                        label: None,
                        fields: Vec::new(),
                        extra: Map::new(),
                    });
                }
                let fields = &mut item.sections[0].fields;
                fields.push(Field {
                    id: uuid_v7()?,
                    r#type: kind,
                    role: None,
                    label: Some(name.clone()),
                    value: None,
                    options: None,
                    r#match: None,
                    extra: Map::new(),
                });
                fields.last_mut().expect("just pushed")
            }
            None => {
                let candidates = item
                    .sections
                    .iter()
                    .enumerate()
                    .flat_map(|(s, section)| {
                        section
                            .fields
                            .iter()
                            .enumerate()
                            .map(move |(f, field)| Candidate {
                                id: field.id.clone(),
                                name: field.label.clone(),
                                value: (s, f),
                            })
                    })
                    .collect();
                let (s, f) = reference::pick("field", &name, candidates).map_err(|e| {
                    match Error::from(e) {
                        Error::NotFound(m) if m.starts_with("not_found") => {
                            Error::NotFound(format!("{m}; add a field with {name}:<type>=<value>"))
                        }
                        other => other,
                    }
                })?;
                &mut item.sections[s].fields[f]
            }
        };
        if matches!(value, Input::Argv(_)) && SECRET_TYPES.contains(&field.r#type.as_str()) {
            eprintln!(
                "warning: the value of {:?} is on the command line, where the shell history \
                 and other processes can see it; use {:?}=- to read it from a prompt or stdin",
                clean(&name),
                clean(&name)
            );
        }
        let value = match value {
            Input::Stdin => {
                settable(field)?;
                // The hidden prompt reads one line only.
                if MULTI_LINE.contains(&field.r#type.as_str()) && std::io::stdin().is_terminal() {
                    return Err(Error::Config(format!(
                        "{:?} takes several lines, which a prompt cannot read: pipe it \
                         ({:?}=- < file) or use --json",
                        clean(&name),
                        clean(&name)
                    )));
                }
                Input::Read(read_secret(&clean(&name))?)
            }
            other => other,
        };
        field.value = Some(value_for(field, value)?);
    }
    Ok(())
}

/// A passkey never; a type the web editor does not offer neither.
fn settable(field: &Field) -> Result<(), Error> {
    let kind = field.r#type.as_str();
    if kind == "passkey" {
        return Err(passkey());
    }
    if !FIELD_TYPES.contains(&kind) {
        let name = clean(field.label.as_deref().unwrap_or(&field.id));
        return Err(Error::Config(format!(
            "{name:?} is a {kind} field, which the CLI cannot set"
        )));
    }
    Ok(())
}

fn passkey() -> Error {
    Error::Denied("a passkey cannot be set, changed or removed from the CLI".into())
}

/// The stored value of `field` for `input`, by its type.
fn value_for(field: &Field, input: Input) -> Result<Value, Error> {
    let kind = field.r#type.as_str();
    let name = clean(field.label.as_deref().unwrap_or(&field.id));
    settable(field)?;
    let usage = |what: &str| Error::Config(format!("{name:?} is a {kind} field: {what}"));
    let text = match input {
        Input::Argv(text) => Zeroizing::new(text),
        Input::Read(text) => text,
        Input::Stdin => unreachable!("read in apply"),
        Input::Json(Value::String(text)) => Zeroizing::new(text),
        Input::Json(_) if kind == "sshKey" => return Err(usage("give the key as text")),
        // Checked by the core with the whole item.
        Input::Json(value) => return Ok(value),
    };
    Ok(match kind {
        "boolean" => match text.as_str() {
            "true" => json!(true),
            "false" => json!(false),
            _ => return Err(usage("give true or false")),
        },
        "address" => serde_json::from_str(&text).map_err(|_| {
            usage("give a JSON object with street, city, postalCode, region and country")
        })?,
        "sshKey" => ssh_value(&text).map_err(|e| usage(&e))?,
        "select"
            if !text.is_empty()
                && !field
                    .options
                    .iter()
                    .flatten()
                    .any(|o| o.as_str() == text.as_str()) =>
        {
            return Err(usage(&format!(
                "give one of {}",
                field
                    .options
                    .iter()
                    .flatten()
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ")
            )));
        }
        _ => Value::String(text.to_string()),
    })
}

/// An SSH key field from a key's text, as the web app's `SshKeyField`
/// takes an import (core `ssh::import`).
fn ssh_value(text: &str) -> Result<Value, String> {
    let key = ssh::import(text.as_bytes(), None).map_err(|e| match e {
        SshError::PassphraseRequired => {
            "the key is protected by a passphrase; remove it first (ssh-keygen -p) or use the web app"
                .to_owned()
        }
        other => format!("not a key the core can import ({})", other.code()),
    })?;
    Ok(json!({
        "privateKey": key.private_openssh.as_deref().map(String::as_str),
        "publicKey": key.public_openssh,
        "fingerprint": key.fingerprint_sha256,
        "keyType": key.algorithm,
        "comment": key.comment,
    }))
}

/// The item's JSON, checked by the core as the web editor's `validateItem`:
/// nothing is sent for an item that is invalid or too large.
fn checked(item: &Item) -> Result<Zeroizing<Vec<u8>>, Error> {
    item::to_json(item).map(Zeroizing::new).map_err(|e| {
        Error::Config(match e {
            wirevault_core::CoreError::ItemTooLarge => {
                "the item is too large (a title of at most 1000 characters, a value of at most 65536)"
                    .into()
            }
            _ => "the item is not valid: a value does not fit its field type (a date as \
                  YYYY-MM-DD, a month as YYYY-MM, an address as a JSON object) or a limit is \
                  exceeded"
                .into(),
        })
    })
}

/// The body of `POST /vaults/:id/items` for a new item `id` with `plain` as
/// its content (`createSealed` in `stores/items.ts`).
fn seal_new(
    vault_id: &str,
    version: u32,
    vault_key: &[u8; 32],
    id: &str,
    plain: &[u8],
) -> Result<Value, Error> {
    let failed = |_| Error::Other("cannot seal the item".into());
    let item_key = random_key().map_err(|_| Error::Other("no random numbers".into()))?;
    Ok(json!({
        "id": id,
        "itemKey": cv::seal_item_key(vault_key, &item_key, vault_id, version).map_err(failed)?,
        "itemKeyVersion": 1,
        "vaultKeyVersion": version,
        "schemaVersion": cv::ITEM_SCHEMA_VERSION,
        "data": cv::seal_item_blob(&item_key, id, 1, plain).map_err(failed)?,
    }))
}

/// The standalone session, synced.
struct Writer {
    api: Api,
    unlocked: Unlocked,
    view: View,
}

enum Answer {
    Done,
    /// `409 S-CF`, with the server's state if it sent one.
    Conflict(Option<ItemDto>),
}

#[derive(Deserialize)]
struct Current {
    current: ItemDto,
}

impl Writer {
    fn open(config: &Config) -> Result<Writer, Error> {
        let (session, unlocked) = session::unlocked(config)?;
        let api = Api::new(config.origin()?, Some(&session.token));
        let view = sync::sync(&api, &unlocked)?;
        Ok(Writer {
            api,
            unlocked,
            view,
        })
    }

    /// One write; the proof is repeated once if the server asks for it
    /// (`403 K-PR`), as the web app's `proven`. Another `403` is exit code 6.
    fn send(
        &self,
        method: &str,
        path: &str,
        if_match: Option<u32>,
        body: Option<&Value>,
    ) -> Result<Answer, Error> {
        let mut answer = self.api.write(method, path, if_match, body)?;
        if matches!(api::http_error(answer.0, &answer.1), Error::Http { status: 403, code } if code == "K-PR")
        {
            self.api.prove(self.unlocked.key())?;
            answer = self.api.write(method, path, if_match, body)?;
        }
        let (status, text) = answer;
        if (200..300).contains(&status) {
            return Ok(Answer::Done);
        }
        match api::http_error(status, &text) {
            Error::Http { status: 409, code } if code == "S-CF" => Ok(Answer::Conflict(
                serde_json::from_str::<Current>(&text)
                    .ok()
                    .map(|c| c.current),
            )),
            Error::Http { status: 409, code } if code == "WC-SUS" => Err(suspended("the vault is")),
            Error::Http { status: 403, code } => Err(Error::Denied(format!(
                "the server refused the write (403 {code}): no write access to this vault"
            ))),
            error => Err(error),
        }
    }

    /// Seals `plain` as a new item in the vault `org`/`vault` names and
    /// sends it; its vault id and new id.
    fn create(
        &self,
        org: Option<&str>,
        vault: &str,
        plain: &[u8],
    ) -> Result<(String, String), Error> {
        let vault = reference::resolve_vault(&self.view, org, vault)?;
        can_write(&self.view, vault)?;
        let (version, key) = write_key(&self.view, vault)?;
        let id = uuid_v7()?;
        let body = seal_new(&vault.id, version, key, &id, plain)?;
        match self.send(
            "POST",
            &format!("/api/v1/vaults/{}/items", vault.id),
            None,
            Some(&body),
        )? {
            Answer::Done => Ok((vault.id.clone(), id)),
            Answer::Conflict(_) => Err(Error::Other(
                "the server refused the new item as a conflict".into(),
            )),
        }
    }
}

fn suspended(what: &str) -> Error {
    Error::Denied(format!(
        "{what} read-only: WireCloud suspended this area or organisation; nothing was written"
    ))
}

/// The rights the web app writes with (`canWrite` in `model.ts`): the role,
/// and no WireCloud suspension.
fn can_write(view: &View, vault: &Vault) -> Result<(), Error> {
    let name = clean(&vault_of(view, &vault.id));
    if vault.suspended {
        return Err(suspended(&format!("the vault {name:?} is")));
    }
    if matches!(vault.role.as_str(), "write" | "manage") {
        return Ok(());
    }
    Err(Error::Denied(format!(
        "you can only read the vault {name:?}; writing needs the role write or manage"
    )))
}

fn write_key<'a>(view: &'a View, vault: &Vault) -> Result<(u32, &'a [u8; 32]), Error> {
    view.write_key(&vault.id).ok_or_else(|| {
        Error::Other(
            "the vault's key is being rotated and its new key cannot be verified yet; \
             nothing was written, try again later"
                .into(),
        )
    })
}

/// The item a `wv://<vault>/<item>` reference or an id names, opened if it
/// opens.
fn find<'a>(view: &'a View, target: &str) -> Result<(&'a ItemDto, Result<Item, Error>), Error> {
    if target.starts_with(reference::SCHEME) {
        let (id, item) = reference::resolve_item(view, &Reference::parse_item(target)?)?;
        let dto = view.item(&id).expect("a resolved item is in the view");
        return Ok((dto, Ok(item)));
    }
    let dto = view
        .item(target)
        .ok_or_else(|| Error::NotFound(format!("not_found: no item {:?}", clean(target))))?;
    Ok((dto, view.open_item(target)))
}

/// A new item of a built-in type with `title`.
fn blank(kind: &str, title: &str) -> Result<Item, Error> {
    // Only built-in types: a custom template lives in a data vault.
    let mut item = item::new_item(kind).map_err(|_| {
        Error::Config(format!(
            "{:?} is not a type the CLI creates: {BUILT_IN}",
            clean(kind)
        ))
    })?;
    item.title = title.to_owned();
    Ok(item)
}

pub fn create(
    config: &Config,
    vault: &str,
    kind: &str,
    title: &str,
    fields: &[String],
    json: Option<&Path>,
    forced: Option<Mode>,
) -> Result<(), Error> {
    let (org, vault) = reference::parse_vault(vault)?;
    let mut item = blank(kind, title)?;
    standalone(forced)?;
    apply(&mut item, changes(fields, json)?)?;
    let plain = checked(&item)?;
    let w = Writer::open(config)?;
    let (_, id) = w.create(org.as_deref(), &vault, &plain)?;
    println!("{id}");
    Ok(())
}

/// What [`create_with`] made.
pub struct Created {
    pub vault_id: String,
    pub id: String,
    pub item: Item,
}

/// `create` for the MCP server: `fields` makes the `--json` document of the
/// fields once the vaults are synced (a value may come from another item).
/// Prints nothing and reads nothing from stdin.
pub fn create_with(
    config: &Config,
    vault: &str,
    kind: &str,
    title: &str,
    forced: Option<Mode>,
    fields: impl FnOnce(&View) -> Result<Map<String, Value>, Error>,
) -> Result<Created, Error> {
    let (org, vault) = reference::parse_vault(vault)?;
    let mut item = blank(kind, title)?;
    standalone(forced)?;
    let w = Writer::open(config)?;
    let created = fields(&w.view).and_then(|fields| {
        apply(&mut item, json_changes(fields))?;
        w.create(org.as_deref(), &vault, &checked(&item)?)
    });
    match created {
        Ok((vault_id, id)) => Ok(Created { vault_id, id, item }),
        Err(e) => {
            read::wipe_item(&mut item);
            Err(e)
        }
    }
}

pub fn edit(
    config: &Config,
    target: &str,
    title: Option<&str>,
    fields: &[String],
    json: Option<&Path>,
    forced: Option<Mode>,
) -> Result<(), Error> {
    standalone(forced)?;
    let changes = changes(fields, json)?;
    if changes.is_empty() && title.is_none() {
        return Err(Error::Config(
            "nothing to change: give --title, --field or --json".into(),
        ));
    }
    let w = Writer::open(config)?;
    let (dto, base) = find(&w.view, target)?;
    let base = base?;
    let vault = w
        .view
        .item_vault(dto)
        .expect("an item's vault is in the view");
    can_write(&w.view, vault)?;
    let (version, _) = write_key(&w.view, vault)?;
    if dto.vault_key_version != version {
        // The app moves it to the new key first (`rotateItem`).
        return Err(Error::Other(
            "the item has not moved to the vault's new key yet; nothing was written, \
             edit it in the web app or try again after the rotation"
                .into(),
        ));
    }
    let mut mine = base.clone();
    if let Some(title) = title {
        mine.title = title.to_owned();
    }
    apply(&mut mine, changes)?;
    let plain = checked(&mine)?;

    let item_key = w.view.open_item_key(dto)?;
    let path = format!("/api/v1/items/{}", dto.id);
    let put = |plain: &[u8], revision: u32| {
        let data = cv::seal_item_blob(&item_key, &dto.id, dto.item_key_version, plain)
            .map_err(|_| Error::Other("cannot seal the item".into()))?;
        let body = json!({ "data": data, "schemaVersion": cv::ITEM_SCHEMA_VERSION });
        w.send("PUT", &path, Some(revision), Some(&body))
    };
    let theirs = match put(&plain, dto.revision)? {
        Answer::Done => return Ok(()),
        Answer::Conflict(theirs) => theirs,
    };
    // Changed elsewhere meanwhile: merged with the server's version.
    let theirs = theirs.ok_or_else(|| {
        Error::Other("the item changed meanwhile and was deleted; nothing was written".into())
    })?;
    let unreadable =
        || Error::Other("the item changed meanwhile and does not open; nothing was written".into());
    let data = theirs.data.as_deref().ok_or_else(unreadable)?;
    let opened = cv::open_item_blob(
        &item_key,
        data,
        &dto.id,
        theirs.item_key_version,
        theirs.schema_version,
    )
    .map_err(|_| unreadable())?;
    let theirs_item = item::parse(&opened).map_err(|_| unreadable())?;
    let merged = item::merge(&base, &mine, &theirs_item);
    let plain = checked(&merged.item)?;
    match put(&plain, theirs.revision)? {
        Answer::Done => {
            if !merged.conflicts.is_empty() {
                let names: Vec<String> = merged
                    .conflicts
                    .iter()
                    .map(|id| clean(&label_of(&merged.item, id)))
                    .collect();
                eprintln!(
                    "warning: the item was changed elsewhere meanwhile; merged, and your value \
                     replaced the other one for: {} (the other stays in the item's history)",
                    names.join(", ")
                );
            }
            Ok(())
        }
        Answer::Conflict(_) => Err(Error::Other(
            "the item changed again while merging; nothing more was written, run the edit again"
                .into(),
        )),
    }
}

/// What a merge conflict entry (`title`, `type`, a section or field id) is
/// called.
fn label_of(item: &Item, id: &str) -> String {
    item.sections
        .iter()
        .find_map(|s| {
            (s.id == id).then(|| s.label.clone()).or_else(|| {
                s.fields
                    .iter()
                    .find(|f| f.id == id)
                    .map(|f| f.label.clone())
            })
        })
        .flatten()
        .unwrap_or_else(|| id.to_owned())
}

pub fn delete(config: &Config, target: &str, yes: bool, forced: Option<Mode>) -> Result<(), Error> {
    if !yes && !std::io::stdin().is_terminal() {
        return Err(Error::Config(
            "no terminal to confirm on: add --yes to move the item to the trash".into(),
        ));
    }
    standalone(forced)?;
    let w = Writer::open(config)?;
    let (dto, item) = find(&w.view, target)?;
    let vault = w
        .view
        .item_vault(dto)
        .expect("an item's vault is in the view");
    can_write(&w.view, vault)?;
    if !yes {
        let title = item.map_or_else(|_| "(does not open)".into(), |i| clean(&i.title));
        eprint!(
            "Move {title:?} ({}) in {} to the trash? [y/N] ",
            dto.id,
            clean(&vault_of(&w.view, &vault.id))
        );
        let mut answer = String::new();
        std::io::stdin()
            .lock()
            .read_line(&mut answer)
            .map_err(|e| Error::Other(format!("cannot read the answer: {}", e.kind())))?;
        if !matches!(answer.trim().to_lowercase().as_str(), "y" | "yes") {
            return Err(Error::Other("not confirmed; nothing was deleted".into()));
        }
    }
    // Fastify refuses a POST body without a content type (415): send `{}`,
    // which the route ignores.
    match w.send(
        "POST",
        &format!("/api/v1/items/{}/trash", dto.id),
        Some(dto.revision),
        Some(&json!({})),
    )? {
        Answer::Done => Ok(()),
        Answer::Conflict(_) => Err(Error::Other(
            "the item changed meanwhile; nothing was deleted, run the command again".into(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use wirevault_core::crypto::{aad, open, seal};
    use wirevault_core::ssh::{SshGenerateKind, generate};
    use zeroize::Zeroizing;

    use super::*;
    use crate::api::cli_exit_code;
    use crate::keys::tests::{grant, vectors};

    fn argv(name: &str, value: &str) -> Change {
        let (name, add) = split_name(name);
        Change {
            name,
            add,
            value: Input::Argv(value.into()),
        }
    }

    fn login() -> Item {
        let mut it = item::new_item("login").unwrap();
        it.title = "Mail".into();
        it
    }

    fn value<'a>(it: &'a Item, id: &str) -> &'a Value {
        it.sections
            .iter()
            .flat_map(|s| &s.fields)
            .find(|f| f.id == id || f.label.as_deref() == Some(id))
            .and_then(|f| f.value.as_ref())
            .unwrap()
    }

    fn code(result: Result<(), Error>) -> u8 {
        cli_exit_code(&result.unwrap_err())
    }

    #[test]
    fn a_new_id_is_a_lowercase_uuid_v7_as_the_server_requires() {
        let a = uuid_v7().unwrap();
        let b = uuid_v7().unwrap();
        assert_ne!(a, b);
        for id in [a, b] {
            let parts: Vec<_> = id.split('-').map(str::len).collect();
            assert_eq!(parts, [8, 4, 4, 4, 12], "{id}");
            assert!(
                id.bytes()
                    .all(|c| c == b'-' || c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            );
            // ^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$
            assert_eq!(&id[14..15], "7", "{id}");
            assert!("89ab".contains(&id[19..20]), "{id}");
        }
    }

    #[test]
    fn a_name_takes_a_type_only_if_the_cli_knows_it() {
        assert_eq!(split_name("password"), ("password".into(), None));
        assert_eq!(
            split_name("Pin:concealed"),
            ("Pin".into(), Some("concealed".into()))
        );
        assert_eq!(split_name("a:b:url"), ("a:b".into(), Some("url".into())));
        assert_eq!(split_name("host:port"), ("host:port".into(), None));
        assert_eq!(
            split_name("x:passkey"),
            ("x".into(), Some("passkey".into()))
        );
    }

    #[test]
    fn fields_are_set_by_id_then_label_and_added_with_a_type() {
        let mut it = login();
        apply(
            &mut it,
            vec![
                argv("username", "alice"),
                argv("password", "hunter2"),
                argv("Pin:concealed", "1234"),
                argv("Admin:boolean", "true"),
                // By the label just added.
                argv("Pin", "4321"),
            ],
        )
        .unwrap();
        assert_eq!(value(&it, "username"), "alice");
        assert_eq!(value(&it, "password"), "hunter2");
        assert_eq!(value(&it, "Pin"), "4321");
        assert_eq!(value(&it, "Admin"), &json!(true));
        let added = &it.sections[0].fields[5];
        assert_eq!(
            (added.label.as_deref(), added.r#type.as_str()),
            (Some("Pin"), "concealed")
        );
        assert_eq!(added.role, None);
        assert!(uuid_v7().unwrap().len() == added.id.len());
        checked(&it).unwrap();
    }

    #[test]
    fn unknown_and_ambiguous_names_are_exit_5_never_a_guess() {
        let mut it = login();
        let error = apply(&mut it, vec![argv("pasword", "x")]).unwrap_err();
        assert_eq!(cli_exit_code(&error), 5);
        assert!(
            error.to_string().contains("pasword:<type>=<value>"),
            "{error}"
        );
        apply(
            &mut it,
            vec![argv("Twin:text", "a"), argv("Twin:text", "b")],
        )
        .unwrap();
        let error = apply(&mut it, vec![argv("Twin", "c")]).unwrap_err();
        assert_eq!(cli_exit_code(&error), 5);
        assert!(error.to_string().starts_with("ambiguous"), "{error}");
    }

    #[test]
    fn values_follow_their_field_type() {
        let mut it = item::new_item("identity").unwrap();
        let address =
            r#"{"street":"Main 1","city":"X","postalCode":"1","region":"","country":"DE"}"#;
        apply(
            &mut it,
            vec![argv("address", address), argv("birthDate", "2000-02-29")],
        )
        .unwrap();
        assert_eq!(value(&it, "address")["city"], "X");
        checked(&it).unwrap();
        // The core checks a date; a boolean and an address are checked here.
        apply(&mut it, vec![argv("birthDate", "2001-02-29")]).unwrap();
        assert_eq!(cli_exit_code(&checked(&it).unwrap_err()), 2);
        assert_eq!(code(apply(&mut it, vec![argv("address", "Main 1")])), 2);
        assert_eq!(code(apply(&mut it, vec![argv("On:boolean", "yes")])), 2);
        // A select field takes one of its options.
        it.sections[0].fields.push(Field {
            id: "f-sel".into(),
            r#type: "select".into(),
            role: None,
            label: Some("Plan".into()),
            value: Some(json!("")),
            options: Some(vec!["free".into(), "pro".into()]),
            r#match: None,
            extra: Map::new(),
        });
        apply(&mut it, vec![argv("Plan", "pro")]).unwrap();
        assert_eq!(value(&it, "Plan"), "pro");
        assert_eq!(code(apply(&mut it, vec![argv("Plan", "gold")])), 2);
        assert_eq!(code(apply(&mut it, vec![argv("Tier:select", "pro")])), 2);
    }

    #[test]
    fn an_ssh_key_is_imported_by_the_core() {
        let key = generate(SshGenerateKind::Ed25519, "ci@host").unwrap();
        let private = key.private_openssh.as_deref().unwrap().to_string();
        let mut it = item::new_item("sshKey").unwrap();
        let read = Change {
            name: "key".into(),
            add: None,
            value: Input::Read(Zeroizing::new(private.clone())),
        };
        apply(&mut it, vec![read]).unwrap();
        let v = value(&it, "key");
        assert_eq!(v["privateKey"], private.as_str());
        assert_eq!(v["publicKey"], key.public_openssh.as_str());
        assert_eq!(v["fingerprint"], key.fingerprint_sha256.as_str());
        assert_eq!(v["keyType"], "ssh-ed25519");
        assert_eq!(v["comment"], "ci@host");
        checked(&it).unwrap();
        assert_eq!(code(apply(&mut it, vec![argv("key", "not a key")])), 2);
        let object = Change {
            name: "key".into(),
            add: None,
            value: Input::Json(json!({ "privateKey": null })),
        };
        assert_eq!(code(apply(&mut it, vec![object])), 2);
    }

    #[test]
    fn a_passkey_is_never_set_and_other_fields_round_trip_untouched() {
        // A later client's item: unknown keys on item, section and field, a
        // field type this CLI does not know, a passkey, a template field.
        let stored = json!({
            "type": "t:0190a000-0000-7000-8000-000000000001", "templateVersion": 3,
            "title": "Server", "future": { "a": [1, 2] },
            "sections": [{
                "id": "main", "label": null, "collapsed": true,
                "fields": [
                    { "id": "host", "type": "text", "role": null, "label": "Host", "value": "db1", "hint": "x" },
                    { "id": "f-file", "type": "file", "role": null, "label": "Cert", "value": { "blob": "b1" } },
                    { "id": "f-pk", "type": "passkey", "role": null, "label": "Passkey", "value": { "rpId": "example.com" } },
                    { "id": "f-new", "type": "hologram", "role": null, "label": "Later" }
                ]
            }]
        });
        let text = serde_json::to_vec(&stored).unwrap();
        let mut it: Item = serde_json::from_slice(&text).unwrap();
        apply(&mut it, vec![argv("Host", "db2")]).unwrap();
        let mut expected = stored.clone();
        expected["sections"][0]["fields"][0]["value"] = json!("db2");
        assert_eq!(serde_json::to_value(&it).unwrap(), expected);

        for (name, code_wanted) in [
            ("Passkey", 6),
            ("f-pk", 6),
            ("New:passkey", 6),
            ("Cert", 2),
            ("Later", 2),
        ] {
            let before = it.clone();
            assert_eq!(
                code(apply(&mut it, vec![argv(name, "x")])),
                code_wanted,
                "{name}"
            );
            if !name.contains(':') {
                assert_eq!(it, before, "{name}");
            }
        }
        let json_passkey = Change {
            name: "Passkey".into(),
            add: None,
            value: Input::Json(json!({ "rpId": "evil.example" })),
        };
        assert_eq!(code(apply(&mut it, vec![json_passkey])), 6);
    }

    /// A vault wrapped to the account key, as `GET /sync` gives it.
    fn view_with(account: &[u8; 32], vault_key: &[u8; 32], role: &str, items: Vec<Value>) -> View {
        let dto = json!({
            "orgs": [],
            "vaults": [{
                "id": "v1",
                "name": seal(vault_key, b"Private", &aad::vault_name("v1", 3)).unwrap(),
                "keyVersion": 3, "role": role,
                "grant": { "envelope": grant(vault_key, account, "v1", 3), "keyVersion": 3 },
                "orgId": null, "via": "user", "teamId": null, "rotating": null, "data": false
            }],
            "items": items
        });
        View::open(
            serde_json::from_value(dto).unwrap(),
            &Unlocked::user("u1".into(), Zeroizing::new(*account)),
        )
    }

    #[test]
    fn a_created_item_opens_through_the_web_apps_read_path() {
        let v = vectors("crypto-v1");
        let ak = &v["aad"]["item_key"][0];
        let ab = &v["aad"]["item_blob"][0];
        // The AADs the TS client gets from the same core functions.
        assert_eq!(
            hex::encode(aad::item_key("v1", 3)),
            ak["hex"].as_str().unwrap()
        );
        assert_eq!(
            hex::encode(aad::item_blob("i1", 2, 1)),
            ab["hex"].as_str().unwrap()
        );

        let account = [0x01u8; 32];
        let vault_key = [0x52u8; 32];
        let view = view_with(&account, &vault_key, "write", vec![]);
        let (version, key) = view.write_key("v1").unwrap();
        assert_eq!((version, *key), (3, vault_key));

        let mut it = login();
        apply(&mut it, vec![argv("password", "hunter2")]).unwrap();
        let plain = checked(&it).unwrap();
        let id = uuid_v7().unwrap();
        let body = seal_new("v1", version, key, &id, &plain).unwrap();
        let s = |k: &str| body[k].as_str().unwrap();
        assert_eq!(
            (
                body["itemKeyVersion"].clone(),
                body["vaultKeyVersion"].clone(),
                body["schemaVersion"].clone()
            ),
            (json!(1), json!(3), json!(1))
        );

        // The core's generic AEAD with the AADs built as the TS client builds them.
        let item_key = open(&vault_key, s("itemKey"), &aad::item_key("v1", 3)).unwrap();
        let item_key: [u8; 32] = item_key.as_slice().try_into().unwrap();
        let json = open(&item_key, s("data"), &aad::item_blob(&id, 1, 1)).unwrap();
        assert_eq!(item::parse(&json).unwrap(), it);
        // Bound to vault and item: another id or vault does not open.
        assert!(open(&vault_key, s("itemKey"), &aad::item_key("v2", 3)).is_err());
        assert!(open(&item_key, s("data"), &aad::item_blob("other", 1, 1)).is_err());

        // And through the view, as the sync after the write gives it.
        let mut dto = body.clone();
        dto["vaultId"] = json!("v1");
        dto["revision"] = json!(1);
        dto["deletedAt"] = Value::Null;
        dto["purgedAt"] = Value::Null;
        let view = view_with(&account, &vault_key, "write", vec![dto]);
        assert_eq!(view.open_item(&id).unwrap(), it);
        let (found, opened) = find(&view, &id).unwrap();
        assert_eq!((found.revision, opened.unwrap().title), (1, "Mail".into()));
        let (found, _) = find(&view, "wv://Private/Mail").unwrap();
        assert_eq!(found.id, id);
        assert_eq!(
            find(&view, "nope").err().map(|e| cli_exit_code(&e)),
            Some(5)
        );
    }

    #[test]
    fn a_read_only_vault_is_refused_with_6() {
        let view = view_with(&[0x01; 32], &[0x52; 32], "read", vec![]);
        let vault = &view.vaults()[0];
        assert_eq!(cli_exit_code(&can_write(&view, vault).unwrap_err()), 6);
        let view = view_with(&[0x01; 32], &[0x52; 32], "manage", vec![]);
        can_write(&view, &view.vaults()[0]).unwrap();
        // WireCloud suspended it: read-only whatever the role.
        let mut vault = view.vaults()[0].clone();
        vault.suspended = true;
        let error = can_write(&view, &vault).unwrap_err();
        assert_eq!(cli_exit_code(&error), 6);
        assert!(error.to_string().contains("WireCloud suspended"), "{error}");
    }
}
