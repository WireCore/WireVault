//! SSH key export: writes a normalised OpenSSH private key as OpenSSH, PKCS#8, PKCS#1 or PPK v3,
//! optionally encrypted. Every result has to be readable by `ssh::import`, so the KDF costs
//! stay within its caps.

use aes::Aes256;
use argon2::{Algorithm as Argon, Argon2, Params, Version};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use cbc::cipher::{BlockModeEncrypt, KeyIvInit, block_padding::NoPadding};
use core::fmt::Write as _;
use der::{
    Encode,
    asn1::{AnyRef, ObjectIdentifier, OctetStringRef},
};
use hmac::{Hmac, KeyInit, Mac};
use pkcs8::{
    PrivateKeyInfoRef,
    pkcs5::pbes2::{EncryptionScheme, Kdf, Parameters, Salt, ScryptParams},
    spki::AlgorithmIdentifier,
};
use rsa::pkcs1::EncodeRsaPrivateKey;
use rsa::traits::{PrivateKeyParts, PublicKeyParts};
use sha2::Sha256;
use ssh_key::{
    Cipher, Kdf as SshKdf, LineEnding, PrivateKey,
    private::{KeypairData, RsaKeypair},
};
use zeroize::Zeroizing;

use super::legacy_pem;
use super::pem::{OID_P256, OID_P384, OID_P521};
use crate::CoreError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SshExportFormat {
    Openssh,
    Pkcs8,
    Pkcs1,
    Ppk3,
}

const OID_RSA: &str = "1.2.840.113549.1.1.1";
const OID_EC: &str = "1.2.840.10045.2.1";
const OID_ED25519: &str = "1.3.101.112";

// All within the import caps. scrypt N 2^14 is OpenSSL's own `-scrypt` default (16 MiB);
// OpenSSL refuses PBE-scrypt above 32 MiB, so larger values would not open with `openssl`
// or `ssh-keygen`. The Argon2id values are PuTTYgen's defaults.
const SCRYPT_LOG_N: u8 = 14;
const BCRYPT_ROUNDS: u32 = 16;
const PPK_ARGON_MEMORY_KIB: u32 = 8192;
const PPK_ARGON_PASSES: u32 = 21;
const PPK_ARGON_LANES: u32 = 1;

/// `private_openssh` is the unencrypted OpenSSH key the vault stores. Without a passphrase the
/// result is unencrypted. PKCS#8 and PKCS#1 carry no comment.
pub fn export(
    private_openssh: &str,
    format: SshExportFormat,
    passphrase: Option<&str>,
    comment: &str,
) -> Result<Zeroizing<String>, CoreError> {
    // Like ssh-keygen and puttygen: an empty passphrase means none.
    let passphrase = passphrase.filter(|p| !p.is_empty());
    let mut key = PrivateKey::from_openssh(private_openssh).map_err(fail)?;
    if key.is_encrypted() {
        return Err(CoreError::SshExport);
    }
    key.set_comment(comment);
    let data = key.key_data();
    let plain_type = matches!(
        data,
        KeypairData::Rsa(_) | KeypairData::Ecdsa(_) | KeypairData::Ed25519(_)
    );
    match format {
        SshExportFormat::Openssh => {
            if let Some(pass) = passphrase {
                // Explicit: the crate default is not the 16 rounds of ssh-keygen.
                let mut salt = vec![0u8; 16];
                getrandom::fill(&mut salt).map_err(fail)?;
                let mut checkint = [0u8; 4];
                getrandom::fill(&mut checkint).map_err(fail)?;
                let kdf = SshKdf::Bcrypt {
                    salt,
                    rounds: BCRYPT_ROUNDS,
                };
                key = key
                    .encrypt_with(Cipher::Aes256Ctr, kdf, u32::from_le_bytes(checkint), pass)
                    .map_err(fail)?;
            }
            key.to_openssh(LineEnding::LF).map_err(fail)
        }
        // PKCS#1 is RSA only.
        SshExportFormat::Pkcs1 if matches!(data, KeypairData::Rsa(_)) => {
            pem_block("RSA PRIVATE KEY", &rsa_der(data)?, passphrase)
        }
        // DSA and security keys only go to OpenSSH.
        SshExportFormat::Pkcs8 if plain_type => pkcs8(data, passphrase),
        SshExportFormat::Ppk3 if plain_type => ppk3(&key, passphrase),
        _ => Err(CoreError::SshExport),
    }
}

fn fail<E>(_: E) -> CoreError {
    CoreError::SshExport
}

fn rsa_der(data: &KeypairData) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    let KeypairData::Rsa(pair) = data else {
        return Err(CoreError::SshExport);
    };
    let key = rsa::PrivateKey::try_from(pair).map_err(fail)?;
    let doc = key.to_pkcs1_der().map_err(fail)?;
    Ok(Zeroizing::new(doc.as_bytes().to_vec()))
}

/// PEM block; encrypted with the traditional DEK-Info scheme when a passphrase is given.
fn pem_block(
    label: &str,
    der: &[u8],
    passphrase: Option<&str>,
) -> Result<Zeroizing<String>, CoreError> {
    match passphrase {
        Some(pass) => legacy_pem::encrypt(label, der, pass).map_err(fail),
        None => pem_rfc7468::encode_string(label, pem_rfc7468::LineEnding::LF, der)
            .map(Zeroizing::new)
            .map_err(fail),
    }
}

fn pkcs8(data: &KeypairData, passphrase: Option<&str>) -> Result<Zeroizing<String>, CoreError> {
    let (oid, curve, inner): (&str, Option<&str>, Zeroizing<Vec<u8>>) = match data {
        KeypairData::Rsa(_) => (OID_RSA, None, rsa_der(data)?),
        KeypairData::Ecdsa(pair) => {
            let curve = match pair.curve() {
                ssh_key::EcdsaCurve::NistP256 => OID_P256,
                ssh_key::EcdsaCurve::NistP384 => OID_P384,
                ssh_key::EcdsaCurve::NistP521 => OID_P521,
            };
            let ec = sec1::EcPrivateKey {
                private_key: pair.private_key_bytes(),
                parameters: None,
                public_key: None,
            };
            (
                OID_EC,
                Some(curve),
                Zeroizing::new(ec.to_der().map_err(fail)?),
            )
        }
        KeypairData::Ed25519(pair) => {
            // CurvePrivateKey: OCTET STRING wrapping the 32 byte seed.
            let seed = Zeroizing::new(pair.private.to_bytes());
            let mut inner = Zeroizing::new(Vec::with_capacity(34));
            inner.extend_from_slice(&[0x04, 0x20]);
            inner.extend_from_slice(seed.as_slice());
            (OID_ED25519, None, inner)
        }
        _ => return Err(CoreError::SshExport),
    };
    let curve_der = curve
        .map(|c| {
            ObjectIdentifier::new(c)
                .map_err(fail)
                .and_then(|o| o.to_der().map_err(fail))
        })
        .transpose()?;
    let parameters = match (&curve_der, oid) {
        (Some(der), _) => Some(AnyRef::try_from(der.as_slice()).map_err(fail)?),
        (None, OID_RSA) => Some(AnyRef::NULL),
        _ => None,
    };
    let info = PrivateKeyInfoRef::new(
        AlgorithmIdentifier {
            oid: ObjectIdentifier::new(oid).map_err(fail)?,
            parameters,
        },
        OctetStringRef::new(&inner).map_err(fail)?,
    );
    let Some(pass) = passphrase else {
        let der = Zeroizing::new(info.to_der().map_err(fail)?);
        return pem_block("PRIVATE KEY", &der, None);
    };
    let (mut salt, mut iv) = ([0u8; 16], [0u8; 16]);
    getrandom::fill(&mut salt).map_err(fail)?;
    getrandom::fill(&mut iv).map_err(fail)?;
    let params = Parameters {
        kdf: Kdf::Scrypt(ScryptParams {
            salt: Salt::new(salt).map_err(fail)?,
            cost_parameter: 1 << SCRYPT_LOG_N,
            block_size: 8,
            parallelization: 1,
            key_length: None,
        }),
        encryption: EncryptionScheme::Aes256Cbc { iv },
    };
    let doc = info.encrypt_with_params(params, pass).map_err(fail)?;
    pem_block("ENCRYPTED PRIVATE KEY", doc.as_bytes(), None)
}

fn put(out: &mut Vec<u8>, s: &[u8]) {
    out.extend_from_slice(&(s.len() as u32).to_be_bytes());
    out.extend_from_slice(s);
}

/// SSH `mpint` of an unsigned big-endian integer.
fn put_mpint(out: &mut Vec<u8>, be: &[u8]) {
    let be = &be[be.iter().take_while(|b| **b == 0).count()..];
    let pad = be.first().is_some_and(|b| *b >= 0x80);
    out.extend_from_slice(&((be.len() + usize::from(pad)) as u32).to_be_bytes());
    out.extend(pad.then_some(0));
    out.extend_from_slice(be);
}

/// PuTTY wants `p > q` and `iqmp = q^-1 mod p`; OpenSSH keys may have the primes either way.
fn put_rsa(out: &mut Vec<u8>, pair: &RsaKeypair) -> Result<(), CoreError> {
    let key = rsa::PrivateKey::try_from(pair).map_err(fail)?;
    let mut primes: Vec<_> = key.primes().iter().map(|p| p.as_ref().clone()).collect();
    if primes[0] < primes[1] {
        primes.swap(0, 1);
    }
    let key = rsa::PrivateKey::from_components(
        key.n().as_ref().clone(),
        key.e().clone(),
        key.d().clone(),
        primes,
    )
    .map_err(fail)?;
    let iqmp = key.crt_coefficient().ok_or(CoreError::SshExport)?;
    for m in [
        key.d(),
        key.primes()[0].as_ref(),
        key.primes()[1].as_ref(),
        &iqmp,
    ] {
        put_mpint(out, &Zeroizing::new(m.to_be_bytes()));
    }
    Ok(())
}

/// PuTTY private key file v3, see PuTTY documentation, appendix C.
fn ppk3(key: &PrivateKey, passphrase: Option<&str>) -> Result<Zeroizing<String>, CoreError> {
    let algorithm = key.algorithm();
    let algorithm = algorithm.as_str();
    // A line break would end the header line.
    let comment = key
        .comment()
        .as_str()
        .map_err(fail)?
        .replace(['\r', '\n'], " ");
    let public = key.public_key().to_bytes().map_err(fail)?;
    // Pre-sized everywhere: growing would leave unzeroized copies of the private blob.
    let size = match key.key_data() {
        KeypairData::Rsa(k) => k.public().n().as_bytes().len() * 5 / 2,
        _ => 80,
    };
    let mut private = Zeroizing::new(Vec::with_capacity(size + 64));
    match key.key_data() {
        KeypairData::Rsa(k) => put_rsa(&mut private, k)?,
        KeypairData::Ecdsa(k) => put_mpint(&mut private, k.private_key_bytes()),
        // PuTTY stores the seed as an SSH string of 32 bytes, not as an mpint.
        KeypairData::Ed25519(k) => put(&mut private, &Zeroizing::new(k.private.to_bytes())[..]),
        _ => return Err(CoreError::SshExport),
    }
    let encryption = if passphrase.is_some() {
        "aes256-cbc"
    } else {
        "none"
    };
    let (mut mac_key, mut cipher) = (Zeroizing::new(Vec::new()), None);
    let mut salt = [0u8; 16];
    if let Some(pass) = passphrase {
        getrandom::fill(&mut salt).map_err(fail)?;
        let params = Params::new(
            PPK_ARGON_MEMORY_KIB,
            PPK_ARGON_PASSES,
            PPK_ARGON_LANES,
            Some(80),
        )
        .map_err(fail)?;
        let mut out = Zeroizing::new([0u8; 80]);
        Argon2::new(Argon::Argon2id, Version::V0x13, params)
            .hash_password_into(pass.as_bytes(), &salt, out.as_mut())
            .map_err(fail)?;
        cipher = Some(
            cbc::Encryptor::<Aes256>::new_from_slices(&out[..32], &out[32..48]).map_err(fail)?,
        );
        mac_key.extend_from_slice(&out[48..]);
        // Pad to the AES block size (random, like PuTTY's hash-derived padding).
        let mut fill = Zeroizing::new([0u8; 16]);
        let pad = (16 - private.len() % 16) % 16;
        getrandom::fill(&mut fill[..pad]).map_err(fail)?;
        private.extend_from_slice(&fill[..pad]);
    }
    // MAC over the plaintext, as the parser verifies it after decrypting.
    let mut data = Zeroizing::new(Vec::with_capacity(
        algorithm.len() + encryption.len() + comment.len() + public.len() + private.len() + 20,
    ));
    for s in [algorithm, encryption, comment.as_str()] {
        put(&mut data, s.as_bytes());
    }
    put(&mut data, &public);
    put(&mut data, &private);
    let mac = Hmac::<Sha256>::new_from_slice(&mac_key)
        .map_err(fail)?
        .chain_update(&*data)
        .finalize()
        .into_bytes();
    if let Some(c) = cipher {
        let len = private.len();
        c.encrypt_padded::<NoPadding>(&mut private, len)
            .map_err(fail)?;
    }
    // 48 bytes encode to exactly one 64 column line; the buffer is pre-sized so the
    // (unencrypted) private blob never lands in a reallocated copy.
    let lines = |b: &[u8]| b.len().div_ceil(48);
    let b64 = |b: &[u8], out: &mut String| {
        for chunk in b.chunks(48) {
            STANDARD.encode_string(chunk, out);
            out.push('\n');
        }
    };
    let mut out = Zeroizing::new(String::with_capacity(
        512 + comment.len()
            + (public.len() + private.len()) * 4 / 3
            + lines(&public)
            + lines(&private) * 2,
    ));
    let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    let _ = write!(
        out,
        "PuTTY-User-Key-File-3: {algorithm}\nEncryption: {encryption}\nComment: {comment}\nPublic-Lines: {}\n",
        lines(&public)
    );
    b64(&public, &mut out);
    if passphrase.is_some() {
        let _ = write!(
            out,
            "Key-Derivation: Argon2id\nArgon2-Memory: {PPK_ARGON_MEMORY_KIB}\nArgon2-Passes: {PPK_ARGON_PASSES}\nArgon2-Parallelism: {PPK_ARGON_LANES}\nArgon2-Salt: {}\n",
            hex(&salt)
        );
    }
    let _ = writeln!(out, "Private-Lines: {}", lines(&private));
    b64(&private, &mut out);
    let _ = writeln!(out, "Private-MAC: {}", hex(&mac));
    Ok(out)
}
