//! The agent protocol (draft-miller-ssh-agent): framing, the requests
//! WireVault's agents know and their answers. Everything else is answered
//! with FAILURE.
//!
//! Shared by the desktop app's agent and the CLI's; the keys, approvals and
//! the socket are theirs.

#![warn(missing_docs)]

use std::io;

use tokio::io::{AsyncRead, AsyncReadExt};

/// The longest message read, as OpenSSH's agent.
pub const MAX_MESSAGE: usize = 256 * 1024;

const FAILURE: u8 = 5;
const SUCCESS: u8 = 6;
const REQUEST_IDENTITIES: u8 = 11;
const IDENTITIES_ANSWER: u8 = 12;
const SIGN_REQUEST: u8 = 13;
const SIGN_RESPONSE: u8 = 14;
const EXTENSION: u8 = 27;
const SESSION_BIND: &[u8] = b"session-bind@openssh.com";
// RFC 4252 §7: what a login's signed data holds after the session id.
const USERAUTH_REQUEST: u8 = 50;

/// A parsed request.
#[derive(Debug, PartialEq, Eq)]
pub enum Request {
    /// REQUEST_IDENTITIES: list the keys.
    Identities,
    /// SIGN_REQUEST: sign `data` with the key whose public blob is `blob`.
    Sign {
        /// The key's public blob.
        blob: Vec<u8>,
        /// What to sign.
        data: Vec<u8>,
        /// The signature flags (RSA hash).
        flags: u32,
    },
    /// `session-bind@openssh.com`: ssh tells which host the connection is
    /// for, signed by that host's key over the session id.
    SessionBind {
        /// The host key's blob.
        host_key: Vec<u8>,
        /// The SSH session id.
        session_id: Vec<u8>,
        /// The host's signature over the session id.
        signature: Vec<u8>,
        /// The connection carries a forwarded agent (`ssh -A`): requests
        /// come from the host it was forwarded to, not from this machine.
        is_forwarding: bool,
    },
    /// Any other message, or a malformed one.
    Other,
}

/// One message's body; `None` at the end of the stream. A message over
/// [`MAX_MESSAGE`] is an error: the connection ends, as its rest cannot
/// be framed.
pub async fn read(stream: &mut (impl AsyncRead + Unpin)) -> io::Result<Option<Vec<u8>>> {
    let len = match stream.read_u32().await {
        Ok(len) => len as usize,
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(error) => return Err(error),
    };
    if len > MAX_MESSAGE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "agent message too long",
        ));
    }
    let mut body = vec![0; len];
    stream.read_exact(&mut body).await?;
    Ok(Some(body))
}

/// Parses a message's body (as [`read`] gives it); trailing bytes make it
/// [`Request::Other`].
pub fn parse(body: &[u8]) -> Request {
    let mut reader = Reader(body);
    match request(&mut reader) {
        Some(request) if reader.0.is_empty() => request,
        _ => Request::Other,
    }
}

fn request(r: &mut Reader) -> Option<Request> {
    match r.byte()? {
        REQUEST_IDENTITIES => Some(Request::Identities),
        SIGN_REQUEST => Some(Request::Sign {
            blob: r.string()?.to_vec(),
            data: r.string()?.to_vec(),
            flags: r.u32()?,
        }),
        EXTENSION if r.string()? == SESSION_BIND => {
            let (host_key, session_id, signature) = (
                r.string()?.to_vec(),
                r.string()?.to_vec(),
                r.string()?.to_vec(),
            );
            Some(Request::SessionBind {
                host_key,
                session_id,
                signature,
                is_forwarding: r.byte().filter(|&b| b <= 1)? == 1,
            })
        }
        _ => None,
    }
}

/// Whether `data` is a login (`SSH_MSG_USERAUTH_REQUEST`) of the session
/// `session_id`.
pub fn is_login_of(data: &[u8], session_id: &[u8]) -> bool {
    let mut reader = Reader(data);
    reader.string() == Some(session_id) && reader.byte() == Some(USERAUTH_REQUEST)
}

/// FAILURE, framed.
pub fn failure() -> Vec<u8> {
    frame(vec![FAILURE])
}

/// SUCCESS, framed.
pub fn success() -> Vec<u8> {
    frame(vec![SUCCESS])
}

/// IDENTITIES_ANSWER: each key's blob and comment, framed.
pub fn identities<'a>(keys: impl ExactSizeIterator<Item = (&'a [u8], &'a str)>) -> Vec<u8> {
    let mut body = vec![IDENTITIES_ANSWER];
    body.extend((keys.len() as u32).to_be_bytes());
    for (blob, comment) in keys {
        string(&mut body, blob);
        string(&mut body, comment.as_bytes());
    }
    frame(body)
}

/// SIGN_RESPONSE with a signature blob, framed.
pub fn signature(blob: &[u8]) -> Vec<u8> {
    let mut body = vec![SIGN_RESPONSE];
    string(&mut body, blob);
    frame(body)
}

fn string(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend((bytes.len() as u32).to_be_bytes());
    out.extend(bytes);
}

fn frame(body: Vec<u8>) -> Vec<u8> {
    let mut out = (body.len() as u32).to_be_bytes().to_vec();
    out.extend(body);
    out
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let (head, rest) = self.0.split_at_checked(n)?;
        self.0 = rest;
        Some(head)
    }
    fn byte(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_be_bytes(self.take(4)?.try_into().ok()?))
    }
    fn string(&mut self) -> Option<&'a [u8]> {
        let len = self.u32()? as usize;
        self.take(len)
    }
}

/// Messages as a client sends them, for tests (feature `test-util`).
#[cfg(any(test, feature = "test-util"))]
pub mod testing {
    use super::{EXTENSION, SESSION_BIND, SIGN_REQUEST, frame, string};

    /// A message as a client sends it: length, type, fields.
    pub fn message(kind: u8, fields: &[&[u8]]) -> Vec<u8> {
        let mut body = vec![kind];
        for field in fields {
            string(&mut body, field);
        }
        frame(body)
    }

    /// SIGN_REQUEST, framed.
    pub fn sign_request(blob: &[u8], data: &[u8], flags: u32) -> Vec<u8> {
        let mut body = vec![SIGN_REQUEST];
        string(&mut body, blob);
        string(&mut body, data);
        body.extend(flags.to_be_bytes());
        frame(body)
    }

    /// `session-bind@openssh.com` without forwarding, framed.
    pub fn session_bind(host_key: &[u8], session_id: &[u8], signature: &[u8]) -> Vec<u8> {
        bind(host_key, session_id, signature, 0)
    }

    /// `session-bind@openssh.com` of a forwarded agent, framed.
    pub fn forwarded_session_bind(host_key: &[u8], session_id: &[u8], signature: &[u8]) -> Vec<u8> {
        bind(host_key, session_id, signature, 1)
    }

    fn bind(host_key: &[u8], session_id: &[u8], signature: &[u8], forwarding: u8) -> Vec<u8> {
        let mut body = vec![EXTENSION];
        for field in [SESSION_BIND, host_key, session_id, signature] {
            string(&mut body, field);
        }
        body.push(forwarding);
        frame(body)
    }
}

#[cfg(test)]
mod tests {
    use super::testing::{forwarded_session_bind, message, session_bind, sign_request};
    use super::*;

    fn body(message: &[u8]) -> &[u8] {
        &message[4..]
    }

    #[test]
    fn answers_are_framed_with_their_length() {
        assert_eq!(failure(), [0, 0, 0, 1, 5]);
        assert_eq!(success(), [0, 0, 0, 1, 6]);
        assert_eq!(
            identities([(&b"ab"[..], "k")].into_iter()),
            [
                0, 0, 0, 16, 12, 0, 0, 0, 1, 0, 0, 0, 2, b'a', b'b', 0, 0, 0, 1, b'k'
            ]
        );
        assert_eq!(identities([].into_iter()), [0, 0, 0, 5, 12, 0, 0, 0, 0]);
        assert_eq!(
            signature(b"sig"),
            [0, 0, 0, 8, 14, 0, 0, 0, 3, b's', b'i', b'g']
        );
    }

    #[test]
    fn requests_are_parsed() {
        assert_eq!(parse(&[11]), Request::Identities);
        assert_eq!(
            parse(body(&sign_request(b"blob", b"data", 4))),
            Request::Sign {
                blob: b"blob".to_vec(),
                data: b"data".to_vec(),
                flags: 4
            }
        );
        assert_eq!(
            parse(body(&session_bind(b"host", b"sid", b"sig"))),
            Request::SessionBind {
                host_key: b"host".to_vec(),
                session_id: b"sid".to_vec(),
                signature: b"sig".to_vec(),
                is_forwarding: false,
            }
        );
        assert_eq!(
            parse(body(&forwarded_session_bind(b"host", b"sid", b"sig"))),
            Request::SessionBind {
                host_key: b"host".to_vec(),
                session_id: b"sid".to_vec(),
                signature: b"sig".to_vec(),
                is_forwarding: true,
            }
        );
    }

    #[test]
    fn unknown_and_malformed_requests_are_other() {
        let sign = sign_request(b"blob", b"data", 0);
        let bind = session_bind(b"host", b"sid", b"sig");
        let mut long = body(&sign).to_vec();
        long.push(0);
        let mut forwarding = body(&bind).to_vec();
        *forwarding.last_mut().unwrap() = 2;
        for (name, body) in [
            ("empty", vec![]),
            // add identity, remove all, lock, add smartcard key
            ("17", vec![17]),
            ("19", vec![19]),
            ("22", vec![22]),
            ("20", vec![20]),
            ("identities with more", vec![11, 0]),
            (
                "sign without flags",
                body(&sign)[..body(&sign).len() - 4].to_vec(),
            ),
            ("sign with more", long),
            ("string past the end", vec![13, 0, 0, 1, 0, b'x']),
            ("other extension", body(&message(27, &[b"query"])).to_vec()),
            (
                "bind without forwarding",
                body(&bind)[..body(&bind).len() - 1].to_vec(),
            ),
            ("bind forwarding 2", forwarding),
        ] {
            assert_eq!(parse(&body), Request::Other, "{name}");
        }
    }

    #[tokio::test]
    async fn messages_up_to_256_kib_are_read_longer_ones_end_the_connection() {
        let mut input = Vec::new();
        input.extend((MAX_MESSAGE as u32).to_be_bytes());
        input.extend(vec![11; MAX_MESSAGE]);
        input.extend([0, 0, 0, 1, 11]);
        let mut stream = &input[..];
        assert_eq!(read(&mut stream).await.unwrap().unwrap().len(), MAX_MESSAGE);
        assert_eq!(read(&mut stream).await.unwrap().unwrap(), [11]);
        assert_eq!(read(&mut stream).await.unwrap(), None);

        let too_long = ((MAX_MESSAGE + 1) as u32).to_be_bytes();
        assert_eq!(
            read(&mut &too_long[..]).await.unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        // Cut off in the body.
        assert!(read(&mut &[0, 0, 0, 3, 11][..]).await.is_err());
        // An empty message reads, and is answered with FAILURE.
        assert_eq!(read(&mut &[0, 0, 0, 0][..]).await.unwrap(), Some(vec![]));
    }

    #[test]
    fn a_login_of_the_session_is_recognized() {
        let login = [&[0, 0, 0, 3][..], b"sid", &[50], b"rest"].concat();
        assert!(is_login_of(&login, b"sid"));
        assert!(!is_login_of(&login, b"other"));
        let not_login = [&[0, 0, 0, 3][..], b"sid", &[51]].concat();
        assert!(!is_login_of(&not_login, b"sid"));
        assert!(!is_login_of(b"SSHSIG", b"sid"));
        assert!(!is_login_of(b"", b""));
    }
}
