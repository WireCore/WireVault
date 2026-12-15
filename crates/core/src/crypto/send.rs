//! Send and Reverse Send.
//!
//! Send: a random 32-byte link key travels only in the URL fragment
//! (`/s/<id>#<key b64url>`). Without a password it is the content key; with
//! one, the content key needs both (see [`send_key`]) and the server checks
//! [`send_proof`] before it hands out data. The text or file is a block
//! stream ([`super::block`], kind `Send`, the Send id); title and file name
//! are sealed with [`seal_send_meta`].
//!
//! The owner's own view of a Send or request (title, label) is sealed with
//! the owner's user data key ([`seal_send_owner_meta`]).
//!
//! Reverse Send: the requester's X25519 key pair; the private key sealed
//! with the owner's user data key ([`seal_send_request_key`]; it outlives
//! a rotation of the target vault's key), the public key in
//! the URL fragment. A submission is sealed like a Send under a fresh random
//! content key (block kind `Send` and the meta bound to the request id),
//! whose content key is wrapped anonymously (`wv1.x25519-xc20p`, as
//! [`super::wrap_key`]) to the request's public key.

use hkdf::Hkdf;
use sha2::Sha256;
use zeroize::Zeroizing;

use super::{KEY_LEN, Secret32, aad, open, seal, unwrap_key, wrap_key};
use crate::CoreError;

const KEY_INFO: &[u8] = b"wirevault/send/key/v1";
const PROOF_INFO: &[u8] = b"wirevault/send/proof/v1";

fn to_key(opened: &[u8]) -> Result<Secret32, CoreError> {
    let bytes: [u8; KEY_LEN] = opened.try_into().map_err(|_| CoreError::KeyLength)?;
    Ok(Zeroizing::new(bytes))
}

/// HKDF-SHA256(salt = empty, ikm = link_key || password_key, info).
fn both(link_key: &[u8; KEY_LEN], password_key: &[u8; KEY_LEN], info: &[u8]) -> Secret32 {
    let mut ikm = Zeroizing::new([0u8; 2 * KEY_LEN]);
    ikm[..KEY_LEN].copy_from_slice(link_key);
    ikm[KEY_LEN..].copy_from_slice(password_key);
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    Hkdf::<Sha256>::new(None, ikm.as_slice())
        .expand(info, out.as_mut())
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    out
}

/// The content key: the link key itself without a password; with one,
/// HKDF-SHA256(salt = empty, ikm = link_key || password_key,
/// info = `wirevault/send/key/v1`). The password key is
/// [`super::derive_key`] (Argon2id, NFC) of the password with the Send's
/// salt and params.
pub fn send_key(link_key: &[u8; KEY_LEN], password_key: Option<&[u8; KEY_LEN]>) -> Secret32 {
    match password_key {
        None => Zeroizing::new(*link_key),
        Some(pw) => both(link_key, pw, KEY_INFO),
    }
}

/// What the server compares before it serves a password Send:
/// HKDF-SHA256(salt = empty, ikm = link_key || password_key,
/// info = `wirevault/send/proof/v1`). It needs the link key, which the
/// server never sees, so a stored proof (hash) gives no offline password
/// oracle; and it tells nothing of the content key.
pub fn send_proof(link_key: &[u8; KEY_LEN], password_key: &[u8; KEY_LEN]) -> [u8; KEY_LEN] {
    *both(link_key, password_key, PROOF_INFO)
}

/// Title and file name of a Send (or a submission, with the request id),
/// in whatever encoding the caller picks, sealed with the content key.
pub fn seal_send_meta(
    key: &[u8; KEY_LEN],
    id: &str,
    plaintext: &[u8],
) -> Result<String, CoreError> {
    seal(key, plaintext, &aad::send_meta(id))
}

pub fn open_send_meta(
    key: &[u8; KEY_LEN],
    envelope: &str,
    id: &str,
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    open(key, envelope, &aad::send_meta(id))
}

/// What only the owner reads (a Send's title, a request's label), in
/// whatever encoding the caller picks, sealed with the owner's user data
/// key and bound to the Send or request id.
pub fn seal_send_owner_meta(
    key: &[u8; KEY_LEN],
    id: &str,
    plaintext: &[u8],
) -> Result<String, CoreError> {
    seal(key, plaintext, &aad::send_owner_meta(id))
}

pub fn open_send_owner_meta(
    key: &[u8; KEY_LEN],
    envelope: &str,
    id: &str,
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    open(key, envelope, &aad::send_owner_meta(id))
}

/// The request's private key sealed with `key`, a 32-byte key of the owner
/// (the clients use the user data key).
pub fn seal_send_request_key(
    key: &[u8; KEY_LEN],
    request_private: &[u8; KEY_LEN],
    request_id: &str,
) -> Result<String, CoreError> {
    seal(key, request_private, &aad::send_request(request_id))
}

pub fn open_send_request_key(
    key: &[u8; KEY_LEN],
    envelope: &str,
    request_id: &str,
) -> Result<Secret32, CoreError> {
    to_key(&open(key, envelope, &aad::send_request(request_id))?)
}

/// A submission's content key wrapped to the request's public key; needs
/// no key of the sender.
pub fn wrap_submission_key(
    content_key: &[u8; KEY_LEN],
    request_public: &[u8; KEY_LEN],
    request_id: &str,
) -> Result<String, CoreError> {
    wrap_key(content_key, request_public, &aad::send_request(request_id))
}

pub fn unwrap_submission_key(
    envelope: &str,
    request_private: &[u8; KEY_LEN],
    request_id: &str,
) -> Result<Secret32, CoreError> {
    unwrap_key(envelope, request_private, &aad::send_request(request_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::random_key;

    #[test]
    fn password_changes_the_content_key_and_the_proof_says_nothing_of_it() {
        let (link, pw) = (random_key().unwrap(), random_key().unwrap());
        assert_eq!(*send_key(&link, None), *link);
        let with = send_key(&link, Some(&pw));
        assert_ne!(*with, *link);
        assert_ne!(*with, *pw);
        assert_ne!(*with, *send_key(&random_key().unwrap(), Some(&pw)));
        let proof = send_proof(&link, &pw);
        assert_ne!(proof, *with);
        assert_ne!(proof, *pw);
        // Bound to the link key too: same password, other link, other proof.
        assert_ne!(proof, send_proof(&random_key().unwrap(), &pw));
        assert_eq!(proof, send_proof(&link, &pw));
    }

    #[test]
    fn request_key_and_meta_are_bound_to_their_id() {
        let (vk, ck) = (random_key().unwrap(), random_key().unwrap());
        let e = seal_send_request_key(&vk, &ck, "r1").unwrap();
        assert_eq!(*open_send_request_key(&vk, &e, "r1").unwrap(), *ck);
        assert_eq!(
            open_send_request_key(&vk, &e, "r2").unwrap_err(),
            CoreError::Decrypt
        );
        let m = seal_send_meta(&ck, "s1", b"{}").unwrap();
        assert_eq!(&*open_send_meta(&ck, &m, "s1").unwrap(), b"{}");
        assert_eq!(
            open_send_meta(&ck, &m, "s2").unwrap_err(),
            CoreError::Decrypt
        );
    }
}
