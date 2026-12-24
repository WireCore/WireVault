//! WebAuthn passkeys of the field type `passkey` (docs/CLIENT.md): ES256
//! keys, attestation `none`, and the authenticator data the extension sends
//! (apps/extension/utils/webauthn.ts): flags UP, UV, BE and BS (AT on
//! creation), the signature counter always 0. Signatures follow RFC 6979, so
//! the vectors (`tests/vectors/passkey.json`) pin them byte for byte.

use getrandom::SysRng;
use p256::SecretKey;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::elliptic_curve::Generate;
use p256::elliptic_curve::sec1::ToSec1Point;
use p256::pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey};
use zeroize::Zeroizing;

use crate::CoreError;
use crate::crypto::{random_array, sha256};

const UP: u8 = 0x01;
const UV: u8 = 0x04;
const BE: u8 = 0x08;
const BS: u8 = 0x10;
const AT: u8 = 0x40;
/// WebAuthn's bound for a credential id.
const MAX_CREDENTIAL_ID: usize = 1023;

/// A new passkey: its private key (PKCS#8 DER) for the item, the rest for
/// the relying party.
pub struct Created {
    pub credential_id: Vec<u8>,
    pub private_key: Zeroizing<Vec<u8>>,
    pub authenticator_data: Vec<u8>,
    pub attestation_object: Vec<u8>,
    /// SubjectPublicKeyInfo DER.
    pub public_key: Vec<u8>,
}

pub struct Assertion {
    pub authenticator_data: Vec<u8>,
    /// ASN.1 DER, as WebAuthn wants it.
    pub signature: Vec<u8>,
}

fn header(rp_id: &str, flags: u8) -> Vec<u8> {
    let mut out = sha256(rp_id.as_bytes()).to_vec();
    out.push(flags);
    out.extend_from_slice(&[0; 4]);
    out
}

/// A CBOR byte string's head (lengths up to 65535).
fn bytes_head(len: usize) -> Vec<u8> {
    match len {
        0..24 => vec![0x40 | len as u8],
        24..256 => vec![0x58, len as u8],
        _ => vec![0x59, (len >> 8) as u8, len as u8],
    }
}

/// A new ES256 passkey for `rp_id` with a random key and a 16-byte id.
pub fn create(rp_id: &str) -> Result<Created, CoreError> {
    let key = SecretKey::try_generate_from_rng(&mut SysRng).map_err(|_| CoreError::Random)?;
    create_with(&key, &random_array::<16>()?, rp_id)
}

/// `create` with a given key and id (the vectors).
pub fn create_with(
    key: &SecretKey,
    credential_id: &[u8],
    rp_id: &str,
) -> Result<Created, CoreError> {
    if rp_id.is_empty() || credential_id.is_empty() || credential_id.len() > MAX_CREDENTIAL_ID {
        return Err(CoreError::InvalidInput);
    }
    let public = key.public_key();
    let point = public.to_sec1_point(false);
    let (x, y) = (
        point.x().ok_or(CoreError::InvalidInput)?,
        point.y().ok_or(CoreError::InvalidInput)?,
    );
    // COSE_Key {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y} in
    // deterministic CBOR (the extension's encodeCbor sorts the same way).
    let mut cose = vec![0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20];
    cose.extend_from_slice(x);
    cose.extend_from_slice(&[0x22, 0x58, 0x20]);
    cose.extend_from_slice(y);
    let mut auth = header(rp_id, UP | UV | BE | BS | AT);
    // AAGUID: zero.
    auth.extend_from_slice(&[0; 16]);
    auth.extend_from_slice(&(credential_id.len() as u16).to_be_bytes());
    auth.extend_from_slice(credential_id);
    auth.extend_from_slice(&cose);
    // {"fmt": "none", "attStmt": {}, "authData": auth}, keys by encoded length.
    let mut attestation = vec![0xa3, 0x63];
    attestation.extend_from_slice(b"fmt\x64none\x67attStmt\xa0\x68authData");
    attestation.extend_from_slice(&bytes_head(auth.len()));
    attestation.extend_from_slice(&auth);
    let private_key = Zeroizing::new(
        key.to_pkcs8_der()
            .map_err(|_| CoreError::InvalidInput)?
            .as_bytes()
            .to_vec(),
    );
    let public_key = public
        .to_public_key_der()
        .map_err(|_| CoreError::InvalidInput)?
        .into_vec();
    Ok(Created {
        credential_id: credential_id.to_vec(),
        private_key,
        authenticator_data: auth,
        attestation_object: attestation,
        public_key,
    })
}

/// The assertion of the passkey with `private_key` (PKCS#8 DER) for `rp_id`
/// over the client data's SHA-256.
pub fn sign(
    private_key: &[u8],
    rp_id: &str,
    client_data_hash: &[u8],
) -> Result<Assertion, CoreError> {
    if rp_id.is_empty() || client_data_hash.len() != 32 {
        return Err(CoreError::InvalidInput);
    }
    let key = SecretKey::from_pkcs8_der(private_key).map_err(|_| CoreError::InvalidInput)?;
    let authenticator_data = header(rp_id, UP | UV | BE | BS);
    let mut signed = authenticator_data.clone();
    signed.extend_from_slice(client_data_hash);
    let signature: Signature = SigningKey::from(&key).sign(&signed);
    Ok(Assertion {
        authenticator_data,
        signature: signature.to_der().as_bytes().to_vec(),
    })
}
