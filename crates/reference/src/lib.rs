//! `wv://` references: `wv://<vault>/<item>/<field>` or
//! `wv://<org>/<vault>/<item>/<field>`, optionally `?attribute=totp`.
//!
//! A part holding `/`, `?` or `%` is percent-encoded. Each part is an id or a
//! name (vault name, item title, field label); an id wins over any name
//! ([`pick`]). Names are compared byte for byte after decoding: no case
//! folding, no Unicode normalisation, so a look-alike never stands in for the
//! name it imitates. No match is `not_found`, more than one `ambiguous` with
//! the candidates' ids: an error ([`Error::NotFound`]), never a guess.
//!
//! The CLI resolves a reference against its opened vaults, `desktop-ipc`
//! against the desktop app's `list` (`desktop_ipc::resolve`); both by these
//! rules.

use std::fmt;

pub const SCHEME: &str = "wv://";

/// Why a reference does not name exactly one thing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// A malformed reference or vault (the CLI's exit code 2).
    Usage(String),
    /// No match (`not_found: …`) or more than one (`ambiguous: …`, with the
    /// candidates' ids; the CLI's exit code 5).
    NotFound(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Usage(message) | Error::NotFound(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for Error {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reference {
    /// An org id or name: only org vaults of that org count.
    pub org: Option<String>,
    pub vault: String,
    pub item: String,
    pub field: String,
    /// `?attribute=totp`: the current code instead of the field's value.
    pub totp: bool,
}

fn usage(text: &str, why: &str) -> Error {
    Error::Usage(format!("{text:?} is not a wv:// reference: {why}"))
}

/// `%XX` to bytes, then UTF-8. Anything else stays as it is.
fn decode(part: &str) -> Option<String> {
    let bytes = part.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A part as a reference writes it: `%`, `/` and `?` %-encoded.
pub fn encode(part: &str) -> String {
    part.replace('%', "%25")
        .replace('/', "%2F")
        .replace('?', "%3F")
}

impl Reference {
    /// A field; a malformed reference is [`Error::Usage`].
    pub fn parse(text: &str) -> Result<Self, Error> {
        Self::parse_parts(text, true)
    }

    /// An item: `wv://<vault>/<item>` or `wv://<org>/<vault>/<item>`, no
    /// query; `field` stays empty.
    pub fn parse_item(text: &str) -> Result<Self, Error> {
        Self::parse_parts(text, false)
    }

    fn parse_parts(text: &str, with_field: bool) -> Result<Self, Error> {
        let rest = text
            .strip_prefix(SCHEME)
            .ok_or_else(|| usage(text, "it must start with wv://"))?;
        let (path, query) = match rest.split_once('?') {
            Some((path, query)) => (path, Some(query)),
            None => (rest, None),
        };
        let totp = match query {
            None => false,
            Some("attribute=totp") => true,
            Some(_) => return Err(usage(text, "the only query is ?attribute=totp")),
        };
        let mut parts = path
            .split('/')
            .map(|p| match decode(p) {
                Some(p) if !p.is_empty() => Ok(p),
                Some(_) => Err(usage(text, "a part is empty")),
                None => Err(usage(text, "a part has a broken %-escape")),
            })
            .collect::<Result<Vec<_>, _>>()?;
        let n = if with_field { 3 } else { 2 };
        let org = match parts.len() {
            len if len == n => None,
            len if len == n + 1 => Some(parts.remove(0)),
            _ if with_field => {
                return Err(usage(
                    text,
                    "it needs vault, item and field (encode / in a name as %2F)",
                ));
            }
            _ => {
                return Err(usage(
                    text,
                    "it needs vault and item (encode / in a name as %2F)",
                ));
            }
        };
        if totp && !with_field {
            return Err(usage(text, "an item takes no query"));
        }
        let field = if with_field {
            parts.pop().expect("three parts")
        } else {
            String::new()
        };
        let [vault, item] = <[String; 2]>::try_from(parts).expect("two parts left");
        Ok(Reference {
            org,
            vault,
            item,
            field,
            totp,
        })
    }
}

/// `--vault`: `<vault>` or `<org>/<vault>`, each part %-encoded as in a
/// reference; a malformed one is [`Error::Usage`].
pub fn parse_vault(text: &str) -> Result<(Option<String>, String), Error> {
    let usage = |why: &str| Error::Usage(format!("{text:?} is not a vault: {why}"));
    let mut parts = text
        .split('/')
        .map(|p| match decode(p) {
            Some(p) if !p.is_empty() => Ok(p),
            Some(_) => Err(usage("a part is empty")),
            None => Err(usage("a part has a broken %-escape")),
        })
        .collect::<Result<Vec<_>, _>>()?;
    let vault = parts.pop().expect("split gives one part");
    match parts.pop() {
        org if parts.is_empty() => Ok((org, vault)),
        _ => Err(usage(
            "use <vault> or <org>/<vault> (encode / in a name as %2F)",
        )),
    }
}

pub struct Candidate<T> {
    pub id: String,
    pub name: Option<String>,
    pub value: T,
}

/// The candidate whose id is `part`, else the one named `part`; `what`
/// names the kind in the error.
pub fn pick<T>(what: &str, part: &str, mut candidates: Vec<Candidate<T>>) -> Result<T, Error> {
    if let Some(i) = candidates.iter().position(|c| c.id == part) {
        return Ok(candidates.swap_remove(i).value);
    }
    candidates.retain(|c| c.name.as_deref() == Some(part));
    match candidates.len() {
        0 => Err(Error::NotFound(format!("not_found: no {what} {part:?}"))),
        1 => Ok(candidates.pop().expect("one").value),
        n => {
            let ids: Vec<_> = candidates.iter().map(|c| c.id.as_str()).collect();
            Err(Error::NotFound(format!(
                "ambiguous: {n} {what}s named {part:?}; use one of the ids: {}",
                ids.join(", ")
            )))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(text: &str) -> Reference {
        Reference::parse(text).unwrap_or_else(|e| panic!("{text}: {e}"))
    }

    fn r(org: Option<&str>, vault: &str, item: &str, field: &str, totp: bool) -> Reference {
        Reference {
            org: org.map(str::to_owned),
            vault: vault.into(),
            item: item.into(),
            field: field.into(),
            totp,
        }
    }

    fn is_usage(result: Result<impl fmt::Debug, Error>) -> bool {
        matches!(result, Err(Error::Usage(_)))
    }

    #[test]
    fn parses_names_ids_the_org_form_and_the_totp_attribute() {
        assert_eq!(
            parse("wv://Private/Mail/password"),
            r(None, "Private", "Mail", "password", false)
        );
        assert_eq!(
            parse("wv://Acme/CI/Deploy key/key?attribute=totp"),
            r(Some("Acme"), "CI", "Deploy key", "key", true)
        );
        // Spaces and non-ASCII stay as they are.
        assert_eq!(
            parse("wv://Bücher/Ä b/Passwort"),
            r(None, "Bücher", "Ä b", "Passwort", false)
        );
    }

    #[test]
    fn names_with_slash_question_mark_or_percent_are_encoded() {
        assert_eq!(
            parse("wv://a%2Fb/c%3Fd/50%25"),
            r(None, "a/b", "c?d", "50%", false)
        );
        // Lower-case hex, and an encoded name in the org form.
        assert_eq!(
            parse("wv://Org%2fX/V/I/F"),
            r(Some("Org/X"), "V", "I", "F", false)
        );
        // Encoded UTF-8.
        assert_eq!(
            parse("wv://B%C3%BCcher/I/F"),
            r(None, "Bücher", "I", "F", false)
        );
        // An unencoded slash is a separator: a fifth part is refused.
        assert!(is_usage(Reference::parse("wv://a/b/c/d/e")));
    }

    #[test]
    fn encoded_parts_parse_back() {
        let parts = ["a/b", "c?d", "50%", "%2F"];
        let text = format!("wv://{}", parts.map(encode).join("/"));
        assert_eq!(parse(&text), r(Some("a/b"), "c?d", "50%", "%2F", false));
    }

    #[test]
    fn malformed_references_are_usage_errors() {
        for text in [
            "",
            "wv:/a/b/c",
            "op://a/b/c",
            "WV://a/b/c",
            "wv://a/b",
            "wv://a//c",
            "wv://a/b/c/",
            "wv:///b/c",
            "wv://a/b/c?attribute=otp",
            "wv://a/b/c?attribute=totp&x=1",
            "wv://a/b/c?",
            "wv://a%2/b/c",
            "wv://a%zz/b/c",
            "wv://a%/b/c",
            "wv://%FF/b/c",
            "wv://%2F/%/c",
        ] {
            assert!(is_usage(Reference::parse(text)), "{text}");
        }
    }

    #[test]
    fn an_item_reference_has_no_field() {
        assert_eq!(
            Reference::parse_item("wv://Private/Mail").unwrap(),
            r(None, "Private", "Mail", "", false)
        );
        assert_eq!(
            Reference::parse_item("wv://Acme/Ops/Mail%2FWeb").unwrap(),
            r(Some("Acme"), "Ops", "Mail/Web", "", false)
        );
        for text in [
            "wv://a",
            "wv://a/b/c/d",
            "wv://a/b?attribute=totp",
            "wv://a/",
        ] {
            assert!(is_usage(Reference::parse_item(text)), "{text}");
        }
    }
}
