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
    /// The session's end, no later than the token's.
    #[serde(default)]
    expires_at: Option<String>,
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
    /// When the server ends it (Unix seconds); `None` if it did not say.
    pub expires_at: Option<u64>,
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
        .json_retrying("POST", "/api/v1/service/token-session", Some(&body))
        .map_err(|e| match e {
            // An old server without the route: not a missing reference.
            Error::Http { status: 404, .. } => Error::Other(
                "the server does not support service tokens (update the server)".into(),
            ),
            Error::Http { status: 429, .. } => Error::Other(
                "too many sign-ins with service tokens (60 a minute per token); \
                 sign in less often, e.g. one `wirevault run` or `inject` per CI step"
                    .into(),
            ),
            other => ended(other),
        })?;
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
        expires_at: opened.expires_at.as_deref().and_then(unix_seconds),
    })
}

impl TokenSession {
    /// The session's API for more requests.
    pub fn api(&self) -> &Api {
        &self.session.api
    }

    pub fn sync(&self) -> Result<View, Error> {
        sync::sync(&self.session.api, &self.unlocked).map_err(ended)
    }

    /// Asks the server whether the session still holds (`GET /keys/me`, one
    /// of the routes an automation session may call): a `401` is
    /// [`Error::SignedOut`] naming the token.
    pub fn check(&self) -> Result<(), Error> {
        self.session
            .api
            .with_timeout(CHECK_TIMEOUT)
            .call("GET", "/api/v1/keys/me", None)
            .map(drop)
            .map_err(ended)
    }
}

/// For [`TokenSession::check`].
const CHECK_TIMEOUT: Duration = Duration::from_secs(10);

/// `YYYY-MM-DDTHH:MM:SS[.fff]Z` (a JSON date of the server) in Unix
/// seconds.
fn unix_seconds(iso: &str) -> Option<u64> {
    let (date, time) = iso.strip_suffix('Z')?.split_once('T')?;
    let number = |part: Option<&str>| part?.parse::<i64>().ok();
    let mut d = date.splitn(3, '-');
    let (y, m, day) = (number(d.next())?, number(d.next())?, number(d.next())?);
    let mut t = time.splitn(3, ':');
    let (h, min) = (number(t.next())?, number(t.next())?);
    let s = number(t.next()?.split('.').next())?;
    // Days from the civil date (Howard Hinnant's `days_from_civil`).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + day - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    u64::try_from(days * 86_400 + h * 3_600 + min * 60 + s).ok()
}

#[cfg(test)]
mod tests {
    use super::unix_seconds;

    #[test]
    fn server_dates_become_unix_seconds() {
        for (iso, want) in [
            ("1970-01-01T00:00:00.000Z", Some(0)),
            ("2000-03-01T12:34:56Z", Some(951_914_096)),
            ("2027-01-01T00:00:00.000Z", Some(1_798_761_600)),
            ("2024-02-29T23:59:59.999Z", Some(1_709_251_199)),
            ("2027-01-01T00:00:00", None),
            ("2027-01-01", None),
            ("", None),
        ] {
            assert_eq!(unix_seconds(iso), want, "{iso}");
        }
    }
}
