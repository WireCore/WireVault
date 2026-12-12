//! The HTTP client of the provisioner: the two service routes and the routes
//! its session may call. No error message carries a key, token or envelope.

use std::fmt;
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
use wirevault_core::crypto::proof::possession_tag;

use crate::keyfile::{ConfigError, KeyFile};

pub enum Error {
    /// Exit code 2.
    Config(String),
    /// A status the server answered, with its error code.
    Http { status: u16, code: String },
    /// No answer, an unexpected answer or a key that does not open.
    Other(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Config(message) | Error::Other(message) => f.write_str(message),
            Error::Http { status, code } => write!(f, "server answered {status} {code}"),
        }
    }
}

impl From<ConfigError> for Error {
    fn from(error: ConfigError) -> Self {
        Error::Config(error.0)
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

/// A warning for a server URL that sends the token and keys unencrypted:
/// `http://` is only for the local machine.
pub fn insecure_server_warning(server: &str) -> Option<String> {
    let uri: ureq::http::Uri = server.parse().ok()?;
    let local = matches!(uri.host(), Some("localhost" | "127.0.0.1" | "[::1]"));
    (uri.scheme_str() == Some("http") && !local)
        .then(|| format!("warning: {server} is not encrypted; use https"))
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
    Agent::config_builder()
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
        .timeout_global(Some(TIMEOUT))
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
    if STOP.load(Ordering::Relaxed) {
        return Err(Error::Other("stopped".into()));
    }
    let mut request = ureq::http::Request::builder().method(method).uri(url);
    if let Some(token) = bearer {
        request = request.header("authorization", format!("Bearer {token}"));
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
    let text = response
        .body_mut()
        .read_to_string()
        .map_err(|e| failed(&e))?;
    if (200..300).contains(&status) {
        return Ok(text);
    }
    let code = serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|v| v.get("code")?.as_str().map(str::to_owned))
        .unwrap_or_default();
    Err(Error::Http { status, code })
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
    fn http_is_warned_about_except_for_this_machine() {
        for url in [
            "http://wirevault.example",
            "http://10.0.0.5:3000/",
            "http://localhost.evil.example",
        ] {
            assert!(
                insecure_server_warning(url).is_some_and(|w| w.contains(url)),
                "{url}"
            );
        }
        for url in [
            "https://wirevault.example",
            "http://localhost:3000",
            "http://127.0.0.1:9",
            "http://[::1]:3000/",
        ] {
            assert_eq!(insecure_server_warning(url), None, "{url}");
        }
    }
}
