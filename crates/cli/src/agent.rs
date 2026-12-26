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
//! - A key's OpenSSH certificate (`certificate` of the field) is listed
//!   after the key while it is a valid user certificate of that key
//!   (checked at each use) and signs as the key does; one that is not is
//!   left out, with a note on stderr at the start.
//! - `--confirm` asks on the terminal (`/dev/tty`, on Windows the console)
//!   before each signature, one question at a time; without a terminal
//!   every signature is refused.
//! - It ends on SIGINT, SIGTERM or SIGHUP (Windows: Ctrl-C) with 0; on
//!   `wirevault lock` with 4 (the session file gone or no longer opening,
//!   checked every 5 s and before each signature); in the token mode at
//!   the session's `expiresAt` or on a `401` with 3 (the expiry checked
//!   every 5 s and before each signature, the server every 60 s and before
//!   each signature). A `401` first signs in once more with the token
//!   (newer sign-ins displace a token's oldest session); only a token the
//!   server refuses then, or a new session that gets a `401` too, ends it.
//!   Then the socket goes and the token session ends.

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
use wirevault_core::ssh::{
    SshCertificateStatus, agent_certificate_blob, agent_host_key, agent_public_blob, agent_sign,
    agent_verify, host_key_fingerprint, read_certificate,
};
use zeroize::{Zeroize, Zeroizing};

use crate::api::{Api, Error};
use crate::config::Config;
use crate::item::clean;
use crate::mode::{self, Mode};
use crate::read::now;
use crate::reference::{self, Reference};
use crate::session::{self, SESSION_VAR};
use crate::sync::{self, View};
use crate::token::{self, TOKEN_VAR, TokenSession};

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
    certificate: Option<String>,
}

impl Key {
    /// The key's blob, then its certificate's while valid.
    fn blobs(&self) -> impl Iterator<Item = Vec<u8>> {
        let certificate = self
            .certificate
            .as_deref()
            .and_then(|c| agent_certificate_blob(c, &self.blob, now()));
        std::iter::once(self.blob.clone()).chain(certificate)
    }

    /// Why its stored certificate is not listed now, if it is not.
    fn certificate_note(&self) -> Option<String> {
        let why = match read_certificate(self.certificate.as_deref()?, &self.blob, now()) {
            Ok(c) => match c.status {
                SshCertificateStatus::Valid => return None,
                SshCertificateStatus::Expired => "it has expired",
                SshCertificateStatus::NotYetValid => "it is not valid yet",
                SshCertificateStatus::OtherKey => "it certifies another key",
                SshCertificateStatus::HostCertificate => "it is a host certificate",
            },
            Err(_) => "it cannot be read",
        };
        Some(format!(
            "note: the certificate of {:?} is not offered: {why}",
            self.name
        ))
    }
}

/// What ends the agent besides a signal.
enum Life {
    /// The session file of `wirevault unlock`, opened with this shell's key.
    Standalone {
        config: Config,
        user_id: String,
        session_key: Zeroizing<String>,
    },
    /// Taken out, and so ended on the server, when the agent ends. The
    /// token and its server sign in again when newer sign-ins displaced the
    /// session.
    Token {
        session: Mutex<Option<TokenSession>>,
        token: Zeroizing<String>,
        server: String,
    },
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
            Life::Token {
                session: held,
                token,
                server: url,
            } => {
                let mut held = held.lock().unwrap_or_else(PoisonError::into_inner);
                let Some(session) = held.as_ref() else {
                    return Err(Error::SignedOut("the token session has ended".into()));
                };
                if session.expires_at.is_some_and(|at| now() >= at) {
                    return Err(Error::SignedOut("the token session has expired".into()));
                }
                if server {
                    let checked = match session.check() {
                        // A token keeps its 5 newest sessions: sign in once
                        // more; a token that ended is refused there.
                        Err(Error::SignedOut(_)) => {
                            token::sign_in(token, url).and_then(|renewed| {
                                let checked = renewed.check();
                                *held = Some(renewed);
                                checked
                            })
                        }
                        other => other,
                    };
                    match checked {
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
        if let Life::Token { session, .. } = self {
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
    /// or no answer is no. Input typed before the question is discarded.
    fn ask(&self, question: &str) -> bool {
        let answer = || -> std::io::Result<String> {
            // Writable: the console's input flush needs it (Windows).
            let input = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&self.input)?;
            discard_typed_ahead(&input);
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

/// Drops what was typed on the terminal before the question, so it cannot
/// answer it. Not a terminal (a file in tests): nothing to drop.
#[cfg(unix)]
fn discard_typed_ahead(input: &std::fs::File) {
    use nix::sys::termios::{FlushArg, tcflush};
    let _ = tcflush(input, FlushArg::TCIFLUSH);
}

#[cfg(windows)]
fn discard_typed_ahead(input: &std::fs::File) {
    use std::os::windows::io::AsRawHandle;
    // SAFETY: the handle is the open console input `input` owns; the call
    // only discards its pending events and fails harmlessly otherwise.
    unsafe {
        windows_sys::Win32::System::Console::FlushConsoleInputBuffer(input.as_raw_handle());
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
/// host key fingerprint and session id of the connection's one valid
/// `session-bind` ([`bind`]); forwarding is not shown (the terminal question
/// names the host only).
async fn serve(mut stream: impl AsyncRead + AsyncWrite + Unpin, process: Peer, agent: Arc<Agent>) {
    let mut bound: Option<(String, Vec<u8>)> = None;
    while let Ok(Ok(Some(body))) =
        tokio::time::timeout(local_listen::IDLE, protocol::read(&mut stream)).await
    {
        let reply = match protocol::parse(&body) {
            Request::Identities => {
                let listed = listed(&agent.keys);
                protocol::identities(listed.iter().map(|(blob, name)| (blob.as_slice(), *name)))
            }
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
                ..
            } => {
                if bind(&mut bound, &host_key, session_id, &signature) {
                    protocol::success()
                } else {
                    protocol::failure()
                }
            }
            // Adding, removing, locking, anything else: refused.
            _ => protocol::failure(),
        };
        if stream.write_all(&reply).await.is_err() {
            break;
        }
    }
}

/// Binds the connection to the host of a `session-bind`, once: a later bind
/// would move the logins it names to another host. A host certificate binds
/// with the key it certifies. `false`: refused (bound already, or the
/// signature is not the host's).
fn bind(
    bound: &mut Option<(String, Vec<u8>)>,
    host_key: &[u8],
    session_id: Vec<u8>,
    signature: &[u8],
) -> bool {
    if bound.is_some() {
        return false;
    }
    match agent_host_key(host_key) {
        Some(key) if agent_verify(&key, &session_id, signature) => {
            *bound = Some((host_key_fingerprint(&key), session_id));
            true
        }
        _ => false,
    }
}

/// Each key's blob, then its certificate's while valid; a blob that two
/// items share is listed once, under the first one's name.
fn listed(keys: &[Key]) -> Vec<(Vec<u8>, &str)> {
    let mut listed: Vec<(Vec<u8>, &str)> = Vec::new();
    for key in keys {
        for blob in key.blobs() {
            if !listed.iter().any(|(b, _)| *b == blob) {
                listed.push((blob, key.name.as_str()));
            }
        }
    }
    listed
}

/// Adds `key` unless an earlier item has the same key with the same
/// certificate: two items with one key but different certificates both
/// count.
fn add_key(keys: &mut Vec<Key>, key: Key) {
    if !keys
        .iter()
        .any(|k| k.blob == key.blob && k.certificate == key.certificate)
    {
        keys.push(key);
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
    let index = agent
        .keys
        .iter()
        .position(|key| key.blobs().any(|b| b == blob))?;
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

    /// The key it names. Each reading goes as far as its item first: if
    /// both find an item, or either is ambiguous, that is `ambiguous`
    /// (exit code 5). A reading gives way to the other only when its
    /// vault or item is `not_found`. The item found must hold the key:
    /// a field that is no SSH key is an error, never a reason to try the
    /// other reading.
    fn resolve(&self, view: &View) -> Result<Key, Error> {
        let readings = [
            self.as_field.as_ref().map(|r| (r, Some(r.field.as_str()))),
            self.as_item.as_ref().map(|r| (r, None)),
        ];
        let mut found: Option<(Option<&str>, String, Wiped)> = None;
        let mut missing = None;
        for (r, field) in readings.into_iter().flatten() {
            match reference::resolve_item(view, r) {
                Ok((id, item)) => {
                    let item = Wiped(item);
                    if let Some((_, other, _)) = &found {
                        return Err(Error::NotFound(format!(
                            "ambiguous: {:?} names the item {other} as \
                             <vault>/<item>/<field> and the item {id} as \
                             <org>/<vault>/<item>; use ids",
                            self.text
                        )));
                    }
                    found = Some((field, id, item));
                }
                Err(Error::NotFound(m)) if m.starts_with("not_found:") => {
                    missing.get_or_insert(Error::NotFound(m));
                }
                Err(e) => return Err(e),
            }
        }
        let (field, id, item) = found.ok_or_else(|| missing.expect("parse keeps a reading"))?;
        key_in(&item.0, id, field)
    }
}

/// An opened item, wiped when dropped.
struct Wiped(Item);

impl Drop for Wiped {
    fn drop(&mut self) {
        scrub(&mut self.0);
    }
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
        certificate: Some(text("certificate"))
            .filter(|c| !c.trim().is_empty())
            .map(str::to_owned),
    })
}

/// The token of this call, `None` standalone (`token`: the value of
/// `WIREVAULT_TOKEN`). Never the desktop app: `--mode desktop` is refused
/// (exit code 6) without contacting it, and without `--mode` it is passed
/// over.
fn token_for(
    forced: Option<Mode>,
    token: impl FnOnce() -> Result<Option<Zeroizing<String>>, Error>,
) -> Result<Option<Zeroizing<String>>, Error> {
    match forced {
        Some(Mode::Desktop) => Err(Error::Denied(
            "the desktop app has its own SSH agent: switch it on in its settings, \
             or use --mode standalone or --mode token"
                .into(),
        )),
        Some(Mode::Standalone) => Ok(None),
        Some(Mode::Token) => token()?.map(Some).ok_or_else(|| {
            Error::Config(format!(
                "--mode token needs the service token in {TOKEN_VAR}"
            ))
        }),
        None => token(),
    }
}

/// Not signed in or locked: also points at the desktop app's agent.
fn desktop_hint(error: Error) -> Error {
    let hint = |m: String| format!("{m} (or use the desktop app's own SSH agent)");
    match error {
        Error::SignedOut(m) => Error::SignedOut(hint(m)),
        Error::Locked(m) => Error::Locked(hint(m)),
        other => other,
    }
}

/// The folder of an explicit `--socket`: the listener makes its folder
/// 0700, which must never happen to one of the user's (a home, a project).
/// One that exists must be private already; a missing one is created 0700.
#[cfg(unix)]
fn private_folder(socket: &Path) -> Result<(), Error> {
    use std::os::unix::fs::PermissionsExt;
    let Some(dir) = socket.parent() else {
        return Ok(());
    };
    let meta = match std::fs::symlink_metadata(dir) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => {
            return Err(Error::Config(format!(
                "--socket: cannot read {}: {}",
                dir.display(),
                e.kind()
            )));
        }
    };
    let mode = meta.permissions().mode() & 0o777;
    if !meta.is_dir() || mode & 0o077 != 0 {
        return Err(Error::Config(format!(
            "the folder of --socket must be a private folder (0700); {} is {}: \
             use a folder of its own, e.g. ~/.ssh/wirevault/",
            dir.display(),
            if meta.is_dir() {
                format!("{mode:04o}")
            } else {
                "no folder".into()
            }
        )));
    }
    Ok(())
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
        Some(path) => {
            let path = std::path::absolute(&path)
                .map_err(|e| Error::Config(format!("--socket {}: {e}", path.display())))?;
            private_folder(&path)?;
            path
        }
        #[cfg(windows)]
        Some(path) => path,
        None => default_address()?,
    };
    let address_text = address
        .to_str()
        .ok_or_else(|| Error::Config("the socket path is not valid UTF-8".into()))?
        .to_owned();
    let (mut view, life) = match token_for(forced, mode::token_var)? {
        Some(token) => {
            let server = mode::token_server(insecure_http)?;
            let session = token::sign_in(&token, &server)?;
            // The only bound while the server cannot be reached.
            if session.expires_at.is_none() {
                return Err(Error::Other(
                    "the server sent no session expiry: the SSH agent does not run without one"
                        .into(),
                ));
            }
            let view = session.sync()?;
            let life = Life::Token {
                session: Mutex::new(Some(session)),
                token,
                server,
            };
            (view, life)
        }
        None => {
            // The account key is dropped after the sync: the vault keys
            // the view holds are enough.
            let (session, unlocked) = session::unlocked(&config).map_err(desktop_hint)?;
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
        add_key(&mut keys, key);
    }
    view.retain_items(&keys.iter().map(|k| k.item_id.as_str()).collect::<Vec<_>>());
    for note in keys.iter().filter_map(Key::certificate_note) {
        eprintln!("{note}");
    }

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
                certificate: None,
            }],
            view,
            // Ended already: a signature is refused and ends the agent.
            life: Life::Token {
                session: Mutex::new(None),
                token: Zeroizing::new(String::new()),
                server: String::new(),
            },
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
    fn a_connection_binds_once_and_a_host_certificate_binds_with_its_key() {
        use base64::Engine;
        let fixture = |name: &str| {
            std::fs::read_to_string(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../core/tests/fixtures")
                    .join(name),
            )
            .unwrap()
        };
        let cert = |name: &str| {
            let text = fixture(&format!("ssh-cert/{name}-cert.pub"));
            base64::engine::general_purpose::STANDARD
                .decode(text.split_whitespace().nth(1).unwrap())
                .unwrap()
        };
        let key = |name: &str| agent_public_blob(&fixture(&format!("ssh/{name}.pub"))).unwrap();
        let signed = |name: &str, session: &[u8]| {
            agent_sign(&fixture(&format!("ssh/{name}")), session, 4).unwrap()
        };
        // A plain host key; a second valid bind is refused, the first stays.
        let mut bound = None;
        let rsa = key("openssh_rsa3072");
        assert!(bind(
            &mut bound,
            &rsa,
            b"s1".to_vec(),
            &signed("openssh_rsa3072", b"s1")
        ));
        let ec = key("openssh_ecdsa256");
        assert!(!bind(
            &mut bound,
            &ec,
            b"s2".to_vec(),
            &signed("openssh_ecdsa256", b"s2")
        ));
        assert_eq!(bound, Some((host_key_fingerprint(&rsa), b"s1".to_vec())));
        // A host certificate (of the ed25519 fixture, whose key signs).
        let mut bound = None;
        let ed = signed("openssh_ed25519", b"s3");
        assert!(bind(&mut bound, &cert("host"), b"s3".to_vec(), &ed));
        assert_eq!(
            bound,
            Some((
                host_key_fingerprint(&key("openssh_ed25519")),
                b"s3".to_vec()
            ))
        );
        // A user certificate, or a signature of another key: no bind.
        let mut bound = None;
        assert!(!bind(&mut bound, &cert("ed25519"), b"s3".to_vec(), &ed));
        assert!(!bind(&mut bound, &rsa, b"s3".to_vec(), &ed));
        assert_eq!(bound, None);
    }

    #[test]
    fn two_items_with_one_key_keep_both_certificates_and_list_the_key_once() {
        let key = |item: &str, certificate: Option<&str>| Key {
            blob: agent_public_blob(include_str!(
                "../../core/tests/fixtures/ssh/openssh_ed25519.pub"
            ))
            .unwrap(),
            name: item.into(),
            item_id: item.into(),
            field_id: "key".into(),
            certificate: certificate.map(Into::into),
        };
        let cert = include_str!("../../core/tests/fixtures/ssh-cert/ed25519-cert.pub");
        let window = include_str!("../../core/tests/fixtures/ssh-cert/window-cert.pub");
        let mut keys = Vec::new();
        for (item, certificate) in [
            ("plain", None),
            ("with", Some(cert)),
            // The same key and certificate again: nothing new.
            ("again", Some(cert)),
            ("other", Some(window)),
            ("plain again", None),
        ] {
            add_key(&mut keys, key(item, certificate));
        }
        let items: Vec<&str> = keys.iter().map(|k| k.item_id.as_str()).collect();
        assert_eq!(items, ["plain", "with", "other"]);
        let blob = keys[0].blob.clone();
        let cert_blob = |text: &str| agent_certificate_blob(text, &blob, now()).expect("valid");
        assert_eq!(
            listed(&keys),
            [
                (blob.clone(), "plain"),
                (cert_blob(cert), "with"),
                (cert_blob(window), "other"),
            ]
        );
    }

    #[test]
    fn a_stored_certificate_that_is_not_listed_gets_a_note_why() {
        let key = |certificate: Option<&str>| Key {
            blob: agent_public_blob(include_str!(
                "../../core/tests/fixtures/ssh/openssh_ed25519.pub"
            ))
            .unwrap(),
            name: "Deploy".into(),
            item_id: "i1".into(),
            field_id: "key".into(),
            certificate: certificate.map(Into::into),
        };
        let note = |why: &str| {
            Some(format!(
                "note: the certificate of \"Deploy\" is not offered: {why}"
            ))
        };
        for (certificate, want, listed) in [
            (None, None, 1),
            (
                Some(include_str!(
                    "../../core/tests/fixtures/ssh-cert/ed25519-cert.pub"
                )),
                None,
                2,
            ),
            (
                Some(include_str!(
                    "../../core/tests/fixtures/ssh-cert/expired-cert.pub"
                )),
                note("it has expired"),
                1,
            ),
            (
                Some(include_str!(
                    "../../core/tests/fixtures/ssh-cert/future-cert.pub"
                )),
                note("it is not valid yet"),
                1,
            ),
            (
                Some(include_str!(
                    "../../core/tests/fixtures/ssh-cert/foreign-cert.pub"
                )),
                note("it certifies another key"),
                1,
            ),
            (
                Some(include_str!(
                    "../../core/tests/fixtures/ssh-cert/host-cert.pub"
                )),
                note("it is a host certificate"),
                1,
            ),
            (
                Some("ssh-ed25519-cert-v01@openssh.com AAAA"),
                note("it cannot be read"),
                1,
            ),
        ] {
            let key = key(certificate);
            assert_eq!(key.certificate_note(), want, "{certificate:?}");
            assert_eq!(key.blobs().count(), listed, "{certificate:?}");
        }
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
    fn only_mode_desktop_is_refused_the_app_is_never_asked() {
        let token = || Ok(Some(Zeroizing::new("wvs_x".to_owned())));
        let none = || Ok(None);
        let unread = || -> Result<Option<Zeroizing<String>>, Error> { panic!("token read") };
        let code = |r: Result<Option<Zeroizing<String>>, Error>| {
            r.map(|t| t.is_some()).map_err(|e| cli_exit_code(&e))
        };
        let error = token_for(Some(Mode::Desktop), unread).unwrap_err();
        assert_eq!(cli_exit_code(&error), 6);
        assert!(error.to_string().contains("its own SSH agent"), "{error}");
        // Without --mode: the token if set, else standalone.
        assert_eq!(code(token_for(None, token)), Ok(true));
        assert_eq!(code(token_for(None, none)), Ok(false));
        assert_eq!(code(token_for(Some(Mode::Standalone), unread)), Ok(false));
        assert_eq!(code(token_for(Some(Mode::Token), token)), Ok(true));
        assert_eq!(code(token_for(Some(Mode::Token), none)), Err(2));
        // A WIREVAULT_TOKEN that is not UTF-8 stays a usage error.
        let broken = || Err(Error::Config("WIREVAULT_TOKEN is not valid UTF-8".into()));
        assert_eq!(code(token_for(None, broken)), Err(2));
        // Locked standalone: the hint names the app's agent.
        let locked = desktop_hint(Error::Locked("locked: run `wirevault unlock`".into()));
        assert_eq!(cli_exit_code(&locked), 4);
        assert!(locked.to_string().contains("desktop app's own SSH agent"));
    }

    const ED: &str = include_str!("../../core/tests/fixtures/ssh/openssh_ed25519");
    const ED_PUB: &str = include_str!("../../core/tests/fixtures/ssh/openssh_ed25519.pub");
    const RSA: &str = include_str!("../../core/tests/fixtures/ssh/openssh_rsa3072");
    const RSA_PUB: &str = include_str!("../../core/tests/fixtures/ssh/openssh_rsa3072.pub");

    fn ssh(private: &str, public: &str) -> Value {
        json!({ "privateKey": private, "publicKey": public.trim_end(),
                "fingerprint": "SHA256:x", "keyType": "x", "comment": "x" })
    }

    /// A sealed item `id` titled `title` in `vault` (key `key`) with one
    /// field labelled `label` of `kind`.
    fn sealed(
        vault: &str,
        key: &[u8; 32],
        id: &str,
        title: &str,
        label: &str,
        kind: &str,
        value: Value,
    ) -> Value {
        use wirevault_core::crypto::vault as cv;
        let item: Item = serde_json::from_value(json!({
            "type": "sshKey", "templateVersion": 1, "title": title,
            "sections": [{ "id": "main", "label": null, "fields": [
                { "id": format!("f-{id}"), "type": kind, "role": null, "label": label, "value": value }
            ]}]
        }))
        .unwrap();
        let item_key = [0x41u8; 32];
        let json = wirevault_core::item::to_json(&item).unwrap();
        json!({
            "id": id, "vaultId": vault,
            "itemKey": cv::seal_item_key(key, &item_key, vault, 1).unwrap(),
            "itemKeyVersion": 1, "vaultKeyVersion": 1, "schemaVersion": cv::ITEM_SCHEMA_VERSION,
            "data": cv::seal_item_blob(&item_key, id, 1, &json).unwrap(),
            "revision": 1, "deletedAt": null, "purgedAt": null
        })
    }

    /// A private vault `A` holding `private`, and with `org` an org `A`
    /// whose vault `B` holds the SSH key item `C` (ed25519).
    fn view(private: Vec<(&str, &str, &str, &str, Value)>, org: bool) -> View {
        use wirevault_core::crypto::vault as cv;
        use wirevault_core::crypto::{org as core_org, public_key_of};
        let (account, membership) = ([0x01u8; 32], [0x02u8; 32]);
        let (key_a, key_b) = ([0x11u8; 32], [0x12u8; 32]);
        let vault = |id: &str, name: &str, key: &[u8; 32], via: &str, parent: &[u8; 32]| {
            json!({
                "id": id, "name": cv::seal_vault_name(key, name.as_bytes(), id, 1).unwrap(),
                "keyVersion": 1, "role": "read",
                "grant": { "envelope": cv::wrap_vault_key(key, &public_key_of(parent), id, 1).unwrap(), "keyVersion": 1 },
                "orgId": (via == "member").then_some("o1"), "via": via, "teamId": null, "rotating": null, "data": false
            })
        };
        let mut vaults = vec![vault("v-a", "A", &key_a, "user", &account)];
        let mut items = private
            .into_iter()
            .map(|(id, title, label, kind, value)| {
                sealed("v-a", &key_a, id, title, label, kind, value)
            })
            .collect::<Vec<_>>();
        let mut orgs = vec![];
        if org {
            vaults.push(vault("v-b", "B", &key_b, "member", &membership));
            items.push(sealed(
                "v-b",
                &key_b,
                "i-c",
                "C",
                "key",
                "sshKey",
                ssh(ED, ED_PUB),
            ));
            orgs.push(json!({
                "id": "o1", "name": "A", "orgKey": null, "teams": [],
                "membership": { "memberId": "m1", "key": {
                    "keyId": 1, "publicKey": crate::keys::tests::public(&membership),
                    "privateWrap": core_org::wrap_membership_key(&membership, &public_key_of(&account), "u1", "o1", 1).unwrap()
                }}
            }));
        }
        let dto = json!({ "vaults": vaults, "items": items, "orgs": orgs });
        View::open(
            serde_json::from_value(dto).unwrap(),
            &Unlocked::user("u1".into(), Zeroizing::new(account)),
        )
    }

    fn resolved(view: &View, text: &str) -> Result<String, u8> {
        KeyRef::parse(text)
            .and_then(|r| r.resolve(view))
            .map(|k| k.item_id)
            .map_err(|e| cli_exit_code(&e))
    }

    #[test]
    fn a_three_part_key_reference_is_ambiguous_when_both_readings_find_an_item() {
        let key = |id, title| (id, title, "C", "sshKey", ssh(RSA, RSA_PUB));
        let text = |id, title| (id, title, "C", "text", json!("plain"));
        // Both readings reach an item: whether either holds a key or not.
        assert_eq!(
            resolved(&view(vec![key("i-b", "B")], true), "wv://A/B/C"),
            Err(5)
        );
        assert_eq!(
            resolved(&view(vec![text("i-b", "B")], true), "wv://A/B/C"),
            Err(5)
        );
        // One reading ambiguous (two items `B`), the other found: 5.
        let twice = vec![key("i-b1", "B"), key("i-b2", "B")];
        assert_eq!(resolved(&view(twice, true), "wv://A/B/C"), Err(5));
        // A reading whose vault or item is not found gives way.
        assert_eq!(
            resolved(&view(vec![key("i-x", "X")], true), "wv://A/B/C"),
            Ok("i-c".into())
        );
        assert_eq!(
            resolved(&view(vec![key("i-b", "B")], false), "wv://A/B/C"),
            Ok("i-b".into())
        );
        // The item found holds no key there: an error, not the other reading.
        assert_eq!(
            resolved(&view(vec![text("i-b", "B")], false), "wv://A/B/C"),
            Err(2)
        );
        // Neither finds anything: not found.
        assert_eq!(resolved(&view(vec![], false), "wv://A/B/C"), Err(5));
        // Two parts and four parts have one reading each (`A` is the
        // private vault's name, `B` the org vault's).
        assert_eq!(
            resolved(&view(vec![key("i-b", "B")], true), "wv://A/B"),
            Ok("i-b".into())
        );
        assert_eq!(
            resolved(&view(vec![], true), "wv://A/B/C/key"),
            Ok("i-c".into())
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn confirm_discards_what_was_typed_before_the_question() {
        use std::io::Read;
        use std::os::fd::AsRawFd;
        let pty = nix::pty::openpty(None, None).unwrap();
        let tty = std::fs::read_link(format!("/proc/self/fd/{}", pty.slave.as_raw_fd())).unwrap();
        let _slave = pty.slave;
        let mut master = std::fs::File::from(pty.master);
        // A stray `y` typed before the question.
        master.write_all(b"y\n").unwrap();
        let mut reader = master.try_clone().unwrap();
        let answering = std::thread::spawn(move || {
            let (mut seen, mut buf) = (Vec::new(), [0; 256]);
            while !String::from_utf8_lossy(&seen).contains("[y/N] ") {
                let n = reader.read(&mut buf).unwrap();
                seen.extend(&buf[..n]);
            }
            reader.write_all(b"n\n").unwrap();
        });
        let terminal = Terminal {
            input: tty.clone(),
            output: tty,
        };
        assert!(!terminal.ask("sign?"));
        answering.join().unwrap();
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
