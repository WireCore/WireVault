//! Vault keys, item keys, item blobs and the personal data key.

use hkdf::Hkdf;
use sha2::Sha256;
use zeroize::Zeroizing;

use super::{KEY_LEN, Secret32, aad, open, seal, unwrap_key, wrap_key};
use crate::CoreError;

/// Schema version written into every new item blob.
pub const ITEM_SCHEMA_VERSION: u32 = 1;

/// Most characters of a sealed folder tree (384 KiB).
pub const MAX_SEALED_VAULT_FOLDERS: usize = 393_216;

const USER_DATA_INFO: &[u8] = b"wirevault/user-data/v1";

/// Kind of personal data sealed with the user data key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UserDataKind {
    Folder,
    ItemMeta,
    /// The account key an owner confirmed for an emergency contact (`id`:
    /// the contact id).
    EmergencyPin,
}

impl UserDataKind {
    fn aad(self, user_id: &str, id: &str) -> Vec<u8> {
        match self {
            Self::Folder => aad::folder(user_id, id),
            Self::ItemMeta => aad::item_meta(user_id, id),
            Self::EmergencyPin => aad::emergency_pin(user_id, id),
        }
    }
}

/// Symmetric key for folder names and item meta; derived, never stored.
pub fn user_data_key(private: &[u8; KEY_LEN]) -> Secret32 {
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    Hkdf::<Sha256>::new(None, private)
        .expand(USER_DATA_INFO, out.as_mut())
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    out
}

pub fn wrap_vault_key(
    vault_key: &[u8; KEY_LEN],
    recipient_public: &[u8; KEY_LEN],
    vault_id: &str,
    version: u32,
) -> Result<String, CoreError> {
    wrap_key(
        vault_key,
        recipient_public,
        &aad::vault_key(vault_id, version),
    )
}

pub fn unwrap_vault_key(
    envelope: &str,
    private: &[u8; KEY_LEN],
    vault_id: &str,
    version: u32,
) -> Result<Secret32, CoreError> {
    unwrap_key(envelope, private, &aad::vault_key(vault_id, version))
}

pub fn seal_item_key(
    vault_key: &[u8; KEY_LEN],
    item_key: &[u8; KEY_LEN],
    vault_id: &str,
    vault_version: u32,
) -> Result<String, CoreError> {
    seal(vault_key, item_key, &aad::item_key(vault_id, vault_version))
}

pub fn open_item_key(
    vault_key: &[u8; KEY_LEN],
    envelope: &str,
    vault_id: &str,
    vault_version: u32,
) -> Result<Secret32, CoreError> {
    let opened = open(vault_key, envelope, &aad::item_key(vault_id, vault_version))?;
    let bytes: [u8; KEY_LEN] = opened
        .as_slice()
        .try_into()
        .map_err(|_| CoreError::KeyLength)?;
    Ok(Zeroizing::new(bytes))
}

/// The new vault key of a rotation sealed under the old one. Only a holder of
/// the old key can open it, so a client that reads the old key through its own
/// grant learns the genuine new key, whatever grant the server hands out.
pub fn seal_vault_key_link(
    old_vault_key: &[u8; KEY_LEN],
    new_vault_key: &[u8; KEY_LEN],
    vault_id: &str,
    from_version: u32,
    to_version: u32,
) -> Result<String, CoreError> {
    seal(
        old_vault_key,
        new_vault_key,
        &aad::vault_key_link(vault_id, from_version, to_version),
    )
}

pub fn open_vault_key_link(
    old_vault_key: &[u8; KEY_LEN],
    envelope: &str,
    vault_id: &str,
    from_version: u32,
    to_version: u32,
) -> Result<Secret32, CoreError> {
    let opened = open(
        old_vault_key,
        envelope,
        &aad::vault_key_link(vault_id, from_version, to_version),
    )?;
    let bytes: [u8; KEY_LEN] = opened
        .as_slice()
        .try_into()
        .map_err(|_| CoreError::KeyLength)?;
    Ok(Zeroizing::new(bytes))
}

pub fn seal_item_blob(
    item_key: &[u8; KEY_LEN],
    item_id: &str,
    item_key_version: u32,
    plaintext: &[u8],
) -> Result<String, CoreError> {
    seal(
        item_key,
        plaintext,
        &aad::item_blob(item_id, item_key_version, ITEM_SCHEMA_VERSION),
    )
}

pub fn open_item_blob(
    item_key: &[u8; KEY_LEN],
    envelope: &str,
    item_id: &str,
    item_key_version: u32,
    schema_version: u32,
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    open(
        item_key,
        envelope,
        &aad::item_blob(item_id, item_key_version, schema_version),
    )
}

/// The org assignment of an item (`ItemOrgMeta`), sealed with its item key.
pub fn seal_item_org_meta(
    item_key: &[u8; KEY_LEN],
    item_id: &str,
    item_key_version: u32,
    plaintext: &[u8],
) -> Result<String, CoreError> {
    seal(
        item_key,
        plaintext,
        &aad::item_org_meta(item_id, item_key_version),
    )
}

pub fn open_item_org_meta(
    item_key: &[u8; KEY_LEN],
    envelope: &str,
    item_id: &str,
    item_key_version: u32,
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    open(
        item_key,
        envelope,
        &aad::item_org_meta(item_id, item_key_version),
    )
}

/// Moves an org meta from the old item key to the new one; the plaintext only
/// lives in `Zeroizing`.
pub fn reseal_item_org_meta(
    old_key: &[u8; KEY_LEN],
    new_key: &[u8; KEY_LEN],
    envelope: &str,
    item_id: &str,
    old_item_key_version: u32,
    new_item_key_version: u32,
) -> Result<String, CoreError> {
    let plain = open_item_org_meta(old_key, envelope, item_id, old_item_key_version)?;
    seal_item_org_meta(new_key, item_id, new_item_key_version, &plain)
}

/// Moves a blob from the old item key to the new one; the plaintext only lives in `Zeroizing`.
pub fn reseal_item_blob(
    old_key: &[u8; KEY_LEN],
    new_key: &[u8; KEY_LEN],
    envelope: &str,
    item_id: &str,
    old_item_key_version: u32,
    new_item_key_version: u32,
    schema_version: u32,
) -> Result<String, CoreError> {
    let plain = open_item_blob(
        old_key,
        envelope,
        item_id,
        old_item_key_version,
        schema_version,
    )?;
    seal(
        new_key,
        &plain,
        &aad::item_blob(item_id, new_item_key_version, schema_version),
    )
}

pub fn seal_vault_name(
    vault_key: &[u8; KEY_LEN],
    name: &[u8],
    vault_id: &str,
    version: u32,
) -> Result<String, CoreError> {
    seal(vault_key, name, &aad::vault_name(vault_id, version))
}

pub fn open_vault_name(
    vault_key: &[u8; KEY_LEN],
    envelope: &str,
    vault_id: &str,
    version: u32,
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    open(vault_key, envelope, &aad::vault_name(vault_id, version))
}

/// The vault's picture, a data URL.
pub fn seal_vault_icon(
    vault_key: &[u8; KEY_LEN],
    icon: &[u8],
    vault_id: &str,
    version: u32,
) -> Result<String, CoreError> {
    seal(vault_key, icon, &aad::vault_icon(vault_id, version))
}

pub fn open_vault_icon(
    vault_key: &[u8; KEY_LEN],
    envelope: &str,
    vault_id: &str,
    version: u32,
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    open(vault_key, envelope, &aad::vault_icon(vault_id, version))
}

/// The vault's folder tree (`item::vault_folders_to_json`); more than
/// `MAX_SEALED_VAULT_FOLDERS` is `ItemTooLarge`.
pub fn seal_vault_folders(
    vault_key: &[u8; KEY_LEN],
    folders: &[u8],
    vault_id: &str,
    version: u32,
) -> Result<String, CoreError> {
    let envelope = seal(vault_key, folders, &aad::vault_folders(vault_id, version))?;
    if envelope.len() > MAX_SEALED_VAULT_FOLDERS {
        return Err(CoreError::ItemTooLarge);
    }
    Ok(envelope)
}

pub fn open_vault_folders(
    vault_key: &[u8; KEY_LEN],
    envelope: &str,
    vault_id: &str,
    version: u32,
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    if envelope.len() > MAX_SEALED_VAULT_FOLDERS {
        return Err(CoreError::ItemTooLarge);
    }
    open(vault_key, envelope, &aad::vault_folders(vault_id, version))
}

/// Moves a folder tree from the old vault key to the new one unread: one
/// outside this version's format or limit moves too. Its length stays.
pub fn reseal_vault_folders(
    old_key: &[u8; KEY_LEN],
    new_key: &[u8; KEY_LEN],
    envelope: &str,
    vault_id: &str,
    old_version: u32,
    new_version: u32,
) -> Result<String, CoreError> {
    let plain = open(
        old_key,
        envelope,
        &aad::vault_folders(vault_id, old_version),
    )?;
    seal(new_key, &plain, &aad::vault_folders(vault_id, new_version))
}

pub fn seal_user_data(
    data_key: &[u8; KEY_LEN],
    kind: UserDataKind,
    user_id: &str,
    id: &str,
    plaintext: &[u8],
) -> Result<String, CoreError> {
    seal(data_key, plaintext, &kind.aad(user_id, id))
}

pub fn open_user_data(
    data_key: &[u8; KEY_LEN],
    kind: UserDataKind,
    user_id: &str,
    id: &str,
    envelope: &str,
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    open(data_key, envelope, &kind.aad(user_id, id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::{generate_key_pair, random_key};

    #[test]
    fn user_data_key_is_stable_and_key_bound() {
        let a = random_key().unwrap();
        assert_eq!(*user_data_key(&a), *user_data_key(&a));
        assert_ne!(*user_data_key(&a), *user_data_key(&random_key().unwrap()));
        assert_ne!(*user_data_key(&a), *a);
    }

    #[test]
    fn vault_key_wrap_roundtrip_and_aad_binding() {
        let kp = generate_key_pair().unwrap();
        let vk = random_key().unwrap();
        let w = wrap_vault_key(&vk, &kp.public, "v1", 1).unwrap();
        assert_eq!(*unwrap_vault_key(&w, &kp.private, "v1", 1).unwrap(), *vk);
        assert_eq!(
            unwrap_vault_key(&w, &kp.private, "v2", 1).unwrap_err(),
            CoreError::Decrypt
        );
        assert_eq!(
            unwrap_vault_key(&w, &kp.private, "v1", 2).unwrap_err(),
            CoreError::Decrypt
        );
    }

    #[test]
    fn item_key_roundtrip_and_from_other_vault_fails() {
        let (vk, ik) = (random_key().unwrap(), random_key().unwrap());
        let e = seal_item_key(&vk, &ik, "vA", 1).unwrap();
        assert_eq!(*open_item_key(&vk, &e, "vA", 1).unwrap(), *ik);
        assert_eq!(
            open_item_key(&vk, &e, "vB", 1).unwrap_err(),
            CoreError::Decrypt
        );
        assert_eq!(
            open_item_key(&vk, &e, "vA", 2).unwrap_err(),
            CoreError::Decrypt
        );
    }

    #[test]
    fn item_blob_roundtrip_swap_and_schema_version() {
        let ik = random_key().unwrap();
        let e = seal_item_blob(&ik, "i1", 1, b"secret").unwrap();
        assert_eq!(
            &*open_item_blob(&ik, &e, "i1", 1, ITEM_SCHEMA_VERSION).unwrap(),
            b"secret"
        );
        assert_eq!(
            open_item_blob(&ik, &e, "i2", 1, 1).unwrap_err(),
            CoreError::Decrypt
        );
        assert_eq!(
            open_item_blob(&ik, &e, "i1", 2, 1).unwrap_err(),
            CoreError::Decrypt
        );
        assert_eq!(
            open_item_blob(&ik, &e, "i1", 1, 2).unwrap_err(),
            CoreError::Decrypt
        );
    }

    #[test]
    fn item_org_meta_reseal_moves_to_the_new_key_and_version() {
        let (old, new) = (random_key().unwrap(), random_key().unwrap());
        let e = seal_item_org_meta(&old, "i1", 1, b"{}").unwrap();
        let moved = reseal_item_org_meta(&old, &new, &e, "i1", 1, 2).unwrap();
        assert_eq!(&*open_item_org_meta(&new, &moved, "i1", 2).unwrap(), b"{}");
        assert_eq!(
            open_item_org_meta(&new, &moved, "i1", 1).unwrap_err(),
            CoreError::Decrypt
        );
        assert_eq!(
            reseal_item_org_meta(&new, &old, &e, "i1", 1, 2).unwrap_err(),
            CoreError::Decrypt
        );
    }

    #[test]
    fn item_org_meta_roundtrip_binding_and_domain() {
        let ik = random_key().unwrap();
        let e = seal_item_org_meta(&ik, "i1", 2, b"{}").unwrap();
        assert_eq!(&*open_item_org_meta(&ik, &e, "i1", 2).unwrap(), b"{}");
        for (id, v) in [("i2", 2), ("i1", 3)] {
            assert_eq!(
                open_item_org_meta(&ik, &e, id, v).unwrap_err(),
                CoreError::Decrypt
            );
        }
        // An item blob is no org meta and vice versa.
        let blob = seal_item_blob(&ik, "i1", 2, b"{}").unwrap();
        assert_eq!(
            open_item_org_meta(&ik, &blob, "i1", 2).unwrap_err(),
            CoreError::Decrypt
        );
        assert_eq!(
            open_item_blob(&ik, &e, "i1", 2, ITEM_SCHEMA_VERSION).unwrap_err(),
            CoreError::Decrypt
        );
    }

    #[test]
    fn vault_name_roundtrip_and_binding() {
        let vk = random_key().unwrap();
        let e = seal_vault_name(&vk, b"Team", "v1", 1).unwrap();
        assert_eq!(&*open_vault_name(&vk, &e, "v1", 1).unwrap(), b"Team");
        assert_eq!(
            open_vault_name(&vk, &e, "v2", 1).unwrap_err(),
            CoreError::Decrypt
        );
    }

    #[test]
    fn folder_and_item_meta_domains_do_not_cross() {
        let dk = random_key().unwrap();
        let e = seal_user_data(&dk, UserDataKind::Folder, "u1", "x", b"n").unwrap();
        assert_eq!(
            &*open_user_data(&dk, UserDataKind::Folder, "u1", "x", &e).unwrap(),
            b"n"
        );
        assert_eq!(
            open_user_data(&dk, UserDataKind::ItemMeta, "u1", "x", &e).unwrap_err(),
            CoreError::Decrypt
        );
        assert_eq!(
            open_user_data(&dk, UserDataKind::Folder, "u2", "x", &e).unwrap_err(),
            CoreError::Decrypt
        );
    }

    #[test]
    fn aad_domains_encode_as_documented() {
        // domain || 0x00 || u32 BE length-prefixed fields
        let mut want = b"wirevault/folder/v1\0".to_vec();
        want.extend_from_slice(&[0, 0, 0, 2]);
        want.extend_from_slice(b"u1");
        want.extend_from_slice(&[0, 0, 0, 2]);
        want.extend_from_slice(b"f1");
        assert_eq!(aad::folder("u1", "f1"), want);
    }
}
