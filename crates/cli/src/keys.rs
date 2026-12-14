//! The key chain of `packages/client` in Rust, link by link: account key →
//! membership key (per org) → org key / team keys → vault keys → item keys →
//! item. Each link is a call of `wirevault-core`, as the TS clients make it
//! through `core-wasm`; where the server names a public key, the opened
//! private key must match it (`openKey` in `stores/orgs.ts`).
//!
//! The chain starts at an [`Unlocked`] account: a user's (master password,
//! `unlock`) or an automation account's (its service token, T7), which differ
//! only in the AAD of their membership key wraps.

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use serde::Deserialize;
use wirevault_core::CoreError;
use wirevault_core::account::{self, SecretWrap, WrapKind};
use wirevault_core::crypto::service::unwrap_service_membership_key;
use wirevault_core::crypto::vault as cv;
use wirevault_core::crypto::{KdfParams, Secret32, org, public_key_of, team};
use wirevault_core::item::{self, Item};

use crate::api::{Error, decode32};

/// How the account's membership keys are wrapped to its account key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountKind {
    /// `wirevault/membership-key/v1`, bound to the user id.
    User,
    /// `wirevault/service-membership-key/v1`, without the user id (the
    /// creating client wraps it before the server assigns one).
    Service,
}

/// An opened account: the private account key in memory, wiped on drop
/// (`Secret32` is `Zeroizing`). Every command that reads vaults starts here.
pub struct Unlocked {
    key: Secret32,
    user_id: String,
    kind: AccountKind,
}

impl Unlocked {
    /// A user's account key (from `unlock` or the session file).
    pub fn user(user_id: String, key: Secret32) -> Self {
        Unlocked {
            key,
            user_id,
            kind: AccountKind::User,
        }
    }

    /// An automation account's key (from its service token).
    pub fn service(user_id: String, key: Secret32) -> Self {
        Unlocked {
            key,
            user_id,
            kind: AccountKind::Service,
        }
    }

    pub fn key(&self) -> &[u8; 32] {
        &self.key
    }

    #[allow(dead_code)] // for T8–T12
    pub fn user_id(&self) -> &str {
        &self.user_id
    }

    #[allow(dead_code)] // for T10: writing only in standalone mode
    pub fn kind(&self) -> AccountKind {
        self.kind
    }

    /// The membership key of `org_id` from its `privateWrap`, checked
    /// against the public key the server names (standard base64).
    pub fn open_membership_key(
        &self,
        org_id: &str,
        key_id: u32,
        envelope: &str,
        public_key: &str,
    ) -> Result<Secret32, CoreError> {
        let key = match self.kind {
            AccountKind::User => {
                org::unwrap_membership_key(envelope, &self.key, &self.user_id, org_id, key_id)
            }
            AccountKind::Service => {
                unwrap_service_membership_key(envelope, &self.key, org_id, key_id)
            }
        }?;
        checked(key, public_key)
    }
}

/// `key` if its public half is `public_key` (standard base64), else
/// `KeyMismatch`: a server cannot slip in a key of its own.
fn checked(key: Secret32, public_key: &str) -> Result<Secret32, CoreError> {
    match decode32(public_key) {
        Some(expected) if public_key_of(&key) == expected => Ok(key),
        _ => Err(CoreError::KeyMismatch),
    }
}

/// `GET /api/v1/keys/me`, as far as `unlock` needs it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MyKeys {
    pub key_id: u32,
    pub public_key: String,
    pub wraps: Vec<StoredWrap>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredWrap {
    #[serde(rename = "type")]
    pub kind: String,
    pub kdf_salt: String,
    pub kdf_params: KdfParams,
    pub envelope: String,
}

/// The first link: the account key from the master password (Argon2id with
/// the stored parameters, checked against the account's public key).
pub fn open_account(user_id: &str, keys: &MyKeys, password: &str) -> Result<Secret32, Error> {
    let wrap = keys
        .wraps
        .iter()
        .find(|w| w.kind == "password")
        .ok_or_else(|| {
            Error::Other("the account has no master password yet; set it up in the web app".into())
        })?;
    let unexpected = || Error::Other("unexpected answer from /api/v1/keys/me".into());
    let kdf_salt: [u8; 16] = B64
        .decode(&wrap.kdf_salt)
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or_else(unexpected)?;
    let public = decode32(&keys.public_key).ok_or_else(unexpected)?;
    let wrap = SecretWrap {
        kdf_salt,
        kdf_params: wrap.kdf_params,
        envelope: wrap.envelope.clone(),
    };
    account::unlock(
        user_id,
        keys.key_id,
        WrapKind::Password,
        password,
        &wrap,
        &public,
    )
    .map_err(|e| {
        Error::Other(
            match e {
                CoreError::Decrypt => "wrong master password",
                CoreError::KdfParams => "the server sent invalid key derivation parameters",
                CoreError::KeyMismatch => "the stored key does not match the account's public key",
                _ => "the account key does not open",
            }
            .into(),
        )
    })
}

/// The org key from its grant to the own membership key (owners and admins).
pub fn open_org_key(
    membership: &[u8; 32],
    org_id: &str,
    key_id: u32,
    member_id: &str,
    envelope: &str,
    public_key: &str,
) -> Result<Secret32, CoreError> {
    checked(
        org::unwrap_org_key(envelope, membership, org_id, key_id, member_id)?,
        public_key,
    )
}

/// A team key through one path: `via` `member` (to the membership key,
/// `grantee_id` the member id) or `org` (to the org key, the org id).
pub fn open_team_key(
    parent: &[u8; 32],
    team_id: &str,
    key_id: u32,
    via: &str,
    grantee_id: &str,
    envelope: &str,
    public_key: &str,
) -> Result<Secret32, CoreError> {
    checked(
        team::unwrap_team_key(envelope, parent, team_id, key_id, via, grantee_id)?,
        public_key,
    )
}

/// A vault key wrapped to some key of the chain, at `version`.
pub struct Grant<'a> {
    pub envelope: &'a str,
    pub version: u32,
}

/// The keys of a vault by version: the grant's, and while a rotation to
/// `version` runs, the old one for the items not rotated yet. The new key of
/// a rotation counts only from the link sealed under the old one; a grant of
/// the new version that opens to another key refuses the vault
/// (`KeyMismatch`). See `openVaultKeys` in `stores/items.ts`.
pub fn open_vault_keys(
    parent: &[u8; 32],
    vault_id: &str,
    version: u32,
    grant: &Grant,
    from: Option<&Grant>,
    link: Option<&str>,
) -> Result<Vec<(u32, Secret32)>, CoreError> {
    let unwrap = |g: &Grant| cv::unwrap_vault_key(g.envelope, parent, vault_id, g.version);
    let plain = || Ok(vec![(grant.version, unwrap(grant)?)]);
    let Some(from) = from.filter(|f| f.version != version) else {
        return plain();
    };
    // Items not rotated yet stay unreadable.
    let Ok(old) = unwrap(from) else {
        return plain();
    };
    let linked =
        link.and_then(|l| cv::open_vault_key_link(&old, l, vault_id, from.version, version).ok());
    let Some(new) = linked else {
        // No link that opens: only the old key; the new-version grant could
        // be a key of the server's.
        return Ok(vec![(from.version, old)]);
    };
    if grant.version == version
        && let Ok(granted) = unwrap(grant)
        && *granted != *new
    {
        return Err(CoreError::KeyMismatch);
    }
    Ok(vec![(version, new), (from.version, old)])
}

/// An item as stored: its key sealed with the vault key, its blob with the
/// item key.
pub struct Sealed<'a> {
    pub id: &'a str,
    pub vault_id: &'a str,
    pub vault_key_version: u32,
    pub item_key: &'a str,
    pub item_key_version: u32,
    pub schema_version: u32,
    pub data: &'a str,
}

/// The last two links: item key, then the item.
pub fn open_item(vault_key: &[u8; 32], sealed: &Sealed) -> Result<Item, CoreError> {
    let item_key = cv::open_item_key(
        vault_key,
        sealed.item_key,
        sealed.vault_id,
        sealed.vault_key_version,
    )?;
    let json = cv::open_item_blob(
        &item_key,
        sealed.data,
        sealed.id,
        sealed.item_key_version,
        sealed.schema_version,
    )?;
    item::parse(&json)
}

#[cfg(test)]
pub mod tests {
    use serde_json::Value;
    use wirevault_core::crypto::{aad, testing};
    use zeroize::Zeroizing;

    use super::*;

    pub fn vectors(name: &str) -> Value {
        let text = match name {
            "crypto-v1" => include_str!("../../core/tests/vectors/crypto-v1.json"),
            "org" => include_str!("../../core/tests/vectors/org.json"),
            "team" => include_str!("../../core/tests/vectors/team.json"),
            "vault-link" => include_str!("../../core/tests/vectors/vault-link.json"),
            "service-token" => include_str!("../../core/tests/vectors/service-token.json"),
            _ => unreachable!(),
        };
        serde_json::from_str(text).unwrap()
    }

    pub fn arr(v: &Value, k: &str) -> [u8; 32] {
        hex::decode(v[k].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap()
    }

    fn s<'a>(v: &'a Value, k: &str) -> &'a str {
        v[k].as_str().unwrap()
    }

    fn n(v: &Value, k: &str) -> u32 {
        v[k].as_u64().unwrap() as u32
    }

    pub fn public(private: &[u8; 32]) -> String {
        B64.encode(public_key_of(private))
    }

    #[test]
    fn link_account_key_from_the_master_password() {
        let v = &vectors("crypto-v1")["account"][0];
        let mut salt = [0u8; 16];
        salt.copy_from_slice(&hex::decode(s(v, "salt_hex")).unwrap());
        let keys = |password_kind: &str| MyKeys {
            key_id: n(v, "key_id"),
            public_key: B64.encode(hex::decode(s(v, "public_key_hex")).unwrap()),
            wraps: vec![StoredWrap {
                kind: password_kind.into(),
                kdf_salt: B64.encode(salt),
                kdf_params: KdfParams {
                    m: n(v, "m"),
                    t: n(v, "t"),
                    p: n(v, "p"),
                },
                envelope: s(v, "envelope").into(),
            }],
        };
        let key = open_account(s(v, "user_id"), &keys("password"), s(v, "password")).unwrap();
        assert_eq!(*key, arr(v, "private_key_hex"));
        let wrong = open_account(s(v, "user_id"), &keys("password"), "wrong").unwrap_err();
        assert_eq!(wrong.to_string(), "wrong master password");
        // Only the password wrap counts, not a recovery code's.
        assert!(open_account(s(v, "user_id"), &keys("recovery_code"), s(v, "password")).is_err());
    }

    #[test]
    fn link_membership_key_of_a_user() {
        let c = &vectors("org")["membership_key"];
        let membership = arr(c, "membership_private_hex");
        let unlocked = Unlocked::user(
            s(c, "user_id").into(),
            Zeroizing::new(arr(c, "user_private_hex")),
        );
        let opened = unlocked
            .open_membership_key(
                s(c, "org_id"),
                n(c, "key_id"),
                s(c, "envelope"),
                &public(&membership),
            )
            .unwrap();
        assert_eq!(*opened, membership);
        // Another public key than the server names: refused.
        assert_eq!(
            unlocked
                .open_membership_key(
                    s(c, "org_id"),
                    n(c, "key_id"),
                    s(c, "envelope"),
                    &public(&[9; 32])
                )
                .unwrap_err(),
            CoreError::KeyMismatch
        );
        // Another account: the AAD binds the user id.
        let other = Unlocked::user("u2".into(), Zeroizing::new(arr(c, "user_private_hex")));
        assert!(
            other
                .open_membership_key(
                    s(c, "org_id"),
                    n(c, "key_id"),
                    s(c, "envelope"),
                    &public(&membership)
                )
                .is_err()
        );
    }

    #[test]
    fn link_membership_key_of_an_automation_account() {
        let v = vectors("service-token");
        let t = &v["tokens"][0];
        let (_, wrap_key) =
            wirevault_core::crypto::service::service_token_keys(&arr(t, "secret_hex"));
        let account = wirevault_core::crypto::service::open_service_key(
            s(t, "envelope"),
            &wrap_key,
            s(t, "token_id"),
        )
        .unwrap();
        assert_eq!(*account, arr(t, "key_hex"));
        let a = &v["aad"][0];
        let bound = aad::service_membership_key(s(a, "org_id"), n(a, "key_id"));
        assert_eq!(hex::encode(&bound), s(a, "service_membership_key_hex"));
        let membership = [0x42u8; 32];
        let envelope = testing::wrap_with(
            &membership,
            &public_key_of(&account),
            &[0x11; 32],
            &[0x22; 24],
            &bound,
        );
        let unlocked = Unlocked::service("sa1".into(), account);
        let opened = unlocked
            .open_membership_key(
                s(a, "org_id"),
                n(a, "key_id"),
                &envelope,
                &public(&membership),
            )
            .unwrap();
        assert_eq!(*opened, membership);
        // The user domain does not open it.
        let as_user = Unlocked::user("sa1".into(), Zeroizing::new(arr(t, "key_hex")));
        assert!(
            as_user
                .open_membership_key(
                    s(a, "org_id"),
                    n(a, "key_id"),
                    &envelope,
                    &public(&membership)
                )
                .is_err()
        );
    }

    #[test]
    fn link_org_key() {
        let v = vectors("org");
        let membership = arr(&v["membership_key"], "membership_private_hex");
        let c = &v["org_key"];
        let org_private = arr(c, "org_private_hex");
        let opened = open_org_key(
            &membership,
            s(c, "org_id"),
            n(c, "key_id"),
            s(c, "member_id"),
            s(c, "envelope"),
            &public(&org_private),
        )
        .unwrap();
        assert_eq!(*opened, org_private);
        assert_eq!(
            open_org_key(
                &membership,
                s(c, "org_id"),
                n(c, "key_id"),
                s(c, "member_id"),
                s(c, "envelope"),
                &public(&membership),
            )
            .unwrap_err(),
            CoreError::KeyMismatch
        );
    }

    #[test]
    fn link_team_key_through_both_paths() {
        let v = vectors("team");
        for path in ["member", "org"] {
            let c = &v[path];
            let team_private = arr(c, "team_private_hex");
            let opened = open_team_key(
                &arr(c, "grantee_private_hex"),
                s(c, "team_id"),
                n(c, "key_id"),
                s(c, "grantee_type"),
                s(c, "grantee_id"),
                s(c, "envelope"),
                &public(&team_private),
            )
            .unwrap();
            assert_eq!(*opened, team_private, "{path}");
        }
        // A grant to the membership key does not open as one to the org key.
        let c = &v["member"];
        assert!(
            open_team_key(
                &arr(c, "grantee_private_hex"),
                s(c, "team_id"),
                n(c, "key_id"),
                "org",
                s(c, "grantee_id"),
                s(c, "envelope"),
                &public(&arr(c, "team_private_hex")),
            )
            .is_err()
        );
    }

    /// A vault key grant as a client writes it (the AAD checked against the
    /// vector).
    pub fn grant(vault_key: &[u8; 32], parent: &[u8; 32], vault_id: &str, version: u32) -> String {
        testing::wrap_with(
            vault_key,
            &public_key_of(parent),
            &[0x31; 32],
            &[0x32; 24],
            &aad::vault_key(vault_id, version),
        )
    }

    #[test]
    fn link_vault_key() {
        let a = &vectors("crypto-v1")["aad"]["vault_key"][0];
        let (vault_id, version) = (s(a, "vault_id"), n(a, "version"));
        assert_eq!(hex::encode(aad::vault_key(vault_id, version)), s(a, "hex"));
        let parent = [0x51u8; 32];
        let vault_key = [0x52u8; 32];
        let envelope = grant(&vault_key, &parent, vault_id, version);
        let keys = open_vault_keys(
            &parent,
            vault_id,
            version,
            &Grant {
                envelope: &envelope,
                version,
            },
            None,
            None,
        )
        .unwrap();
        assert_eq!(keys.len(), 1);
        assert_eq!((keys[0].0, *keys[0].1), (version, vault_key));
        // Another vault or version: does not open.
        assert!(
            open_vault_keys(
                &parent,
                "v2",
                version,
                &Grant {
                    envelope: &envelope,
                    version
                },
                None,
                None
            )
            .is_err()
        );
    }

    #[test]
    fn link_vault_key_during_a_rotation() {
        let c = vectors("vault-link");
        let (vault_id, from_v, to_v) = (
            s(&c, "vault_id"),
            n(&c, "from_version"),
            n(&c, "to_version"),
        );
        let (old, new) = (arr(&c, "old_key_hex"), arr(&c, "new_key_hex"));
        let parent = [0x61u8; 32];
        let from_grant = grant(&old, &parent, vault_id, from_v);
        let new_grant = grant(&new, &parent, vault_id, to_v);
        let from = Grant {
            envelope: &from_grant,
            version: from_v,
        };
        let open = |grant: &Grant, link: Option<&str>| {
            open_vault_keys(&parent, vault_id, to_v, grant, Some(&from), link)
        };
        let new_ref = Grant {
            envelope: &new_grant,
            version: to_v,
        };
        // With the link: the new key from it and the old one.
        let keys = open(&new_ref, Some(s(&c, "envelope"))).unwrap();
        let versions: Vec<_> = keys.iter().map(|(v, k)| (*v, **k)).collect();
        assert_eq!(versions, [(to_v, new), (from_v, old)]);
        // Without a link: only the old key, the new grant is not trusted.
        let keys = open(&new_ref, None).unwrap();
        let versions: Vec<_> = keys.iter().map(|(v, k)| (*v, **k)).collect();
        assert_eq!(versions, [(from_v, old)]);
        // A new-version grant that opens to another key than the link.
        let planted = grant(&[0x99; 32], &parent, vault_id, to_v);
        let planted = Grant {
            envelope: &planted,
            version: to_v,
        };
        assert_eq!(
            open(&planted, Some(s(&c, "envelope"))).unwrap_err(),
            CoreError::KeyMismatch
        );
    }

    /// An item sealed as a client seals it (AADs checked against the vectors).
    pub fn seal_item(
        vault_key: &[u8; 32],
        vault_id: &str,
        vault_version: u32,
        item_id: &str,
        item_key_version: u32,
        title: &str,
    ) -> (String, String) {
        let item_key = [0x71u8; 32];
        let sealed_key = testing::seal_with_nonce(
            vault_key,
            &[0x72; 24],
            &item_key,
            &aad::item_key(vault_id, vault_version),
        );
        let mut item = item::new_item("login").unwrap();
        item.title = title.into();
        let json = item::to_json(&item).unwrap();
        let data = testing::seal_with_nonce(
            &item_key,
            &[0x73; 24],
            &json,
            &aad::item_blob(item_id, item_key_version, cv::ITEM_SCHEMA_VERSION),
        );
        (sealed_key, data)
    }

    #[test]
    fn link_item_key_and_item() {
        let v = vectors("crypto-v1");
        let ak = &v["aad"]["item_key"][0];
        let ab = &v["aad"]["item_blob"][0];
        let (vault_id, vault_version) = (s(ak, "vault_id"), n(ak, "vault_key_version"));
        let (item_id, item_version) = (s(ab, "item_id"), n(ab, "item_key_version"));
        assert_eq!(
            hex::encode(aad::item_key(vault_id, vault_version)),
            s(ak, "hex")
        );
        assert_eq!(
            hex::encode(aad::item_blob(
                item_id,
                item_version,
                n(ab, "schema_version")
            )),
            s(ab, "hex")
        );
        let vault_key = [0x52u8; 32];
        let (item_key, data) = seal_item(
            &vault_key,
            vault_id,
            vault_version,
            item_id,
            item_version,
            "Mail",
        );
        let sealed = Sealed {
            id: item_id,
            vault_id,
            vault_key_version: vault_version,
            item_key: &item_key,
            item_key_version: item_version,
            schema_version: n(ab, "schema_version"),
            data: &data,
        };
        assert_eq!(open_item(&vault_key, &sealed).unwrap().title, "Mail");
        // Moved to another item id: does not open.
        let moved = Sealed { id: "i2", ..sealed };
        assert_eq!(
            open_item(&vault_key, &moved).unwrap_err(),
            CoreError::Decrypt
        );
    }
}
