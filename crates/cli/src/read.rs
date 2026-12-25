//! `wirevault read wv://…`: exactly one value on stdout, with a line break
//! only when stdout is a terminal. The reference is checked, the value
//! fetched and made whole before the first byte goes out: an error prints
//! nothing on stdout.
//!
//! Field rules (standalone and token mode): a passkey never (exit code 6); a
//! `totp` field gives its stored secret, with `?attribute=totp` its current
//! code; an `sshKey` its public key, the private key only with
//! `--reveal-private`; other values that are not text as their JSON. The
//! desktop mode gives what the app gives (`desktop.rs`).

use std::io::{IsTerminal, Write};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;
use wirevault_core::item::{Field, Item};
use wirevault_core::totp;
use zeroize::{Zeroize, Zeroizing};

use crate::api::Error;
use crate::config::Config;
use crate::desktop::Attached;
use crate::mode::{self, Chosen, Mode};
use crate::reference::{self, Reference};
use crate::sync::View;
use crate::token::TokenSession;

pub fn read(
    config: &Config,
    text: &str,
    reveal_private: bool,
    insecure_http: bool,
    forced: Option<Mode>,
) -> Result<(), Error> {
    let reference = Reference::parse(text)?;
    let source = source(config, insecure_http, forced)?;
    let mut values = read_all(source, &[(String::new(), reference)], reveal_private)?;
    print(&values.pop().expect("one value"))
}

/// Where the values of this call come from.
pub enum Source {
    Desktop(Attached),
    /// The vaults of the token or the standalone mode; a token session ends
    /// when this drops.
    Vaults(View, Option<TokenSession>),
}

/// The source of this call's mode (`forced` or chosen).
pub fn source(config: &Config, insecure_http: bool, forced: Option<Mode>) -> Result<Source, Error> {
    let token = match mode::choose(forced)? {
        Chosen::Desktop(attached) => return Ok(Source::Desktop(attached)),
        Chosen::Token(token) => Some(token),
        Chosen::Standalone => None,
    };
    let (view, session) = mode::view(config, token.as_deref().map(String::as_str), insecure_http)?;
    Ok(Source::Vaults(view, session))
}

/// The values of `references` (each with a label for its errors, never a
/// value), all or none, by the field rules of the mode. `source` is used up:
/// a token session has ended when they return.
pub fn read_all(
    source: Source,
    references: &[(String, Reference)],
    reveal_private: bool,
) -> Result<Vec<Zeroizing<String>>, Error> {
    match source {
        Source::Desktop(attached) => attached.read_all(references, reveal_private),
        Source::Vaults(view, _session) => {
            let now = now();
            references
                .iter()
                .map(|(label, reference)| {
                    reference::resolve(&view, reference)
                        .and_then(|mut field| {
                            let value = value_of(&field, reference.totp, reveal_private, now);
                            if let Some(v) = field.value.as_mut() {
                                wipe(v);
                            }
                            value
                        })
                        .map_err(|e| e.about(label))
                })
                .collect()
        }
    }
}

/// Zeroes every string in `value`: a copy of a value read, before it drops.
pub fn wipe(value: &mut Value) {
    match value {
        Value::String(s) => s.zeroize(),
        Value::Array(items) => items.iter_mut().for_each(wipe),
        Value::Object(fields) => fields.values_mut().for_each(wipe),
        _ => {}
    }
}

/// Zeroes the values of an opened item before it drops.
pub fn wipe_item(item: &mut Item) {
    for value in item
        .sections
        .iter_mut()
        .flat_map(|s| &mut s.fields)
        .filter_map(|f| f.value.as_mut())
    {
        wipe(value);
    }
}

/// Unix seconds, for one-time codes.
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// `value` on stdout, with a line break only on a terminal.
pub fn print(value: &str) -> Result<(), Error> {
    let mut out = std::io::stdout().lock();
    let newline = if out.is_terminal() { "\n" } else { "" };
    out.write_all(value.as_bytes())
        .and_then(|()| out.write_all(newline.as_bytes()))
        .and_then(|()| out.flush())
        .map_err(|e| Error::Other(format!("cannot write the value: {}", e.kind())))
}

/// The rules of every mode before a value is fetched: never a passkey;
/// `?attribute=totp` only on a one-time password field.
pub fn check_field(id: &str, kind: &str, totp_code: bool) -> Result<(), Error> {
    if kind == "passkey" {
        return Err(Error::Denied(
            "a passkey never leaves WireVault: its private key cannot be read".into(),
        ));
    }
    if totp_code && kind != "totp" {
        return Err(Error::Config(format!(
            "?attribute=totp needs a one-time password field; {id:?} is a {kind} field"
        )));
    }
    Ok(())
}

/// The text `read` prints for `field`; `now` in Unix seconds for a code.
pub fn value_of(
    field: &Field,
    totp_code: bool,
    reveal_private: bool,
    now: u64,
) -> Result<Zeroizing<String>, Error> {
    let text = |key: Option<&str>| {
        let value = field.value.as_ref();
        match key.map_or(value, |k| value.and_then(|v| v.get(k))) {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
        }
    };
    check_field(&field.id, &field.r#type, totp_code)?;
    if totp_code {
        let secret = Zeroizing::new(text(None));
        let params = totp::parse(&secret).map_err(|_| {
            Error::Other("the field holds no valid one-time password secret".into())
        })?;
        return Ok(Zeroizing::new(totp::code(&params, now).code));
    }
    if field.r#type == "sshKey" {
        if !reveal_private {
            return Ok(Zeroizing::new(text(Some("publicKey"))));
        }
        let private = Zeroizing::new(text(Some("privateKey")));
        if private.is_empty() {
            return Err(Error::NotFound(
                "not_found: the SSH key has no private key stored".into(),
            ));
        }
        return Ok(private);
    }
    Ok(Zeroizing::new(text(None)))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::api::cli_exit_code;

    fn field(r#type: &str, value: Value) -> Field {
        serde_json::from_value(json!({
            "id": "f1", "type": r#type, "role": null, "label": null, "value": value
        }))
        .unwrap()
    }

    fn ok(f: &Field, totp: bool, reveal: bool) -> String {
        value_of(f, totp, reveal, 59).unwrap().to_string()
    }

    fn code(f: &Field, totp: bool, reveal: bool) -> u8 {
        cli_exit_code(&value_of(f, totp, reveal, 59).unwrap_err())
    }

    // RFC 6238 appendix B: the SHA-1 seed "12345678901234567890", T = 59.
    const SEED: &str = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

    #[test]
    fn a_passkey_never_comes_out() {
        let passkey = field(
            "passkey",
            json!({ "credentialId": "x", "privateKey": "secret" }),
        );
        for (totp, reveal) in [(false, false), (false, true), (true, false), (true, true)] {
            assert_eq!(code(&passkey, totp, reveal), 6);
        }
    }

    #[test]
    fn totp_gives_the_seed_or_with_the_attribute_the_current_code() {
        let f = field("totp", json!(SEED));
        assert_eq!(ok(&f, false, false), SEED);
        let uri = field(
            "totp",
            json!(format!("otpauth://totp/X:me?secret={SEED}&digits=8")),
        );
        assert_eq!(ok(&uri, true, false), "94287082");
        assert_eq!(ok(&f, true, false), "287082");
        // A field without a valid secret: no code.
        assert_eq!(code(&field("totp", json!("not base32!")), true, false), 1);
        assert_eq!(code(&field("totp", json!("")), true, false), 1);
        // The attribute on another field is a usage error.
        assert_eq!(code(&field("concealed", json!(SEED)), true, false), 2);
    }

    #[test]
    fn an_ssh_key_gives_its_private_key_only_when_asked() {
        let key = field(
            "sshKey",
            json!({
                "privateKey": "-----BEGIN OPENSSH PRIVATE KEY-----\nx\n-----END OPENSSH PRIVATE KEY-----\n",
                "publicKey": "ssh-ed25519 AAAA me", "fingerprint": "SHA256:x", "keyType": "ed25519", "comment": "me"
            }),
        );
        assert_eq!(ok(&key, false, false), "ssh-ed25519 AAAA me");
        assert!(ok(&key, false, true).starts_with("-----BEGIN OPENSSH PRIVATE KEY-----"));
        let public_only = field(
            "sshKey",
            json!({ "privateKey": null, "publicKey": "ssh-ed25519 B" }),
        );
        assert_eq!(ok(&public_only, false, false), "ssh-ed25519 B");
        assert_eq!(code(&public_only, false, true), 5);
    }

    #[test]
    fn other_values_as_text_or_json() {
        assert_eq!(
            ok(&field("concealed", json!("hunter2")), false, false),
            "hunter2"
        );
        // --reveal-private changes nothing for other fields.
        assert_eq!(
            ok(&field("concealed", json!("hunter2")), false, true),
            "hunter2"
        );
        assert_eq!(ok(&field("boolean", json!(true)), false, false), "true");
        assert_eq!(
            ok(&field("address", json!({ "city": "Köln" })), false, false),
            r#"{"city":"Köln"}"#
        );
        assert_eq!(ok(&field("text", Value::Null), false, false), "");
        let mut absent = field("x-later", Value::Null);
        absent.value = None;
        assert_eq!(ok(&absent, false, false), "");
    }
}
