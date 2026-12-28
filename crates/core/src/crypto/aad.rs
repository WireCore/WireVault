//! AAD encoding: `domain || 0x00 || for each field: u32 BE length || bytes`.
//! Numbers are u32 big-endian (4 bytes).

use super::block::BlockKind;
use crate::account::WrapKind;

fn encode(domain: &str, fields: &[&[u8]]) -> Vec<u8> {
    let mut out = domain.as_bytes().to_vec();
    out.push(0);
    for f in fields {
        out.extend_from_slice(&(f.len() as u32).to_be_bytes());
        out.extend_from_slice(f);
    }
    out
}

pub fn item_blob(item_id: &str, item_key_version: u32, schema_version: u32) -> Vec<u8> {
    encode(
        "wirevault/item-blob/v1",
        &[
            item_id.as_bytes(),
            &item_key_version.to_be_bytes(),
            &schema_version.to_be_bytes(),
        ],
    )
}

/// The org assignment of an item (`ItemOrgMeta`), sealed with its item key.
pub fn item_org_meta(item_id: &str, item_key_version: u32) -> Vec<u8> {
    encode(
        "wirevault/item-org-meta/v1",
        &[item_id.as_bytes(), &item_key_version.to_be_bytes()],
    )
}

pub fn item_key(vault_id: &str, vault_key_version: u32) -> Vec<u8> {
    encode(
        "wirevault/item-key/v1",
        &[vault_id.as_bytes(), &vault_key_version.to_be_bytes()],
    )
}

pub fn vault_key(vault_id: &str, vault_key_version: u32) -> Vec<u8> {
    encode(
        "wirevault/vault-key/v1",
        &[vault_id.as_bytes(), &vault_key_version.to_be_bytes()],
    )
}

/// The new vault key of a rotation sealed under the old one: binds the
/// rotation `from_version` → `to_version` of `vault_id`.
pub fn vault_key_link(vault_id: &str, from_version: u32, to_version: u32) -> Vec<u8> {
    encode(
        "wirevault/vault-key-link/v1",
        &[
            vault_id.as_bytes(),
            &from_version.to_be_bytes(),
            &to_version.to_be_bytes(),
        ],
    )
}

pub fn vault_name(vault_id: &str, vault_key_version: u32) -> Vec<u8> {
    encode(
        "wirevault/vault-name/v1",
        &[vault_id.as_bytes(), &vault_key_version.to_be_bytes()],
    )
}

pub fn vault_icon(vault_id: &str, vault_key_version: u32) -> Vec<u8> {
    encode(
        "wirevault/vault-icon/v1",
        &[vault_id.as_bytes(), &vault_key_version.to_be_bytes()],
    )
}

pub fn vault_folders(vault_id: &str, vault_key_version: u32) -> Vec<u8> {
    encode(
        "wirevault/vault-folders/v1",
        &[vault_id.as_bytes(), &vault_key_version.to_be_bytes()],
    )
}

pub fn folder(user_id: &str, folder_id: &str) -> Vec<u8> {
    encode(
        "wirevault/folder/v1",
        &[user_id.as_bytes(), folder_id.as_bytes()],
    )
}

pub fn item_meta(user_id: &str, item_id: &str) -> Vec<u8> {
    encode(
        "wirevault/item-meta/v1",
        &[user_id.as_bytes(), item_id.as_bytes()],
    )
}

pub fn user_key(user_id: &str, key_id: u32, kind: WrapKind) -> Vec<u8> {
    encode(
        "wirevault/user-key/v1",
        &[
            user_id.as_bytes(),
            &key_id.to_be_bytes(),
            kind.as_str().as_bytes(),
        ],
    )
}

pub fn membership_key(user_id: &str, org_id: &str, key_id: u32) -> Vec<u8> {
    encode(
        "wirevault/membership-key/v1",
        &[user_id.as_bytes(), org_id.as_bytes(), &key_id.to_be_bytes()],
    )
}

pub fn org_key(org_id: &str, key_id: u32, member_id: &str) -> Vec<u8> {
    encode(
        "wirevault/org-key/v1",
        &[
            org_id.as_bytes(),
            &key_id.to_be_bytes(),
            member_id.as_bytes(),
        ],
    )
}

pub fn membership_recovery(
    org_id: &str,
    org_key_id: u32,
    member_id: &str,
    membership_key_id: u32,
) -> Vec<u8> {
    encode(
        "wirevault/membership-recovery/v1",
        &[
            org_id.as_bytes(),
            &org_key_id.to_be_bytes(),
            member_id.as_bytes(),
            &membership_key_id.to_be_bytes(),
        ],
    )
}

pub fn user_data_key(user_id: &str, key_id: u32) -> Vec<u8> {
    encode(
        "wirevault/user-data-key/v1",
        &[user_id.as_bytes(), &key_id.to_be_bytes()],
    )
}

pub fn team_key(team_id: &str, key_id: u32, grantee_type: &str, grantee_id: &str) -> Vec<u8> {
    encode(
        "wirevault/team-key/v1",
        &[
            team_id.as_bytes(),
            &key_id.to_be_bytes(),
            grantee_type.as_bytes(),
            grantee_id.as_bytes(),
        ],
    )
}

/// The account key the desktop app hands a paired browser extension: bound
/// to the server origin, the account and the extension's fresh request nonce.
pub fn extension_unlock(origin: &str, user_id: &str, nonce: &[u8]) -> Vec<u8> {
    encode(
        "wirevault/extension-unlock/v1",
        &[origin.as_bytes(), user_id.as_bytes(), nonce],
    )
}

/// The account key the desktop app seals for its Windows Hello unlock: bound
/// to the server origin and the account.
pub fn biometric_unlock(origin: &str, user_id: &str) -> Vec<u8> {
    encode(
        "wirevault/biometric-unlock/v1",
        &[origin.as_bytes(), user_id.as_bytes()],
    )
}

/// The account key the CLI seals with its session key (`WIREVAULT_SESSION`)
/// between calls: bound to the server origin and the account.
pub fn cli_session(origin: &str, user_id: &str) -> Vec<u8> {
    encode(
        "wirevault/cli-session/v1",
        &[origin.as_bytes(), user_id.as_bytes()],
    )
}

/// An automation account key sealed for one service token.
pub fn service_token(token_id: &str) -> Vec<u8> {
    encode("wirevault/service-token/v1", &[token_id.as_bytes()])
}

/// An automation account key wrapped to the org key `org_key_id`. The
/// account id does not exist yet when the creating client wraps it.
pub fn service_account_key(org_id: &str, org_key_id: u32) -> Vec<u8> {
    encode(
        "wirevault/service-account-key/v1",
        &[org_id.as_bytes(), &org_key_id.to_be_bytes()],
    )
}

/// An automation account's membership key wrapped to its account key; like
/// `membership_key`, but without the user id, which the server assigns later.
pub fn service_membership_key(org_id: &str, key_id: u32) -> Vec<u8> {
    encode(
        "wirevault/service-membership-key/v1",
        &[org_id.as_bytes(), &key_id.to_be_bytes()],
    )
}

/// An item key wrapped to a person's or a team's public key (`ItemGrant`).
pub fn item_grant(item_id: &str, item_key_version: u32) -> Vec<u8> {
    encode(
        "wirevault/item-grant/v1",
        &[item_id.as_bytes(), &item_key_version.to_be_bytes()],
    )
}

/// A vault key wrapped for a `view` emergency contact: bound to the
/// contact, the kind and the vault key it is.
pub fn emergency_view(contact_id: &str, vault_id: &str, vault_key_version: u32) -> Vec<u8> {
    encode(
        "wirevault/emergency/v1",
        &[
            contact_id.as_bytes(),
            b"view",
            vault_id.as_bytes(),
            &vault_key_version.to_be_bytes(),
        ],
    )
}

/// The owner's account private key wrapped for a `takeover` emergency
/// contact: bound to the contact, the kind and the account key version.
pub fn emergency_takeover(contact_id: &str, account_key_version: u32) -> Vec<u8> {
    encode(
        "wirevault/emergency/v1",
        &[
            contact_id.as_bytes(),
            b"takeover",
            &account_key_version.to_be_bytes(),
        ],
    )
}

/// The owner's pin of an emergency contact's account key (the key the owner
/// compared), sealed with the owner's user data key: bound to the owner and
/// the contact, so the server cannot move it to another contact.
pub fn emergency_pin(user_id: &str, contact_id: &str) -> Vec<u8> {
    encode(
        "wirevault/emergency-pin/v1",
        &[user_id.as_bytes(), contact_id.as_bytes()],
    )
}

/// A Reverse Send request: its private key sealed with the owner's user
/// data key, and each submission's content key wrapped to its public key.
pub fn send_request(request_id: &str) -> Vec<u8> {
    encode("wirevault/send-request/v1", &[request_id.as_bytes()])
}

/// What only the owner of a Send or request reads (a Send's title, a
/// request's label), sealed with the owner's user data key.
pub fn send_owner_meta(id: &str) -> Vec<u8> {
    encode("wirevault/send-owner-meta/v1", &[id.as_bytes()])
}

/// The metadata of an attachment (file key, name, size, type), sealed with
/// the item key.
pub fn attachment(item_id: &str, attachment_id: &str) -> Vec<u8> {
    encode(
        "wirevault/attachment/v1",
        &[item_id.as_bytes(), attachment_id.as_bytes()],
    )
}

/// The metadata of a Send or a Reverse Send submission (title, file name),
/// sealed with its content key.
pub fn send_meta(id: &str) -> Vec<u8> {
    encode("wirevault/send-meta/v1", &[id.as_bytes()])
}

/// One block of a sealed file: its kind, the Send, request or attachment id,
/// the block index and whether it is the last block (one byte, 1 or 0).
pub fn file_block(kind: BlockKind, object_id: &str, index: u32, last: bool) -> Vec<u8> {
    encode(
        "wirevault/file-block/v1",
        &[
            kind.as_str().as_bytes(),
            object_id.as_bytes(),
            &index.to_be_bytes(),
            &[u8::from(last)],
        ],
    )
}

pub fn export(version: u32) -> Vec<u8> {
    encode("wirevault/export/v1", &[&version.to_be_bytes()])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aad_item_blob_encoding() {
        assert_eq!(
            hex::encode(item_blob("i1", 2, 1)),
            "776972657661756c742f6974656d2d626c6f622f76310000000002693100000004000000020000000400000001"
        );
    }

    #[test]
    fn aad_membership_key_encoding() {
        assert_eq!(
            hex::encode(membership_key("u1", "o1", 2)),
            "776972657661756c742f6d656d626572736869702d6b65792f763100000000027531000000026f310000000400000002"
        );
    }

    #[test]
    fn aad_org_key_encoding() {
        assert_eq!(
            hex::encode(org_key("o1", 2, "m1")),
            "776972657661756c742f6f72672d6b65792f763100000000026f310000000400000002000000026d31"
        );
    }
}
