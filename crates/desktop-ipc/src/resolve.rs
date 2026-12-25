//! A `wv://` reference against the app's `list`, by the rules of
//! [`wirevault_reference`] (the CLI resolves against its own vaults by the
//! same rules): organisation, vault, item, field, each by id first, else by
//! name; none or several is [`Error::NotFound`].

use wirevault_reference::{Candidate, Error, Reference, pick};

use crate::{FieldRef, Ref};

/// The item and field `reference` names among the app's `refs`.
pub fn resolve<'a>(
    refs: &'a [Ref],
    reference: &Reference,
) -> Result<(&'a Ref, &'a FieldRef), Error> {
    let item = resolve_item(refs, reference)?;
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
pub fn resolve_item<'a>(refs: &'a [Ref], reference: &Reference) -> Result<&'a Ref, Error> {
    let mut vaults: Vec<&Ref> = Vec::new();
    for r in refs {
        if !vaults.iter().any(|v| v.vault_id == r.vault_id) {
            vaults.push(r);
        }
    }
    if let Some(org) = &reference.org {
        // An org id wins over an org name.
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
    use serde_json::json;

    use super::*;

    fn parse(text: &str) -> Reference {
        Reference::parse(text).unwrap_or_else(|e| panic!("{text}: {e}"))
    }

    fn list_ref(vault: &str, name: &str, org: Option<&str>, item: &str, title: &str) -> Ref {
        // `o1` is Acme's id; another org is named like it.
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

    /// Two orgs named alike, a private vault named like an org vault, two
    /// items titled alike, look-alike names, a vault named like another's
    /// id, an item titled like another's id.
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
        resolve(refs, &parse(text)).map(|(i, f)| (i.item_id.clone(), f.id.clone()))
    }

    fn listed_err(refs: &[Ref], text: &str) -> String {
        match listed_at(refs, text) {
            Err(Error::NotFound(message)) => message,
            other => panic!("{text}: {other:?}"),
        }
    }

    #[test]
    fn the_desktop_list_resolves_by_the_rules_of_a_reference() {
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
        // Look-alikes are not the same name, and no case folding.
        assert_eq!(at("wv://P%D0%B0y/Card/password"), pair("i6", "password"));
        assert!(listed_err(&refs, "wv://pay/Card/password").starts_with("not_found: no vault"));

        let e = listed_err(&refs, "wv://v-o1/DB/password");
        assert!(e.starts_with("ambiguous: 2 items named \"DB\""), "{e}");
        assert!(e.contains("i2") && e.contains("i3"), "{e}");
        let e = listed_err(&refs, "wv://Shared/Mail/password");
        assert!(e.starts_with("ambiguous: 2 vaults"), "{e}");
        // The org form: a private vault is no org vault.
        let e = listed_err(&refs, "wv://Acme/Shared/Mail/password");
        assert!(e.starts_with("not_found: no item"), "{e}");
        let e = listed_err(&refs, "wv://Other/Ops/Deploy/password");
        assert!(e.starts_with("not_found: no organisation"), "{e}");
        // An item of another vault is not found in the named one.
        let e = listed_err(&refs, "wv://Ops/i2/password");
        assert!(e.starts_with("not_found: no item"), "{e}");
        let e = listed_err(&refs, "wv://Ops/Deploy/nope");
        assert!(e.starts_with("not_found: no field"), "{e}");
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

    #[test]
    fn an_item_reference_names_the_item_only() {
        let refs = listed();
        let item = resolve_item(
            &refs,
            &Reference::parse_item("wv://Acme/Ops/Deploy").unwrap(),
        );
        assert_eq!(item.unwrap().item_id, "i4");
    }
}
