//! One `GET /api/v1/sync`, its key chain opened: the vaults with their names,
//! and the items, decrypted only when asked for ([`View::open_item`]).
//! Data vaults (templates, collections), trashed and purged items are left
//! out. A vault whose chain does not open is left out too, as the web app
//! hides it. Items shared with the account through item grants ("shared
//! with me") sit in the pseudo-vault [`SHARED`], each opened through its
//! grant from the sharer's key as the key routes list it.

use std::collections::HashMap;

use serde::Deserialize;
use wirevault_core::crypto::Secret32;
use wirevault_core::crypto::grant::unwrap_item_grant;
use wirevault_core::crypto::vault::{self as cv, open_vault_name};
use wirevault_core::item::{self, Item};

use crate::api::{Api, Error, decode32};
use crate::keys::{self, AccountKind, Grant, Sealed, Unlocked};

/// The id and name of the pseudo-vault of the items shared with the account
/// (`wv://shared/<item>/<field>`). A real vault of that name or id wins.
pub const SHARED: &str = "shared";

#[derive(Deserialize)]
pub struct SyncDto {
    pub vaults: Vec<VaultDto>,
    pub items: Vec<ItemDto>,
    pub orgs: Vec<OrgDto>,
    /// Items shared with the account through item grants.
    #[serde(default)]
    pub shared: Vec<SharedDto>,
    /// Only in the WireCloud mode.
    #[serde(default)]
    pub wirecloud: Option<WirecloudDto>,
}

/// An item shared with the account: the item and the grants that reach it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedDto {
    #[serde(flatten)]
    pub item: ItemDto,
    /// The org of the item's vault; `None` for a private vault.
    pub org_id: Option<String>,
    pub grants: Vec<ItemGrantDto>,
}

/// The item key wrapped to the account key (`user`), the own membership key
/// (`member`) or a team key (`team`), key id `grantee_key_id`, from the key
/// `sender_key_id` of `created_by` (`member`: their membership key in the
/// item's org, `user`: their account key).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemGrantDto {
    pub grantee_type: String,
    pub grantee_id: String,
    pub grantee_key_id: u32,
    pub key_version: u32,
    pub envelope: String,
    pub sender_type: String,
    pub sender_key_id: u32,
    pub created_by: String,
}

/// The public keys a grant's sender may have, as the key routes list them:
/// membership keys by (org id, user id) from the orgs' member lists, account
/// keys by user id from the people of the own orgs.
#[derive(Default)]
pub struct Senders {
    pub members: HashMap<(String, String), (u32, [u8; 32])>,
    pub people: HashMap<String, (u32, [u8; 32])>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListedKey {
    key_id: u32,
    public_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    user_id: String,
    key: Option<ListedKey>,
}

impl Senders {
    /// The member lists of the orgs whose shared items name a member sender,
    /// and the people of the own orgs if one names an account sender. A list
    /// that does not load leaves its items closed.
    fn load(api: &Api, shared: &[SharedDto]) -> Self {
        let mut senders = Senders::default();
        let keyed = |l: Listed| {
            let key = l.key?;
            Some((l.user_id, (key.key_id, decode32(&key.public_key)?)))
        };
        let mut orgs: Vec<&str> = shared
            .iter()
            .filter(|s| s.grants.iter().any(|g| g.sender_type == "member"))
            .filter_map(|s| s.org_id.as_deref())
            .collect();
        orgs.sort_unstable();
        orgs.dedup();
        for org in orgs {
            let path = format!("/api/v1/orgs/{org}/members");
            let Ok(list) = api.json::<Vec<Listed>>("GET", &path, None) else {
                continue;
            };
            for (user, key) in list.into_iter().filter_map(keyed) {
                senders.members.insert((org.to_owned(), user), key);
            }
        }
        let people = shared
            .iter()
            .any(|s| s.org_id.is_none() && s.grants.iter().any(|g| g.sender_type == "user"));
        if people && let Ok(list) = api.json::<Vec<Listed>>("GET", "/api/v1/people", None) {
            senders.people = list.into_iter().filter_map(keyed).collect();
        }
        senders
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WirecloudDto {
    #[serde(default)]
    pub private_suspended: bool,
}

#[derive(Deserialize)]
pub struct OrgWirecloudDto {
    #[serde(default)]
    pub suspended: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultDto {
    pub id: String,
    pub name: String,
    pub key_version: u32,
    pub role: String,
    pub grant: GrantDto,
    pub org_id: Option<String>,
    /// `user`, `member`, `team` or `org`: which key `grant` is wrapped to.
    pub via: String,
    pub team_id: Option<String>,
    pub rotating: Option<RotatingDto>,
    pub data: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrantDto {
    pub envelope: String,
    pub key_version: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotatingDto {
    pub from_grant: Option<GrantDto>,
    pub link: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemDto {
    pub id: String,
    pub vault_id: String,
    pub item_key: Option<String>,
    pub item_key_version: u32,
    pub vault_key_version: u32,
    pub schema_version: u32,
    pub data: Option<String>,
    pub revision: u32,
    pub deleted_at: Option<String>,
    pub purged_at: Option<String>,
    /// Oldest first (`attachment.rs`).
    #[serde(default)]
    pub attachments: Vec<crate::attachment::AttachmentDto>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgDto {
    pub id: String,
    pub name: String,
    pub org_key: Option<PublicKeyDto>,
    pub membership: MembershipDto,
    #[serde(default)]
    pub teams: Vec<TeamDto>,
    /// Only for an org WireCloud manages.
    #[serde(default)]
    pub wirecloud: Option<OrgWirecloudDto>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MembershipDto {
    pub member_id: String,
    pub key: Option<MembershipKeyDto>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MembershipKeyDto {
    pub key_id: u32,
    pub public_key: String,
    pub private_wrap: String,
}

/// An org or team key: its public half and the grants the caller holds.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicKeyDto {
    pub key_id: u32,
    pub public_key: String,
    /// To the own membership key.
    pub grant: Option<EnvelopeDto>,
    /// Teams only: to the org key.
    #[serde(default)]
    pub org_grant: Option<EnvelopeDto>,
}

#[derive(Deserialize)]
pub struct EnvelopeDto {
    pub envelope: String,
}

#[derive(Deserialize)]
pub struct TeamDto {
    pub id: String,
    pub key: Option<PublicKeyDto>,
}

/// A vault the chain opened.
#[derive(Debug, Clone)]
pub struct Vault {
    pub id: String,
    /// `None` if the name does not open: the items still do.
    pub name: Option<String>,
    /// `None` for a private vault.
    pub org_id: Option<String>,
    pub org_name: Option<String>,
    /// `read`, `write` or `manage`.
    pub role: String,
    /// The version of the vault's current key.
    pub key_version: u32,
    /// Whether new content may be sealed with the current key: no rotation
    /// runs, or the link to the new key opened (`writable` in
    /// `stores/items.ts`).
    pub writable: bool,
    /// WireCloud suspended the private area or the org: read-only
    /// (`suspended` in `stores/items.ts`).
    pub suspended: bool,
}

/// What a sync gives: vaults, their keys, and the sealed items.
pub struct View {
    vaults: Vec<Vault>,
    items: Vec<ItemDto>,
    /// Per vault: its keys by version (two while a rotation runs).
    keys: HashMap<String, Vec<(u32, Secret32)>>,
    /// Per shared item: its item key, opened from its grant.
    shared: HashMap<String, Secret32>,
}

/// Syncs and opens the chain. The session's key proof is repeated once if
/// the server asks for it (`403 K-PR`), as the web app's `withProof`.
pub fn sync(api: &Api, unlocked: &Unlocked) -> Result<View, Error> {
    let path = "/api/v1/sync";
    let dto: SyncDto = match api.json("GET", path, None) {
        Err(Error::Http { status: 403, code }) if code == "K-PR" => {
            api.prove(unlocked.key())?;
            api.json("GET", path, None)?
        }
        other => other?,
    };
    // A service account never gets item grants (and may not ask the key
    // routes): nothing to look up.
    let senders = match unlocked.kind() {
        AccountKind::User if !dto.shared.is_empty() => Senders::load(api, &dto.shared),
        _ => Senders::default(),
    };
    Ok(View::open_with(dto, unlocked, &senders))
}

impl View {
    /// Opens the chain of `dto` with `unlocked`. Keys that do not open leave
    /// their vaults out.
    #[cfg(test)]
    pub fn open(dto: SyncDto, unlocked: &Unlocked) -> Self {
        Self::open_with(dto, unlocked, &Senders::default())
    }

    /// [`View::open`], with the shared items whose grants open from a sender
    /// key of `senders`.
    pub fn open_with(dto: SyncDto, unlocked: &Unlocked, senders: &Senders) -> Self {
        let mut members = HashMap::new();
        let mut org_keys = HashMap::new();
        // Team id → (org id, key). A team named twice keeps its first chain.
        let mut teams: HashMap<&str, (&str, Secret32)> = HashMap::new();
        for org in &dto.orgs {
            let Some(key) = &org.membership.key else {
                continue;
            };
            let Ok(member) = unlocked.open_membership_key(
                &org.id,
                key.key_id,
                &key.private_wrap,
                &key.public_key,
            ) else {
                continue;
            };
            if let Some(ok) = &org.org_key
                && let Some(grant) = &ok.grant
                && let Ok(opened) = keys::open_org_key(
                    &member,
                    &org.id,
                    ok.key_id,
                    &org.membership.member_id,
                    &grant.envelope,
                    &ok.public_key,
                )
            {
                org_keys.insert(org.id.as_str(), opened);
            }
            for team in &org.teams {
                let Some(key) = &team.key else { continue };
                if teams.contains_key(team.id.as_str()) {
                    continue;
                }
                let paths = [
                    (
                        "member",
                        Some(&member),
                        &org.membership.member_id,
                        &key.grant,
                    ),
                    (
                        "org",
                        org_keys.get(org.id.as_str()),
                        &org.id,
                        &key.org_grant,
                    ),
                ];
                for (via, parent, grantee, grant) in paths {
                    let (Some(parent), Some(grant)) = (parent, grant) else {
                        continue;
                    };
                    if let Ok(opened) = keys::open_team_key(
                        parent,
                        &team.id,
                        key.key_id,
                        via,
                        grantee,
                        &grant.envelope,
                        &key.public_key,
                    ) {
                        teams.insert(team.id.as_str(), (org.id.as_str(), opened));
                        break;
                    }
                }
            }
            members.insert(org.id.as_str(), member);
        }
        let shared = open_shared(&dto, unlocked, &members, &teams, senders);

        let mut vaults = Vec::new();
        let mut opened = HashMap::new();
        for v in dto.vaults.iter().filter(|v| !v.data) {
            let org = v.org_id.as_deref();
            let parent: Option<&[u8; 32]> = match (v.via.as_str(), org) {
                ("user", _) => Some(unlocked.key()),
                ("member", Some(org)) => members.get(org).map(|k| &**k),
                ("org", Some(org)) => org_keys.get(org).map(|k| &**k),
                // Only a team key that opened through this vault's org.
                ("team", Some(org)) => v
                    .team_id
                    .as_deref()
                    .and_then(|t| teams.get(t))
                    .filter(|(team_org, _)| *team_org == org)
                    .map(|(_, k)| &**k),
                _ => None,
            };
            let Some(parent) = parent else { continue };
            let from = v.rotating.as_ref().and_then(|r| r.from_grant.as_ref());
            let Ok(keys) = keys::open_vault_keys(
                parent,
                &v.id,
                v.key_version,
                &grant(&v.grant),
                from.map(grant).as_ref(),
                v.rotating.as_ref().and_then(|r| r.link.as_deref()),
            ) else {
                continue;
            };
            let name = keys
                .iter()
                .find(|(version, _)| *version == v.key_version)
                .and_then(|(_, key)| open_vault_name(key, &v.name, &v.id, v.key_version).ok())
                .and_then(|name| String::from_utf8(name.to_vec()).ok());
            // Private vaults: the org id the server sends along does not count.
            let org_id = org.filter(|_| v.via != "user");
            vaults.push(Vault {
                id: v.id.clone(),
                name,
                org_id: org_id.map(str::to_owned),
                org_name: org_id
                    .and_then(|o| dto.orgs.iter().find(|org| org.id == o))
                    .map(|org| org.name.clone()),
                role: v.role.clone(),
                key_version: v.key_version,
                // Rotating and linked: the new key and the old one.
                writable: v.rotating.is_none() || keys.len() == 2,
                suspended: dto.wirecloud.as_ref().is_some_and(|w| match org_id {
                    Some(o) => dto
                        .orgs
                        .iter()
                        .find(|org| org.id == o)
                        .and_then(|org| org.wirecloud.as_ref())
                        .is_some_and(|w| w.suspended),
                    None => w.private_suspended,
                }),
            });
            opened.insert(v.id.clone(), keys);
        }

        let mut items: Vec<ItemDto> = dto
            .items
            .into_iter()
            .filter(|i| {
                i.deleted_at.is_none() && i.purged_at.is_none() && opened.contains_key(&i.vault_id)
            })
            .collect();
        // An item of a vault this view opened stays there.
        let shared: HashMap<String, Secret32> = shared
            .into_iter()
            .filter(|(id, _)| !items.iter().any(|i| &i.id == id))
            .collect();
        if !shared.is_empty() {
            vaults.push(Vault {
                id: SHARED.into(),
                name: Some(SHARED.into()),
                org_id: None,
                org_name: None,
                role: "read".into(),
                key_version: 0,
                writable: false,
                suspended: false,
            });
        }
        items.extend(
            dto.shared
                .into_iter()
                .map(|s| s.item)
                .filter(|i| shared.contains_key(&i.id)),
        );
        View {
            vaults,
            items,
            keys: opened,
            shared,
        }
    }

    pub fn vaults(&self) -> &[Vault] {
        &self.vaults
    }

    /// Keeps only the items `ids` and the vaults and keys they need; the
    /// other vault keys are dropped (zeroized).
    pub fn retain_items(&mut self, ids: &[&str]) {
        self.items.retain(|i| ids.contains(&i.id.as_str()));
        self.shared.retain(|id, _| ids.contains(&id.as_str()));
        let (items, shared) = (&self.items, &self.shared);
        let used = |vault: &str| {
            items.iter().any(|i| i.vault_id == vault) || (vault == SHARED && !shared.is_empty())
        };
        self.keys.retain(|vault, _| used(vault));
        self.vaults.retain(|v| used(&v.id));
    }

    /// The sealed items of a vault, not trashed; of [`SHARED`] the items
    /// shared with the account.
    pub fn items<'a>(&'a self, vault_id: &'a str) -> impl Iterator<Item = &'a ItemDto> {
        self.items.iter().filter(move |i| {
            if self.shared.contains_key(&i.id) {
                vault_id == SHARED
            } else {
                i.vault_id == vault_id
            }
        })
    }

    pub fn vault(&self, id: &str) -> Option<&Vault> {
        self.vaults.iter().find(|v| v.id == id)
    }

    /// The vault an item of this view is listed in: [`SHARED`] for one
    /// shared with the account.
    pub fn item_vault(&self, i: &ItemDto) -> Option<&Vault> {
        self.vault(if self.shared.contains_key(&i.id) {
            SHARED
        } else {
            &i.vault_id
        })
    }

    /// A sealed item, not trashed, of a vault this view opened.
    pub fn item(&self, id: &str) -> Option<&ItemDto> {
        self.items.iter().find(|i| i.id == id)
    }

    /// The key new content of a vault is sealed with, and its version: the
    /// current one, only if [`Vault::writable`] (`writeKey` in
    /// `stores/items.ts`).
    pub fn write_key(&self, vault_id: &str) -> Option<(u32, &[u8; 32])> {
        let vault = self.vault(vault_id).filter(|v| v.writable)?;
        self.keys
            .get(vault_id)?
            .iter()
            .find(|(version, _)| *version == vault.key_version)
            .map(|(version, key)| (*version, &**key))
    }

    /// The item key of `i`, opened with the vault key of its version (of a
    /// shared item: from its grant).
    pub fn open_item_key(&self, i: &ItemDto) -> Result<Secret32, Error> {
        let unreadable = || Error::Other(format!("item {} cannot be opened", i.id));
        if let Some(key) = self.shared.get(&i.id) {
            return Ok(key.clone());
        }
        let key = self
            .keys
            .get(&i.vault_id)
            .and_then(|keys| keys.iter().find(|(v, _)| *v == i.vault_key_version))
            .ok_or_else(unreadable)?;
        let item_key = i.item_key.as_deref().ok_or_else(unreadable)?;
        cv::open_item_key(&key.1, item_key, &i.vault_id, i.vault_key_version)
            .map_err(|_| unreadable())
    }

    /// Opens one item; [`Error::NotFound`] for an id this view does not have.
    pub fn open_item(&self, id: &str) -> Result<Item, Error> {
        let i = self
            .items
            .iter()
            .find(|i| i.id == id)
            .ok_or_else(|| Error::NotFound(format!("no item {id}")))?;
        let unreadable = || Error::Other(format!("item {id} cannot be opened"));
        if let Some(item_key) = self.shared.get(id) {
            let data = i.data.as_deref().ok_or_else(unreadable)?;
            return cv::open_item_blob(item_key, data, id, i.item_key_version, i.schema_version)
                .and_then(|json| item::parse(&json))
                .map_err(|_| unreadable());
        }
        let key = self
            .keys
            .get(&i.vault_id)
            .and_then(|keys| keys.iter().find(|(v, _)| *v == i.vault_key_version))
            .ok_or_else(unreadable)?;
        let (Some(item_key), Some(data)) = (&i.item_key, &i.data) else {
            return Err(unreadable());
        };
        keys::open_item(
            &key.1,
            &Sealed {
                id: &i.id,
                vault_id: &i.vault_id,
                vault_key_version: i.vault_key_version,
                item_key,
                item_key_version: i.item_key_version,
                schema_version: i.schema_version,
                data,
            },
        )
        .map_err(|_| unreadable())
    }
}

/// The item keys of the shared items of `dto` (live ones, outside the
/// vaults of the view): each from the first of its grants, of the item's key
/// version, that opens with the own key it names (the account key; the
/// membership key of the item's org, under the membership id and key id the
/// sync names; a team key opened through that org) and the sender key
/// `senders` lists for the grant's sender and key id (a member sender only
/// for an org item, an account sender only for a private one). A service
/// account opens none.
fn open_shared(
    dto: &SyncDto,
    unlocked: &Unlocked,
    members: &HashMap<&str, Secret32>,
    teams: &HashMap<&str, (&str, Secret32)>,
    senders: &Senders,
) -> HashMap<String, Secret32> {
    let mut opened = HashMap::new();
    if unlocked.kind() != AccountKind::User {
        return opened;
    }
    for s in &dto.shared {
        let i = &s.item;
        if i.deleted_at.is_some() || i.purged_at.is_some() || i.data.is_none() {
            continue;
        }
        let org = s.org_id.as_deref();
        let key = s.grants.iter().find_map(|g| {
            if g.key_version != i.item_key_version {
                return None;
            }
            let recipient: &[u8; 32] = match (g.grantee_type.as_str(), org) {
                ("user", None) if g.grantee_id == unlocked.user_id() => unlocked.key(),
                ("member", Some(org)) => {
                    let named = dto
                        .orgs
                        .iter()
                        .find(|o| o.id == org)?
                        .membership
                        .as_named()?;
                    if named != (g.grantee_id.as_str(), g.grantee_key_id) {
                        return None;
                    }
                    members.get(org)?
                }
                ("team", Some(org)) => {
                    let key_id = dto
                        .orgs
                        .iter()
                        .find(|o| o.id == org)?
                        .teams
                        .iter()
                        .find(|t| t.id == g.grantee_id)?
                        .key
                        .as_ref()?
                        .key_id;
                    let (team_org, key) = teams.get(g.grantee_id.as_str())?;
                    if *team_org != org || key_id != g.grantee_key_id {
                        return None;
                    }
                    key
                }
                _ => return None,
            };
            let sender = match (g.sender_type.as_str(), org) {
                ("member", Some(org)) => {
                    senders.members.get(&(org.to_owned(), g.created_by.clone()))
                }
                ("user", None) => senders.people.get(&g.created_by),
                _ => None,
            }
            .filter(|(key_id, _)| *key_id == g.sender_key_id)?;
            unwrap_item_grant(&g.envelope, recipient, &sender.1, &i.id, g.key_version).ok()
        });
        if let Some(key) = key {
            opened.insert(i.id.clone(), key);
        }
    }
    opened
}

impl MembershipDto {
    /// The membership id and key id the sync names.
    fn as_named(&self) -> Option<(&str, u32)> {
        Some((self.member_id.as_str(), self.key.as_ref()?.key_id))
    }
}

fn grant(g: &GrantDto) -> Grant<'_> {
    Grant {
        envelope: &g.envelope,
        version: g.key_version,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use wirevault_core::crypto::{org, public_key_of, seal, service, team, vault as cv};
    use zeroize::Zeroizing;

    use super::*;
    use crate::keys::tests::{grant as wrap_grant, public, seal_item};

    const UID: &str = "u1";

    fn vault(
        id: &str,
        via: &str,
        org: Option<&str>,
        team: Option<&str>,
        key: &[u8; 32],
        parent: &[u8; 32],
        name: &str,
    ) -> Value {
        json!({
            "id": id,
            "name": seal(key, name.as_bytes(), &wirevault_core::crypto::aad::vault_name(id, 1)).unwrap(),
            "keyVersion": 1,
            "revision": 1,
            "role": "read",
            "grant": { "envelope": wrap_grant(key, parent, id, 1), "keyVersion": 1 },
            "orgId": org,
            "via": via,
            "teamId": team,
            "rotating": null,
            "data": false,
            "travelSafe": false
        })
    }

    fn item(id: &str, vault_id: &str, key: &[u8; 32], title: &str) -> Value {
        let (item_key, data) = seal_item(key, vault_id, 1, id, 1, title);
        json!({
            "id": id, "vaultId": vault_id, "itemKey": item_key, "itemKeyVersion": 1,
            "vaultKeyVersion": 1, "schemaVersion": 1, "data": data, "revision": 1,
            "deletedAt": null, "purgedAt": null, "updatedAt": "2026-12-14T00:00:00Z"
        })
    }

    /// The chain a web client builds, with core functions: account →
    /// membership → org key → team key → vault → item, and the shortcuts
    /// (private vault, member grant, org grant).
    #[test]
    fn a_full_chain_built_with_core_functions_opens_through_the_view() {
        let account = [0x01u8; 32];
        let membership = [0x02u8; 32];
        let org_key = [0x03u8; 32];
        let team_key = [0x04u8; 32];
        let foreign = [0x05u8; 32];
        let [
            private_vault,
            member_vault,
            team_vault,
            org_vault,
            other_vault,
        ] = [[0x11u8; 32], [0x12; 32], [0x13; 32], [0x14; 32], [0x15; 32]];
        let dto = json!({
            "orgs": [{
                "id": "o1", "name": "Acme", "slug": "acme", "role": "admin",
                "orgKey": {
                    "keyId": 1, "publicKey": public(&org_key), "stale": false,
                    "grant": { "envelope": org::wrap_org_key(&org_key, &public_key_of(&membership), "o1", 1, "m1").unwrap() }
                },
                "membership": {
                    "memberId": "m1",
                    "key": {
                        "keyId": 1, "publicKey": public(&membership),
                        "privateWrap": org::wrap_membership_key(&membership, &public_key_of(&account), UID, "o1", 1).unwrap(),
                        "recovery": null, "stale": false
                    }
                },
                "teams": [{
                    "id": "t1", "name": "Ops", "kind": "custom", "isMember": true,
                    "key": {
                        "keyId": 1, "publicKey": public(&team_key), "stale": false,
                        "grant": { "envelope": team::wrap_team_key(&team_key, &public_key_of(&membership), "t1", 1, "member", "m1").unwrap() },
                        "orgGrant": null
                    }
                }],
                "pendingKeyRequests": 0
            }],
            "vaults": [
                vault("v-private", "user", None, None, &private_vault, &account, "Private"),
                vault("v-member", "member", Some("o1"), None, &member_vault, &membership, "Shared"),
                vault("v-team", "team", Some("o1"), Some("t1"), &team_vault, &team_key, "Ops vault"),
                vault("v-org", "org", Some("o1"), None, &org_vault, &org_key, "Admin"),
                // Wrapped to a key this account does not hold: left out.
                vault("v-other", "member", Some("o1"), None, &other_vault, &foreign, "Hidden"),
                // A team that is not in this vault's org: left out.
                vault("v-wrong-org", "team", Some("o2"), Some("t1"), &team_vault, &team_key, "Moved"),
            ],
            "items": [
                item("i1", "v-private", &private_vault, "Mail"),
                item("i2", "v-member", &member_vault, "Wiki"),
                item("i3", "v-team", &team_vault, "Prod DB"),
                item("i4", "v-org", &org_vault, "Root"),
                item("i5", "v-other", &other_vault, "Secret"),
            ],
            "folders": [], "metas": [], "orgMetas": []
        });
        let unlocked = Unlocked::user(UID.into(), Zeroizing::new(account));
        let view = View::open(serde_json::from_value(dto).unwrap(), &unlocked);

        let names: Vec<_> = view
            .vaults()
            .iter()
            .map(|v| (v.id.as_str(), v.name.as_deref(), v.org_name.as_deref()))
            .collect();
        assert_eq!(
            names,
            [
                ("v-private", Some("Private"), None),
                ("v-member", Some("Shared"), Some("Acme")),
                ("v-team", Some("Ops vault"), Some("Acme")),
                ("v-org", Some("Admin"), Some("Acme")),
            ]
        );
        for (vault, id, title) in [
            ("v-private", "i1", "Mail"),
            ("v-member", "i2", "Wiki"),
            ("v-team", "i3", "Prod DB"),
            ("v-org", "i4", "Root"),
        ] {
            let ids: Vec<_> = view.items(vault).map(|i| i.id.as_str()).collect();
            assert_eq!(ids, [id]);
            assert_eq!(view.open_item(id).unwrap().title, title);
        }
        assert!(matches!(view.open_item("i5"), Err(Error::NotFound(_))));
        assert!(matches!(view.open_item("nope"), Err(Error::NotFound(_))));

        // The SSH agent keeps only its keys' items, vaults and vault keys.
        let mut view = view;
        view.retain_items(&["i3"]);
        assert_eq!(view.open_item("i3").unwrap().title, "Prod DB");
        assert!(matches!(view.open_item("i1"), Err(Error::NotFound(_))));
        let ids: Vec<_> = view.vaults().iter().map(|v| v.id.as_str()).collect();
        assert_eq!(ids, ["v-team"]);
        assert_eq!(view.keys.keys().collect::<Vec<_>>(), ["v-team"]);
    }

    /// T7's start: an automation account's key and its membership key wrap.
    #[test]
    fn an_automation_account_opens_its_read_only_vaults() {
        let account = [0x21u8; 32];
        let membership = [0x22u8; 32];
        let vault_key = [0x23u8; 32];
        let dto = json!({
            "orgs": [{
                "id": "o1", "name": "Acme", "orgKey": null,
                "membership": {
                    "memberId": "m9",
                    "key": {
                        "keyId": 1, "publicKey": public(&membership),
                        "privateWrap": service::wrap_service_membership_key(&membership, &public_key_of(&account), "o1", 1).unwrap()
                    }
                },
                "teams": []
            }],
            "vaults": [vault("v1", "member", Some("o1"), None, &vault_key, &membership, "CI")],
            "items": [item("i1", "v1", &vault_key, "Deploy key")]
        });
        let unlocked = Unlocked::service("sa1".into(), Zeroizing::new(account));
        let view = View::open(serde_json::from_value(dto).unwrap(), &unlocked);
        assert_eq!(view.vaults()[0].name.as_deref(), Some("CI"));
        assert_eq!(view.open_item("i1").unwrap().title, "Deploy key");
    }

    /// `suspended` as in `stores/items.ts`: only in the WireCloud mode; an
    /// org vault by its org's flag, a private one by `privateSuspended`.
    #[test]
    fn wirecloud_suspension_follows_the_web_apps_rule() {
        let account = [0x51u8; 32];
        let membership = [0x52u8; 32];
        let (private, shared) = ([0x53u8; 32], [0x54u8; 32]);
        let open = |wirecloud: Value, org_suspended: Value| {
            let dto = json!({
                "orgs": [{
                    "id": "o1", "name": "Acme", "orgKey": null, "teams": [],
                    "wirecloud": org_suspended,
                    "membership": { "memberId": "m1", "key": {
                        "keyId": 1, "publicKey": public(&membership),
                        "privateWrap": org::wrap_membership_key(&membership, &public_key_of(&account), UID, "o1", 1).unwrap()
                    }}
                }],
                "vaults": [
                    vault("v-private", "user", None, None, &private, &account, "Private"),
                    vault("v-org", "member", Some("o1"), None, &shared, &membership, "Shared"),
                ],
                "items": [],
                "wirecloud": wirecloud
            });
            let view = View::open(
                serde_json::from_value(dto).unwrap(),
                &Unlocked::user(UID.into(), Zeroizing::new(account)),
            );
            view.vaults()
                .iter()
                .map(|v| v.suspended)
                .collect::<Vec<_>>()
        };
        let org = |suspended: bool| json!({ "managed": true, "suspended": suspended });
        // Self-hosted: no `wirecloud`, never suspended.
        assert_eq!(open(Value::Null, Value::Null), [false, false]);
        assert_eq!(open(Value::Null, org(true)), [false, false]);
        let private_flag = |on: bool| json!({ "privateSuspended": on, "privateLimits": {} });
        assert_eq!(open(private_flag(true), org(false)), [true, false]);
        assert_eq!(open(private_flag(false), org(true)), [false, true]);
        // An org WireCloud does not manage: not suspended.
        assert_eq!(open(private_flag(false), Value::Null), [false, false]);
    }

    #[test]
    fn trashed_purged_and_data_vault_entries_stay_out() {
        let account = [0x31u8; 32];
        let key = [0x32u8; 32];
        let mut data_vault = vault("v-data", "user", None, None, &key, &account, "Templates");
        data_vault["data"] = json!(true);
        let mut trashed = item("i2", "v1", &key, "Old");
        trashed["deletedAt"] = json!("2026-12-01T00:00:00Z");
        let mut purged = item("i3", "v1", &key, "Gone");
        purged["purgedAt"] = json!("2026-12-01T00:00:00Z");
        let dto = json!({
            "orgs": [],
            "vaults": [vault("v1", "user", None, None, &key, &account, "Private"), data_vault],
            "items": [item("i1", "v1", &key, "Kept"), trashed, purged, item("i4", "v-data", &key, "Record")]
        });
        let view = View::open(
            serde_json::from_value(dto).unwrap(),
            &Unlocked::user(UID.into(), Zeroizing::new(account)),
        );
        assert_eq!(view.vaults().len(), 1);
        let ids: Vec<_> = view.items("v1").map(|i| i.id.as_str()).collect();
        assert_eq!(ids, ["i1"]);
        assert_eq!(view.items("v-data").count(), 0);
    }

    #[test]
    fn a_rotating_vault_reads_items_of_both_versions() {
        let account = [0x41u8; 32];
        let (old, new) = ([0x42u8; 32], [0x43u8; 32]);
        let mut v = vault("v1", "user", None, None, &new, &account, "Rotating");
        v["keyVersion"] = json!(2);
        v["name"] = json!(
            seal(
                &new,
                b"Rotating",
                &wirevault_core::crypto::aad::vault_name("v1", 2)
            )
            .unwrap()
        );
        v["grant"] = json!({ "envelope": wrap_grant(&new, &account, "v1", 2), "keyVersion": 2 });
        v["rotating"] = json!({
            "by": "u2", "heartbeatAt": "2026-12-14T00:00:00Z",
            "fromGrant": { "envelope": wrap_grant(&old, &account, "v1", 1), "keyVersion": 1 },
            "link": cv::seal_vault_key_link(&old, &new, "v1", 1, 2).unwrap()
        });
        let (ik, data) = seal_item(&new, "v1", 2, "i2", 1, "Rotated");
        let mut rotated = item("i2", "v1", &new, "x");
        rotated["itemKey"] = json!(ik);
        rotated["data"] = json!(data);
        rotated["vaultKeyVersion"] = json!(2);
        let dto = json!({
            "orgs": [], "vaults": [v],
            "items": [item("i1", "v1", &old, "Not yet"), rotated]
        });
        let dto_text = dto.to_string();
        let view = View::open(
            serde_json::from_value(dto).unwrap(),
            &Unlocked::user(UID.into(), Zeroizing::new(account)),
        );
        assert_eq!(view.vaults()[0].name.as_deref(), Some("Rotating"));
        assert_eq!(view.open_item("i1").unwrap().title, "Not yet");
        assert_eq!(view.open_item("i2").unwrap().title, "Rotated");
        // New content goes under the linked new key only.
        assert_eq!(view.write_key("v1").map(|(v, k)| (v, *k)), Some((2, new)));

        // Without the link: readable as far as the old key goes, not writable.
        let mut dto: Value = serde_json::from_str(&dto_text).unwrap();
        dto["vaults"][0]["rotating"]["link"] = Value::Null;
        let view = View::open(
            serde_json::from_value(dto).unwrap(),
            &Unlocked::user(UID.into(), Zeroizing::new(account)),
        );
        assert_eq!(view.open_item("i1").unwrap().title, "Not yet");
        assert!(view.write_key("v1").is_none());
    }

    /// Items shared with the account open through their grants: to the own
    /// membership key, a team key and the account key, each only from the
    /// sender key the key routes list. A grant from another key, from the
    /// wrong kind of sender or to a key the sync does not name stays closed;
    /// a service account opens none.
    #[test]
    fn shared_items_open_from_the_listed_sender_only() {
        use wirevault_core::crypto::grant::wrap_item_grant;

        let account = [0x61u8; 32];
        let membership = [0x62u8; 32];
        let team_key = [0x63u8; 32];
        let sharer = [0x64u8; 32];
        let owner = [0x65u8; 32];
        let forger = [0x66u8; 32];
        let item_key = [0x67u8; 32];
        let shared = |id: &str, org: Option<&str>, to: &[u8; 32], from: &[u8; 32], grant: Value| {
            let mut it = wirevault_core::item::new_item("login").unwrap();
            it.title = format!("Title {id}");
            let json = wirevault_core::item::to_json(&it).unwrap();
            let mut grant = grant;
            grant["envelope"] =
                json!(wrap_item_grant(&item_key, from, &public_key_of(to), id, 1).unwrap());
            json!({
                "id": id, "vaultId": "v-owner", "itemKey": null, "itemKeyVersion": 1,
                "vaultKeyVersion": 1, "schemaVersion": cv::ITEM_SCHEMA_VERSION,
                "data": cv::seal_item_blob(&item_key, id, 1, &json).unwrap(),
                "revision": 1, "deletedAt": null, "purgedAt": null,
                "orgId": org, "role": "read", "grants": [grant]
            })
        };
        let g = |grantee: &str, id: &str, sender: &str, by: &str| {
            json!({
                "id": "g", "granteeType": grantee, "granteeId": id, "granteeKeyId": 1,
                "keyVersion": 1, "role": "read", "senderType": sender, "senderKeyId": 1, "createdBy": by
            })
        };
        let dto = json!({
            "orgs": [{
                "id": "o1", "name": "Acme", "orgKey": null,
                "membership": { "memberId": "m1", "key": {
                    "keyId": 1, "publicKey": public(&membership),
                    "privateWrap": org::wrap_membership_key(&membership, &public_key_of(&account), UID, "o1", 1).unwrap()
                }},
                "teams": [{ "id": "t1", "key": {
                    "keyId": 1, "publicKey": public(&team_key),
                    "grant": { "envelope": team::wrap_team_key(&team_key, &public_key_of(&membership), "t1", 1, "member", "m1").unwrap() }
                }}]
            }],
            "vaults": [], "items": [],
            "shared": [
                shared("s-member", Some("o1"), &membership, &sharer, g("member", "m1", "member", "u2")),
                shared("s-team", Some("o1"), &team_key, &sharer, g("team", "t1", "member", "u2")),
                shared("s-user", None, &account, &owner, g("user", UID, "user", "u3")),
                // Wrapped by someone else than the listed u2.
                shared("s-forged", Some("o1"), &membership, &forger, g("member", "m1", "member", "u2")),
                // A member sender on an item of a private vault.
                shared("s-kind", None, &account, &sharer, g("user", UID, "member", "u2")),
                // To a membership key id the sync does not name.
                shared("s-old", Some("o1"), &membership, &sharer, {
                    let mut grant = g("member", "m1", "member", "u2");
                    grant["granteeKeyId"] = json!(2);
                    grant
                }),
            ]
        });
        let text = dto.to_string();
        let senders = Senders {
            members: [(("o1".into(), "u2".into()), (1, public_key_of(&sharer)))].into(),
            people: [("u3".into(), (1, public_key_of(&owner)))].into(),
        };
        let view = View::open_with(
            serde_json::from_value(dto).unwrap(),
            &Unlocked::user(UID.into(), Zeroizing::new(account)),
            &senders,
        );
        let vaults: Vec<_> = view
            .vaults()
            .iter()
            .map(|v| (v.id.as_str(), v.role.as_str()))
            .collect();
        assert_eq!(vaults, [(SHARED, "read")]);
        assert!(view.write_key(SHARED).is_none());
        let ids: Vec<_> = view.items(SHARED).map(|i| i.id.as_str()).collect();
        assert_eq!(ids, ["s-member", "s-team", "s-user"]);
        for id in ids {
            assert_eq!(view.open_item(id).unwrap().title, format!("Title {id}"));
            let dto = view.item(id).unwrap();
            assert_eq!(*view.open_item_key(dto).unwrap(), item_key);
        }
        // Not in the vault the server names.
        assert_eq!(view.items("v-owner").count(), 0);
        assert!(matches!(
            view.open_item("s-forged"),
            Err(Error::NotFound(_))
        ));

        // A service account: no grant opens, no pseudo-vault.
        let view = View::open_with(
            serde_json::from_str(&text).unwrap(),
            &Unlocked::service(UID.into(), Zeroizing::new(account)),
            &senders,
        );
        assert!(view.vaults().is_empty());
        assert_eq!(view.items(SHARED).count(), 0);
    }
}
