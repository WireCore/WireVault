//! The HTTP clients: the provisioner's (the two service routes and the routes
//! its session may call) and [`Api`], the CLI's own bearer session on
//! `/api/v1`. The address rule for both. No error message carries a key,
//! token or envelope.

use std::fmt;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use ureq::Agent;
use ureq::tls::{RootCerts, TlsConfig};
use url::{Host, Url};
use wirevault_core::crypto::proof::possession_tag;
use zeroize::Zeroizing;

use crate::keyfile::{ConfigError, KeyFile};

#[derive(Debug)]
pub enum Error {
    /// Exit code 2.
    Config(String),
    /// A status the server answered, with its error code.
    Http { status: u16, code: String },
    /// No answer, an unexpected answer or a key that does not open.
    Other(String),
    /// Not signed in, or the server ended the session: exit code 3.
    SignedOut(String),
    /// No unlocked session in this shell: exit code 4.
    Locked(String),
    /// No such vault or item, or more than one: exit code 5.
    NotFound(String),
    /// Refused by a rule of the CLI (a passkey): exit code 6.
    Denied(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Config(message)
            | Error::Other(message)
            | Error::SignedOut(message)
            | Error::Locked(message)
            | Error::NotFound(message)
            | Error::Denied(message) => f.write_str(message),
            Error::Http { status, code } => write!(f, "server answered {status} {code}"),
        }
    }
}

impl Error {
    /// The same error, its message led by `what` (a variable, a line) when
    /// that is not empty. `what` must never be a value.
    pub fn about(self, what: &str) -> Error {
        if what.is_empty() {
            return self;
        }
        let led = |message: String| format!("{what}: {message}");
        match self {
            Error::Config(m) => Error::Config(led(m)),
            Error::Other(m) => Error::Other(led(m)),
            Error::SignedOut(m) => Error::SignedOut(led(m)),
            Error::Locked(m) => Error::Locked(led(m)),
            Error::NotFound(m) => Error::NotFound(led(m)),
            Error::Denied(m) => Error::Denied(led(m)),
            // Keeps its exit code; the server's answer names no reference.
            http @ Error::Http { .. } => http,
        }
    }
}

impl From<ConfigError> for Error {
    fn from(error: ConfigError) -> Self {
        Error::Config(error.0)
    }
}

/// A malformed reference is a usage error (exit code 2), none or several
/// matches exit code 5.
impl From<wirevault_reference::Error> for Error {
    fn from(error: wirevault_reference::Error) -> Self {
        match error {
            wirevault_reference::Error::Usage(message) => Error::Config(message),
            wirevault_reference::Error::NotFound(message) => Error::NotFound(message),
        }
    }
}

/// The exit code an error ends the provisioner with; `None` keeps it running.
pub fn exit_code(error: &Error) -> Option<u8> {
    match error {
        Error::Config(_) => Some(2),
        // The API token is gone: the provisioner was removed.
        Error::Http { status: 401, code } if code == "PV-TOK" => Some(3),
        _ => None,
    }
}

/// The exit code of the CLI's own commands (not the provisioner's, see
/// [`exit_code`]): the table of the global constraints.
pub fn cli_exit_code(error: &Error) -> u8 {
    match error {
        Error::Config(_) => 2,
        Error::SignedOut(_) | Error::Http { status: 401, .. } => 3,
        Error::Locked(_) => 4,
        Error::NotFound(_) | Error::Http { status: 404, .. } => 5,
        Error::Denied(_) | Error::Http { status: 403, .. } => 6,
        Error::Http { .. } | Error::Other(_) => 1,
    }
}

/// Set on SIGTERM or SIGINT: no new request starts.
pub static STOP: AtomicBool = AtomicBool::new(false);

/// Per request: with `STOP` checked before each, a stop ends the process
/// within Docker's 10 s grace even when the server hangs.
const TIMEOUT: Duration = Duration::from_secs(8);

/// A refused proof (`403 K-PF`) means the key file holds another key than
/// the account's: a new session would not help, so it ends the provisioner.
fn refused_proof(error: Error) -> Error {
    match error {
        Error::Http { status: 403, code } if code == "K-PF" => {
            Error::Config("key file does not match the account".into())
        }
        other => other,
    }
}

/// A server the CLI may talk to.
#[derive(Debug, PartialEq, Eq)]
pub struct Server {
    /// Scheme, host and port, no trailing slash.
    pub origin: String,
    /// Plain `http` other than to this machine: warned about.
    pub insecure: bool,
}

/// The server's origin from what the user typed (`https://` if no scheme is
/// given), or `None`: the desktop app's rule (`connect.rs`). `https` always;
/// `http` only for this machine (no warning) and for private network
/// addresses (RFC 1918, link-local, `.local`), with a warning. `any_http`
/// (`--insecure-http`) takes `http` to any host, with a warning.
// Mirrors `apps/desktop/src-tauri/src/connect.rs::server_origin` except for
// the CLI-only `any_http`: change the two together.
pub fn server_origin(input: &str, any_http: bool) -> Option<Server> {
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
            _ if any_http => true,
            _ => return None,
        },
        _ => return None,
    };
    Some(Server {
        origin: url.origin().ascii_serialization(),
        insecure,
    })
}

/// [`server_origin`] for every command that takes a server address: refused
/// with exit code 2, a warning on stderr for plain `http` other than to this
/// machine. `insecure_http` is the opt-in `--insecure-http` /
/// `WIREVAULT_INSECURE_HTTP`.
pub fn check_server(input: &str, insecure_http: bool) -> Result<String, Error> {
    let server = server_origin(input, insecure_http).ok_or_else(|| {
        Error::Config(format!(
            "{input} is not a server address the CLI accepts: https, or http only for \
             localhost and private network addresses (--insecure-http for any host)"
        ))
    })?;
    if server.insecure {
        warn_insecure(&server.origin);
    }
    Ok(server.origin)
}

/// Once per process, for every call that talks to a plain `http` server
/// other than this machine (the opt-in sticks with the stored server).
fn warn_insecure(origin: &str) {
    static WARNED: AtomicBool = AtomicBool::new(false);
    if !WARNED.swap(true, Ordering::Relaxed) {
        eprintln!("warning: {origin} is not encrypted; use https");
    }
}

/// Standard base64 of exactly 32 bytes, as the server sends keys.
pub fn decode32(value: &str) -> Option<[u8; 32]> {
    B64.decode(value).ok()?.try_into().ok()
}

fn parse<T: DeserializeOwned>(text: &str, path: &str) -> Result<T, Error> {
    // serde_json's messages may quote an envelope: only the route.
    serde_json::from_str(text).map_err(|_| Error::Other(format!("unexpected answer from {path}")))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub user_id: String,
    pub org_id: String,
    pub member_id: String,
    pub api_token: String,
}

#[derive(Deserialize)]
pub struct Sync {
    pub orgs: Vec<SyncOrg>,
}

#[derive(Deserialize)]
pub struct SyncOrg {
    pub id: String,
    pub membership: Membership,
    pub teams: Vec<SyncTeam>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Membership {
    pub member_id: String,
    pub key: Option<MembershipKey>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MembershipKey {
    pub key_id: u32,
    pub public_key: String,
    pub private_wrap: String,
}

#[derive(Deserialize)]
pub struct SyncTeam {
    pub id: String,
    pub key: Option<SyncTeamKey>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTeamKey {
    pub key_id: u32,
    pub public_key: String,
    pub grant: Option<Envelope>,
}

#[derive(Deserialize)]
pub struct Envelope {
    pub envelope: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyRequest {
    pub id: String,
    pub org_id: String,
    pub kind: String,
    pub key_id: u32,
    pub member: Option<RequestMember>,
    pub team: Option<RequestTeam>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestMember {
    pub member_id: String,
    pub key: RequestKey,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestKey {
    pub public_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestTeam {
    pub id: String,
    pub key_id: u32,
    pub public_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    session_token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Challenge {
    id: String,
    server_public_key: String,
    nonce: String,
}

/// Trusts the system's certificates (ca-certificates and a CA the operator
/// adds), not a bundle built into the binary.
fn agent() -> Agent {
    agent_with(None, TIMEOUT)
}

fn agent_with(user_agent: Option<String>, timeout: Duration) -> Agent {
    let config = Agent::config_builder();
    let config = match user_agent {
        Some(name) => config.user_agent(name),
        None => config,
    };
    config
        .tls_config(
            TlsConfig::builder()
                .unversioned_rustls_crypto_provider(Arc::new(
                    rustls::crypto::aws_lc_rs::default_provider(),
                ))
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .http_status_as_error(false)
        // Tokens travel in bodies and headers: never to another location.
        .max_redirects(0)
        .timeout_global(Some(timeout))
        .build()
        .new_agent()
}

/// One request; a status outside 2xx is `Error::Http` with the code of the
/// body. Returns the body.
fn send(
    agent: &Agent,
    method: &str,
    url: &str,
    bearer: Option<&str>,
    body: Option<&Value>,
) -> Result<String, Error> {
    let (status, text) = exchange(agent, method, url, bearer, None, body)?;
    if (200..300).contains(&status) {
        return Ok(text);
    }
    Err(http_error(status, &text))
}

/// `Error::Http` for an answer outside 2xx, with the code of its body.
pub fn http_error(status: u16, text: &str) -> Error {
    let code = serde_json::from_str::<Value>(text)
        .ok()
        .and_then(|v| v.get("code")?.as_str().map(str::to_owned))
        .unwrap_or_default();
    Error::Http { status, code }
}

/// One request, with `If-Match: "<revision>"` if given; any status with its
/// body.
fn exchange(
    agent: &Agent,
    method: &str,
    url: &str,
    bearer: Option<&str>,
    if_match: Option<u32>,
    body: Option<&Value>,
) -> Result<(u16, String), Error> {
    exchange_waiting(agent, method, url, bearer, if_match, body).map(|(s, _, text)| (s, text))
}

/// [`exchange`] with the answer's `Retry-After` in seconds, if any.
fn exchange_waiting(
    agent: &Agent,
    method: &str,
    url: &str,
    bearer: Option<&str>,
    if_match: Option<u32>,
    body: Option<&Value>,
) -> Result<(u16, Option<u64>, String), Error> {
    if STOP.load(Ordering::Relaxed) {
        return Err(Error::Other("stopped".into()));
    }
    let mut request = ureq::http::Request::builder().method(method).uri(url);
    if let Some(token) = bearer {
        request = request.header("authorization", format!("Bearer {token}"));
    }
    if let Some(revision) = if_match {
        request = request.header("if-match", format!("\"{revision}\""));
    }
    let failed = |e: &dyn fmt::Display| Error::Other(format!("{method} {url} failed: {e}"));
    let response = match body {
        Some(body) => agent.run(
            request
                .header("content-type", "application/json")
                .body(body.to_string())
                .map_err(|e| failed(&e))?,
        ),
        None => agent.run(request.body(()).map_err(|e| failed(&e))?),
    };
    let mut response = response.map_err(|e| failed(&e))?;
    let status = response.status().as_u16();
    let wait = response
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok()?.trim().parse().ok());
    // ureq stops at 10 MB by default; the sync of a large account is more.
    let text = response
        .body_mut()
        .with_config()
        .limit(256 * 1024 * 1024)
        .read_to_string()
        .map_err(|e| failed(&e))?;
    Ok((status, wait, text))
}

/// The session of the provisioner: exchanged for the API token and proven
/// with the account key on first use, again when the server ends it
/// (`401 A-NA`) or wants the proof (`403 K-PR`).
pub struct Client<'a> {
    agent: Agent,
    file: &'a KeyFile,
    session: Option<String>,
}

impl<'a> Client<'a> {
    /// Exchanges the one-time setup token for the API token.
    pub fn setup(server: &str, token: &str, public_key: &str) -> Result<Setup, Error> {
        let path = "/api/v1/service/setup";
        let body = json!({ "token": token, "publicKey": public_key });
        parse(
            &send(
                &agent(),
                "POST",
                &format!("{server}{path}"),
                None,
                Some(&body),
            )?,
            path,
        )
    }

    pub fn new(file: &'a KeyFile) -> Self {
        Client {
            agent: agent(),
            file,
            session: None,
        }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.file.server.trim_end_matches('/'))
    }

    pub fn open_session(&mut self) -> Result<(), Error> {
        let path = "/api/v1/service/session";
        let body = json!({ "token": self.file.api_token });
        let text = send(&self.agent, "POST", &self.url(path), None, Some(&body))?;
        self.session = Some(parse::<Session>(&text, path)?.session_token);
        Ok(())
    }

    /// The proof of possession of the account key for this session.
    pub fn prove(&mut self) -> Result<(), Error> {
        let path = "/api/v1/keys/me/proof/challenge";
        // Fastify refuses a POST body without a content type (415): send `{}`.
        let challenge: Challenge = parse(&self.send("POST", path, Some(&json!({})))?, path)?;
        let (Some(epk), Some(nonce)) = (
            decode32(&challenge.server_public_key),
            decode32(&challenge.nonce),
        ) else {
            return Err(Error::Other(format!("unexpected answer from {path}")));
        };
        let tag = possession_tag(&self.file.private_key, &epk, &nonce)
            .map_err(|_| Error::Other("the proof challenge has an invalid key".into()))?;
        let body = json!({ "id": challenge.id, "tag": B64.encode(tag) });
        self.send("POST", "/api/v1/keys/me/proof", Some(&body))
            .map_err(refused_proof)?;
        Ok(())
    }

    fn send(&self, method: &str, path: &str, body: Option<&Value>) -> Result<String, Error> {
        send(
            &self.agent,
            method,
            &self.url(path),
            self.session.as_deref(),
            body,
        )
    }

    /// A call on the session, renewed once if the server asks for it.
    fn call(&mut self, method: &str, path: &str, body: Option<&Value>) -> Result<String, Error> {
        if self.session.is_some() {
            match self.send(method, path, body) {
                Err(Error::Http { status, code })
                    if (status == 401 && code == "A-NA") || (status == 403 && code == "K-PR") => {}
                done => return done,
            }
        }
        self.session = None;
        self.open_session()?;
        self.prove()?;
        self.send(method, path, body)
    }

    pub fn sync(&mut self) -> Result<Sync, Error> {
        let path = "/api/v1/sync";
        parse(&self.call("GET", path, None)?, path)
    }

    pub fn put_membership_key(
        &mut self,
        org_id: &str,
        key_id: u32,
        public_key: &str,
        private_wrap: &str,
    ) -> Result<(), Error> {
        let body = json!({ "keyId": key_id, "publicKey": public_key, "privateWrap": private_wrap });
        self.call(
            "PUT",
            &format!("/api/v1/orgs/{org_id}/membership-key"),
            Some(&body),
        )?;
        Ok(())
    }

    pub fn key_requests(&mut self) -> Result<Vec<KeyRequest>, Error> {
        let path = "/api/v1/key-requests";
        parse(&self.call("GET", path, None)?, path)
    }

    pub fn fulfil(&mut self, id: &str, envelope: &str) -> Result<(), Error> {
        let body = json!({ "envelope": envelope });
        self.call("POST", &format!("/api/v1/key-requests/{id}"), Some(&body))?;
        Ok(())
    }
}

/// The user agent of the CLI's session: the web app's session list shows
/// "WireVault CLI (<os>)" from it (`describeAgent`).
pub fn user_agent() -> String {
    format!(
        "WireVault CLI/{} ({})",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS
    )
}

/// A sync of many vaults takes longer than the provisioner's rounds.
const CLI_TIMEOUT: Duration = Duration::from_secs(30);

/// The CLI's own session: bearer on `/api/v1` only, never `/api/auth` (a
/// cookie session with the CLI's user agent would count as a CLI session).
pub struct Api {
    agent: Agent,
    server: String,
    token: Option<Zeroizing<String>>,
}

impl Api {
    /// `server` is an origin from [`check_server`]; `token` the session's.
    pub fn new(server: &str, token: Option<&str>) -> Self {
        if server_origin(server, true).is_some_and(|s| s.insecure) {
            warn_insecure(server);
        }
        Api {
            agent: agent_with(Some(user_agent()), CLI_TIMEOUT),
            server: server.to_owned(),
            token: token.map(|t| Zeroizing::new(t.to_owned())),
        }
    }

    /// The same session with another time limit per request.
    pub fn with_timeout(&self, timeout: Duration) -> Api {
        Api {
            agent: agent_with(Some(user_agent()), timeout),
            server: self.server.clone(),
            token: self.token.clone(),
        }
    }

    /// One request; the body of a 2xx answer. A `401` is
    /// [`Error::SignedOut`].
    pub fn call(&self, method: &str, path: &str, body: Option<&Value>) -> Result<String, Error> {
        let url = format!("{}{path}", self.server);
        match send(
            &self.agent,
            method,
            &url,
            self.token.as_deref().map(|t| t.as_str()),
            body,
        ) {
            Err(Error::Http { status: 401, .. }) => Err(Error::SignedOut(
                "the session has ended; run `wirevault login`".into(),
            )),
            other => other,
        }
    }

    /// A write with `If-Match: "<revision>"` if given: every status comes
    /// back with its body (a `409 S-CF` carries the server's state). A `401`
    /// is [`Error::SignedOut`], as in [`Api::call`].
    pub fn write(
        &self,
        method: &str,
        path: &str,
        if_match: Option<u32>,
        body: Option<&Value>,
    ) -> Result<(u16, String), Error> {
        let url = format!("{}{path}", self.server);
        let token = self.token.as_deref().map(|t| t.as_str());
        match exchange(&self.agent, method, &url, token, if_match, body)? {
            (401, _) => Err(Error::SignedOut(
                "the session has ended; run `wirevault login`".into(),
            )),
            answer => Ok(answer),
        }
    }

    /// A `GET` whose 2xx body is read as it comes (a file). A `401` is
    /// [`Error::SignedOut`], other refusals [`Error::Http`].
    pub fn download(&self, path: &str) -> Result<ureq::Body, Error> {
        let url = format!("{}{path}", self.server);
        let failed = |e: &dyn fmt::Display| Error::Other(format!("GET {url} failed: {e}"));
        let mut request = ureq::http::Request::builder().method("GET").uri(&url);
        if let Some(token) = &self.token {
            request = request.header("authorization", format!("Bearer {}", token.as_str()));
        }
        let response = self
            .agent
            .run(request.body(()).map_err(|e| failed(&e))?)
            .map_err(|e| failed(&e))?;
        let status = response.status().as_u16();
        let mut body = response.into_body();
        match status {
            200..=299 => Ok(body),
            401 => Err(Error::SignedOut(
                "the session has ended; run `wirevault login`".into(),
            )),
            _ => Err(http_error(
                status,
                &body
                    .with_config()
                    .limit(64 * 1024)
                    .read_to_string()
                    .unwrap_or_default(),
            )),
        }
    }

    /// [`Api::call`] with a JSON answer.
    pub fn json<T: DeserializeOwned>(
        &self,
        method: &str,
        path: &str,
        body: Option<&Value>,
    ) -> Result<T, Error> {
        parse(&self.call(method, path, body)?, path)
    }

    /// [`Api::json`] for a sign-in: a rate limit (`429`) is tried once more,
    /// after the server's `Retry-After` (at most 5 s) or else 2 s.
    pub fn json_retrying<T: DeserializeOwned>(
        &self,
        method: &str,
        path: &str,
        body: Option<&Value>,
    ) -> Result<T, Error> {
        let url = format!("{}{path}", self.server);
        let token = self.token.as_deref().map(|t| t.as_str());
        let mut answer = exchange_waiting(&self.agent, method, &url, token, None, body)?;
        if answer.0 == 429 {
            std::thread::sleep(Duration::from_secs(answer.1.map_or(2, |s| s.min(5))));
            answer = exchange_waiting(&self.agent, method, &url, token, None, body)?;
        }
        match answer {
            (200..=299, _, text) => parse(&text, path),
            (401, ..) => Err(Error::SignedOut(
                "the session has ended; run `wirevault login`".into(),
            )),
            (status, _, text) => Err(http_error(status, &text)),
        }
    }

    /// The proof of possession of the account key for this session. A
    /// refused proof (`403 K-PF`): the key is no longer the account's.
    pub fn prove(&self, account_key: &[u8; 32]) -> Result<(), Error> {
        let path = "/api/v1/keys/me/proof/challenge";
        let challenge: Challenge = self.json("POST", path, Some(&json!({})))?;
        let (Some(epk), Some(nonce)) = (
            decode32(&challenge.server_public_key),
            decode32(&challenge.nonce),
        ) else {
            return Err(Error::Other(format!("unexpected answer from {path}")));
        };
        let tag = possession_tag(account_key, &epk, &nonce)
            .map_err(|_| Error::Other("the proof challenge has an invalid key".into()))?;
        let body = json!({ "id": challenge.id, "tag": B64.encode(tag) });
        match self.call("POST", "/api/v1/keys/me/proof", Some(&body)) {
            Err(Error::Http { status: 403, code }) if code == "K-PF" => Err(Error::Locked(
                "the account key has changed; run `wirevault unlock`".into(),
            )),
            other => other.map(drop),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pv_tok_from_the_session_exchange_ends_with_exit_code_3() {
        let gone = Error::Http {
            status: 401,
            code: "PV-TOK".into(),
        };
        assert_eq!(exit_code(&gone), Some(3));
    }

    #[test]
    fn config_errors_end_with_2_and_anything_else_keeps_running() {
        assert_eq!(exit_code(&Error::Config("missing".into())), Some(2));
        let busy = Error::Http {
            status: 503,
            code: String::new(),
        };
        assert_eq!(exit_code(&busy), None);
        let forbidden = Error::Http {
            status: 403,
            code: "PV-SVC".into(),
        };
        assert_eq!(exit_code(&forbidden), None);
        assert_eq!(exit_code(&Error::Other("timeout".into())), None);
    }

    #[test]
    fn a_refused_proof_ends_with_2_as_a_key_file_mismatch() {
        let refused = refused_proof(Error::Http {
            status: 403,
            code: "K-PF".into(),
        });
        assert_eq!(exit_code(&refused), Some(2));
        assert_eq!(refused.to_string(), "key file does not match the account");
        let busy = refused_proof(Error::Http {
            status: 503,
            code: String::new(),
        });
        assert_eq!(exit_code(&busy), None);
    }

    #[test]
    fn the_agent_trusts_the_platform_and_times_out_within_the_stop_grace() {
        let agent = agent();
        let config = agent.config();
        assert!(matches!(
            config.tls_config().root_certs(),
            RootCerts::PlatformVerifier
        ));
        assert_eq!(config.timeouts().global, Some(TIMEOUT));
        assert!(TIMEOUT < Duration::from_secs(10));
    }

    #[test]
    fn the_cli_exit_codes_follow_the_table() {
        let http = |status: u16| Error::Http {
            status,
            code: "X".into(),
        };
        assert_eq!(cli_exit_code(&Error::Other("x".into())), 1);
        assert_eq!(cli_exit_code(&Error::Config("x".into())), 2);
        assert_eq!(cli_exit_code(&Error::SignedOut("x".into())), 3);
        assert_eq!(cli_exit_code(&http(401)), 3);
        assert_eq!(cli_exit_code(&Error::Locked("x".into())), 4);
        assert_eq!(cli_exit_code(&Error::NotFound("x".into())), 5);
        assert_eq!(cli_exit_code(&http(404)), 5);
        assert_eq!(cli_exit_code(&http(403)), 6);
        assert_eq!(cli_exit_code(&Error::Denied("x".into())), 6);
        assert_eq!(cli_exit_code(&http(500)), 1);
        // The provisioner keeps running on them.
        assert_eq!(exit_code(&Error::Locked("x".into())), None);
    }

    #[test]
    fn the_cli_names_itself_as_the_session_list_expects() {
        let name = user_agent();
        assert!(name.starts_with("WireVault CLI/"), "{name}");
        assert!(
            name.ends_with(&format!("({})", std::env::consts::OS)),
            "{name}"
        );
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
                server_origin(input, false),
                Some(Server {
                    origin: origin.into(),
                    insecure: false
                }),
                "{input}"
            );
        }
    }

    #[test]
    fn http_only_for_this_machine_and_private_addresses() {
        for input in [
            "http://localhost:8080",
            "http://127.0.0.1:9",
            "http://[::1]:3000/",
        ] {
            assert_eq!(
                server_origin(input, false).map(|s| s.insecure),
                Some(false),
                "{input}"
            );
        }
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
                server_origin(input, false),
                Some(Server {
                    origin: origin.into(),
                    insecure: true
                }),
                "{input}"
            );
        }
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
            assert_eq!(server_origin(input, false), None, "{input}");
        }
    }

    #[test]
    fn a_refused_address_is_a_usage_error() {
        let refused = check_server("http://wirevault.example", false).unwrap_err();
        assert_eq!(cli_exit_code(&refused), 2);
        assert_eq!(exit_code(&refused), Some(2));
        assert!(refused.to_string().contains("--insecure-http"), "{refused}");
        assert_eq!(
            check_server("http://localhost:8080/", false)
                .ok()
                .as_deref(),
            Some("http://localhost:8080")
        );
    }

    #[test]
    fn the_opt_in_takes_http_to_any_host_and_nothing_else() {
        for (input, origin) in [
            ("http://wirevault:3000", "http://wirevault:3000"),
            ("http://203.0.113.5/x", "http://203.0.113.5"),
            ("http://[2001:db8::1]", "http://[2001:db8::1]"),
        ] {
            assert_eq!(server_origin(input, false), None, "{input}");
            assert_eq!(
                server_origin(input, true),
                Some(Server {
                    origin: origin.into(),
                    insecure: true
                }),
                "{input}"
            );
        }
        assert_eq!(
            check_server("http://wirevault:3000", true).ok().as_deref(),
            Some("http://wirevault:3000")
        );
        // Still no credentials in the address, no other scheme.
        for input in [
            "http://user:pass@wirevault:3000",
            "ftp://wirevault",
            "javascript:alert(1)",
            "file:///etc/passwd",
        ] {
            assert_eq!(server_origin(input, true), None, "{input}");
        }
        // This machine stays without a warning, https too.
        assert_eq!(
            server_origin("http://localhost:1", true).map(|s| s.insecure),
            Some(false)
        );
        assert_eq!(
            server_origin("vault.example", true).map(|s| s.insecure),
            Some(false)
        );
    }
}
