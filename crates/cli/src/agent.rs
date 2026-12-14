//! `wirevault ssh-agent --key wv://… [--key …] [--socket <path>] [--confirm]`:
//! an SSH agent without a window for the named keys only, in the standalone
//! and the token mode. The desktop app has its own agent: the desktop mode
//! is exit code 6.
//!
//! - Every `--key` resolves before anything listens: an `sshKey` field
//!   (`wv://<vault>/<item>/<field>`) or an item with one `sshKey` field
//!   (`wv://<vault>/<item>`), each also with `<org>/` in front. An error
//!   ends it with its exit code.
//! - Protocol (`ssh-agent-proto`) and listener (`local-listen`) are the
//!   desktop app's: the same answers, rights and bounds; adding, removing
//!   and locking are refused. Its own default address, never the app's.
//! - Key material: the sealed items of the named keys and their vaults'
//!   keys stay in memory (the other vault keys are dropped); each signature
//!   opens the private key and wipes it after signing. Public keys stay.
//! - `--confirm` asks on the terminal (`/dev/tty`, on Windows the console)
//!   before each signature, one question at a time; without a terminal
//!   every signature is refused.
//! - It ends on SIGINT, SIGTERM or SIGHUP (Windows: Ctrl-C) with 0; on
//!   `wirevault lock` with 4 (the session file gone or no longer opening,
//!   checked every 5 s and before each signature); in the token mode at
//!   the session's `expiresAt` or on a `401` with 3 (the expiry checked
//!   every 5 s and before each signature, the server every 60 s and before
//!   each signature). Then the socket goes and the token session ends.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use local_listen::{Peer, Queue};
use serde_json::Value;
use ssh_agent_proto::{self as protocol, Request};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio::time::Instant;
use wirevault_core::item::Item;
use wirevault_core::ssh::{agent_public_blob, agent_sign, agent_verify, host_key_fingerprint};
use zeroize::{Zeroize, Zeroizing};

use crate::api::{Api, Error};
use crate::config::Config;
use crate::item::clean;
use crate::mode::{self, Chosen, Mode};
use crate::read::now;
use crate::reference::{self, Reference};
use crate::session::{self, SESSION_VAR};
use crate::sync::{self, View};
use crate::token::{self, TokenSession};

/// How often the agent checks that it may go on.
const TICK: Duration = Duration::from_secs(5);
/// The token mode asks the server every this many ticks (60 s).
const SERVER_TICKS: u32 = 12;
/// How long a signature waits for its turn to ask (`--confirm`).
const WAIT: Duration = Duration::from_secs(60);

/// A named key: public data and where its private key is sealed.
struct Key {
    blob: Vec<u8>,
    /// The item's title: the comment `ssh-add -L` shows.
    name: String,
    item_id: String,
    field_id: String,
}

/// What ends the agent besides a signal.
enum Life {
    /// The session file of `wirevault unlock`, opened with this shell's key.
    Standalone {
        config: Config,
        user_id: String,
        session_key: Zeroizing<String>,
    },
    /// Taken out, and so ended on the server, when the agent ends.
    Token(Mutex<Option<TokenSession>>),
}

impl Life {
    /// `Ok` while the agent may sign. `server`: the token mode asks the
    /// server too; a server it cannot reach does not end it (the expiry
    /// still does).
    fn check(&self, server: bool) -> Result<(), Error> {
        match self {
            Life::Standalone {
                config,
                user_id,
                session_key,
            } => session::open_unlocked(config, user_id, Some(session_key)).map(drop),
            Life::Token(session) => {
                let session = session.lock().unwrap_or_else(PoisonError::into_inner);
                let Some(session) = session.as_ref() else {
                    return Err(Error::SignedOut("the token session has ended".into()));
                };
                if session.expires_at.is_some_and(|at| now() >= at) {
                    return Err(Error::SignedOut("the token session has expired".into()));
                }
                if server {
                    match session.check() {
                        Err(e @ Error::SignedOut(_)) => return Err(e),
                        Err(e) => eprintln!("note: cannot check the token session: {e}"),
                        Ok(()) => {}
                    }
                }
                Ok(())
            }
        }
    }

    /// Ends the token session (best effort, at most 3 s).
    fn end(&self) {
        if let Life::Token(session) = self {
            drop(
                session
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .take(),
            );
        }
    }
}

/// Where `--confirm` asks.
struct Terminal {
    input: PathBuf,
    output: PathBuf,
}

impl Terminal {
    fn own() -> Self {
        let (input, output) = if cfg!(windows) {
            ("CONIN$", "CONOUT$")
        } else {
            ("/dev/tty", "/dev/tty")
        };
        Terminal {
            input: input.into(),
            output: output.into(),
        }
    }

    /// Whether the user answers `question` with `y` or `yes`. No terminal
    /// or no answer is no.
    fn ask(&self, question: &str) -> bool {
        let answer = || -> std::io::Result<String> {
            let input = std::fs::File::open(&self.input)?;
            let mut output = std::fs::OpenOptions::new().write(true).open(&self.output)?;
            write!(output, "{question} [y/N] ")?;
            output.flush()?;
            let mut line = String::new();
            BufReader::new(input).read_line(&mut line)?;
            Ok(line)
        };
        answer().is_ok_and(|a| matches!(a.trim().to_lowercase().as_str(), "y" | "yes"))
    }
}

struct Agent {
    keys: Vec<Key>,
    view: View,
    life: Life,
    /// `--confirm`.
    confirm: Option<Terminal>,
    queue: Queue,
    /// `Ok`: a signal; `Err`: locked or signed out.
    ends: mpsc::UnboundedSender<Result<(), Error>>,
}

impl Agent {
    /// One signature, blocking: the question, the check, the signing. Each
    /// outcome is a line on stderr.
    fn sign(
        &self,
        key: &Key,
        process: &Peer,
        host: Option<&str>,
        data: &[u8],
        flags: u32,
    ) -> Option<Vec<u8>> {
        let fingerprint = host_key_fingerprint(&key.blob);
        let mut who = match (&process.name, process.pid) {
            (Some(name), Some(pid)) => format!("{} (pid {pid})", clean(name)),
            (None, Some(pid)) => format!("pid {pid}"),
            _ => "an unknown process".into(),
        };
        if let Some(host) = host {
            who += &format!(", login to the host {host}");
        }
        let signed = (|| {
            if let Some(terminal) = &self.confirm {
                let question = format!(
                    "WireVault SSH agent: sign with {:?} ({fingerprint}) for {who}?",
                    key.name
                );
                if !terminal.ask(&question) {
                    return Err("not confirmed (or no terminal to ask on)");
                }
            }
            if let Err(e) = self.life.check(true) {
                let _ = self.ends.send(Err(e));
                return Err("the agent is ending");
            }
            self.signature(key, data, flags)
        })();
        match &signed {
            Ok(_) => eprintln!("signed with {:?} ({fingerprint}) for {who}", key.name),
            Err(why) => eprintln!(
                "refused a signature with {:?} ({fingerprint}) for {who}: {why}",
                key.name
            ),
        }
        signed.ok()
    }

    /// Opens the private key, signs, wipes it.
    fn signature(&self, key: &Key, data: &[u8], flags: u32) -> Result<Vec<u8>, &'static str> {
        let mut item = self
            .view
            .open_item(&key.item_id)
            .map_err(|_| "its item does not open")?;
        let private = item
            .sections
            .iter()
            .flat_map(|s| &s.fields)
            .find(|f| f.id == key.field_id)
            .and_then(|f| f.value.as_ref()?.get("privateKey")?.as_str())
            .map(|p| Zeroizing::new(p.to_owned()));
        scrub(&mut item);
        let private = private.ok_or("its private key is gone")?;
        let signature = agent_sign(&private, data, flags)
            .map_err(|_| "the key cannot sign (a passphrase, or a type the agent does not sign)")?;
        drop(private);
        // The stored public key, which was listed, must be the private key's.
        if agent_verify(&key.blob, data, &signature) {
            Ok(signature)
        } else {
            Err("the private key does not belong to the listed public key")
        }
    }
}

/// Wipes every text in `item`'s fields, the private key above all.
fn scrub(item: &mut Item) {
    fn wipe(value: &mut Value) {
        match value {
            Value::String(s) => s.zeroize(),
            Value::Array(values) => values.iter_mut().for_each(wipe),
            Value::Object(map) => map.values_mut().for_each(wipe),
            _ => {}
        }
    }
    for field in item.sections.iter_mut().flat_map(|s| &mut s.fields) {
        if let Some(value) = &mut field.value {
            wipe(value);
        }
    }
}

/// Answers one client until it hangs up or sends no complete message for
/// [`local_listen::IDLE`], as the desktop app's agent does. `bound`: the
/// host key fingerprint and session id of the last valid `session-bind`.
async fn serve(mut stream: impl AsyncRead + AsyncWrite + Unpin, process: Peer, agent: Arc<Agent>) {
    let mut bound: Option<(String, Vec<u8>)> = None;
    while let Ok(Ok(Some(body))) =
        tokio::time::timeout(local_listen::IDLE, protocol::read(&mut stream)).await
    {
        let reply = match protocol::parse(&body) {
            Request::Identities => protocol::identities(
                agent
                    .keys
                    .iter()
                    .map(|key| (key.blob.as_slice(), key.name.as_str())),
            ),
            Request::Sign { blob, data, flags } => {
                let host = bound
                    .as_ref()
                    .filter(|(_, session)| protocol::is_login_of(&data, session))
                    .map(|(host, _)| host.clone());
                sign(&agent, &process, host, &blob, data, flags)
                    .await
                    .map_or_else(protocol::failure, |s| protocol::signature(&s))
            }
            Request::SessionBind {
                host_key,
                session_id,
                signature,
            } if agent_verify(&host_key, &session_id, &signature) => {
                bound = Some((host_key_fingerprint(&host_key), session_id));
                protocol::success()
            }
            // Adding, removing, locking, anything else: refused.
            _ => protocol::failure(),
        };
        if stream.write_all(&reply).await.is_err() {
            break;
        }
    }
}

async fn sign(
    agent: &Arc<Agent>,
    process: &Peer,
    host: Option<String>,
    blob: &[u8],
    data: Vec<u8>,
    flags: u32,
) -> Option<Vec<u8>> {
    let index = agent.keys.iter().position(|key| key.blob == blob)?;
    // One question at a time; no turn within WAIT is a refusal.
    let _turn = match agent.confirm {
        Some(_) => Some(agent.queue.turn(Instant::now() + WAIT).await?),
        None => None,
    };
    let (signing, process) = (agent.clone(), process.clone());
    tokio::task::spawn_blocking(move || {
        signing.sign(
            &signing.keys[index],
            &process,
            host.as_deref(),
            &data,
            flags,
        )
    })
    .await
    .ok()?
}

/// A `--key` with the forms it parses as: three parts fit both.
struct KeyRef<'a> {
    text: &'a str,
    as_field: Option<Reference>,
    as_item: Option<Reference>,
}

impl<'a> KeyRef<'a> {
    /// A usage error (exit code 2) if it is neither form.
    fn parse(text: &'a str) -> Result<Self, Error> {
        let as_field = Reference::parse(text).ok();
        if as_field.as_ref().is_some_and(|r| r.totp) {
            return Err(Error::Config(format!(
                "{text:?}: an SSH key takes no ?attribute"
            )));
        }
        let as_item = Reference::parse_item(text).ok();
        if as_field.is_none() && as_item.is_none() {
            return Err(Error::Config(format!(
                "{text:?} is not a reference to an SSH key: use wv://<vault>/<item> or \
                 wv://<vault>/<item>/<field> (encode / in a name as %2F)"
            )));
        }
        Ok(KeyRef {
            text,
            as_field,
            as_item,
        })
    }

    /// The key it names. If both forms name a key, that is ambiguous; if
    /// neither does, the field form's error counts.
    fn resolve(&self, view: &View) -> Result<Key, Error> {
        let by_field = self
            .as_field
            .as_ref()
            .map(|r| key_of(view, r, Some(&r.field)));
        let by_item = self.as_item.as_ref().map(|r| key_of(view, r, None));
        match (by_field, by_item) {
            (Some(Ok(a)), Some(Ok(b)))
                if (&a.item_id, &a.field_id) != (&b.item_id, &b.field_id) =>
            {
                Err(Error::NotFound(format!(
                    "ambiguous: {:?} names the field {} of the item {} and the item {}; \
                     use ids",
                    self.text, a.field_id, a.item_id, b.item_id
                )))
            }
            (Some(Ok(key)), _) | (_, Some(Ok(key))) => Ok(key),
            (Some(Err(e)), _) | (None, Some(Err(e))) => Err(e),
            (None, None) => unreachable!("parse needs one form"),
        }
    }
}

/// The key of the item `r` names: its field `field`, or its one `sshKey`
/// field. The opened item is wiped before this returns.
fn key_of(view: &View, r: &Reference, field: Option<&str>) -> Result<Key, Error> {
    let (item_id, mut item) = reference::resolve_item(view, r)?;
    let key = key_in(&item, item_id, field);
    scrub(&mut item);
    key
}

fn key_in(item: &Item, item_id: String, field: Option<&str>) -> Result<Key, Error> {
    let field = match field {
        Some(part) => reference::field_of(item, part)?,
        None => {
            let keys: Vec<_> = item
                .sections
                .iter()
                .flat_map(|s| &s.fields)
                .filter(|f| f.r#type == "sshKey")
                .collect();
            match keys[..] {
                [key] => key,
                [] => {
                    return Err(Error::NotFound(format!(
                        "not_found: the item {item_id} has no SSH key field"
                    )));
                }
                _ => {
                    let ids: Vec<_> = keys.iter().map(|f| f.id.as_str()).collect();
                    return Err(Error::NotFound(format!(
                        "ambiguous: the item {item_id} has {} SSH key fields; name one of: {}",
                        keys.len(),
                        ids.join(", ")
                    )));
                }
            }
        }
    };
    if field.r#type != "sshKey" {
        return Err(Error::Config(format!(
            "the field {:?} is a {} field, not an SSH key",
            field.id, field.r#type
        )));
    }
    let text = |k: &str| {
        field
            .value
            .as_ref()
            .and_then(|v| v.get(k)?.as_str())
            .unwrap_or("")
    };
    if text("privateKey").is_empty() {
        return Err(Error::NotFound(
            "not_found: the SSH key has no private key stored".into(),
        ));
    }
    let public = text("publicKey");
    // As the desktop app's agent.
    if public.starts_with("ssh-dss") || public.starts_with("sk-") {
        return Err(Error::Denied(
            "DSA and security key (sk-) keys are not offered by the agent".into(),
        ));
    }
    let blob = agent_public_blob(public)
        .map_err(|_| Error::Other("the SSH key's public key cannot be read".into()))?;
    Ok(Key {
        blob,
        name: clean(&item.title),
        item_id,
        field_id: field.id.clone(),
    })
}

/// The token of this call's mode, `None` standalone; the desktop mode is
/// refused (exit code 6).
fn token_of<A>(chosen: Chosen<A>) -> Result<Option<Zeroizing<String>>, Error> {
    match chosen {
        Chosen::Desktop(_) => Err(Error::Denied(
            "the desktop app has its own SSH agent: switch it on in its settings, \
             or use --mode standalone or --mode token"
                .into(),
        )),
        Chosen::Token(token) => Ok(Some(token)),
        Chosen::Standalone => Ok(None),
    }
}

#[cfg(unix)]
fn default_address() -> Result<PathBuf, Error> {
    local_listen::socket_path("cli-ssh-agent.sock")
        .ok_or_else(|| Error::Config("no home folder for the socket: use --socket".into()))
}

#[cfg(windows)]
fn default_address() -> Result<PathBuf, Error> {
    Ok(local_listen::pipe_name("cli-ssh-agent").into())
}

/// `text` for a POSIX shell: as it is if it is plain, else single-quoted.
fn shell_quote(text: &str) -> String {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b"/._-+:@%,=".contains(&b);
    if !text.is_empty() && text.bytes().all(plain) {
        text.to_owned()
    } else {
        format!("'{}'", text.replace('\'', r"'\''"))
    }
}

/// Serves `keys` until a signal, a lock or the end of the token session.
pub fn run(
    config: Config,
    keys: &[String],
    socket: Option<PathBuf>,
    confirm: bool,
    insecure_http: bool,
    forced: Option<Mode>,
) -> Result<(), Error> {
    let refs = keys
        .iter()
        .map(|k| KeyRef::parse(k))
        .collect::<Result<Vec<_>, _>>()?;
    let address = match socket {
        // The export line must hold from any folder (a pipe name is
        // absolute).
        #[cfg(unix)]
        Some(path) => std::path::absolute(&path)
            .map_err(|e| Error::Config(format!("--socket {}: {e}", path.display())))?,
        #[cfg(windows)]
        Some(path) => path,
        None => default_address()?,
    };
    let address_text = address
        .to_str()
        .ok_or_else(|| Error::Config("the socket path is not valid UTF-8".into()))?
        .to_owned();
    let (mut view, life) = match token_of(mode::choose(forced)?)? {
        Some(token) => {
            let session = token::sign_in(&token, &mode::token_server(insecure_http)?)?;
            (session.sync()?, Life::Token(Mutex::new(Some(session))))
        }
        None => {
            // The account key is dropped after the sync: the vault keys
            // the view holds are enough.
            let (session, unlocked) = session::unlocked(&config)?;
            let view = sync::sync(&Api::new(config.origin()?, Some(&session.token)), &unlocked)?;
            let session_key = Zeroizing::new(std::env::var(SESSION_VAR).unwrap_or_default());
            let life = Life::Standalone {
                config,
                user_id: session.user_id.clone(),
                session_key,
            };
            (view, life)
        }
    };
    let mut keys: Vec<Key> = Vec::new();
    for r in &refs {
        let key = r.resolve(&view).map_err(|e| e.about(r.text))?;
        if !keys.iter().any(|k| k.blob == key.blob) {
            keys.push(key);
        }
    }
    view.retain_items(&keys.iter().map(|k| k.item_id.as_str()).collect::<Vec<_>>());

    let terminal = confirm.then(Terminal::own);
    if terminal
        .as_ref()
        .is_some_and(|t| std::fs::File::open(&t.input).is_err())
    {
        eprintln!("warning: no terminal to confirm on: every signature will be refused");
    }
    let (ends, ended) = mpsc::unbounded_channel();
    let agent = Arc::new(Agent {
        keys,
        view,
        life,
        confirm: terminal,
        queue: Queue::default(),
        ends: ends.clone(),
    });
    ctrlc::set_handler(move || {
        let _ = ends.send(Ok(()));
    })
    .map_err(|_| Error::Other("cannot install the signal handler".into()))?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| Error::Other(format!("cannot start the agent: {e}")))?;
    let result = runtime.block_on(watch(agent.clone(), &address, &address_text, ended));
    // A question on the terminal may still wait for its answer: not for it.
    runtime.shutdown_background();
    agent.life.end();
    if result.is_ok() {
        eprintln!("WireVault SSH agent stopped");
    }
    result
}

/// Listens on `address` (its socket goes when this returns) and waits for
/// the end, checking every [`TICK`].
async fn watch(
    agent: Arc<Agent>,
    address: &Path,
    address_text: &str,
    mut ended: mpsc::UnboundedReceiver<Result<(), Error>>,
) -> Result<(), Error> {
    let serving = agent.clone();
    let _running = local_listen::start(address, move |stream, process| {
        serve(stream, process, serving.clone())
    })
    .map_err(|error| {
        Error::Other(match error {
            "in_use" => format!(
                "{address_text} is in use: another agent listens there; end it or use --socket"
            ),
            "foreign" => format!("{address_text} is not this user's socket: use --socket"),
            _ => format!("cannot listen on {address_text}"),
        })
    })?;
    let pid = std::process::id();
    let count = agent.keys.len();
    if cfg!(windows) {
        println!("{address_text}");
        eprintln!(
            "WireVault SSH agent (pid {pid}) serving {count} key(s) on this pipe; \
             point SSH_AUTH_SOCK at it, in PowerShell: $env:SSH_AUTH_SOCK = '{address_text}'"
        );
    } else {
        println!("export SSH_AUTH_SOCK={}", shell_quote(address_text));
        eprintln!(
            "WireVault SSH agent (pid {pid}) serving {count} key(s); \
             it ends on Ctrl-C, SIGTERM, `wirevault lock` or the token session's end"
        );
    }
    let mut ticks = 0u32;
    loop {
        if let Ok(end) = tokio::time::timeout(TICK, ended.recv()).await {
            return end
                .unwrap_or(Ok(()))
                .map_err(|e| e.about("the SSH agent ends"));
        }
        ticks = ticks.wrapping_add(1);
        let (checking, server) = (agent.clone(), ticks.is_multiple_of(SERVER_TICKS));
        if let Ok(Err(e)) = tokio::task::spawn_blocking(move || checking.life.check(server)).await {
            return Err(e.about("the SSH agent ends"));
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use ssh_agent_proto::testing::{message, sign_request};
    use tokio::io::{DuplexStream, duplex};

    use super::*;
    use crate::api::cli_exit_code;
    use crate::keys::Unlocked;

    fn agent(ends: mpsc::UnboundedSender<Result<(), Error>>) -> Arc<Agent> {
        let empty = json!({ "vaults": [], "items": [], "orgs": [] });
        let view = View::open(
            serde_json::from_value(empty).unwrap(),
            &Unlocked::user("u1".into(), Zeroizing::new([1; 32])),
        );
        Arc::new(Agent {
            keys: vec![Key {
                blob: b"blob".to_vec(),
                name: "Deploy".into(),
                item_id: "i1".into(),
                field_id: "key".into(),
            }],
            view,
            // Ended already: a signature is refused and ends the agent.
            life: Life::Token(Mutex::new(None)),
            confirm: None,
            queue: Queue::default(),
            ends,
        })
    }

    async fn roundtrip(client: &mut DuplexStream, message: &[u8]) -> Vec<u8> {
        client.write_all(message).await.unwrap();
        protocol::read(client).await.unwrap().expect("an answer")
    }

    fn block_on<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    #[test]
    fn adding_removing_and_locking_are_refused_the_list_is_the_named_keys() {
        let (ends, mut ended) = mpsc::unbounded_channel();
        block_on(async {
            let (mut client, server) = duplex(1 << 16);
            tokio::spawn(serve(server, Peer::default(), agent(ends)));
            for request in [
                message(17, &[b"ssh-ed25519", b"key"]), // ADD_IDENTITY
                message(25, &[b"ssh-ed25519", b"key"]), // ADD_ID_CONSTRAINED
                message(18, &[b"blob"]),                // REMOVE_IDENTITY
                message(19, &[]),                       // REMOVE_ALL_IDENTITIES
                message(20, &[b"id", b"pin"]),          // ADD_SMARTCARD_KEY
                message(21, &[b"id", b"pin"]),          // REMOVE_SMARTCARD_KEY
                message(22, &[b"password"]),            // LOCK
                message(23, &[b"password"]),            // UNLOCK
            ] {
                assert_eq!(roundtrip(&mut client, &request).await, [5]);
            }
            let listed = roundtrip(&mut client, &message(11, &[])).await;
            let want = protocol::identities([(&b"blob"[..], "Deploy")].into_iter());
            assert_eq!(listed, want[4..]);
            // An unnamed key fails at once; a named one after the end of the
            // session fails and ends the agent.
            let unnamed = sign_request(b"other", b"data", 0);
            assert_eq!(roundtrip(&mut client, &unnamed).await, [5]);
            assert!(ended.try_recv().is_err());
            let named = sign_request(b"blob", b"data", 0);
            assert_eq!(roundtrip(&mut client, &named).await, [5]);
        });
        let end = ended.try_recv().unwrap().unwrap_err();
        assert_eq!(cli_exit_code(&end), 3);
    }

    #[test]
    fn the_desktop_mode_is_refused_with_6() {
        let error = token_of(Chosen::Desktop(())).unwrap_err();
        assert_eq!(cli_exit_code(&error), 6);
        assert!(error.to_string().contains("its own SSH agent"), "{error}");
        assert!(token_of::<()>(Chosen::Standalone).unwrap().is_none());
    }

    #[test]
    fn confirm_without_a_terminal_refuses_and_only_yes_allows() {
        let dir = std::env::temp_dir().join(format!("wv-cli-agent-ask-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let output = dir.join("out");
        std::fs::write(&output, "").unwrap();
        let missing = Terminal {
            input: dir.join("no-tty"),
            output: output.clone(),
        };
        assert!(!missing.ask("sign?"));
        for (answer, allows) in [
            ("y\n", true),
            ("YES\n", true),
            ("n\n", false),
            ("\n", false),
            ("", false),
            ("yes please\n", false),
        ] {
            let input = dir.join("in");
            std::fs::write(&input, answer).unwrap();
            let terminal = Terminal {
                input,
                output: output.clone(),
            };
            assert_eq!(terminal.ask("sign?"), allows, "{answer:?}");
        }
        assert!(
            std::fs::read_to_string(&output)
                .unwrap()
                .starts_with("sign? [y/N] ")
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn key_references_parse_as_a_field_an_item_or_both() {
        let parsed =
            |t: &str| KeyRef::parse(t).map(|r| (r.as_field.is_some(), r.as_item.is_some()));
        assert_eq!(parsed("wv://V/Item").unwrap(), (false, true));
        assert_eq!(parsed("wv://V/Item/key").unwrap(), (true, true));
        assert_eq!(parsed("wv://O/V/Item/key").unwrap(), (true, false));
        for bad in [
            "wv://V",
            "wv://a/b/c/d/e",
            "V/Item",
            "wv://V/Item/key?attribute=totp",
        ] {
            assert_eq!(
                cli_exit_code(&KeyRef::parse(bad).err().unwrap()),
                2,
                "{bad}"
            );
        }
    }

    #[test]
    fn the_socket_path_is_quoted_for_the_shell_when_needed() {
        assert_eq!(
            shell_quote("/run/user/1000/wirevault/cli-ssh-agent.sock"),
            "/run/user/1000/wirevault/cli-ssh-agent.sock"
        );
        assert_eq!(shell_quote("/tmp/a b/it's"), r"'/tmp/a b/it'\''s'");
        assert_eq!(shell_quote("/tmp/$(x)"), "'/tmp/$(x)'");
    }
}
