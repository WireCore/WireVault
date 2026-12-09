//! PuTTY private key files (PPK v2 and v3), see PuTTY documentation, appendix C.

use aes::Aes256;
use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use cbc::cipher::{BlockModeDecrypt, KeyIvInit, block_padding::NoPadding};
use hmac::{Hmac, KeyInit, Mac};
use sha1::{Digest, Sha1};
use sha2::Sha256;
use ssh_key::{
    Mpint, PrivateKey, PublicKey,
    private::{DsaKeypair, DsaPrivateKey, Ed25519Keypair, KeypairData, RsaKeypair, RsaPrivateKey},
    public::{EcdsaPublicKey, KeyData},
};
use zeroize::Zeroizing;

use super::pem::{OID_P256, OID_P384, OID_P521, ec_keypair};
use super::{SourceFormat, SshError, malformed, unhex};

// The parameters come from the file, so cap them before deriving (OOM/hang, esp. in WASM).
const MAX_ARGON_MEMORY_KIB: u32 = 262_144;
const MAX_ARGON_PASSES: u32 = 64;
const MAX_ARGON_LANES: u32 = 16;

struct Argon {
    algorithm: Algorithm,
    memory: u32,
    passes: u32,
    lanes: u32,
    salt: Vec<u8>,
}

struct Ppk<'a> {
    version: u8,
    algorithm: &'a str,
    encryption: &'a str,
    comment: &'a str,
    public: Vec<u8>,
    private: Zeroizing<Vec<u8>>,
    mac: Vec<u8>,
    argon: Option<Argon>,
}

fn parse(text: &str) -> Result<Ppk<'_>, SshError> {
    let mut lines = text.lines();
    let first = lines.next().ok_or(SshError::UnknownFormat)?;
    let (head, algorithm) = first
        .split_once(": ")
        .ok_or_else(|| malformed("PPK header"))?;
    let version = match head.strip_prefix("PuTTY-User-Key-File-") {
        Some("2") => 2,
        Some("3") => 3,
        Some(v) => return Err(SshError::Unsupported(format!("PPK version {v}"))),
        None => return Err(SshError::UnknownFormat),
    };
    let (mut encryption, mut comment, mut mac) = ("", "", None);
    let (mut public, mut private) = (None, None);
    let (mut kdf, mut memory, mut passes, mut lanes, mut salt) = (None, None, None, None, None);
    let blob = |lines: &mut std::str::Lines<'_>, n: &str| -> Result<Vec<u8>, SshError> {
        let n: usize = n.parse().map_err(malformed)?;
        let mut b64 = String::new();
        for _ in 0..n {
            b64.push_str(
                lines
                    .next()
                    .ok_or_else(|| malformed("PPK blob truncated"))?
                    .trim(),
            );
        }
        STANDARD.decode(b64).map_err(malformed)
    };
    while let Some(line) = lines.next() {
        let Some((k, v)) = line.split_once(": ") else {
            continue;
        };
        match k {
            "Encryption" => encryption = v,
            "Comment" => comment = v,
            "Public-Lines" => public = Some(blob(&mut lines, v)?),
            "Private-Lines" => private = Some(blob(&mut lines, v)?),
            "Private-MAC" => mac = Some(unhex(v).ok_or_else(|| malformed("Private-MAC"))?),
            "Key-Derivation" => kdf = Some(v),
            "Argon2-Memory" => memory = Some(v.parse::<u32>().map_err(malformed)?),
            "Argon2-Passes" => passes = Some(v.parse::<u32>().map_err(malformed)?),
            "Argon2-Parallelism" => lanes = Some(v.parse::<u32>().map_err(malformed)?),
            "Argon2-Salt" => salt = Some(unhex(v).ok_or_else(|| malformed("Argon2-Salt"))?),
            _ => {}
        }
    }
    let argon = match (kdf, memory, passes, lanes, salt) {
        (Some(kdf), Some(memory), Some(passes), Some(lanes), Some(salt)) => Some(Argon {
            algorithm: match kdf {
                "Argon2d" => Algorithm::Argon2d,
                "Argon2i" => Algorithm::Argon2i,
                "Argon2id" => Algorithm::Argon2id,
                other => return Err(SshError::Unsupported(format!("PPK kdf {other}"))),
            },
            memory,
            passes,
            lanes,
            salt,
        }),
        _ => None,
    };
    Ok(Ppk {
        version,
        algorithm,
        encryption,
        comment,
        public: public.ok_or_else(|| malformed("PPK without public lines"))?,
        private: Zeroizing::new(private.ok_or_else(|| malformed("PPK without private lines"))?),
        mac: mac.ok_or_else(|| malformed("PPK without Private-MAC"))?,
        argon,
    })
}

/// AES key, IV and MAC key, derived from the passphrase.
struct Keys {
    aes: Zeroizing<Vec<u8>>,
    iv: Vec<u8>,
    mac: Zeroizing<Vec<u8>>,
}

fn derive(p: &Ppk<'_>, passphrase: &str) -> Result<Keys, SshError> {
    let encrypted = p.encryption == "aes256-cbc";
    if p.version == 2 {
        let sha = |parts: &[&[u8]]| {
            let mut h = Sha1::new();
            parts.iter().for_each(|x| h.update(x));
            Zeroizing::new(h.finalize().to_vec())
        };
        let pass = passphrase.as_bytes();
        // Pre-sized: growing would leave an unzeroized copy of the first 20 key bytes.
        let mut aes = Zeroizing::new(Vec::with_capacity(32));
        aes.extend_from_slice(&sha(&[&[0; 4], pass]));
        aes.extend_from_slice(&sha(&[&[0, 0, 0, 1], pass])[..12]);
        return Ok(Keys {
            aes,
            iv: vec![0; 16],
            mac: sha(&[b"putty-private-key-file-mac-key", pass]),
        });
    }
    if !encrypted {
        return Ok(Keys {
            aes: Zeroizing::new(Vec::new()),
            iv: Vec::new(),
            mac: Zeroizing::new(Vec::new()),
        });
    }
    let a = p
        .argon
        .as_ref()
        .ok_or_else(|| malformed("PPK without Argon2 parameters"))?;
    if a.memory > MAX_ARGON_MEMORY_KIB || a.passes > MAX_ARGON_PASSES || a.lanes > MAX_ARGON_LANES {
        return Err(SshError::Unsupported(
            "ppk argon2 parameters too large".into(),
        ));
    }
    let params = Params::new(a.memory, a.passes, a.lanes, Some(80)).map_err(malformed)?;
    let mut out = Zeroizing::new([0u8; 80]);
    Argon2::new(a.algorithm, Version::V0x13, params)
        .hash_password_into(passphrase.as_bytes(), &a.salt, out.as_mut())
        .map_err(malformed)?;
    Ok(Keys {
        aes: Zeroizing::new(out[..32].to_vec()),
        iv: out[32..48].to_vec(),
        mac: Zeroizing::new(out[48..].to_vec()),
    })
}

fn put(out: &mut Vec<u8>, s: &[u8]) {
    out.extend_from_slice(&(s.len() as u32).to_be_bytes());
    out.extend_from_slice(s);
}

fn verify_mac(p: &Ppk<'_>, key: &[u8]) -> bool {
    // Pre-sized (5 length prefixes): growing would leave unzeroized copies of the private blob.
    let len = p.algorithm.len() + p.encryption.len() + p.comment.len();
    let mut data = Zeroizing::new(Vec::with_capacity(
        len + p.public.len() + p.private.len() + 20,
    ));
    for s in [p.algorithm, p.encryption, p.comment] {
        put(&mut data, s.as_bytes());
    }
    put(&mut data, &p.public);
    put(&mut data, &p.private);
    if p.version == 2 {
        Hmac::<Sha1>::new_from_slice(key)
            .map(|m| m.chain_update(&*data).verify_slice(&p.mac).is_ok())
    } else {
        Hmac::<Sha256>::new_from_slice(key)
            .map(|m| m.chain_update(&*data).verify_slice(&p.mac).is_ok())
    }
    .unwrap_or(false)
}

/// Reads one SSH `string` and advances the slice.
fn string<'a>(buf: &mut &'a [u8]) -> Result<&'a [u8], SshError> {
    let err = || malformed("PPK private blob");
    let (len, rest) = buf.split_first_chunk::<4>().ok_or_else(err)?;
    let len = u32::from_be_bytes(*len) as usize;
    let (s, rest) = rest.split_at_checked(len).ok_or_else(err)?;
    *buf = rest;
    Ok(s)
}

fn mpint(buf: &mut &[u8]) -> Result<Mpint, SshError> {
    Mpint::from_bytes(string(buf)?).map_err(malformed)
}

/// Left-pads a big-endian integer to `len` bytes.
fn padded(m: &Mpint, len: usize) -> Result<Zeroizing<Vec<u8>>, SshError> {
    let b = m.as_bytes();
    let pad = len
        .checked_sub(b.len())
        .ok_or_else(|| malformed("PPK scalar too long"))?;
    let mut out = Zeroizing::new(Vec::with_capacity(len));
    out.resize(pad, 0);
    out.extend_from_slice(b);
    Ok(out)
}

fn keypair(public: &PublicKey, mut private: &[u8]) -> Result<KeypairData, SshError> {
    let r = &mut private;
    Ok(match public.key_data() {
        KeyData::Rsa(k) => {
            let (d, p, q, iqmp) = (mpint(r)?, mpint(r)?, mpint(r)?, mpint(r)?);
            let key = RsaPrivateKey::new(d, iqmp, p, q).map_err(malformed)?;
            RsaKeypair::new(k.clone(), key).map_err(malformed)?.into()
        }
        KeyData::Dsa(k) => {
            let key = DsaPrivateKey::new(mpint(r)?).map_err(malformed)?;
            DsaKeypair::new(k.clone(), key).map_err(malformed)?.into()
        }
        KeyData::Ed25519(k) => {
            let seed: Zeroizing<[u8; 32]> = Zeroizing::new(
                padded(&mpint(r)?, 32)?
                    .as_slice()
                    .try_into()
                    .map_err(malformed)?,
            );
            let pair = Ed25519Keypair::from_seed(&seed);
            if pair.public != *k {
                return Err(malformed("ed25519 private key does not match public key"));
            }
            pair.into()
        }
        KeyData::Ecdsa(k) => {
            let (oid, len) = match k {
                EcdsaPublicKey::NistP256(_) => (OID_P256, 32),
                EcdsaPublicKey::NistP384(_) => (OID_P384, 48),
                EcdsaPublicKey::NistP521(_) => (OID_P521, 66),
            };
            let pair = ec_keypair(oid, &padded(&mpint(r)?, len)?)?;
            if KeyData::try_from(&pair).map_err(malformed)? != *public.key_data() {
                return Err(malformed("ecdsa private key does not match public key"));
            }
            pair
        }
        other => {
            return Err(SshError::Unsupported(format!(
                "PPK key type {}",
                other.algorithm()
            )));
        }
    })
}

pub fn private(
    text: &str,
    passphrase: Option<&str>,
) -> Result<(PrivateKey, SourceFormat), SshError> {
    let mut p = parse(text)?;
    let encrypted = match p.encryption {
        "none" => false,
        "aes256-cbc" => true,
        other => return Err(SshError::Unsupported(format!("PPK encryption {other}"))),
    };
    let pass = match (encrypted, passphrase) {
        (true, None) => return Err(SshError::PassphraseRequired),
        (true, Some(s)) => s,
        // v2 derives the MAC key from an empty passphrase for unencrypted files.
        (false, _) => "",
    };
    let keys = derive(&p, pass)?;
    if encrypted {
        let cipher =
            cbc::Decryptor::<Aes256>::new_from_slices(&keys.aes, &keys.iv).map_err(malformed)?;
        cipher
            .decrypt_padded::<NoPadding>(&mut p.private)
            .map_err(|_| malformed("PPK private blob is not block aligned"))?;
    }
    if !verify_mac(&p, &keys.mac) {
        return Err(if encrypted {
            SshError::WrongPassphrase
        } else {
            malformed("PPK MAC mismatch")
        });
    }
    let public = PublicKey::from_bytes(&p.public).map_err(malformed)?;
    if public.algorithm().as_str() != p.algorithm {
        return Err(malformed("PPK algorithm does not match public blob"));
    }
    let data = keypair(&public, &p.private)?;
    let format = if p.version == 2 {
        SourceFormat::PuttyV2
    } else {
        SourceFormat::PuttyV3
    };
    Ok((PrivateKey::new(data, p.comment).map_err(malformed)?, format))
}
