//! `wv://` references: `wv://<vault>/<item>/<field>` or
//! `wv://<org>/<vault>/<item>/<field>`, optionally `?attribute=totp`.
//!
//! A part holding `/`, `?` or `%` is percent-encoded. Each part is an id or a
//! name (vault name, item title, field label); an id wins over any name. Names
//! are compared byte for byte after decoding: no case folding, no Unicode
//! normalisation, so a look-alike never stands in for the name it imitates.
//! No match is `not_found`, more than one `ambiguous` with the candidates'
//! ids (both exit code 5): an error, never a guess. Only vaults this account
//! opens are searched, and an item only within its resolved vault.
//!
//! Items shared with the account through item grants are in the
//! pseudo-vault `shared` (`wv://shared/<item>/<field>`, never with an org).
//! A real vault with the id or name `shared` wins over it.
//!
//! In the desktop mode the same rules hold against the app's `list`
//! ([`resolve_refs`]).

use desktop_ipc::{FieldRef, Ref};
use wirevault_core::item::{Field, Item};

use crate::api::Error;
use crate::sync::{SHARED, Vault, View};

pub const SCHEME: &str = "wv://";

#[derive(Debug, PartialEq, Eq)]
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
    Error::Config(format!("{text:?} is not a wv:// reference: {why}"))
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
    /// A malformed reference is a usage error (exit code 2).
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

pub struct Candidate<T> {
    pub id: String,
    pub name: Option<String>,
    pub value: T,
}

/// The candidate whose id is `part`, else the one named `part`.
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

/// The field `reference` names, from the item it names, in the vault it
/// names; checked in that order, each before the next is looked at.
pub fn resolve(view: &View, reference: &Reference) -> Result<Field, Error> {
    let (_, item) = resolve_item(view, reference)?;
    field_of(&item, &reference.field).cloned()
}

/// The field of `item` whose id, else label, is `part`.
pub fn field_of<'a>(item: &'a Item, part: &str) -> Result<&'a Field, Error> {
    pick(
        "field",
        part,
        item.sections
            .iter()
            .flat_map(|s| &s.fields)
            .map(|f| Candidate {
                id: f.id.clone(),
                name: f.label.clone(),
                value: f,
            })
            .collect(),
    )
}

/// `--vault`: `<vault>` or `<org>/<vault>`, each part %-encoded as in a
/// reference; a malformed one is a usage error.
pub fn parse_vault(text: &str) -> Result<(Option<String>, String), Error> {
    let usage = |why: &str| Error::Config(format!("{text:?} is not a vault: {why}"));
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

/// The vault `org` and `vault` name, by the rules of a reference.
pub fn resolve_vault<'a>(
    view: &'a View,
    org: Option<&str>,
    vault: &str,
) -> Result<&'a Vault, Error> {
    let mut vaults: Vec<_> = view.vaults().iter().collect();
    // The pseudo-vault only when no real vault is meant.
    if vaults
        .iter()
        .any(|v| v.id != SHARED && (v.id == vault || v.name.as_deref() == Some(vault)))
    {
        vaults.retain(|v| v.id != SHARED);
    }
    if let Some(org) = org {
        vaults.retain(|v| v.org_id.is_some());
        // An org id wins over an org name, as everywhere.
        if vaults.iter().any(|v| v.org_id.as_deref() == Some(org)) {
            vaults.retain(|v| v.org_id.as_deref() == Some(org));
        } else {
            vaults.retain(|v| v.org_name.as_deref() == Some(org));
        }
        if vaults.is_empty() {
            return Err(Error::NotFound(format!(
                "not_found: no organisation {org:?} with a vault you can read"
            )));
        }
    }
    pick(
        "vault",
        vault,
        vaults
            .into_iter()
            .map(|v| Candidate {
                id: v.id.clone(),
                name: v.name.clone(),
                value: v,
            })
            .collect(),
    )
}

/// The id and the opened item `reference` names (its `field` unused).
pub fn resolve_item(view: &View, reference: &Reference) -> Result<(String, Item), Error> {
    let vault = resolve_vault(view, reference.org.as_deref(), &reference.vault)?
        .id
        .as_str();

    // By id without opening anything; by title every item of the vault is
    // opened. One that does not open is no candidate.
    let ids: Vec<_> = view.items(vault).map(|i| i.id.as_str()).collect();
    match ids.iter().find(|id| **id == reference.item) {
        Some(id) => Ok(((*id).to_owned(), view.open_item(id)?)),
        None => {
            let candidates: Vec<_> = ids
                .iter()
                .filter_map(|id| {
                    let item = view.open_item(id).ok()?;
                    Some(Candidate {
                        id: (*id).to_owned(),
                        name: Some(item.title.clone()),
                        value: ((*id).to_owned(), item),
                    })
                })
                .collect();
            // The count only: no title or id of what did not open.
            let skipped = ids.len() - candidates.len();
            if skipped > 0 {
                eprintln!(
                    "note: {skipped} item(s) in this vault could not be opened and were not considered"
                );
            }
            pick("item", &reference.item, candidates)
        }
    }
}

/// The item and field `reference` names among the desktop app's `refs`,
/// by the same rules as [`resolve`].
pub fn resolve_refs<'a>(
    refs: &'a [Ref],
    reference: &Reference,
) -> Result<(&'a Ref, &'a FieldRef), Error> {
    let item = resolve_ref_item(refs, reference)?;
    let field = pick(
        "field",
        &reference.field,
        item.fields
            .iter()
            .map(|f| Candidate {
                id: f.id.clone(),
                name: f.label.clone(),
                value: f,
            })
            .collect(),
    )?;
    Ok((item, field))
}

/// The item `reference` names among `refs` (its `field` unused).
pub fn resolve_ref_item<'a>(refs: &'a [Ref], reference: &Reference) -> Result<&'a Ref, Error> {
    let mut vaults: Vec<&Ref> = Vec::new();
    for r in refs {
        if !vaults.iter().any(|v| v.vault_id == r.vault_id) {
            vaults.push(r);
        }
    }
    if let Some(org) = &reference.org {
        // An org id wins over an org name, as in `resolve`.
        if vaults.iter().any(|v| v.org_id.as_ref() == Some(org)) {
            vaults.retain(|v| v.org_id.as_ref() == Some(org));
        } else {
            vaults.retain(|v| v.org_name.as_ref() == Some(org));
        }
        if vaults.is_empty() {
            return Err(Error::NotFound(format!(
                "not_found: no organisation {org:?} with a vault you can read"
            )));
        }
    }
    let vault = pick(
        "vault",
        &reference.vault,
        vaults
            .into_iter()
            .map(|v| Candidate {
                id: v.vault_id.clone(),
                name: v.vault_name.clone(),
                value: v.vault_id.as_str(),
            })
            .collect(),
    )?;
    pick(
        "item",
        &reference.item,
        refs.iter()
            .filter(|r| r.vault_id == vault)
            .map(|r| Candidate {
                id: r.item_id.clone(),
                name: Some(r.title.clone()),
                value: r,
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use wirevault_core::crypto::vault as cv;
    use wirevault_core::crypto::{org, public_key_of, seal};
    use wirevault_core::item;
    use zeroize::Zeroizing;

    use super::*;
    use crate::api::cli_exit_code;
    use crate::keys::Unlocked;
    use crate::keys::tests::{grant, public};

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
        assert!(Reference::parse("wv://a/b/c/d/e").is_err());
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
            let error = Reference::parse(text).unwrap_err();
            assert_eq!(cli_exit_code(&error), 2, "{text}: {error}");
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
            let error = Reference::parse_item(text).unwrap_err();
            assert_eq!(cli_exit_code(&error), 2, "{text}: {error}");
        }
    }

    // --- Resolving against an opened view ---

    const ACCOUNT: [u8; 32] = [0x01; 32];
    const MEMBERSHIP: [u8; 32] = [0x02; 32];

    fn vault(id: &str, org: Option<&str>, key: &[u8; 32], parent: &[u8; 32], name: &str) -> Value {
        json!({
            "id": id,
            "name": seal(key, name.as_bytes(), &wirevault_core::crypto::aad::vault_name(id, 1)).unwrap(),
            "keyVersion": 1, "role": "read",
            "grant": { "envelope": grant(key, parent, id, 1), "keyVersion": 1 },
            "orgId": org, "via": if org.is_some() { "member" } else { "user" },
            "teamId": null, "rotating": null, "data": false
        })
    }

    fn item(id: &str, vault_id: &str, key: &[u8; 32], title: &str, fields: Value) -> Value {
        let mut it = item::new_item("login").unwrap();
        it.title = title.into();
        it.sections[0].fields = serde_json::from_value(fields).unwrap();
        let json = item::to_json(&it).unwrap();
        let item_key = [0x71u8; 32];
        json!({
            "id": id, "vaultId": vault_id,
            "itemKey": cv::seal_item_key(key, &item_key, vault_id, 1).unwrap(),
            "itemKeyVersion": 1, "vaultKeyVersion": 1, "schemaVersion": cv::ITEM_SCHEMA_VERSION,
            "data": cv::seal_item_blob(&item_key, id, 1, &json).unwrap(),
            "revision": 1, "deletedAt": null, "purgedAt": null
        })
    }

    fn fields(password: &str) -> Value {
        json!([
            { "id": "password", "type": "concealed", "role": "password", "label": null, "value": password },
            { "id": "f-custom", "type": "text", "role": null, "label": "Pin", "value": format!("pin of {password}") },
            // Labelled like the id of the field above.
            { "id": "f-trap", "type": "text", "role": null, "label": "password", "value": "label trap" }
        ])
    }

    /// Two orgs named alike, a private vault named like an org vault, two
    /// items titled alike, look-alike names, a vault named like another's
    /// id, and a vault wrapped to a key this account does not hold.
    fn view() -> View {
        let k = |n: u8| [n; 32];
        let orgs = ["o1", "o2"].map(|o| json!({
            "id": o, "name": "Acme", "orgKey": null, "teams": [],
            "membership": { "memberId": format!("m-{o}"), "key": {
                "keyId": 1, "publicKey": public(&MEMBERSHIP),
                "privateWrap": org::wrap_membership_key(&MEMBERSHIP, &public_key_of(&ACCOUNT), "u1", o, 1).unwrap()
            }}
        }));
        let dto = json!({
            "orgs": orgs,
            "vaults": [
                vault("v-private", None, &k(0x10), &ACCOUNT, "Shared"),
                vault("v-o1", Some("o1"), &k(0x11), &MEMBERSHIP, "Shared"),
                vault("v-o2", Some("o2"), &k(0x12), &MEMBERSHIP, "Ops"),
                // Cyrillic "а" in "Pаy": not the Latin "Pay".
                vault("v-latin", None, &k(0x13), &ACCOUNT, "Pay"),
                vault("v-cyrillic", None, &k(0x14), &ACCOUNT, "P\u{0430}y"),
                // Named like the id of another vault.
                vault("v-trap", None, &k(0x15), &ACCOUNT, "v-latin"),
                // Wrapped to a key this account does not hold.
                vault("v-locked", Some("o1"), &k(0x16), &k(0x99), "Secret"),
            ],
            "items": [
                item("i1", "v-private", &k(0x10), "Mail", fields("private mail")),
                item("i2", "v-o1", &k(0x11), "DB", fields("db one")),
                item("i3", "v-o1", &k(0x11), "DB", fields("db two")),
                item("i4", "v-o2", &k(0x12), "Deploy", fields("deploy")),
                item("i5", "v-latin", &k(0x13), "Card", fields("latin")),
                item("i6", "v-cyrillic", &k(0x14), "Card", fields("cyrillic")),
                // Titled like an item id of another vault.
                item("i7", "v-trap", &k(0x15), "i5", fields("trap")),
                // Composed "é" vs decomposed "e\u{301}".
                item("i8", "v-latin", &k(0x13), "Caf\u{e9}", fields("composed")),
                item("i9", "v-locked", &k(0x16), "Root", fields("locked")),
                // In the same vault as i8, titled "i8".
                item("i10", "v-latin", &k(0x13), "i8", fields("titled i8")),
            ]
        });
        View::open(
            serde_json::from_value(dto).unwrap(),
            &Unlocked::user("u1".into(), Zeroizing::new(ACCOUNT)),
        )
    }

    fn value(view: &View, text: &str) -> Result<String, Error> {
        resolve(view, &parse(text)).map(|f| f.value.unwrap().as_str().unwrap().to_owned())
    }

    fn err(view: &View, text: &str) -> String {
        let error = value(view, text).unwrap_err();
        assert_eq!(cli_exit_code(&error), 5, "{text}: {error}");
        error.to_string()
    }

    #[test]
    fn resolves_by_name_and_by_id() {
        let view = view();
        assert_eq!(value(&view, "wv://Ops/Deploy/password").unwrap(), "deploy");
        assert_eq!(value(&view, "wv://v-o2/i4/password").unwrap(), "deploy");
        // A field by its label.
        assert_eq!(
            value(&view, "wv://Ops/Deploy/Pin").unwrap(),
            "pin of deploy"
        );
        // The org form, by org name and by org id.
        assert_eq!(
            value(&view, "wv://Acme/Ops/Deploy/password").unwrap(),
            "deploy"
        );
        assert_eq!(
            value(&view, "wv://o2/Ops/i4/f-custom").unwrap(),
            "pin of deploy"
        );
    }

    #[test]
    fn same_names_are_ambiguous_with_the_candidate_ids() {
        let view = view();
        // Two items "DB" in one vault.
        let e = err(&view, "wv://v-o1/DB/password");
        assert!(e.starts_with("ambiguous: 2 items named \"DB\""), "{e}");
        assert!(e.contains("i2") && e.contains("i3"), "{e}");
        // Each by its id.
        assert_eq!(value(&view, "wv://v-o1/i3/password").unwrap(), "db two");
        // A private vault and an org vault both named "Shared".
        let e = err(&view, "wv://Shared/Mail/password");
        assert!(e.starts_with("ambiguous: 2 vaults"), "{e}");
        assert!(e.contains("v-private") && e.contains("v-o1"), "{e}");
        // The org form tells them apart: the private one is no org vault.
        let e = err(&view, "wv://Acme/Shared/Mail/password");
        assert!(e.starts_with("not_found: no item \"Mail\""), "{e}");
        assert_eq!(
            value(&view, "wv://Acme/Shared/i2/password").unwrap(),
            "db one"
        );
        assert_eq!(
            value(&view, "wv://v-private/Mail/password").unwrap(),
            "private mail"
        );
    }

    #[test]
    fn ids_win_over_names() {
        let view = view();
        // "v-latin" is the id of one vault and the name of another.
        assert_eq!(value(&view, "wv://v-latin/i5/password").unwrap(), "latin");
        // "i5" is an id in v-latin and a title in v-trap: within v-trap
        // only v-trap's own items count, so the title matches.
        assert_eq!(value(&view, "wv://v-trap/i5/password").unwrap(), "trap");
        // In one vault, "i8" is an item's id and another item's title.
        assert_eq!(value(&view, "wv://Pay/i8/password").unwrap(), "composed");
        assert_eq!(value(&view, "wv://Pay/i10/password").unwrap(), "titled i8");
        // In one item, "password" is a field's id and another field's label.
        assert_eq!(value(&view, "wv://Ops/Deploy/password").unwrap(), "deploy");
        assert_eq!(
            value(&view, "wv://Ops/Deploy/f-trap").unwrap(),
            "label trap"
        );
    }

    #[test]
    fn look_alike_names_are_not_the_same() {
        let view = view();
        assert_eq!(value(&view, "wv://Pay/Card/password").unwrap(), "latin");
        assert_eq!(
            value(&view, "wv://P%D0%B0y/Card/password").unwrap(),
            "cyrillic"
        );
        // No case folding.
        assert!(err(&view, "wv://pay/Card/password").starts_with("not_found: no vault"));
        assert!(err(&view, "wv://Pay/card/password").starts_with("not_found: no item"));
        assert!(err(&view, "wv://Pay/Card/Password").starts_with("not_found: no field"));
        // No Unicode normalisation: decomposed é is not composed é.
        assert_eq!(
            value(&view, "wv://Pay/Caf\u{e9}/password").unwrap(),
            "composed"
        );
        assert!(err(&view, "wv://Pay/Cafe\u{301}/password").starts_with("not_found: no item"));
    }

    #[test]
    fn a_vault_without_access_is_not_found_and_never_another_vault_s_item() {
        let view = view();
        for text in [
            "wv://Secret/Root/password",
            "wv://v-locked/i9/password",
            "wv://Acme/Secret/Root/password",
            "wv://o1/v-locked/i9/password",
        ] {
            let e = err(&view, text);
            assert!(e.starts_with("not_found: no vault"), "{text}: {e}");
        }
        // An item id of another vault: not found in the named one.
        let e = err(&view, "wv://Ops/i2/password");
        assert!(e.starts_with("not_found: no item \"i2\""), "{e}");
        let e = err(&view, "wv://Ops/i9/password");
        assert!(e.starts_with("not_found: no item"), "{e}");
        // An org nobody here can read.
        let e = err(&view, "wv://Other/Ops/Deploy/password");
        assert!(e.starts_with("not_found: no organisation"), "{e}");
        // A private vault is not an org vault of the org it once was in.
        let e = err(&view, "wv://o1/v-private/Mail/password");
        assert!(e.starts_with("not_found: no vault"), "{e}");
    }

    // --- Resolving against the desktop app's `list` ---

    fn list_ref(vault: &str, name: &str, org: Option<&str>, item: &str, title: &str) -> Ref {
        // `o1` is Acme's id, as in `view`; another org is named like it.
        let org_id = org.map(|o| if o == "Acme" { "o1" } else { "o-other" });
        serde_json::from_value(json!({
            "vaultId": vault, "vaultName": name, "orgName": org, "orgId": org_id,
            "itemId": item, "title": title,
            "fields": [
                { "id": "password", "label": null, "type": "concealed" },
                { "id": "f-custom", "label": "Pin", "type": "concealed" },
                { "id": "f-trap", "label": "password", "type": "concealed" },
            ],
        }))
        .unwrap()
    }

    /// The desktop counterpart of [`view`]: the same traps.
    fn listed() -> Vec<Ref> {
        vec![
            list_ref("v-private", "Shared", None, "i1", "Mail"),
            list_ref("v-o1", "Shared", Some("Acme"), "i2", "DB"),
            list_ref("v-o1", "Shared", Some("Acme"), "i3", "DB"),
            list_ref("v-o2", "Ops", Some("Acme"), "i4", "Deploy"),
            list_ref("v-latin", "Pay", None, "i5", "Card"),
            list_ref("v-cyrillic", "P\u{0430}y", None, "i6", "Card"),
            list_ref("v-trap", "v-latin", None, "i7", "i5"),
        ]
    }

    fn listed_at(refs: &[Ref], text: &str) -> Result<(String, String), Error> {
        resolve_refs(refs, &parse(text)).map(|(i, f)| (i.item_id.clone(), f.id.clone()))
    }

    fn listed_err(refs: &[Ref], text: &str) -> String {
        let error = listed_at(refs, text).unwrap_err();
        assert_eq!(cli_exit_code(&error), 5, "{text}: {error}");
        error.to_string()
    }

    #[test]
    fn the_desktop_list_resolves_by_the_same_rules() {
        let refs = listed();
        let at = |text| listed_at(&refs, text).unwrap();
        let pair = |i: &str, f: &str| (i.to_owned(), f.to_owned());
        assert_eq!(at("wv://Ops/Deploy/password"), pair("i4", "password"));
        assert_eq!(at("wv://v-o2/i4/Pin"), pair("i4", "f-custom"));
        assert_eq!(at("wv://Acme/Ops/Deploy/password"), pair("i4", "password"));
        // The org form by id, as in the other modes.
        assert_eq!(at("wv://o1/Ops/Deploy/password"), pair("i4", "password"));
        assert_eq!(at("wv://o1/v-o1/i2/password"), pair("i2", "password"));
        // An org id wins over another org named like it.
        let mut named_like_an_id = listed();
        named_like_an_id.push(list_ref("v-o9", "Ops", Some("o1"), "i9", "Deploy"));
        let trap = |text| listed_at(&named_like_an_id, text).unwrap();
        assert_eq!(trap("wv://o1/Ops/Deploy/password"), pair("i4", "password"));
        assert_eq!(
            trap("wv://o-other/Ops/Deploy/password"),
            pair("i9", "password")
        );
        // Ids win: a vault named like another's id, an item titled like
        // another's id, a field labelled like another's id.
        assert_eq!(at("wv://v-latin/i5/password"), pair("i5", "password"));
        assert_eq!(at("wv://v-trap/i5/password"), pair("i7", "password"));
        assert_eq!(at("wv://Pay/Card/f-trap"), pair("i5", "f-trap"));
        // Look-alikes are not the same name.
        assert_eq!(at("wv://P%D0%B0y/Card/password"), pair("i6", "password"));
        assert!(listed_err(&refs, "wv://pay/Card/password").starts_with("not_found: no vault"));

        let e = listed_err(&refs, "wv://v-o1/DB/password");
        assert!(e.starts_with("ambiguous: 2 items named \"DB\""), "{e}");
        assert!(e.contains("i2") && e.contains("i3"), "{e}");
        let e = listed_err(&refs, "wv://Shared/Mail/password");
        assert!(e.starts_with("ambiguous: 2 vaults"), "{e}");
        // The org form: a private vault is no org vault; orgs by name only.
        let e = listed_err(&refs, "wv://Acme/Shared/Mail/password");
        assert!(e.starts_with("not_found: no item"), "{e}");
        let e = listed_err(&refs, "wv://Other/Ops/Deploy/password");
        assert!(e.starts_with("not_found: no organisation"), "{e}");
        // An item of another vault is not found in the named one.
        let e = listed_err(&refs, "wv://Ops/i2/password");
        assert!(e.starts_with("not_found: no item"), "{e}");
        // An app that sends no names: ids only.
        let unnamed: Vec<Ref> = refs
            .into_iter()
            .map(|mut r| {
                r.vault_name = None;
                r
            })
            .collect();
        assert_eq!(
            listed_at(&unnamed, "wv://v-o2/Deploy/password").unwrap(),
            pair("i4", "password")
        );
        assert!(
            listed_err(&unnamed, "wv://Ops/Deploy/password").starts_with("not_found: no vault")
        );
    }

    /// `wv://shared/<item>/<field>` reaches the items shared with the
    /// account; a real vault named `shared` wins, the org form never reaches
    /// the pseudo-vault.
    #[test]
    fn the_pseudo_vault_shared_and_a_real_vault_of_that_name() {
        use crate::sync::Senders;
        use wirevault_core::crypto::grant::wrap_item_grant;

        let sharer = [0x31u8; 32];
        let item_key = [0x32u8; 32];
        let k = |n: u8| [n; 32];
        let shared_item = || {
            let mut it = item::new_item("login").unwrap();
            it.title = "Mail".into();
            it.sections[0].fields = serde_json::from_value(fields("shared mail")).unwrap();
            json!({
                "id": "s1", "vaultId": "v-owner", "itemKey": null, "itemKeyVersion": 1,
                "vaultKeyVersion": 1, "schemaVersion": cv::ITEM_SCHEMA_VERSION,
                "data": cv::seal_item_blob(&item_key, "s1", 1, &item::to_json(&it).unwrap()).unwrap(),
                "revision": 1, "deletedAt": null, "purgedAt": null, "orgId": null, "role": "read",
                "grants": [{
                    "granteeType": "user", "granteeId": "u1", "granteeKeyId": 1, "keyVersion": 1,
                    "envelope": wrap_item_grant(&item_key, &sharer, &public_key_of(&ACCOUNT), "s1", 1).unwrap(),
                    "senderType": "user", "senderKeyId": 1, "createdBy": "u2"
                }]
            })
        };
        let open = |vaults: Value, items: Value| {
            let dto = json!({
                "orgs": [], "vaults": vaults, "items": items, "shared": [shared_item()]
            });
            View::open_with(
                serde_json::from_value(dto).unwrap(),
                &Unlocked::user("u1".into(), Zeroizing::new(ACCOUNT)),
                &Senders {
                    people: [("u2".into(), (1, public_key_of(&sharer)))].into(),
                    ..Default::default()
                },
            )
        };

        let view = open(json!([]), json!([]));
        assert_eq!(
            value(&view, "wv://shared/Mail/password").unwrap(),
            "shared mail"
        );
        assert_eq!(
            value(&view, "wv://shared/s1/Pin").unwrap(),
            "pin of shared mail"
        );
        let e = err(&view, "wv://Acme/shared/Mail/password");
        assert!(e.starts_with("not_found: no organisation"), "{e}");

        // A vault of the account named "shared": it wins.
        let view = open(
            json!([vault("v-real", None, &k(0x40), &ACCOUNT, "shared")]),
            json!([item("i1", "v-real", &k(0x40), "Mail", fields("real mail"))]),
        );
        assert_eq!(
            value(&view, "wv://shared/Mail/password").unwrap(),
            "real mail"
        );
        let e = err(&view, "wv://shared/s1/password");
        assert!(e.starts_with("not_found: no item"), "{e}");
    }
}
