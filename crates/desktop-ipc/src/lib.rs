//! The local socket of the WireVault desktop app (`desktop.sock`, Windows
//! `\\.\pipe\wirevault-desktop`): its messages, framing and errors, and a
//! client ([`client`]). The app serves it, the CLI and WireTerm are its
//! clients. The framing works over any [`BufRead`]/[`Write`]; the client
//! brings the transport (tokio).
//!
//! One JSON object per line, UTF-8, `\n`-terminated, version 1:
//!
//! - request `{ "v": 1, "id": <n>, "op": … }` with the op's fields beside
//!   `op`: `hello { client }`, `list`, `read { itemId, fieldId, purpose? }`
//!   (`purpose: "mcp"` from the CLI's MCP server, added in version 1: the
//!   app asks every time, never by a grant until lock), and for
//!   the browser extension (through the native messaging host)
//!   `extension.pair { publicKey, label, server, userId }`,
//!   `extension.reveal { nonce }`, `extension.paired`, `extension.unlock {
//!   publicKey, nonce, server, userId }`, `extension.lock { server, userId }`;
//! - answer `{ "v": 1, "id": <n>, "ok": true, … }`: `hello` →
//!   `{ server, userId, unlocked, integration }`, `list` → `{ items: [Ref] }`, `read` →
//!   `{ value }`, `extension.pair` → `{ publicKey, commitment }`,
//!   `extension.reveal` → `{ nonce }`, `extension.paired` → `{ paired }`,
//!   `extension.unlock` → `{ envelope }`, `extension.lock` → `{ locked }`;
//! - or `{ "v": 1, "id": <n>, "ok": false, "error": … }`, `id` null when the
//!   request had none.
//!
//! A request line is at most [`MAX_LINE`] bytes. Answers can be longer (a
//! large `list`).
//!
//! [`resolve`] finds the item and field a `wv://` reference names in a
//! `list`, by the CLI's rules.

#[warn(missing_docs)]
pub mod client;
mod resolve;

pub use resolve::{resolve, resolve_item};
/// `wv://` references and the rules [`resolve`] follows.
pub use wirevault_reference as reference;

use std::io::{self, BufRead, Read, Write};

use serde::de::Error as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use zeroize::Zeroizing;

pub const VERSION: u64 = 1;
/// The `reason` beside `denied` for [`ErrorCode::AccountChanged`].
const ACCOUNT_CHANGED: &str = "account_changed";
/// The `reason` beside `denied` for [`ErrorCode::Busy`].
const BUSY: &str = "busy";
/// The longest request line, without its `\n`.
pub const MAX_LINE: usize = 64 * 1024;

/// Non-exhaustive: later versions may tell more.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum ErrorCode {
    /// The vault is locked (or no account is connected).
    Locked,
    /// Refused in the dialog, no answer within 60 s, or too many waiting.
    Denied,
    /// Another account was connected, or the vault locked and unlocked,
    /// while the request waited: not the user's refusal. On the wire
    /// `denied` with `"reason": "account_changed"` (added in version 1, so
    /// older clients read it as `denied`).
    #[serde(skip)]
    AccountChanged,
    /// `extension.pair` while another pairing is open or after five within
    /// a minute: try again later, not the user's refusal. On the wire
    /// `denied` with `"reason": "busy"` (older clients read it as `denied`).
    #[serde(skip)]
    Busy,
    /// No such item or field.
    NotFound,
    /// Not JSON, no `id`, a line over [`MAX_LINE`], or an op's fields
    /// missing or of the wrong type (or an empty `purpose`).
    BadRequest,
    /// `v` is not 1, an unknown `op`, or a field type that is never handed
    /// out (`passkey`).
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Op {
    /// `client` names the caller; it is the caller's own claim.
    Hello {
        client: String,
    },
    List,
    Read {
        item_id: String,
        field_id: String,
        /// `mcp`: asked by the CLI's MCP server for an AI assistant (the
        /// caller's own claim). Older apps ignore it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        purpose: Option<String>,
    },
    /// Pairing, first step: the extension's public key, its label and its
    /// account; the app commits to its nonce.
    #[serde(rename = "extension.pair")]
    ExtensionPair {
        public_key: String,
        label: String,
        server: String,
        user_id: String,
    },
    /// Second step on the same connection: the extension's nonce; the app
    /// reveals its own and shows the code.
    #[serde(rename = "extension.reveal")]
    ExtensionReveal {
        nonce: String,
    },
    /// Third step: answered once the user confirmed the code in the app.
    #[serde(rename = "extension.paired")]
    ExtensionPaired,
    /// The account key for the paired extension `public_key`, bound to
    /// `server`, `user_id` and its fresh `nonce`.
    #[serde(rename = "extension.unlock")]
    ExtensionUnlock {
        public_key: String,
        nonce: String,
        server: String,
        user_id: String,
    },
    /// Answered when the app locks or that account is no longer connected.
    #[serde(rename = "extension.lock")]
    ExtensionLock {
        server: String,
        user_id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Request {
    pub id: u64,
    pub op: Op,
}

/// An item as `list` names it: never a value. Non-exhaustive: later
/// versions may add fields (build one with serde).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct Ref {
    pub vault_id: String,
    /// The vault's name as the app shows it; added in version 1, so `None`
    /// from apps that do not send it.
    #[serde(default)]
    pub vault_name: Option<String>,
    /// The name of the vault's organisation; `None` for a private vault
    /// (and from apps that do not send it).
    #[serde(default)]
    pub org_name: Option<String>,
    /// The id of the vault's organisation; `None` for a private vault (and
    /// from apps that do not send it).
    #[serde(default)]
    pub org_id: Option<String>,
    pub item_id: String,
    pub title: String,
    pub fields: Vec<FieldRef>,
}

/// A field as `list` names it. Non-exhaustive, as [`Ref`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
pub struct FieldRef {
    pub id: String,
    pub label: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
}

/// A successful answer, by op.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum Reply {
    /// `server` and `userId` are null when no account is connected.
    /// `integration`: `list` and `read` are switched on (added in version
    /// 1; false from apps that do not send it).
    Hello {
        server: Option<String>,
        user_id: Option<String>,
        unlocked: bool,
        #[serde(default)]
        integration: bool,
    },
    List {
        items: Vec<Ref>,
    },
    Read {
        value: Zeroizing<String>,
    },
    /// The app's pairing key and the SHA-256 of its pairing nonce
    /// (base64url).
    Pair {
        public_key: String,
        commitment: String,
    },
    /// The app's pairing nonce, matching its commitment.
    Reveal {
        nonce: String,
    },
    /// The account key, wrapped to the extension by the app's pairing key.
    Unlock {
        envelope: String,
    },
    Paired {
        paired: bool,
    },
    Locked {
        locked: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Response {
    pub id: Option<u64>,
    pub result: Result<Reply, ErrorCode>,
}

/// A request line that is not a request: what to answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rejected {
    pub id: Option<u64>,
    pub error: ErrorCode,
}

impl From<Rejected> for Response {
    fn from(rejected: Rejected) -> Self {
        Self {
            id: rejected.id,
            result: Err(rejected.error),
        }
    }
}

impl Request {
    /// The line to send, with its `\n`.
    pub fn encode(&self) -> Vec<u8> {
        #[derive(Serialize)]
        struct Wire<'a> {
            v: u64,
            id: u64,
            #[serde(flatten)]
            op: &'a Op,
        }
        line(&Wire {
            v: VERSION,
            id: self.id,
            op: &self.op,
        })
        .to_vec()
    }

    /// Checked in this order: JSON object with an `id` (else `bad_request`
    /// without id), `v` is 1 and the op is known (else `unsupported`), the
    /// op's fields (else `bad_request`; an empty `purpose` too, which the app
    /// would read as none). Unknown fields are ignored.
    pub fn decode(line: &[u8]) -> Result<Self, Rejected> {
        let reject = |id, error| Rejected { id, error };
        let Ok(Value::Object(fields)) = serde_json::from_slice::<Value>(line) else {
            return Err(reject(None, ErrorCode::BadRequest));
        };
        let id = fields
            .get("id")
            .and_then(Value::as_u64)
            .ok_or(reject(None, ErrorCode::BadRequest))?;
        if fields.get("v").and_then(Value::as_u64) != Some(VERSION) {
            return Err(reject(Some(id), ErrorCode::Unsupported));
        }
        match fields.get("op").and_then(Value::as_str) {
            Some(
                "hello" | "list" | "read" | "extension.pair" | "extension.reveal"
                | "extension.paired" | "extension.unlock" | "extension.lock",
            ) => match Op::deserialize(Value::Object(fields)) {
                Ok(Op::Read {
                    purpose: Some(purpose),
                    ..
                }) if purpose.is_empty() => Err(reject(Some(id), ErrorCode::BadRequest)),
                Ok(op) => Ok(Self { id, op }),
                Err(_) => Err(reject(Some(id), ErrorCode::BadRequest)),
            },
            Some(_) => Err(reject(Some(id), ErrorCode::Unsupported)),
            None => Err(reject(Some(id), ErrorCode::BadRequest)),
        }
    }
}

impl Response {
    /// The line to send, with its `\n`; wiped when dropped (a `read` value).
    pub fn encode(&self) -> Zeroizing<Vec<u8>> {
        #[derive(Serialize)]
        struct Wire<'a> {
            v: u64,
            id: Option<u64>,
            ok: bool,
            #[serde(skip_serializing_if = "Option::is_none")]
            error: Option<ErrorCode>,
            #[serde(skip_serializing_if = "Option::is_none")]
            reason: Option<&'static str>,
            #[serde(flatten)]
            reply: Option<&'a Reply>,
        }
        let (error, reason) = match self.result.as_ref().err() {
            Some(ErrorCode::AccountChanged) => (Some(ErrorCode::Denied), Some(ACCOUNT_CHANGED)),
            Some(ErrorCode::Busy) => (Some(ErrorCode::Denied), Some(BUSY)),
            error => (error.copied(), None),
        };
        line(&Wire {
            v: VERSION,
            id: self.id,
            ok: self.result.is_ok(),
            error,
            reason,
            reply: self.result.as_ref().ok(),
        })
    }

    pub fn decode(line: &[u8]) -> serde_json::Result<Self> {
        #[derive(Deserialize)]
        struct Head {
            id: Option<u64>,
            ok: bool,
            error: Option<ErrorCode>,
            reason: Option<String>,
        }
        let value: Value = serde_json::from_slice(line)?;
        let head = Head::deserialize(&value)?;
        let result = match (head.ok, head.error) {
            (true, None) => Ok(Reply::deserialize(value)?),
            (false, Some(ErrorCode::Denied)) if head.reason.as_deref() == Some(ACCOUNT_CHANGED) => {
                Err(ErrorCode::AccountChanged)
            }
            (false, Some(ErrorCode::Denied)) if head.reason.as_deref() == Some(BUSY) => {
                Err(ErrorCode::Busy)
            }
            (false, Some(error)) => Err(error),
            _ => return Err(serde_json::Error::custom("neither a reply nor an error")),
        };
        Ok(Self {
            id: head.id,
            result,
        })
    }
}

/// One line from `reader` without its `\n`, at most `max` bytes (servers:
/// [`MAX_LINE`]); `None` at the end. A longer line is `InvalidData`: answer
/// `bad_request` and close, its rest cannot be framed.
pub fn read_line(reader: &mut impl BufRead, max: usize) -> io::Result<Option<Vec<u8>>> {
    let mut buf = Vec::new();
    reader
        .take(max.saturating_add(1) as u64)
        .read_until(b'\n', &mut buf)?;
    finish_line(buf, max)
}

/// The same for what an async reader got from `take(max + 1)` and
/// `read_until(b'\n')`.
pub fn finish_line(mut buf: Vec<u8>, max: usize) -> io::Result<Option<Vec<u8>>> {
    if buf.last() == Some(&b'\n') {
        buf.pop();
    } else if buf.is_empty() {
        return Ok(None);
    }
    if buf.len() > max {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "line too long"));
    }
    Ok(Some(buf))
}

/// `message` as one JSON line. The buffer is large enough from the start,
/// so no copy of a value is left behind by growing it.
fn line(message: &impl Serialize) -> Zeroizing<Vec<u8>> {
    struct Count(usize);
    impl Write for Count {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut count = Count(1);
    // Our own types with string keys: serializing cannot fail.
    serde_json::to_writer(&mut count, message).expect("serializable");
    let mut out = Zeroizing::new(Vec::with_capacity(count.0));
    serde_json::to_writer(&mut *out, message).expect("serializable");
    out.push(b'\n');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn json(line: &[u8]) -> Value {
        assert_eq!(line.last(), Some(&b'\n'), "one line");
        assert_eq!(line.iter().filter(|&&b| b == b'\n').count(), 1);
        serde_json::from_slice(line).unwrap()
    }

    fn request(id: u64, op: Op) -> Request {
        Request { id, op }
    }

    #[test]
    fn requests_round_trip_in_their_wire_form() {
        for (request, want) in [
            (
                request(
                    1,
                    Op::Hello {
                        client: "wirevault-cli".into(),
                    },
                ),
                serde_json::json!({ "v": 1, "id": 1, "op": "hello", "client": "wirevault-cli" }),
            ),
            (
                request(2, Op::List),
                serde_json::json!({ "v": 1, "id": 2, "op": "list" }),
            ),
            (
                request(
                    3,
                    Op::Read {
                        item_id: "i1".into(),
                        field_id: "password".into(),
                        purpose: None,
                    },
                ),
                serde_json::json!({ "v": 1, "id": 3, "op": "read", "itemId": "i1", "fieldId": "password" }),
            ),
            (
                request(
                    4,
                    Op::Read {
                        item_id: "i1".into(),
                        field_id: "password".into(),
                        purpose: Some("mcp".into()),
                    },
                ),
                serde_json::json!({ "v": 1, "id": 4, "op": "read", "itemId": "i1", "fieldId": "password", "purpose": "mcp" }),
            ),
        ] {
            let line = request.encode();
            assert_eq!(json(&line), want);
            assert_eq!(Request::decode(line.trim_ascii_end()), Ok(request));
        }
        // An empty purpose would read as none in the app: refused.
        assert_eq!(
            Request::decode(
                br#"{"v":1,"id":5,"op":"read","itemId":"i1","fieldId":"password","purpose":""}"#
            ),
            Err(Rejected {
                id: Some(5),
                error: ErrorCode::BadRequest
            })
        );
    }

    #[test]
    fn extension_requests_round_trip_in_their_wire_form() {
        for (request, want) in [
            (
                request(
                    1,
                    Op::ExtensionPair {
                        public_key: "pk".into(),
                        label: "Firefox".into(),
                        server: "https://vault.example".into(),
                        user_id: "u1".into(),
                    },
                ),
                serde_json::json!({ "v": 1, "id": 1, "op": "extension.pair", "publicKey": "pk", "label": "Firefox", "server": "https://vault.example", "userId": "u1" }),
            ),
            (
                request(2, Op::ExtensionReveal { nonce: "n".into() }),
                serde_json::json!({ "v": 1, "id": 2, "op": "extension.reveal", "nonce": "n" }),
            ),
            (
                request(2, Op::ExtensionPaired),
                serde_json::json!({ "v": 1, "id": 2, "op": "extension.paired" }),
            ),
            (
                request(
                    3,
                    Op::ExtensionUnlock {
                        public_key: "pk".into(),
                        nonce: "n".into(),
                        server: "https://vault.example".into(),
                        user_id: "u1".into(),
                    },
                ),
                serde_json::json!({ "v": 1, "id": 3, "op": "extension.unlock", "publicKey": "pk", "nonce": "n", "server": "https://vault.example", "userId": "u1" }),
            ),
            (
                request(
                    4,
                    Op::ExtensionLock {
                        server: "https://vault.example".into(),
                        user_id: "u1".into(),
                    },
                ),
                serde_json::json!({ "v": 1, "id": 4, "op": "extension.lock", "server": "https://vault.example", "userId": "u1" }),
            ),
        ] {
            let line = request.encode();
            assert_eq!(json(&line), want);
            assert_eq!(Request::decode(line.trim_ascii_end()), Ok(request));
        }
        // Known, but without its fields.
        assert_eq!(
            Request::decode(br#"{"v":1,"id":5,"op":"extension.unlock"}"#),
            Err(Rejected {
                id: Some(5),
                error: ErrorCode::BadRequest
            })
        );
    }

    #[test]
    fn extension_replies_round_trip_in_their_wire_form() {
        for (reply, want) in [
            (
                Reply::Pair {
                    public_key: "pk".into(),
                    commitment: "c".into(),
                },
                serde_json::json!({ "v": 1, "id": 1, "ok": true, "publicKey": "pk", "commitment": "c" }),
            ),
            (
                Reply::Reveal { nonce: "n".into() },
                serde_json::json!({ "v": 1, "id": 1, "ok": true, "nonce": "n" }),
            ),
            (
                Reply::Paired { paired: true },
                serde_json::json!({ "v": 1, "id": 1, "ok": true, "paired": true }),
            ),
            (
                Reply::Unlock {
                    envelope: "wv1.x".into(),
                },
                serde_json::json!({ "v": 1, "id": 1, "ok": true, "envelope": "wv1.x" }),
            ),
            (
                Reply::Locked { locked: true },
                serde_json::json!({ "v": 1, "id": 1, "ok": true, "locked": true }),
            ),
        ] {
            let response = Response {
                id: Some(1),
                result: Ok(reply),
            };
            let line = response.encode();
            assert_eq!(json(&line), want);
            assert_eq!(Response::decode(&line).unwrap(), response);
        }
    }

    fn reference() -> Ref {
        Ref {
            vault_id: "v1".into(),
            vault_name: Some("Private".into()),
            org_name: None,
            org_id: None,
            item_id: "i1".into(),
            title: "Mail".into(),
            fields: vec![
                FieldRef {
                    id: "password".into(),
                    label: None,
                    kind: "concealed".into(),
                },
                FieldRef {
                    id: "f2".into(),
                    label: Some("PIN".into()),
                    kind: "text".into(),
                },
            ],
        }
    }

    #[test]
    fn responses_round_trip_in_their_wire_form() {
        for (response, want) in [
            (
                Response {
                    id: Some(1),
                    result: Ok(Reply::Hello {
                        server: Some("https://vault.example".into()),
                        user_id: Some("u1".into()),
                        unlocked: true,
                        integration: true,
                    }),
                },
                serde_json::json!({ "v": 1, "id": 1, "ok": true, "server": "https://vault.example", "userId": "u1", "unlocked": true, "integration": true }),
            ),
            (
                Response {
                    id: Some(2),
                    result: Ok(Reply::Hello {
                        server: None,
                        user_id: None,
                        unlocked: false,
                        integration: false,
                    }),
                },
                serde_json::json!({ "v": 1, "id": 2, "ok": true, "server": null, "userId": null, "unlocked": false, "integration": false }),
            ),
            (
                Response {
                    id: Some(3),
                    result: Ok(Reply::List {
                        items: vec![reference()],
                    }),
                },
                serde_json::json!({ "v": 1, "id": 3, "ok": true, "items": [{
                    "vaultId": "v1", "vaultName": "Private", "orgName": null, "orgId": null, "itemId": "i1", "title": "Mail",
                    "fields": [
                        { "id": "password", "label": null, "type": "concealed" },
                        { "id": "f2", "label": "PIN", "type": "text" },
                    ],
                }] }),
            ),
            (
                Response {
                    id: Some(4),
                    result: Ok(Reply::List { items: vec![] }),
                },
                serde_json::json!({ "v": 1, "id": 4, "ok": true, "items": [] }),
            ),
            (
                Response {
                    id: Some(5),
                    result: Ok(Reply::Read {
                        value: Zeroizing::new("hunter2\n\"ü\"".into()),
                    }),
                },
                serde_json::json!({ "v": 1, "id": 5, "ok": true, "value": "hunter2\n\"ü\"" }),
            ),
        ] {
            let line = response.encode();
            assert_eq!(json(&line), want);
            assert_eq!(Response::decode(&line).unwrap(), response);
        }
    }

    #[test]
    fn every_error_has_its_code() {
        for (error, code) in [
            (ErrorCode::Locked, "locked"),
            (ErrorCode::Denied, "denied"),
            (ErrorCode::NotFound, "not_found"),
            (ErrorCode::BadRequest, "bad_request"),
            (ErrorCode::Unsupported, "unsupported"),
        ] {
            for id in [Some(9), None] {
                let response = Response {
                    id,
                    result: Err(error),
                };
                let line = response.encode();
                assert_eq!(
                    json(&line),
                    serde_json::json!({ "v": 1, "id": id, "ok": false, "error": code })
                );
                assert_eq!(Response::decode(&line).unwrap(), response);
            }
        }
        // An account switch: `denied` with its reason, for older clients
        // just `denied`.
        let response = Response {
            id: Some(3),
            result: Err(ErrorCode::AccountChanged),
        };
        let line = response.encode();
        assert_eq!(
            json(&line),
            serde_json::json!({ "v": 1, "id": 3, "ok": false, "error": "denied", "reason": "account_changed" })
        );
        assert_eq!(Response::decode(&line).unwrap(), response);
        // A pairing slot taken: `denied` with its reason too.
        let response = Response {
            id: Some(4),
            result: Err(ErrorCode::Busy),
        };
        let line = response.encode();
        assert_eq!(
            json(&line),
            serde_json::json!({ "v": 1, "id": 4, "ok": false, "error": "denied", "reason": "busy" })
        );
        assert_eq!(Response::decode(&line).unwrap(), response);
        assert!(serde_json::from_str::<ErrorCode>(r#""busy""#).is_err());
        let other = br#"{"v":1,"id":3,"ok":false,"error":"denied","reason":"later"}"#;
        assert_eq!(
            Response::decode(other).unwrap().result,
            Err(ErrorCode::Denied)
        );
        // Never from a frontend's or a client's own JSON.
        assert!(serde_json::from_str::<ErrorCode>(r#""account_changed""#).is_err());
        // An answer that says neither is not one.
        assert!(Response::decode(br#"{"v":1,"id":1,"ok":false}"#).is_err());
        assert!(Response::decode(br#"{"v":1,"id":1,"ok":true}"#).is_err());
    }

    fn rejected(line: &str) -> Rejected {
        Request::decode(line.as_bytes()).unwrap_err()
    }

    #[test]
    fn an_unknown_op_or_version_is_unsupported() {
        for (line, id) in [
            (r#"{"v":1,"id":1,"op":"delete","itemId":"i1"}"#, 1),
            (r#"{"v":1,"id":2,"op":"extension.delete"}"#, 2),
            (r#"{"v":2,"id":3,"op":"hello","client":"x"}"#, 3),
            (r#"{"v":0,"id":4,"op":"list"}"#, 4),
            (r#"{"v":"1","id":5,"op":"list"}"#, 5),
            (r#"{"id":6,"op":"list"}"#, 6),
        ] {
            assert_eq!(
                rejected(line),
                Rejected {
                    id: Some(id),
                    error: ErrorCode::Unsupported
                },
                "{line}"
            );
        }
    }

    #[test]
    fn malformed_requests_are_bad_requests() {
        for (line, id) in [
            ("", None),
            ("not json", None),
            (r#"{"v":1,"id":1,"op":"list""#, None),
            (r#"[1,2]"#, None),
            (r#""list""#, None),
            (r#"{"v":1,"op":"list"}"#, None),
            (r#"{"v":1,"id":-1,"op":"list"}"#, None),
            (r#"{"v":1,"id":"1","op":"list"}"#, None),
            (r#"{"v":1,"id":1}"#, Some(1)),
            (r#"{"v":1,"id":2,"op":7}"#, Some(2)),
            (r#"{"v":1,"id":3,"op":"hello"}"#, Some(3)),
            (r#"{"v":1,"id":4,"op":"read","itemId":"i1"}"#, Some(4)),
            (
                r#"{"v":1,"id":5,"op":"read","itemId":1,"fieldId":"f"}"#,
                Some(5),
            ),
        ] {
            assert_eq!(
                rejected(line),
                Rejected {
                    id,
                    error: ErrorCode::BadRequest
                },
                "{line}"
            );
        }
        let response: Response = rejected("nope").into();
        assert_eq!(
            json(&response.encode()),
            serde_json::json!({ "v": 1, "id": null, "ok": false, "error": "bad_request" })
        );
    }

    #[test]
    fn unknown_fields_are_ignored() {
        assert_eq!(
            Request::decode(br#"{"v":1,"id":1,"op":"list","later":true}"#),
            Ok(request(1, Op::List))
        );
    }

    #[test]
    fn lines_are_read_up_to_64_kib() {
        let exact = "x".repeat(MAX_LINE);
        let input = format!("{exact}\n\nshort\nlast");
        let mut reader = Cursor::new(input.as_bytes());
        let read = |r: &mut Cursor<&[u8]>| read_line(r, MAX_LINE).unwrap();
        assert_eq!(read(&mut reader), Some(exact.into_bytes()));
        assert_eq!(read(&mut reader), Some(vec![]));
        assert_eq!(read(&mut reader), Some(b"short".to_vec()));
        // The last line needs no `\n`.
        assert_eq!(read(&mut reader), Some(b"last".to_vec()));
        assert_eq!(read(&mut reader), None);
        assert_eq!(read(&mut reader), None);
    }

    #[test]
    fn a_line_over_64_kib_is_a_bad_request() {
        for input in [
            format!("{}\n", "x".repeat(MAX_LINE + 1)),
            "x".repeat(MAX_LINE + 1),
            "x".repeat(10 * MAX_LINE),
        ] {
            let error = read_line(&mut Cursor::new(input.as_bytes()), MAX_LINE).unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        }
        // finish_line sees what an async reader got from take(max + 1).
        let mut long = vec![b'x'; MAX_LINE + 1];
        assert!(finish_line(long.clone(), MAX_LINE).is_err());
        long.truncate(MAX_LINE);
        long.push(b'\n');
        assert_eq!(
            finish_line(long, MAX_LINE).unwrap().map(|l| l.len()),
            Some(MAX_LINE)
        );
        assert_eq!(finish_line(vec![], MAX_LINE).unwrap(), None);
        // A client reads answers with a limit of its own.
        let answer = "y".repeat(3 * MAX_LINE);
        assert_eq!(
            read_line(&mut Cursor::new(answer.as_bytes()), usize::MAX)
                .unwrap()
                .map(|l| l.len()),
            Some(3 * MAX_LINE)
        );
    }
}
