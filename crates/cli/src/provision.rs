//! What the provisioner confirms: `team_key` requests, with a team key it
//! opened itself through its own chain (account key, membership key, its own
//! team key wrap), wrapped to the membership key the request names.

use std::collections::HashMap;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use wirevault_core::crypto::org::{fingerprint, unwrap_membership_key, wrap_membership_key};
use wirevault_core::crypto::team::{unwrap_team_key, wrap_team_key};
use wirevault_core::crypto::{KeyPair, Secret32, generate_key_pair, public_key_of};

use crate::api::{Client, Error, KeyRequest, MembershipKey, decode32};
use crate::keyfile::KeyFile;

/// The provisioner's own wrap of a team key, as the sync lists it.
pub struct TeamGrant {
    pub team_id: String,
    pub key_id: u32,
    pub public_key: String,
    pub envelope: String,
}

/// The provisioner's opened membership key and its team key wraps.
pub struct OwnKeys {
    pub org_id: String,
    pub member_id: String,
    pub membership: Secret32,
    pub teams: Vec<TeamGrant>,
}

#[cfg(test)]
thread_local! {
    // How many team keys `confirm` unwrapped.
    static OPENS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// The envelopes for the `team_key` requests whose team key `own` opens, as
/// `(request id, envelope)`. Anything else is skipped, to be tried again.
pub fn confirm(requests: &[KeyRequest], own: &OwnKeys) -> Vec<(String, String)> {
    let mut opened: HashMap<(&str, u32), Option<Secret32>> = HashMap::new();
    let mut out = Vec::new();
    for request in requests {
        let (Some(team), Some(member)) = (&request.team, &request.member) else {
            continue;
        };
        if request.kind != "team_key"
            || request.org_id != own.org_id
            || request.key_id != team.key_id
        {
            continue;
        }
        let key = opened
            .entry((&team.id, team.key_id))
            .or_insert_with(|| open_team_key(own, &team.id, team.key_id, &team.public_key));
        let (Some(key), Some(to)) = (key, decode32(&member.key.public_key)) else {
            continue;
        };
        if let Ok(envelope) =
            wrap_team_key(key, &to, &team.id, team.key_id, "member", &member.member_id)
        {
            out.push((request.id.clone(), envelope));
        }
    }
    out
}

/// The team key from the own wrap, only in the version and with the public
/// key the request names.
fn open_team_key(own: &OwnKeys, team_id: &str, key_id: u32, public_key: &str) -> Option<Secret32> {
    let grant = own
        .teams
        .iter()
        .find(|g| g.team_id == team_id && g.key_id == key_id && g.public_key == public_key)?;
    #[cfg(test)]
    OPENS.with(|n| n.set(n.get() + 1));
    let key = unwrap_team_key(
        &grant.envelope,
        &own.membership,
        team_id,
        key_id,
        "member",
        &own.member_id,
    )
    .ok()?;
    (B64.encode(public_key_of(&key)) == public_key).then_some(key)
}

/// Whether a `team_key` request names a team key the provisioner has no own
/// wrap of yet: a sync may bring it.
pub fn needs_sync(requests: &[KeyRequest], own: &OwnKeys) -> bool {
    requests.iter().any(|r| {
        r.kind == "team_key"
            && r.team.as_ref().is_some_and(|t| {
                !own.teams
                    .iter()
                    .any(|g| g.team_id == t.id && g.key_id == t.key_id)
            })
    })
}

/// The own membership key from its wrap to the account key, checked against
/// its public key.
fn open_membership_key(key: &MembershipKey, file: &KeyFile) -> Result<Secret32, Error> {
    let private = unwrap_membership_key(
        &key.private_wrap,
        &file.private_key,
        &file.user_id,
        &file.org_id,
        key.key_id,
    )
    .map_err(|_| Error::Other("the own membership key does not open".into()))?;
    if B64.encode(public_key_of(&private)) != key.public_key {
        return Err(Error::Other(
            "the own membership key does not match its public key".into(),
        ));
    }
    Ok(private)
}

/// A new membership key (`keyId` 1) and its private half wrapped to the own
/// account public key, never to one from the server.
fn new_membership_key(file: &KeyFile) -> Result<(KeyPair, String), Error> {
    let pair =
        generate_key_pair().map_err(|_| Error::Other("cannot create a membership key".into()))?;
    let wrap = wrap_membership_key(
        &pair.private,
        &public_key_of(&file.private_key),
        &file.user_id,
        &file.org_id,
        1,
    )
    .map_err(|_| Error::Other("cannot wrap the membership key".into()))?;
    Ok((pair, wrap))
}

/// Opens the own membership key from the sync, or creates it (`keyId` 1,
/// wrapped to the own account public key) if the sync shows none and prints
/// its fingerprint, for the admin to compare with the org settings.
pub fn ensure_membership_key(client: &mut Client, file: &KeyFile) -> Result<OwnKeys, Error> {
    let org = client
        .sync()?
        .orgs
        .into_iter()
        .find(|o| o.id == file.org_id)
        .ok_or_else(|| {
            Error::Other("the provisioner is not a member of its organisation".into())
        })?;
    let membership = match &org.membership.key {
        Some(key) => open_membership_key(key, file)?,
        None => {
            let (pair, wrap) = new_membership_key(file)?;
            client.put_membership_key(&file.org_id, 1, &B64.encode(pair.public), &wrap)?;
            println!("created membership key org={}", file.org_id);
            println!("membership key fingerprint {}", fingerprint(&pair.public));
            pair.private
        }
    };
    let teams = org
        .teams
        .into_iter()
        .filter_map(|t| {
            let key = t.key?;
            Some(TeamGrant {
                team_id: t.id,
                key_id: key.key_id,
                public_key: key.public_key,
                envelope: key.grant?.envelope,
            })
        })
        .collect();
    Ok(OwnKeys {
        org_id: org.id,
        member_id: org.membership.member_id,
        membership,
        teams,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use zeroize::Zeroizing;

    fn key_file() -> KeyFile {
        KeyFile {
            version: 1,
            server: "https://vault.example".into(),
            user_id: "u1".into(),
            org_id: "o1".into(),
            member_id: "pm".into(),
            api_token: "wvapi_x".into(),
            private_key: generate_key_pair().unwrap().private,
        }
    }

    #[test]
    fn the_new_membership_key_opens_with_the_account_key_under_its_aad() {
        let file = key_file();
        let (pair, wrap) = new_membership_key(&file).ok().unwrap();
        let opened = unwrap_membership_key(&wrap, &file.private_key, "u1", "o1", 1).unwrap();
        assert_eq!(*opened, *pair.private);
    }

    #[test]
    fn opens_the_own_membership_key_and_checks_its_public_key() {
        let file = key_file();
        let pair = generate_key_pair().unwrap();
        let account = public_key_of(&file.private_key);
        let key = |public: [u8; 32]| MembershipKey {
            key_id: 3,
            public_key: B64.encode(public),
            private_wrap: wrap_membership_key(&pair.private, &account, "u1", "o1", 3).unwrap(),
        };
        let opened = open_membership_key(&key(pair.public), &file).ok().unwrap();
        assert_eq!(*opened, *pair.private);
        assert!(open_membership_key(&key([5; 32]), &file).is_err());
        let other = KeyFile {
            private_key: Zeroizing::new([9; 32]),
            ..key_file()
        };
        assert!(open_membership_key(&key(pair.public), &other).is_err());
    }

    struct Fixture {
        own: OwnKeys,
        team: KeyPair,
        member: KeyPair,
    }

    fn fixture() -> Fixture {
        let membership = generate_key_pair().unwrap();
        let team = generate_key_pair().unwrap();
        let envelope =
            wrap_team_key(&team.private, &membership.public, "t1", 1, "member", "pm").unwrap();
        Fixture {
            own: OwnKeys {
                org_id: "o1".into(),
                member_id: "pm".into(),
                membership: membership.private,
                teams: vec![TeamGrant {
                    team_id: "t1".into(),
                    key_id: 1,
                    public_key: B64.encode(team.public),
                    envelope,
                }],
            },
            team,
            member: generate_key_pair().unwrap(),
        }
    }

    fn request(f: &Fixture, id: &str, kind: &str, key_id: u32) -> KeyRequest {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "orgId": "o1",
            "kind": kind,
            "keyId": key_id,
            "member": {
                "memberId": "m2",
                "userId": "u2",
                "name": "Member",
                "key": { "keyId": 1, "publicKey": B64.encode(f.member.public) },
            },
            "team": { "id": "t1", "keyId": key_id, "publicKey": B64.encode(f.team.public) },
            "org": { "keyId": 1, "publicKey": B64.encode([9u8; 32]) },
        }))
        .unwrap()
    }

    #[test]
    fn the_envelope_opens_with_the_members_membership_key() {
        let f = fixture();
        let out = confirm(&[request(&f, "r1", "team_key", 1)], &f.own);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].0, "r1");
        let opened =
            unwrap_team_key(&out[0].1, &f.member.private, "t1", 1, "member", "m2").unwrap();
        assert_eq!(*opened, *f.team.private);
    }

    #[test]
    fn org_key_and_team_org_requests_are_skipped() {
        let f = fixture();
        let requests = [
            request(&f, "r1", "org_key", 1),
            request(&f, "r2", "team_org", 1),
        ];
        assert!(confirm(&requests, &f.own).is_empty());
    }

    #[test]
    fn skips_a_request_whose_team_key_it_cannot_open() {
        let f = fixture();
        assert!(confirm(&[request(&f, "r1", "team_key", 2)], &f.own).is_empty());
    }

    #[test]
    fn a_team_key_without_an_own_wrap_needs_a_sync() {
        let f = fixture();
        assert!(!needs_sync(&[request(&f, "r1", "team_key", 1)], &f.own));
        assert!(needs_sync(&[request(&f, "r1", "team_key", 2)], &f.own));
        assert!(!needs_sync(&[request(&f, "r1", "team_org", 2)], &f.own));
    }

    #[test]
    fn two_requests_for_one_team_open_its_key_once() {
        let f = fixture();
        OPENS.with(|n| n.set(0));
        let out = confirm(
            &[
                request(&f, "r1", "team_key", 1),
                request(&f, "r2", "team_key", 1),
            ],
            &f.own,
        );
        assert_eq!(out.len(), 2);
        assert_eq!(OPENS.with(|n| n.get()), 1);
    }
}
