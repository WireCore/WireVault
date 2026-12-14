//! The token mode (c): an automation account's `WIREVAULT_TOKEN`
//! (`wvs_<tokenId>_<secret>`). Never the keyring, the token file or the
//! session file: the token signs in (`authKey`), and opens the account key
//! in memory only (`wrapKey`). The session is read only and ends with the
//! process (best effort).

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64URL;
use serde::Deserialize;
use serde_json::json;
use wirevault_core::crypto::service::{open_service_key, parse_service_token, service_token_keys};
use zeroize::Zeroizing;

use crate::api::{Api, Error};
use crate::keys::Unlocked;
use crate::sync::{self, View};

pub const TOKEN_VAR: &str = "WIREVAULT_TOKEN";
/// The server of the token mode, required: never the login server.
pub const SERVER_VAR: &str = "WIREVAULT_SERVER";

/// For the best-effort end of the session.
const END_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Opened {
    token: Zeroizing<String>,
    session_id: String,
    wrapped_key: String,
    account_id: String,
}

/// A 401 in the token mode: at sign-in `SA-TOK`, later `SA-TOK` (run out)
/// or `A-NA` (revoked meanwhile).
fn ended(error: Error) -> Error {
    match error {
        Error::SignedOut(_) => Error::SignedOut(format!(
            "the service token in {TOKEN_VAR} has expired or was revoked \
             (or is unknown to this server); ask an org owner or admin for a new one"
        )),
        other => other,
    }
}

/// The server session; dropping it ends it on the server (best effort: it
/// ends at the token's expiry anyway).
struct Session {
    api: Api,
    id: String,
}

impl Drop for Session {
    fn drop(&mut self) {
        // Briefly: the value waits for it.
        let _ = self.api.with_timeout(END_TIMEOUT).call(
            "DELETE",
            &format!("/api/v1/sessions/{}", self.id),
            None,
        );
    }
}

/// A signed-in token session with the account key; ended when dropped.
pub struct TokenSession {
    session: Session,
    unlocked: Unlocked,
}

/// Signs in with `token` at `server` (an origin from `check_server`).
pub fn sign_in(token: &str, server: &str) -> Result<TokenSession, Error> {
    let (token_id, secret) = parse_service_token(token.trim()).map_err(|_| {
        Error::Config(format!(
            "{TOKEN_VAR} is not a WireVault service token (wvs_<id>_<secret>)"
        ))
    })?;
    let (auth_key, wrap_key) = service_token_keys(&secret);
    let auth_key = Zeroizing::new(B64URL.encode(auth_key.as_slice()));
    let body = json!({ "tokenId": token_id, "authKey": auth_key.as_str() });
    let opened: Opened = Api::new(server, None)
        .json("POST", "/api/v1/service/token-session", Some(&body))
        .map_err(ended)?;
    let session = Session {
        api: Api::new(server, Some(&opened.token)),
        id: opened.session_id,
    };
    // On an error `session` drops here and ends.
    let key = open_service_key(&opened.wrapped_key, &wrap_key, &token_id)
        .map_err(|_| Error::Other("the service token does not open the account key".into()))?;
    Ok(TokenSession {
        session,
        unlocked: Unlocked::service(opened.account_id, key),
    })
}

impl TokenSession {
    pub fn sync(&self) -> Result<View, Error> {
        sync::sync(&self.session.api, &self.unlocked).map_err(ended)
    }
}
