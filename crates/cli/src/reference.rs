//! `wv://` references against the opened vaults; parsing and the
//! id-or-name rule are `wirevault_reference`'s (shared with `desktop-ipc`).
//!
//! No match and more than one are exit code 5, a malformed reference 2.
//! Only vaults this account opens are searched, and an item only within its
//! resolved vault.
//!
//! Items shared with the account through item grants are in the
//! pseudo-vault `shared` (`wv://shared/<item>/<field>`, never with an org).
//! A real vault with the id or name `shared` wins over it.
//!
//! In the desktop mode the same rules hold against the app's `list`
//! (`desktop_ipc::resolve`).

use wirevault_core::item::{Field, Item};
pub use wirevault_reference::{Candidate, Reference, SCHEME, encode, parse_vault, pick};

use crate::api::Error;
use crate::read::wipe_item;
use crate::sync::{SHARED, Vault, View};

/// The field `reference` names, from the item it names, in the vault it
/// names; checked in that order, each before the next is looked at.
pub fn resolve(view: &View, reference: &Reference) -> Result<Field, Error> {
    let (_, mut item) = resolve_item(view, reference)?;
    let field = field_of(&item, &reference.field).cloned();
    // Only the field's copy goes on.
    wipe_item(&mut item);
    field
}

/// The field of `item` whose id, else label, is `part`.
pub fn field_of<'a>(item: &'a Item, part: &str) -> Result<&'a Field, Error> {
    Ok(pick(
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
    )?)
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
    Ok(pick(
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
    )?)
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
            let mut opened: Vec<(String, Item)> = ids
                .iter()
                .filter_map(|id| Some(((*id).to_owned(), view.open_item(id).ok()?)))
                .collect();
            // The count only: no title or id of what did not open.
            let skipped = ids.len() - opened.len();
            if skipped > 0 {
                eprintln!(
                    "note: {skipped} item(s) in this vault could not be opened and were not considered"
                );
            }
            let candidates = opened
                .iter()
                .enumerate()
                .map(|(i, (id, item))| Candidate {
                    id: id.clone(),
                    name: Some(item.title.clone()),
                    value: i,
                })
                .collect();
            let found = pick("item", &reference.item, candidates).map(|i| opened.swap_remove(i));
            // The items not picked were opened only for their titles.
            for (_, item) in &mut opened {
                wipe_item(item);
            }
            Ok(found?)
        }
    }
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

    #[test]
    fn a_malformed_reference_is_exit_code_2() {
        for text in ["wv://a/b", "wv://a/b/c/d/e", "wv://a%zz/b/c"] {
            let error = Error::from(Reference::parse(text).unwrap_err());
            assert_eq!(cli_exit_code(&error), 2, "{text}: {error}");
        }
        let error = Error::from(parse_vault("a/b/c").unwrap_err());
        assert_eq!(cli_exit_code(&error), 2, "{error}");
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
