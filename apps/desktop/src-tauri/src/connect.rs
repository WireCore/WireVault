//! Connecting the app to a WireVault server through its web app (RFC 8252,
//! PKCE after RFC 7636; the pattern of WireTerm's `cloud/wirecloud.rs`):
//!
//! 1. `connect_start` checks the address, opens a listener on `127.0.0.1`
//!    with a free port, makes a `verifier`, its `challenge` and a `state`
//!    and opens the system browser on `<server>/connect-desktop`.
//! 2. After the click there, the page sends the browser to
//!    `http://127.0.0.1:<port>/callback?code=…&state=…`. `connect_wait` takes
//!    exactly one such request, exchanges code and verifier for the app's
//!    session (`POST /api/v1/desktop/sessions`, here in Rust) and hands the
//!    session to the frontend. Only then does the server's origin enter the
//!    WebView's HTTP scope, and only then does the browser's page say
//!    whether it worked, in the browser's language (German or English).
//!
//! The listener takes only `GET /callback` with `Host: 127.0.0.1:<port>` and
//! the right `state`; anything else gets a rejection and changes nothing. It
//! closes after the first match, after 5 minutes or on cancel; foreign
//! requests never end the wait. At most 8 connections are served at once.

use std::collections::HashSet;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Notify, Semaphore};
use url::Host;
use url::Url;

use crate::secrets;

const CALLBACK_PATH: &str = "/callback";
/// How long the listener waits: sign in, perhaps a second factor, click.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// A browser sends its request at once; a slower connection only holds up.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// The exchange of the code for the session, with the browser's page
/// waiting for it.
const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(30);
/// Connections served at once; one more is dropped at once. Foreign
/// requests never end the wait, only a valid callback does.
const MAX_CONNECTIONS: usize = 8;
const MAX_REQUEST: usize = 8 * 1024;

// ---- Server address ---------------------------------------------------------

/// A server the app may connect to.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Server {
    /// Scheme, host and port, no trailing slash: the keyring account and the
    /// HTTP scope.
    pub server: String,
    /// Plain `http` to a private address: the frontend warns.
    pub insecure: bool,
}

/// The server's origin from what the user typed (`https://` if no scheme is
/// given), or `None`. `https` always; `http` only for this machine (as the
/// CLI's `insecure_server_warning`, no warning) and for private network
/// addresses (RFC 1918, link-local, `.local`), with a warning.
pub fn server_origin(input: &str) -> Option<Server> {
    let text = input.trim();
    let url = if text.contains("://") {
        Url::parse(text)
    } else {
        Url::parse(&format!("https://{text}"))
    }
    .ok()?;
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host()?;
    let insecure = match url.scheme() {
        "https" => false,
        "http" => match host {
            Host::Domain("localhost") => false,
            Host::Ipv4(ip) if ip == Ipv4Addr::LOCALHOST => false,
            Host::Ipv6(ip) if ip == Ipv6Addr::LOCALHOST => false,
            Host::Ipv4(ip) if ip.is_private() || ip.is_link_local() => true,
            Host::Ipv6(ip) if ip.is_unicast_link_local() => true,
            Host::Domain(name) if name.ends_with(".local") => true,
            _ => return None,
        },
        _ => return None,
    };
    Some(Server {
        server: url.origin().ascii_serialization(),
        insecure,
    })
}

// ---- PKCE and state ---------------------------------------------------------

/// `base64url(SHA-256(verifier))` without padding (S256).
pub fn challenge_for(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// `n` random bytes, base64url without padding.
fn random(n: usize) -> Result<String, String> {
    let mut bytes = vec![0u8; n];
    getrandom::fill(&mut bytes).map_err(|_| "random".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// Verifier (32 random bytes: 43 characters) and its challenge.
pub fn new_pkce() -> Result<(String, String), String> {
    let verifier = random(32)?;
    let challenge = challenge_for(&verifier);
    Ok((verifier, challenge))
}

/// Same length and equal, without the timing showing how far they match.
fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// The web app's page that asks for the click.
pub fn connect_url(server: &str, port: u16, state: &str, challenge: &str) -> String {
    format!("{server}/connect-desktop?port={port}&state={state}&challenge={challenge}")
}

/// `<server><path>` for the system browser, if `path` is a path and the
/// result stays on the server's origin (no `//host`, `/\host`, scheme).
pub fn web_app_url(server: &str, path: &str) -> Option<String> {
    if !path.starts_with('/') {
        return None;
    }
    let base = Url::parse(server).ok()?;
    let url = base.join(path).ok()?;
    (url.origin() == base.origin()).then(|| url.to_string())
}

// ---- The callback -----------------------------------------------------------

/// Why a request to the listener is not taken.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Rejection {
    Method,
    Path,
    Host,
    State,
    Malformed,
}

/// The code from a request head (request line and headers), if it is
/// `GET /callback?code=…&state=…` to exactly `127.0.0.1:<port>` with the
/// expected `state` and a code of the server's form.
pub fn parse_callback(head: &str, port: u16, expected_state: &str) -> Result<String, Rejection> {
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split(' ');
    let (Some(method), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(Rejection::Malformed);
    };
    if !version.starts_with("HTTP/1.") {
        return Err(Rejection::Malformed);
    }
    if method != "GET" {
        return Err(Rejection::Method);
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if path != CALLBACK_PATH {
        return Err(Rejection::Path);
    }
    // A browser sends the host it reached the listener under; another one
    // means a page reached it through a rebound name (DNS rebinding).
    let host = lines.take_while(|line| !line.is_empty()).find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.trim()
            .eq_ignore_ascii_case("host")
            .then(|| value.trim())
    });
    if host != Some(format!("127.0.0.1:{port}").as_str()) {
        return Err(Rejection::Host);
    }
    let (mut code, mut state) = (None, None);
    for pair in query.split('&') {
        match pair.split_once('=') {
            Some(("code", value)) => code = Some(value),
            Some(("state", value)) => state = Some(value),
            _ => {}
        }
    }
    if !state.is_some_and(|state| same(state, expected_state)) {
        return Err(Rejection::State);
    }
    // The server's code: 32 bytes base64url, nothing else gets through
    // (no decoding needed).
    match code {
        Some(code)
            if code.len() == 43
                && code
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') =>
        {
            Ok(code.to_string())
        }
        _ => Err(Rejection::Malformed),
    }
}

/// How waiting for the callback ends without a code. The frontend gets the
/// name (`connect.errors.<name>`).
#[derive(Debug, PartialEq, Eq)]
pub enum Failure {
    Cancelled,
    Timeout,
    Io,
}

impl Failure {
    fn name(&self) -> String {
        match self {
            Self::Cancelled => "cancelled",
            Self::Timeout => "timeout",
            Self::Io => "io",
        }
        .into()
    }
}

/// The listener the web app redirects to, on `127.0.0.1` only.
pub struct Listener {
    listener: TcpListener,
    port: u16,
}

impl Listener {
    pub async fn bind() -> Result<Self, Failure> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|_| Failure::Io)?;
        let port = listener.local_addr().map_err(|_| Failure::Io)?.port();
        Ok(Self { listener, port })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// Waits for the callback and returns it, its page still to come
    /// ([`Arrived::answer`]). Takes exactly one matching request; the
    /// listener closes when this returns.
    pub async fn wait(
        self,
        state: &str,
        timeout: Duration,
        cancel: &Notify,
    ) -> Result<Arrived, Failure> {
        let deadline = tokio::time::Instant::now() + timeout;
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
        loop {
            tokio::select! {
                _ = cancel.notified() => return Err(Failure::Cancelled),
                _ = tokio::time::sleep_until(deadline) => return Err(Failure::Timeout),
                accepted = self.listener.accept() => match (accepted, slots.clone().try_acquire_owned()) {
                    // Each connection on its own: one that sends nothing does
                    // not hold up the right one.
                    (Ok((stream, _)), Ok(slot)) => {
                        let (tx, port, state) = (tx.clone(), self.port, state.to_string());
                        tauri::async_runtime::spawn(async move {
                            let _ = tx.send(serve(stream, port, &state).await);
                            drop(slot);
                        });
                    }
                    // Out of file handles and the like: no busy loop.
                    (Err(_), _) => tokio::time::sleep(Duration::from_millis(100)).await,
                    _ => {}
                },
                // `tx` lives here, so `recv` never ends with `None`.
                // Anything but a callback changes nothing.
                Some(outcome) = rx.recv() => if let Some(arrived) = outcome {
                    return Ok(arrived);
                },
            }
        }
    }
}

/// The browser's language for the page: German if it puts German first,
/// else English.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Language {
    German,
    English,
}

impl Language {
    /// From the request head's `Accept-Language`.
    pub fn of(head: &str) -> Self {
        let first = head
            .split("\r\n")
            .skip(1)
            .take_while(|line| !line.is_empty())
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.trim()
                    .eq_ignore_ascii_case("accept-language")
                    .then(|| {
                        value
                            .split(',')
                            .next()
                            .unwrap_or("")
                            .trim()
                            .to_ascii_lowercase()
                    })
            });
        match first {
            Some(tag) if tag == "de" || tag.starts_with("de-") || tag.starts_with("de;") => {
                Self::German
            }
            _ => Self::English,
        }
    }

    fn pick(self, german: &'static str, english: &'static str) -> &'static str {
        match self {
            Self::German => german,
            Self::English => english,
        }
    }
}

/// A callback that matched, its browser waiting for the page.
pub struct Arrived {
    pub code: String,
    stream: TcpStream,
    language: Language,
}

impl Arrived {
    /// The browser's page: connected, or that it did not work.
    pub async fn answer(mut self, connected: bool) {
        let lang = self.language;
        let body = if connected {
            page(
                lang,
                lang.pick("Desktop-App verbunden", "Desktop app connected"),
                lang.pick(
                    "Du kannst dieses Fenster schließen und zur WireVault-App zurückkehren.",
                    "You can close this window and return to the WireVault app.",
                ),
            )
        } else {
            page(
                lang,
                lang.pick("Verbinden fehlgeschlagen", "Connecting failed"),
                lang.pick(
                    "Die Desktop-App konnte sich nicht verbinden. Schau in der App nach und versuch es noch einmal.",
                    "The desktop app could not connect. Check the app and try again.",
                ),
            )
        };
        respond(&mut self.stream, "200 OK", &body).await;
    }
}

/// The page the browser shows; nothing in it comes from the request.
fn page(lang: Language, heading: &str, text: &str) -> String {
    let tag = lang.pick("de", "en");
    format!(
        "<!doctype html><html lang=\"{tag}\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <title>WireVault</title><style>body{{font-family:system-ui,sans-serif;\
         max-width:28rem;margin:4rem auto;padding:0 1rem;line-height:1.5}}</style>\
         </head><body><h1>{heading}</h1><p>{text}</p></body></html>"
    )
}

/// Reads one request: a matching callback comes back unanswered (its page
/// waits for the exchange), anything else is answered with its rejection
/// here; `None` if no callback came.
async fn serve(mut stream: TcpStream, port: u16, state: &str) -> Option<Arrived> {
    let head = tokio::time::timeout(REQUEST_TIMEOUT, read_head(&mut stream))
        .await
        .ok()??;
    let lang = Language::of(&head);
    let (status, body) = match parse_callback(&head, port, state) {
        Ok(code) => {
            return Some(Arrived {
                code,
                stream,
                language: lang,
            });
        }
        Err(Rejection::Path) => (
            "404 Not Found",
            page(lang, lang.pick("Nicht gefunden", "Not found"), ""),
        ),
        Err(Rejection::Method) => (
            "405 Method Not Allowed",
            page(lang, lang.pick("Nicht erlaubt", "Not allowed"), ""),
        ),
        Err(_) => (
            "400 Bad Request",
            page(
                lang,
                lang.pick("Ungültige Anfrage", "Invalid request"),
                lang.pick(
                    "Diese Anfrage gehört zu keinem Verbinden der Desktop-App.",
                    "This request belongs to no connect of the desktop app.",
                ),
            ),
        ),
    };
    respond(&mut stream, status, &body).await;
    None
}

/// Writes the response and closes.
async fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\n\
         Content-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; \
         base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// Reads up to the end of the headers, at most [`MAX_REQUEST`] bytes.
async fn read_head(stream: &mut TcpStream) -> Option<String> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(end) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            return String::from_utf8(buffer[..end].to_vec()).ok();
        }
        if buffer.len() > MAX_REQUEST {
            return None;
        }
    }
}

// ---- The exchange -----------------------------------------------------------

/// The app's session, as the server creates it.
#[derive(Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    token: String,
    session_id: String,
    user_id: String,
    /// The account's name and email, for its unlock screen.
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    email: Option<String>,
}

/// Exchanges the callback's code and the verifier for the app's session at
/// `server`, the session named by `agent` (the app's user agent). Errors:
/// the server's code (`DC-CODE` for a used, expired or unknown code), `io`
/// (no answer), `failed`.
pub async fn exchange(
    server: &str,
    code: &str,
    verifier: &str,
    agent: &str,
) -> Result<Session, String> {
    use tauri_plugin_http::reqwest;
    let body = serde_json::json!({ "code": code, "verifier": verifier });
    let response = client()
        .map_err(|_| "failed")?
        .post(format!("{server}/api/v1/desktop/sessions"))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::USER_AGENT, agent)
        .body(body.to_string())
        .send()
        .await
        .map_err(|_| "io")?;
    let status = response.status();
    let bytes = response.bytes().await.map_err(|_| "io")?;
    if status.is_success() {
        return serde_json::from_slice(&bytes).map_err(|_| "failed".into());
    }
    #[derive(serde::Deserialize)]
    struct Refusal {
        code: String,
    }
    Err(serde_json::from_slice::<Refusal>(&bytes)
        .ok()
        .map(|r| r.code)
        // Only a code of the server's form: the frontend shows its text.
        .filter(|c| {
            !c.is_empty()
                && c.len() <= 32
                && c.bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'-')
        })
        .unwrap_or_else(|| "failed".into()))
}

/// A client for the server's origin only: no redirects, bounded in time.
fn client() -> tauri_plugin_http::reqwest::Result<tauri_plugin_http::reqwest::Client> {
    use tauri_plugin_http::reqwest;
    reqwest::Client::builder()
        .timeout(EXCHANGE_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

/// Ends `session` at `server` (`DELETE /api/v1/sessions/<id>`), as far as
/// the server answers: a session the app cannot keep must not stay behind.
async fn revoke(server: &str, session: &Session) {
    let Ok(client) = client() else { return };
    let ended = client
        .delete(format!("{server}/api/v1/sessions/{}", session.session_id))
        .bearer_auth(&session.token)
        .send()
        .await;
    if ended.is_err() {
        eprintln!("connect: the unused session could not be ended; it expires on the server");
    }
}

/// The exchange, unless `cancel` comes first (then nothing is allowed and
/// no session kept), then `allow` (the HTTP scope). If `allow` fails, the new
/// session is ended at the server.
async fn exchange_then_allow(
    server: &str,
    code: &str,
    verifier: &str,
    agent: &str,
    cancel: &Notify,
    allow: impl FnOnce() -> Result<(), String>,
) -> Result<Session, String> {
    let session = tokio::select! {
        biased;
        () = cancel.notified() => return Err(Failure::Cancelled.name()),
        session = exchange(server, code, verifier, agent) => session?,
    };
    if let Err(error) = allow() {
        revoke(server, &session).await;
        return Err(error);
    }
    Ok(session)
}

// ---- Commands ---------------------------------------------------------------

/// A connect between `connect_start` and `connect_wait`.
struct Pending {
    listener: Listener,
    server: String,
    state: String,
    verifier: String,
    cancel: Arc<Notify>,
}

/// The connect in progress and the connected server.
#[derive(Default)]
pub struct Connection {
    pending: Mutex<Option<Pending>>,
    cancel: Mutex<Option<Arc<Notify>>>,
    /// Whose token `session_store` and `session_forget` touch: set by a
    /// successful callback or a stored token.
    server: Mutex<Option<String>>,
    /// Origins already in the HTTP scope.
    allowed: Mutex<HashSet<String>>,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The plugin's scope entry for one origin.
#[derive(Serialize)]
struct Allow {
    url: String,
}

/// Lets the WebView's HTTP plugin reach exactly this origin, once the app
/// has a session there (a stored token, a successful exchange). The static
/// capability allows no URL; runtime capabilities only add, so an origin
/// stays allowed until the app quits.
fn allow(app: &AppHandle, connection: &Connection, server: &str) -> Result<(), String> {
    let mut allowed = lock(&connection.allowed);
    if allowed.contains(server) {
        return Ok(());
    }
    let capability = CapabilityBuilder::new(format!("server-{}", allowed.len()))
        .window("main")
        .permission_scoped(
            "http:default",
            vec![Allow {
                url: format!("{server}/*"),
            }],
            Vec::<Allow>::new(),
        );
    app.add_capability(capability).map_err(|_| "scope")?;
    allowed.insert(server.to_string());
    Ok(())
}

/// Checks the address, opens the listener and the browser. A connect still
/// in progress ends (`cancelled`).
#[tauri::command]
pub async fn connect_start(
    app: AppHandle,
    connection: State<'_, Connection>,
    server: String,
) -> Result<Server, String> {
    let server = server_origin(&server).ok_or("address")?;
    let listener = Listener::bind().await.map_err(|f| f.name())?;
    let (verifier, challenge) = new_pkce()?;
    let state = random(32)?;
    app.opener()
        .open_url(
            connect_url(&server.server, listener.port(), &state, &challenge),
            None::<&str>,
        )
        .map_err(|_| "browser")?;
    let cancel = Arc::new(Notify::new());
    if let Some(old) = lock(&connection.cancel).replace(cancel.clone()) {
        old.notify_one();
    }
    *lock(&connection.pending) = Some(Pending {
        listener,
        server: server.server.clone(),
        state,
        verifier,
        cancel,
    });
    Ok(server)
}

/// Waits for the web app's callback and exchanges its code for the app's
/// session, named by `agent`; then the origin enters the HTTP scope and the
/// browser's page says it worked (else that it did not).
#[tauri::command]
pub async fn connect_wait(
    app: AppHandle,
    connection: State<'_, Connection>,
    agent: String,
) -> Result<Session, String> {
    let pending = lock(&connection.pending).take().ok_or("not_started")?;
    let arrived = pending
        .listener
        .wait(&pending.state, CONNECT_TIMEOUT, &pending.cancel)
        .await
        .map_err(|f| f.name())?;
    // `connect_cancel` still reaches `pending.cancel` during the exchange.
    let session = exchange_then_allow(
        &pending.server,
        &arrived.code,
        &pending.verifier,
        &agent,
        &pending.cancel,
        || allow(&app, &connection, &pending.server),
    )
    .await;
    arrived.answer(session.is_ok()).await;
    if session.is_ok() {
        *lock(&connection.server) = Some(pending.server);
    }
    session
}

/// Ends a connect in progress; its `connect_wait` gives `cancelled`.
#[tauri::command]
pub fn connect_cancel(connection: State<'_, Connection>) {
    lock(&connection.pending).take();
    if let Some(cancel) = lock(&connection.cancel).take() {
        cancel.notify_one();
    }
}

/// The stored token of `server` (`None`: not connected). Fails without a
/// keyring. With a token, the server's origin goes into the HTTP scope.
#[tauri::command]
pub fn session_token(
    app: AppHandle,
    connection: State<'_, Connection>,
    server: String,
) -> Result<Option<String>, String> {
    // Only origins the address rule accepts: the scope takes nothing else.
    if server_origin(&server).is_none_or(|s| s.server != server) {
        return Ok(None);
    }
    let token = secrets::load(&server)?;
    if token.is_some() {
        allow(&app, &connection, &server)?;
        *lock(&connection.server) = Some(server);
    }
    Ok(token)
}

/// Stores the token of the server that just called back. `false`: no
/// keyring, nothing stored (the app connects again on its next start).
#[tauri::command]
pub fn session_store(connection: State<'_, Connection>, token: String) -> Result<bool, String> {
    let server = lock(&connection.server).clone().ok_or("not_connected")?;
    Ok(secrets::store(&server, &token).is_ok())
}

/// Opens a page of the connected server's web app in the system browser
/// (what needs a fresh cookie session). The WebView has no opener
/// permission: this is the only way out, and only to that origin.
#[tauri::command]
pub fn open_web_app(
    app: AppHandle,
    connection: State<'_, Connection>,
    path: String,
) -> Result<(), String> {
    let server = lock(&connection.server).clone().ok_or("not_connected")?;
    let url = web_app_url(&server, &path).ok_or("address")?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| "browser".into())
}

/// Deletes the connected server's token.
#[tauri::command]
pub fn session_forget(connection: State<'_, Connection>) {
    if let Some(server) = lock(&connection.server).take() {
        // No keyring: nothing was stored.
        let _ = secrets::forget(&server);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run<F: Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    // RFC 7636, appendix B.
    const VERIFIER: &str = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const CHALLENGE: &str = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    const STATE: &str = "s3cret_state-0123456789ab";
    const CODE: &str = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123-_6";

    #[test]
    fn pkce_follows_rfc_7636_appendix_b() {
        assert_eq!(challenge_for(VERIFIER), CHALLENGE);
    }

    #[test]
    fn generated_pkce_and_state_have_the_server_s_shape() {
        let (a, challenge) = new_pkce().unwrap();
        let (b, _) = new_pkce().unwrap();
        assert_ne!(a, b);
        // The server: 43–128 of [A-Za-z0-9-._~]; challenge exactly 43.
        assert_eq!(a.len(), 43);
        assert!(
            a.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-._~".contains(c))
        );
        assert_eq!(challenge, challenge_for(&a));
        assert_eq!(challenge.len(), 43);
        // The web page: state ^[A-Za-z0-9_-]{22,64}$.
        let state = random(32).unwrap();
        assert_eq!(state.len(), 43);
        assert!(
            state
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_".contains(c))
        );
        assert_ne!(state, random(32).unwrap());
    }

    #[test]
    fn the_browser_opens_the_server_s_connect_page() {
        assert_eq!(
            connect_url("https://vault.example", 4321, STATE, CHALLENGE),
            format!(
                "https://vault.example/connect-desktop?port=4321&state={STATE}&challenge={CHALLENGE}"
            )
        );
    }

    #[test]
    fn the_web_app_opens_at_a_path_of_the_connected_server() {
        for (server, path, url) in [
            (
                "https://vault.example",
                "/settings",
                "https://vault.example/settings",
            ),
            ("https://vault.example", "/", "https://vault.example/"),
            (
                "http://localhost:8080",
                "/orgs/o1?tab=members",
                "http://localhost:8080/orgs/o1?tab=members",
            ),
        ] {
            assert_eq!(web_app_url(server, path).as_deref(), Some(url), "{path}");
        }
    }

    #[test]
    fn the_web_app_never_opens_another_origin() {
        for path in [
            "https://evil.example/",
            "//evil.example/settings",
            "/\\evil.example/settings",
            "\\\\evil.example",
            "javascript:alert(1)",
            "settings",
            "",
            "http://vault.example/settings",
        ] {
            assert_eq!(web_app_url("https://vault.example", path), None, "{path}");
        }
    }

    #[test]
    fn https_is_always_taken_and_a_missing_scheme_means_https() {
        for (input, origin) in [
            ("https://vault.example", "https://vault.example"),
            (
                " https://Vault.Example:8443/some/path?x#y ",
                "https://vault.example:8443",
            ),
            ("vault.example", "https://vault.example"),
            ("https://203.0.113.5", "https://203.0.113.5"),
        ] {
            assert_eq!(
                server_origin(input),
                Some(Server {
                    server: origin.into(),
                    insecure: false
                }),
                "{input}"
            );
        }
    }

    #[test]
    fn http_only_for_this_machine_and_private_addresses() {
        // This machine: as the CLI, no warning.
        for input in [
            "http://localhost:8080",
            "http://127.0.0.1:9",
            "http://[::1]:3000/",
        ] {
            assert_eq!(
                server_origin(input).map(|s| s.insecure),
                Some(false),
                "{input}"
            );
        }
        // Private networks: taken, with a warning.
        for (input, origin) in [
            ("http://10.0.0.5:3000/", "http://10.0.0.5:3000"),
            ("http://172.16.1.1", "http://172.16.1.1"),
            ("http://172.31.255.255", "http://172.31.255.255"),
            ("http://192.168.1.20", "http://192.168.1.20"),
            ("http://169.254.10.1", "http://169.254.10.1"),
            ("http://[fe80::1]:8080", "http://[fe80::1]:8080"),
            ("http://nas.local", "http://nas.local"),
            ("http://Vault.LOCAL:8080", "http://vault.local:8080"),
        ] {
            assert_eq!(
                server_origin(input),
                Some(Server {
                    server: origin.into(),
                    insecure: true
                }),
                "{input}"
            );
        }
        // Anything else over http, other schemes, credentials, garbage.
        for input in [
            "http://wirevault.example",
            "http://203.0.113.5",
            "http://172.32.0.1",
            "http://8.8.8.8",
            "http://localhost.evil.example",
            "http://local",
            "http://evil.local.example",
            "http://[2001:db8::1]",
            "ftp://vault.example",
            "javascript:alert(1)",
            "https://user:pass@vault.example",
            "https://",
            "",
        ] {
            assert_eq!(server_origin(input), None, "{input}");
        }
    }

    fn request(target: &str, host: &str) -> String {
        format!("GET {target} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: test\r\nAccept: */*")
    }

    fn ok_target() -> String {
        format!("/callback?code={CODE}&state={STATE}")
    }

    #[test]
    fn takes_the_callback_with_the_right_host_and_state() {
        assert_eq!(
            parse_callback(&request(&ok_target(), "127.0.0.1:5000"), 5000, STATE),
            Ok(CODE.into())
        );
        // Parameter order and extra parameters do not matter; header names
        // are case-insensitive.
        assert_eq!(
            parse_callback(
                &format!(
                    "GET /callback?state={STATE}&x=1&code={CODE} HTTP/1.1\r\nhost: 127.0.0.1:5000"
                ),
                5000,
                STATE
            ),
            Ok(CODE.into())
        );
    }

    #[test]
    fn rejects_a_wrong_or_missing_state() {
        for target in [
            format!("/callback?code={CODE}&state=other"),
            format!("/callback?code={CODE}"),
            format!("/callback?code={CODE}&state="),
            format!("/callback?code={CODE}&state={}", &STATE[1..]),
            format!("/callback?code={CODE}&state={STATE}x"),
        ] {
            assert_eq!(
                parse_callback(&request(&target, "127.0.0.1:5000"), 5000, STATE),
                Err(Rejection::State),
                "{target}"
            );
        }
    }

    #[test]
    fn rejects_a_wrong_method_path_or_host() {
        let ok = ok_target();
        for target in [
            "/favicon.ico".to_string(),
            format!("/callback/x?code={CODE}&state={STATE}"),
            format!("/?code={CODE}&state={STATE}"),
            format!("/CALLBACK?code={CODE}&state={STATE}"),
        ] {
            assert_eq!(
                parse_callback(&request(&target, "127.0.0.1:5000"), 5000, STATE),
                Err(Rejection::Path),
                "{target}"
            );
        }
        for method in ["POST", "HEAD", "OPTIONS"] {
            assert_eq!(
                parse_callback(
                    &format!("{method} {ok} HTTP/1.1\r\nHost: 127.0.0.1:5000"),
                    5000,
                    STATE
                ),
                Err(Rejection::Method),
                "{method}"
            );
        }
        // Wrong port, other names for this machine, a rebound name, no port.
        for host in [
            "127.0.0.1:5001",
            "localhost:5000",
            "[::1]:5000",
            "evil.example:5000",
            "127.0.0.1",
        ] {
            assert_eq!(
                parse_callback(&request(&ok, host), 5000, STATE),
                Err(Rejection::Host),
                "{host}"
            );
        }
        assert_eq!(
            parse_callback(&format!("GET {ok} HTTP/1.1"), 5000, STATE),
            Err(Rejection::Host)
        );
    }

    #[test]
    fn rejects_malformed_requests_and_codes() {
        for head in [
            "",
            "GET",
            "GET /callback",
            "GET /callback HTTP/1.1 extra",
            "GET /callback FTP/1.0",
        ] {
            assert_eq!(
                parse_callback(head, 5000, STATE),
                Err(Rejection::Malformed),
                "{head:?}"
            );
        }
        for code in [
            "",
            &CODE[1..],
            &format!("{CODE}x"),
            "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123%20",
            "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123+/=",
        ] {
            assert_eq!(
                parse_callback(
                    &request(
                        &format!("/callback?code={code}&state={STATE}"),
                        "127.0.0.1:5000"
                    ),
                    5000,
                    STATE
                ),
                Err(Rejection::Malformed),
                "{code}"
            );
        }
        assert_eq!(
            parse_callback(
                &request(&format!("/callback?state={STATE}"), "127.0.0.1:5000"),
                5000,
                STATE
            ),
            Err(Rejection::Malformed)
        );
    }

    /// The callback's code, its page answered as after a good exchange.
    async fn answered(listener: Listener) -> Result<String, Failure> {
        let arrived = listener
            .wait(STATE, Duration::from_secs(10), &Notify::new())
            .await?;
        let code = arrived.code.clone();
        arrived.answer(true).await;
        Ok(code)
    }

    #[test]
    fn the_page_waits_for_the_exchange_and_speaks_the_browsers_language() {
        run(async {
            for (language, connected, heading, tag) in [
                (
                    "de-DE,de;q=0.9,en;q=0.8",
                    true,
                    "Desktop-App verbunden",
                    "de",
                ),
                ("de", false, "Verbinden fehlgeschlagen", "de"),
                (
                    "en-US,en;q=0.9,de;q=0.5",
                    true,
                    "Desktop app connected",
                    "en",
                ),
                ("fr-FR", false, "Connecting failed", "en"),
            ] {
                let listener = Listener::bind().await.unwrap();
                let port = listener.port();
                let waiting = tauri::async_runtime::spawn(async move {
                    listener
                        .wait(STATE, Duration::from_secs(10), &Notify::new())
                        .await
                });
                let browser = tauri::async_runtime::spawn(send(
                    port,
                    format!(
                        "{}\r\nAccept-Language: {language}\r\n\r\n",
                        request(&ok_target(), &format!("127.0.0.1:{port}"))
                    ),
                ));
                let Ok(arrived) = waiting.await.unwrap() else {
                    panic!("no callback");
                };
                assert_eq!(arrived.code, CODE);
                // Nothing for the browser before the exchange is done.
                tokio::time::sleep(Duration::from_millis(200)).await;
                assert!(!browser.inner().is_finished(), "{language}");
                arrived.answer(connected).await;
                let page = browser.await.unwrap();
                assert!(page.starts_with("HTTP/1.1 200"), "{page}");
                assert!(page.contains(heading), "{language}: {page}");
                assert!(page.contains(&format!("lang=\"{tag}\"")), "{page}");
            }
        });
    }

    #[test]
    fn the_language_is_the_first_of_accept_language() {
        let head =
            |value: &str| format!("GET / HTTP/1.1\r\nHost: x\r\nAccept-Language: {value}\r\n");
        for (value, want) in [
            ("de", Language::German),
            ("DE-at, en", Language::German),
            ("de;q=1.0", Language::German),
            ("en, de", Language::English),
            ("dex", Language::English),
            ("", Language::English),
        ] {
            assert_eq!(Language::of(&head(value)), want, "{value}");
        }
        assert_eq!(
            Language::of("GET / HTTP/1.1\r\nHost: x\r\n"),
            Language::English
        );
    }

    /// A server that answers one request with `response` and hands over
    /// what it got.
    async fn fake_server(
        response: &'static str,
    ) -> (String, tauri::async_runtime::JoinHandle<String>) {
        let (server, mut got) = fake_server_of(vec![response], Duration::ZERO).await;
        let one = tauri::async_runtime::spawn(async move { got.recv().await.unwrap() });
        (server, one)
    }

    /// A server that answers one request per connection with `responses` in
    /// turn, each after `delay`, and hands over each request it got.
    async fn fake_server_of(
        responses: Vec<&'static str>,
        delay: Duration,
    ) -> (String, tokio::sync::mpsc::UnboundedReceiver<String>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let server = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        tauri::async_runtime::spawn(async move {
            for response in responses {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = Vec::new();
                let mut chunk = [0u8; 4096];
                // The head, then the body by its length.
                loop {
                    let n = stream.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    request.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&request).to_string();
                    if let Some((head, body)) = text.split_once("\r\n\r\n") {
                        let length = head
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|v| v.trim().parse::<usize>().unwrap())
                            })
                            .unwrap_or(0);
                        if body.len() >= length {
                            break;
                        }
                    }
                }
                let _ = tx.send(String::from_utf8(request).unwrap());
                tokio::time::sleep(delay).await;
                let _ = stream.write_all(response.as_bytes()).await;
                let _ = stream.shutdown().await;
            }
        });
        (server, rx)
    }

    const CREATED: &str = "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 46\r\n\r\n{\"token\":\"t.s\",\"sessionId\":\"s1\",\"userId\":\"u1\"}";

    #[test]
    fn a_cancel_during_the_exchange_allows_nothing() {
        run(async {
            // The server takes its time: the user cancels meanwhile.
            let (server, _got) = fake_server_of(vec![CREATED], Duration::from_secs(3)).await;
            let cancel = Arc::new(Notify::new());
            let allowed = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let exchanging = {
                let (cancel, allowed) = (cancel.clone(), allowed.clone());
                tauri::async_runtime::spawn(async move {
                    exchange_then_allow(&server, CODE, VERIFIER, "a", &cancel, || {
                        allowed.store(true, std::sync::atomic::Ordering::SeqCst);
                        Ok(())
                    })
                    .await
                })
            };
            tokio::time::sleep(Duration::from_millis(200)).await;
            let started = std::time::Instant::now();
            // What `connect_cancel` does.
            cancel.notify_one();
            assert_eq!(exchanging.await.unwrap(), Err("cancelled".to_string()));
            assert!(started.elapsed() < Duration::from_secs(2));
            assert!(!allowed.load(std::sync::atomic::Ordering::SeqCst));
        });
    }

    #[test]
    fn a_scope_that_cannot_be_granted_ends_the_new_session_at_the_server() {
        run(async {
            let (server, mut got) = fake_server_of(
                vec![CREATED, "HTTP/1.1 204 No Content\r\n\r\n"],
                Duration::ZERO,
            )
            .await;
            let result = exchange_then_allow(&server, CODE, VERIFIER, "a", &Notify::new(), || {
                Err("scope".into())
            })
            .await;
            assert_eq!(result, Err("scope".to_string()));
            let post = got.recv().await.unwrap();
            assert!(post.starts_with("POST /api/v1/desktop/sessions "), "{post}");
            let delete = got.recv().await.unwrap();
            assert!(
                delete.starts_with("DELETE /api/v1/sessions/s1 "),
                "{delete}"
            );
            assert!(
                delete
                    .to_ascii_lowercase()
                    .contains("authorization: bearer t.s"),
                "{delete}"
            );
            // Granted: the session is kept, nothing ended.
            let (server, mut got) = fake_server_of(vec![CREATED], Duration::ZERO).await;
            let result =
                exchange_then_allow(&server, CODE, VERIFIER, "a", &Notify::new(), || Ok(())).await;
            assert_eq!(result.map(|s| s.session_id), Ok("s1".to_string()));
            got.recv().await.unwrap();
            assert!(got.try_recv().is_err());
        });
    }

    #[test]
    fn the_exchange_posts_code_and_verifier_and_names_the_app() {
        run(async {
            let created = "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 83\r\n\r\n{\"token\":\"t.s\",\"sessionId\":\"s1\",\"userId\":\"u1\",\"name\":\"Alice\",\"email\":\"a@x.example\"}";
            let (server, got) = fake_server(created).await;
            let session = exchange(&server, CODE, VERIFIER, "WireVault desktop/1.0 (X11)").await;
            assert_eq!(
                session,
                Ok(Session {
                    token: "t.s".into(),
                    session_id: "s1".into(),
                    user_id: "u1".into(),
                    name: Some("Alice".into()),
                    email: Some("a@x.example".into()),
                })
            );
            let request = got.await.unwrap();
            assert!(
                request.starts_with("POST /api/v1/desktop/sessions HTTP/1.1"),
                "{request}"
            );
            assert!(
                request
                    .to_ascii_lowercase()
                    .contains("user-agent: wirevault desktop/1.0 (x11)"),
                "{request}"
            );
            let body = request.split_once("\r\n\r\n").unwrap().1;
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(body).unwrap(),
                serde_json::json!({ "code": CODE, "verifier": VERIFIER })
            );
        });
    }

    #[test]
    fn a_refused_or_failed_exchange_gives_the_servers_code_or_a_name() {
        run(async {
            for (response, want) in [
                (
                    "HTTP/1.1 400 Bad Request\r\nContent-Length: 18\r\n\r\n{\"code\":\"DC-CODE\"}",
                    "DC-CODE",
                ),
                (
                    "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 4\r\n\r\noops",
                    "failed",
                ),
                (
                    "HTTP/1.1 400 Bad Request\r\nContent-Length: 19\r\n\r\n{\"code\":\"<b>x</b>\"}",
                    "failed",
                ),
                (
                    "HTTP/1.1 201 Created\r\nContent-Length: 2\r\n\r\n{}",
                    "failed",
                ),
            ] {
                let (server, _) = fake_server(response).await;
                assert_eq!(
                    exchange(&server, CODE, VERIFIER, "a").await,
                    Err(want.to_string()),
                    "{response}"
                );
            }
            // Nobody listens.
            let port = TcpListener::bind(("127.0.0.1", 0))
                .await
                .unwrap()
                .local_addr()
                .unwrap()
                .port();
            assert_eq!(
                exchange(&format!("http://127.0.0.1:{port}"), CODE, VERIFIER, "a").await,
                Err("io".to_string())
            );
        });
    }

    async fn send(port: u16, text: impl AsRef<str>) -> String {
        let text = text.as_ref();
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        stream.write_all(text.as_bytes()).await.unwrap();
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer).await;
        answer
    }

    fn head(target: &str, host: &str) -> String {
        format!("{}\r\n\r\n", request(target, host))
    }

    /// Whether the port refuses connections within about a second. A child
    /// that a parallel test forks holds a copy of the listening socket until
    /// it execs, so the port can still accept for a moment after the close.
    async fn closed(port: u16) -> bool {
        for _ in 0..20 {
            if TcpStream::connect(("127.0.0.1", port)).await.is_err() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        false
    }

    #[test]
    fn the_listener_is_on_127_0_0_1_only() {
        run(async {
            let listener = Listener::bind().await.unwrap();
            let address = listener.listener.local_addr().unwrap();
            assert_eq!(address.ip(), std::net::Ipv4Addr::LOCALHOST);
            assert_eq!(address.port(), listener.port());
            assert!(listener.port() >= 1024);
        });
    }

    #[test]
    fn the_listener_takes_exactly_one_callback_and_then_closes() {
        run(async {
            let listener = Listener::bind().await.unwrap();
            let port = listener.port();
            let host = format!("127.0.0.1:{port}");
            let waiting = tauri::async_runtime::spawn(answered(listener));

            // Foreign requests are answered with a rejection; the wait goes on.
            let a = send(port, &head("/favicon.ico", &host)).await;
            assert!(a.starts_with("HTTP/1.1 404"), "{a}");
            let b = send(
                port,
                &head(&format!("/callback?code={CODE}&state=x"), &host),
            )
            .await;
            assert!(b.starts_with("HTTP/1.1 400"), "{b}");
            let c = send(port, &head(&ok_target(), "evil.example")).await;
            assert!(c.starts_with("HTTP/1.1 400"), "{c}");
            let d = send(
                port,
                &format!("POST {} HTTP/1.1\r\nHost: {host}\r\n\r\n", ok_target()),
            )
            .await;
            assert!(d.starts_with("HTTP/1.1 405"), "{d}");

            let ok = send(port, &head(&ok_target(), &host)).await;
            assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
            assert!(ok.contains("Cache-Control: no-store"), "{ok}");
            assert!(ok.contains("Referrer-Policy: no-referrer"), "{ok}");
            assert!(
                ok.contains("Content-Security-Policy: default-src 'none'"),
                "{ok}"
            );
            assert!(!ok.contains("<script"), "{ok}");
            assert!(!ok.contains(CODE), "{ok}");
            assert_eq!(waiting.await.unwrap(), Ok(CODE.to_string()));

            // A second callback reaches nobody: the port is closed.
            assert!(closed(port).await);
        });
    }

    #[test]
    fn the_listener_gives_up_after_its_time_and_on_cancel() {
        run(async {
            assert_eq!(CONNECT_TIMEOUT, Duration::from_secs(300));
            let listener = Listener::bind().await.unwrap();
            let port = listener.port();
            let started = std::time::Instant::now();
            assert_eq!(
                listener
                    .wait(STATE, Duration::from_millis(100), &Notify::new())
                    .await
                    .err(),
                Some(Failure::Timeout)
            );
            assert!(started.elapsed() < Duration::from_secs(5));
            assert!(closed(port).await);

            // A cancel before the wait starts counts too.
            let listener = Listener::bind().await.unwrap();
            let cancel = Notify::new();
            cancel.notify_one();
            assert_eq!(
                listener
                    .wait(STATE, Duration::from_secs(10), &cancel)
                    .await
                    .err(),
                Some(Failure::Cancelled)
            );
        });
    }

    #[test]
    fn foreign_and_empty_connections_never_end_the_wait() {
        run(async {
            let listener = Listener::bind().await.unwrap();
            let port = listener.port();
            let host = format!("127.0.0.1:{port}");
            let waiting = tauri::async_runtime::spawn(answered(listener));
            for i in 0..30 {
                if i % 2 == 0 {
                    send(port, &head("/favicon.ico", &host)).await;
                } else {
                    // Connects and closes without a word.
                    drop(TcpStream::connect(("127.0.0.1", port)).await.unwrap());
                }
            }
            let ok = send(port, &head(&ok_target(), &host)).await;
            assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
            assert_eq!(waiting.await.unwrap(), Ok(CODE.to_string()));
        });
    }

    #[test]
    fn an_empty_connection_held_open_does_not_block_the_callback() {
        run(async {
            let listener = Listener::bind().await.unwrap();
            let port = listener.port();
            let host = format!("127.0.0.1:{port}");
            let waiting = tauri::async_runtime::spawn(answered(listener));
            let _silent = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let started = std::time::Instant::now();
            let ok = send(port, &head(&ok_target(), &host)).await;
            assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
            // Well before the silent one's request timeout.
            assert!(started.elapsed() < REQUEST_TIMEOUT);
            assert_eq!(waiting.await.unwrap(), Ok(CODE.to_string()));
        });
    }
}
