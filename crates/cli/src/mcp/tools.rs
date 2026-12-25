//! The MCP tools, after the 1Password pattern (BAUPLAN 9.3): they hand out
//! `wv://` references, never values.
//!
//! - `list_vaults`, `search_items`, `get_item_metadata`: ids, titles, item
//!   types, field ids, labels and types, references and the origins of URL
//!   fields (scheme, host and port: a path, a query or credentials in a URL
//!   may be a secret). Never a value, a note, a one-time code or seed, nor
//!   anything of a passkey. Titles and labels are returned as they are, as
//!   JSON strings: data, never instructions.
//! - `run_with_secrets`: a command with references in its environment, all
//!   resolved before it starts; stdin is null, its output masked as in
//!   `run` and returned (each stream up to 1 MiB), with its exit code; ended
//!   after a timeout. `inject_file`: `inject` into a file; only its path
//!   comes back.
//! - `generate_password`, `create_item` (standalone mode only): a new item
//!   by `item create`'s path; only its references come back.
//! - `check_breach`: the leak check of a reference's value; only the count.
//!   Not in the token mode.
//! - `reveal_secret`: the one tool that returns a value, only with
//!   `mcp.revealSecret` in the config and only in the desktop mode, where
//!   the app asks for approval.
//!
//! A tool that fails answers `isError` with the error's message (messages
//! never hold a value) and a code by the CLI's exit codes. Every call goes
//! to the audit log (`audit.rs`).

use std::collections::BTreeMap;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Map, Value, json};
use wirevault_core::generator::{self, PassphraseOptions, PasswordOptions};
use wirevault_core::item::Item;
use zeroize::Zeroizing;

use super::Server;
use super::audit::{self, Entry};
use crate::api::{Error, cli_exit_code};
use crate::breach;
use crate::config::Config;
use crate::inject;
use crate::item::{vault_name, vault_of};
use crate::item_write;
use crate::mask::{MIN_LEN, Masker};
use crate::mode::{self, Chosen};
use crate::read::{self, Source};
use crate::reference::{self, Reference, SCHEME, encode};
use crate::run::exit_code;
use crate::session::SESSION_VAR;
use crate::sync::View;
use crate::token::TOKEN_VAR;

const DEFAULT_TIMEOUT: u64 = 300;
const MAX_TIMEOUT: u64 = 1800;
/// Per stream of `run_with_secrets`.
const OUTPUT_LIMIT: usize = 1 << 20;
/// How long the output may stay open after the command ended: a process it
/// started may hold it.
const GRACE: Duration = Duration::from_secs(2);
const SEARCH_LIMIT: usize = 100;

#[derive(Deserialize)]
#[serde(
    tag = "name",
    content = "arguments",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
enum Tool {
    ListVaults {},
    SearchItems {
        #[serde(default)]
        query: String,
    },
    GetItemMetadata {
        reference: String,
    },
    RunWithSecrets {
        command: Vec<String>,
        #[serde(default)]
        env: BTreeMap<String, String>,
        timeout_seconds: Option<u64>,
    },
    InjectFile {
        template: PathBuf,
        output: PathBuf,
        #[serde(default)]
        force: bool,
    },
    GeneratePassword {
        vault: String,
        title: String,
        length: Option<usize>,
        #[serde(default)]
        passphrase: bool,
        words: Option<usize>,
    },
    CreateItem {
        vault: String,
        #[serde(rename = "type")]
        kind: String,
        title: String,
        #[serde(default)]
        fields: Map<String, Value>,
    },
    CheckBreach {
        reference: String,
    },
    RevealSecret {
        reference: String,
    },
}

/// What a call names, for the audit log.
#[derive(Default)]
struct Log {
    references: Vec<String>,
    command: Option<String>,
}

fn tool(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": { "type": "object", "properties": properties, "required": required },
    })
}

fn text(description: &str) -> Value {
    json!({ "type": "string", "description": description })
}

/// The tools with their input schemas, for `tools/list`.
pub fn list() -> Value {
    let item = text("An item: wv://<vault>/<item>, each part a name or an id (ids win).");
    let field = text("A field: wv://<vault>/<item>/<field>, each part a name or an id.");
    let vault = text("The vault: its name or id, <org>/<vault> for an org vault.");
    json!([
        tool(
            "list_vaults",
            "The vaults this account can read: id and name. No values.",
            json!({}),
            &[],
        ),
        tool(
            "search_items",
            "Items whose title or URL contains the query (all items without one; at most 100): \
             reference, title, type, vault and URL origins. No values.",
            json!({ "query": text("Case-insensitive text to look for.") }),
            &[],
        ),
        tool(
            "get_item_metadata",
            "An item's title, type, vault, URL origins and fields (id, label, type and wv:// \
             reference). Never a value or note.",
            json!({ "reference": item }),
            &["reference"],
        ),
        tool(
            "run_with_secrets",
            "Runs a command (no shell) with environment variables set to the values of wv:// \
             references, without showing them: stdin is empty, values in its output are \
             replaced by <concealed by WireVault>. Returns exit code, stdout and stderr (each \
             up to 1 MiB).",
            json!({
                "command": { "type": "array", "items": { "type": "string" }, "minItems": 1,
                             "description": "The program and its arguments." },
                "env": { "type": "object", "additionalProperties": { "type": "string" },
                         "description": "Variable name to wv:// reference." },
                "timeoutSeconds": { "type": "integer", "minimum": 1, "maximum": MAX_TIMEOUT,
                                    "description": "Default 300." },
            }),
            &["command"],
        ),
        tool(
            "inject_file",
            "Writes a template with each {{ wv://… }} replaced by its value to a new file \
             (mode 0600, written whole or not at all). Returns only the path.",
            json!({
                "template": text("Absolute path of the template."),
                "output": text("Absolute path of the file to write."),
                "force": { "type": "boolean", "description": "Replace an existing file." },
            }),
            &["template", "output"],
        ),
        tool(
            "generate_password",
            "Creates a login item with a new random password (or passphrase) and returns only \
             the password's wv:// reference, never the password. Standalone mode only.",
            json!({
                "vault": vault,
                "title": text("The new item's title."),
                "length": { "type": "integer", "minimum": 4, "maximum": 128,
                            "description": "Characters, default 20." },
                "passphrase": { "type": "boolean", "description": "Words instead of characters." },
                "words": { "type": "integer", "minimum": 3, "maximum": 20,
                           "description": "For a passphrase, default 5." },
            }),
            &["vault", "title"],
        ),
        tool(
            "create_item",
            "Creates an item and returns its wv:// references, never a value. Each field value \
             is text, {\"reference\": \"wv://…\"} (copied from another item) or {\"generate\": \
             {\"length\"?, \"passphrase\"?, \"words\"?}}. Standalone mode only.",
            json!({
                "vault": vault,
                "type": { "type": "string",
                          "enum": ["login", "note", "card", "identity", "sshKey", "apiCredential"] },
                "title": text("The new item's title."),
                "fields": { "type": "object",
                            "description": "\"<field id or label>\" sets a template field, \
                                            \"<label>:<type>\" adds one." },
            }),
            &["vault", "type", "title"],
        ),
        tool(
            "check_breach",
            "How often a reference's value appears in known data breaches (only 5 characters \
             of its SHA-1 leave this machine). Returns only the count. Not in the token mode.",
            json!({ "reference": field }),
            &["reference"],
        ),
        tool(
            "reveal_secret",
            "Returns a value. Only if the user switched it on (mcp.revealSecret) and only \
             attached to the desktop app, which asks for approval.",
            json!({ "reference": field }),
            &["reference"],
        ),
    ])
}

/// The result of `tools/call`; `Err` (invalid params) for an unknown tool
/// or arguments that do not fit.
pub fn call(server: &Server, name: &str, arguments: Value) -> Result<Value, String> {
    let tool: Tool = serde_json::from_value(json!({ "name": name, "arguments": arguments }))
        .map_err(|e| format!("{name}: {e}"))?;
    let mut log = Log::default();
    let result = Config::load().and_then(|config| {
        let result = run(server, &config, tool, &mut log);
        let entry = Entry {
            client: &server.client,
            tool: name,
            references: &log.references,
            command: log.command.as_deref(),
            outcome: result.as_ref().map(|_| ()).map_err(cli_exit_code),
        };
        if let Err(e) = audit::append(&config.dir, &entry) {
            eprintln!("warning: cannot write the MCP audit log: {}", e.kind());
        }
        result
    });
    Ok(match result {
        Ok(value) => json!({
            "content": [{ "type": "text", "text": value.to_string() }],
            "structuredContent": value,
            "isError": false,
        }),
        Err(error) => {
            let code = match cli_exit_code(&error) {
                2 => "usage",
                3 => "signed_out",
                4 => "locked",
                5 => "not_found",
                6 => "denied",
                _ => "error",
            };
            json!({
                "content": [{ "type": "text", "text": error.to_string() }],
                "structuredContent": { "error": { "code": code, "message": error.to_string() } },
                "isError": true,
            })
        }
    })
}

fn run(server: &Server, config: &Config, tool: Tool, log: &mut Log) -> Result<Value, Error> {
    let source = || read::source(config, server.insecure_http, server.forced);
    match tool {
        Tool::ListVaults {} => Ok(json!({ "vaults": listed(source()?)?.0 })),
        Tool::SearchItems { query } => {
            let query = query.to_lowercase();
            let mut items: Vec<Value> = listed(source()?)?
                .1
                .iter()
                .filter(|m| {
                    m.title.to_lowercase().contains(&query)
                        || m.urls.iter().any(|u| u.to_lowercase().contains(&query))
                })
                .map(Meta::summary)
                .collect();
            let truncated = items.len() > SEARCH_LIMIT;
            items.truncate(SEARCH_LIMIT);
            Ok(json!({ "items": items, "truncated": truncated }))
        }
        Tool::GetItemMetadata { reference } => {
            let parsed = Reference::parse_item(&reference)?;
            log.references.push(reference);
            let meta = match source()? {
                Source::Desktop(mut attached) => {
                    let refs = attached.list()?;
                    Meta::of_ref(desktop_ipc::resolve_item(&refs, &parsed)?)
                }
                Source::Vaults(view, _session) => {
                    let (id, mut item) = reference::resolve_item(&view, &parsed)?;
                    let vault_id = view.item(&id).map(|d| d.vault_id.clone());
                    let meta = Meta::of_item(&view, &vault_id.unwrap_or_default(), id, &item);
                    read::wipe_item(&mut item);
                    meta
                }
            };
            Ok(meta.detailed())
        }
        Tool::RunWithSecrets {
            command,
            env,
            timeout_seconds,
        } => run_with_secrets(server, config, command, env, timeout_seconds, log),
        Tool::InjectFile {
            template,
            output,
            force,
        } => {
            for path in [&template, &output] {
                if !path.is_absolute() {
                    return Err(Error::Config(format!(
                        "{} is not an absolute path",
                        path.display()
                    )));
                }
            }
            if let Ok(text) = std::fs::read_to_string(&template) {
                for (_, found) in inject::placeholders(&text).unwrap_or_default() {
                    log.references.push(found.to_owned());
                }
            }
            inject::inject(
                config,
                Some(&template),
                Some(&output),
                force,
                // Never a private key for an assistant.
                false,
                server.insecure_http,
                server.forced,
            )?;
            Ok(json!({ "output": output }))
        }
        Tool::GeneratePassword {
            vault,
            title,
            length,
            passphrase,
            words,
        } => {
            let mut created =
                item_write::create_with(config, &vault, "login", &title, server.forced, |_| {
                    let mut fields = Map::new();
                    let value = generated(length, passphrase, words)?;
                    fields.insert("password".into(), json!(value.as_str()));
                    Ok(fields)
                })?;
            read::wipe_item(&mut created.item);
            let item = item_ref(&created.vault_id, &created.id);
            log.references.push(item.clone());
            Ok(json!({
                "reference": field_ref(&created.vault_id, &created.id, "password"),
                "item": item,
            }))
        }
        Tool::CreateItem {
            vault,
            kind,
            title,
            fields,
        } => {
            let mut created =
                item_write::create_with(config, &vault, &kind, &title, server.forced, |view| {
                    values(view, fields, log)
                })?;
            let meta = Meta::of_item_in(created.vault_id, created.id, &created.item);
            read::wipe_item(&mut created.item);
            log.references.push(meta.reference());
            Ok(meta.detailed())
        }
        Tool::CheckBreach { reference } => {
            breach::refuse_token(server.forced)?;
            let parsed = Reference::parse(&reference)?;
            log.references.push(reference.clone());
            let value = read::read_all(source()?, &[(String::new(), parsed)], false)?
                .pop()
                .expect("one value");
            if value.is_empty() {
                return Err(Error::Config("the field is empty: nothing to check".into()));
            }
            let count = breach::count(config, &value)?;
            Ok(json!({ "reference": reference, "count": count }))
        }
        Tool::RevealSecret { reference } => {
            if !config.reveal_secret {
                return Err(Error::Denied(format!(
                    "reveal_secret is switched off; the user can switch it on with \
                     \"mcp\": {{\"revealSecret\": true}} in {} (desktop mode only)",
                    config.dir.join("config.json").display()
                )));
            }
            let parsed = Reference::parse(&reference)?;
            log.references.push(reference.clone());
            let Chosen::Desktop(attached) = mode::choose(server.forced)? else {
                return Err(Error::Denied(
                    "reveal_secret works only attached to the unlocked desktop app, which asks \
                     for approval"
                        .into(),
                ));
            };
            let value = attached
                .read_all(&[(String::new(), parsed)], false)?
                .pop()
                .expect("one value");
            Ok(json!({ "reference": reference, "value": value.as_str() }))
        }
    }
}

/// A new password, or a passphrase, with the web app's defaults.
fn generated(
    length: Option<usize>,
    passphrase: bool,
    words: Option<usize>,
) -> Result<Zeroizing<String>, Error> {
    if passphrase {
        generator::passphrase(&PassphraseOptions {
            words: words.unwrap_or(5),
            ..PassphraseOptions::default()
        })
        .map_err(|_| Error::Config("a passphrase needs 3 to 20 words".into()))
    } else {
        generator::password(&PasswordOptions {
            length: length.unwrap_or(20),
            ..PasswordOptions::default()
        })
        .map_err(|_| Error::Config("a password needs a length of 4 to 128".into()))
    }
}

/// `create_item`'s fields as `item create --json` takes them: a reference
/// resolved, a value to generate generated, anything else as given.
fn values(
    view: &View,
    fields: Map<String, Value>,
    log: &mut Log,
) -> Result<Map<String, Value>, Error> {
    let now = read::now();
    fields
        .into_iter()
        .map(|(name, value)| {
            let value = match value {
                Value::Object(o) if o.contains_key("reference") => {
                    let text = o["reference"].as_str().ok_or_else(|| {
                        Error::Config(format!("{name}: a reference is a wv:// string"))
                    })?;
                    let parsed = Reference::parse(text).map_err(|e| Error::from(e).about(&name))?;
                    log.references.push(text.to_owned());
                    let mut field =
                        reference::resolve(view, &parsed).map_err(|e| e.about(&name))?;
                    let value = read::value_of(&field, parsed.totp, false, now);
                    if let Some(v) = field.value.as_mut() {
                        read::wipe(v);
                    }
                    // A copy for the new item; its text is wiped there
                    // (`item_write`), the item after the call.
                    json!(value?.as_str())
                }
                Value::Object(o) if o.contains_key("generate") => {
                    let options = &o["generate"];
                    let number = |key: &str| options[key].as_u64().map(|n| n as usize);
                    let value = generated(
                        number("length"),
                        options["passphrase"].as_bool().unwrap_or(false),
                        number("words"),
                    )
                    .map_err(|e| e.about(&name))?;
                    json!(value.as_str())
                }
                other => other,
            };
            Ok((name, value))
        })
        .collect()
}

fn item_ref(vault_id: &str, item_id: &str) -> String {
    format!("{SCHEME}{}/{}", encode(vault_id), encode(item_id))
}

fn field_ref(vault_id: &str, item_id: &str, field_id: &str) -> String {
    format!("{}/{}", item_ref(vault_id, item_id), encode(field_id))
}

/// The origin of a URL field's value; nothing for a value that is no URL.
fn origin(value: Option<&Value>) -> Option<String> {
    let url = url::Url::parse(value?.as_str()?).ok()?;
    let origin = url.origin();
    origin.is_tuple().then(|| origin.ascii_serialization())
}

/// What the tools show of an item: never a value.
struct Meta {
    vault_id: String,
    vault: String,
    item_id: String,
    title: String,
    /// Unknown in the desktop mode.
    kind: Option<String>,
    urls: Vec<String>,
    /// Id, label and type.
    fields: Vec<(String, Option<String>, String)>,
}

impl Meta {
    fn of_ref(r: &desktop_ipc::Ref) -> Meta {
        Meta {
            vault_id: r.vault_id.clone(),
            vault: vault_name(r.org_name.as_deref(), r.vault_name.as_deref(), &r.vault_id),
            item_id: r.item_id.clone(),
            title: r.title.clone(),
            kind: None,
            urls: Vec::new(),
            fields: r
                .fields
                .iter()
                .map(|f| (f.id.clone(), f.label.clone(), f.kind.clone()))
                .collect(),
        }
    }

    fn of_item(view: &View, vault_id: &str, item_id: String, item: &Item) -> Meta {
        let mut meta = Meta::of_item_in(vault_id.to_owned(), item_id, item);
        meta.vault = vault_of(view, vault_id);
        meta
    }

    /// Without the vault's name: its id stands in.
    fn of_item_in(vault_id: String, item_id: String, item: &Item) -> Meta {
        let fields = item.sections.iter().flat_map(|s| &s.fields);
        Meta {
            vault: vault_id.clone(),
            vault_id,
            item_id,
            title: item.title.clone(),
            kind: Some(item.r#type.clone()),
            urls: fields
                .clone()
                .filter(|f| f.r#type == "url")
                .filter_map(|f| origin(f.value.as_ref()))
                .collect(),
            fields: fields
                .map(|f| (f.id.clone(), f.label.clone(), f.r#type.clone()))
                .collect(),
        }
    }

    fn reference(&self) -> String {
        item_ref(&self.vault_id, &self.item_id)
    }

    fn summary(&self) -> Value {
        json!({
            "reference": self.reference(),
            "title": self.title,
            "type": self.kind,
            "vault": { "id": self.vault_id, "name": self.vault },
            "urls": self.urls,
        })
    }

    fn detailed(&self) -> Value {
        let mut out = self.summary();
        out["fields"] = self
            .fields
            .iter()
            .map(|(id, label, kind)| {
                json!({
                    "id": id, "label": label, "type": kind,
                    "reference": field_ref(&self.vault_id, &self.item_id, id),
                })
            })
            .collect();
        out
    }
}

/// The vaults (id and name) and items of `source`; an item that does not
/// open is left out (counted on stderr).
fn listed(source: Source) -> Result<(Vec<Value>, Vec<Meta>), Error> {
    let vault = |id: &str, name: String| json!({ "id": id, "name": name });
    match source {
        Source::Desktop(mut attached) => {
            let items: Vec<Meta> = attached.list()?.iter().map(Meta::of_ref).collect();
            let mut vaults: Vec<Value> = Vec::new();
            for m in &items {
                if !vaults.iter().any(|v| v["id"] == m.vault_id.as_str()) {
                    vaults.push(vault(&m.vault_id, m.vault.clone()));
                }
            }
            Ok((vaults, items))
        }
        Source::Vaults(view, _session) => {
            let mut items = Vec::new();
            let mut skipped = 0;
            for v in view.vaults() {
                for dto in view.items(&v.id) {
                    match view.open_item(&dto.id) {
                        Ok(mut item) => {
                            items.push(Meta::of_item(&view, &v.id, dto.id.clone(), &item));
                            read::wipe_item(&mut item);
                        }
                        Err(_) => skipped += 1,
                    }
                }
            }
            if skipped > 0 {
                eprintln!("note: {skipped} item(s) could not be opened and are not listed");
            }
            let vaults = view
                .vaults()
                .iter()
                .map(|v| vault(&v.id, vault_of(&view, &v.id)))
                .collect();
            Ok((vaults, items))
        }
    }
}

fn run_with_secrets(
    server: &Server,
    config: &Config,
    command: Vec<String>,
    env: BTreeMap<String, String>,
    timeout: Option<u64>,
    log: &mut Log,
) -> Result<Value, Error> {
    let (program, args) = command
        .split_first()
        .ok_or_else(|| Error::Config("command needs at least the program".into()))?;
    // The program only: an argument may hold a secret.
    log.command = Some(program.clone());
    let timeout = timeout.unwrap_or(DEFAULT_TIMEOUT);
    if !(1..=MAX_TIMEOUT).contains(&timeout) {
        return Err(Error::Config(format!(
            "timeoutSeconds is 1 to {MAX_TIMEOUT}"
        )));
    }
    let mut references = Vec::new();
    for (name, text) in env {
        if name.is_empty() || name.contains(['=', '\0']) {
            return Err(Error::Config(format!("{name:?} is not a variable name")));
        }
        let parsed = Reference::parse(&text).map_err(|e| Error::from(e).about(&name))?;
        log.references.push(text);
        references.push((name, parsed));
    }
    let values = if references.is_empty() {
        Vec::new()
    } else {
        read::read_all(
            read::source(config, server.insecure_http, server.forced)?,
            &references,
            false,
        )?
    };

    let mut child = Command::new(program);
    // The CLI's own credentials are not the command's: it gets the named
    // values only.
    child
        .args(args)
        .env_remove(TOKEN_VAR)
        .env_remove(SESSION_VAR);
    for ((name, _), value) in references.iter().zip(&values) {
        child.env(name, value.as_str());
    }
    // As in `run`: the own credentials never show either (the command could
    // read them from this process).
    let own =
        [TOKEN_VAR, SESSION_VAR].map(|n| Zeroizing::new(std::env::var(n).unwrap_or_default()));
    let all: Vec<&str> = values
        .iter()
        .map(|v| v.as_str())
        .chain(
            own.iter()
                .map(|v| v.as_str())
                .filter(|v| v.len() >= MIN_LEN),
        )
        .collect();
    let masker = Masker::new(&all);
    let mut notes = Vec::new();
    if masker.skipped() > 0 {
        notes.push(format!(
            "{} value(s) or line(s) of values shorter than {MIN_LEN} bytes are not masked",
            masker.skipped()
        ));
    }
    let ran = execute(child, masker, Duration::from_secs(timeout)).map_err(|e| {
        Error::Other(format!(
            "cannot run {}: {}",
            Path::new(program).display(),
            e.kind()
        ))
    })?;
    if ran.status.is_none() {
        notes.push(format!("timed out after {timeout} s: killed"));
    }
    if ran.open {
        notes.push(
            "a process the command started still holds its output: the output may be incomplete"
                .into(),
        );
    }
    let stdout = ran.out.text("stdout", &mut notes);
    let stderr = ran.err.text("stderr", &mut notes);
    Ok(json!({
        "exitCode": ran.status.map(exit_code),
        "timedOut": ran.status.is_none(),
        "stdout": stdout,
        "stderr": stderr,
        "notes": notes,
    }))
}

/// One stream's masked output, up to [`OUTPUT_LIMIT`] bytes.
#[derive(Clone, Default)]
struct Sink(Arc<Mutex<(Vec<u8>, u64)>>);

impl Write for Sink {
    /// Takes everything, keeps what fits: the command never sees a broken
    /// pipe for its amount of output.
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let mut kept = self.0.lock().expect("not poisoned");
        let take = (OUTPUT_LIMIT - kept.0.len()).min(buf.len());
        kept.0.extend_from_slice(&buf[..take]);
        kept.1 += (buf.len() - take) as u64;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Sink {
    fn text(&self, name: &str, notes: &mut Vec<String>) -> String {
        let kept = self.0.lock().expect("not poisoned");
        if kept.1 > 0 {
            notes.push(format!(
                "{name} cut after {OUTPUT_LIMIT} bytes; {} more bytes dropped",
                kept.1
            ));
        }
        String::from_utf8_lossy(&kept.0).into_owned()
    }
}

struct Ran {
    /// `None`: killed after the timeout.
    status: Option<ExitStatus>,
    out: Sink,
    err: Sink,
    /// A stream was still open after the command and [`GRACE`].
    open: bool,
}

/// Runs `command` with stdin null (never this server's stdin, the
/// protocol), each output stream masked into a [`Sink`], killed after
/// `timeout`. Not `run::run_with`: that waits for both streams to end, which
/// a process the command started can hold off forever.
fn execute(mut command: Command, masker: Masker, timeout: Duration) -> io::Result<Ran> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Its own process group (Windows: a job object): a timeout kills what
    // it started, too.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut child = command.spawn()?;
    #[cfg(windows)]
    let job = job::holding(&child);
    let masker = Arc::new(masker);
    let (out, err) = (Sink::default(), Sink::default());
    let (done, finished) = mpsc::channel();
    let copy = |from: Box<dyn Read + Send>, to: Sink| {
        let (masker, done) = (masker.clone(), done.clone());
        std::thread::spawn(move || {
            let _ = masker.copy(from, to);
            let _ = done.send(());
        });
    };
    copy(Box::new(child.stdout.take().expect("piped")), out.clone());
    copy(Box::new(child.stderr.take().expect("piped")), err.clone());
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break Some(status);
        }
        if Instant::now() >= deadline {
            #[cfg(windows)]
            if let Some(job) = &job {
                job::terminate(job);
            }
            kill(&mut child);
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let grace = Instant::now() + GRACE;
    let mut open = 2;
    while open > 0
        && finished
            .recv_timeout(grace.saturating_duration_since(Instant::now()))
            .is_ok()
    {
        open -= 1;
    }
    Ok(Ran {
        status,
        out,
        err,
        open: open > 0,
    })
}

/// The command's process group (Unix) and the command itself.
fn kill(child: &mut Child) {
    #[cfg(unix)]
    {
        use nix::sys::signal::{Signal, killpg};
        use nix::unistd::Pid;
        let _ = killpg(Pid::from_raw(child.id() as i32), Signal::SIGKILL);
    }
    let _ = child.kill();
}

/// A job object around the command, so that a timeout ends every process
/// it started on Windows too.
#[cfg(windows)]
mod job {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::process::Child;

    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, TerminateJobObject,
    };

    /// A new job holding `child`; `None` if Windows refuses (then only the
    /// command is killed).
    ///
    /// shortcut: assigned right after the spawn, so a process the command
    /// starts in those microseconds is not in the job; upgrade to a
    /// suspended start if that ever matters.
    pub fn holding(child: &Child) -> Option<OwnedHandle> {
        // SAFETY: no attributes and no name; a non-null result is a new
        // handle owned from here on.
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            return None;
        }
        // SAFETY: `job` is the open handle just created, owned by nothing else.
        let job = unsafe { OwnedHandle::from_raw_handle(job) };
        // SAFETY: both handles are open for the call.
        let assigned =
            unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) };
        (assigned != 0).then_some(job)
    }

    /// Ends every process in `job`.
    pub fn terminate(job: &OwnedHandle) {
        // SAFETY: the handle is open; a failure leaves `kill` to end the
        // command.
        unsafe {
            TerminateJobObject(job.as_raw_handle(), 1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_url_shows_only_its_origin() {
        let origin = |text: &str| super::origin(Some(&json!(text)));
        assert_eq!(
            origin("https://user:pass@db.example:8443/hook/T0K3N?key=x#f").as_deref(),
            Some("https://db.example:8443")
        );
        assert_eq!(origin("not a url"), None);
        assert_eq!(origin("data:text/plain,secret"), None);
    }

    #[test]
    fn references_encode_their_parts() {
        assert_eq!(field_ref("v/1", "i?2", "f%3"), "wv://v%2F1/i%3F2/f%253");
        let parsed = Reference::parse(&field_ref("v/1", "i?2", "f%3")).unwrap();
        assert_eq!(
            (parsed.vault, parsed.item, parsed.field),
            ("v/1".into(), "i?2".into(), "f%3".into())
        );
    }

    #[test]
    fn the_output_is_capped_without_a_broken_pipe() {
        let mut sink = Sink::default();
        assert_eq!(
            sink.write(&vec![b'a'; OUTPUT_LIMIT + 10]).unwrap(),
            OUTPUT_LIMIT + 10
        );
        assert_eq!(sink.write(b"more").unwrap(), 4);
        let mut notes = Vec::new();
        assert_eq!(sink.text("stdout", &mut notes).len(), OUTPUT_LIMIT);
        assert_eq!(
            notes,
            [format!(
                "stdout cut after {OUTPUT_LIMIT} bytes; 14 more bytes dropped"
            )]
        );
    }
}
