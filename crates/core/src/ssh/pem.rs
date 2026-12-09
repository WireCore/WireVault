//! PKCS#1, PKCS#8 (incl. PBES2), SEC1 private keys and RFC 4716 / SPKI public keys,
//! converted into `ssh-key` types.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use pkcs8::{EncryptedPrivateKeyInfoRef, PrivateKeyInfoRef, spki::SubjectPublicKeyInfoRef};
use rsa::pkcs1::{DecodeRsaPrivateKey, DecodeRsaPublicKey};
use sec1::EcPrivateKey;
use ssh_key::{
    Mpint, PrivateKey, PublicKey,
    private::{
        DsaKeypair, DsaPrivateKey, EcdsaKeypair, EcdsaPrivateKey, Ed25519Keypair, KeypairData,
        RsaKeypair,
    },
    public::{DsaPublicKey, EcdsaPublicKey, Ed25519PublicKey, KeyData, RsaPublicKey},
};
use zeroize::Zeroizing;

use super::{SourceFormat, SshError, legacy_pem, malformed};

const OID_RSA: &str = "1.2.840.113549.1.1.1";
const OID_EC: &str = "1.2.840.10045.2.1";
const OID_ED25519: &str = "1.3.101.112";
pub(super) const OID_P256: &str = "1.2.840.10045.3.1.7";
pub(super) const OID_P384: &str = "1.3.132.0.34";
pub(super) const OID_P521: &str = "1.3.132.0.35";

const MAX_PBKDF2_ITERATIONS: u32 = 10_000_000;
const MAX_SCRYPT_N: u64 = 1 << 20;
const MAX_SCRYPT_R: u16 = 16;
const MAX_SCRYPT_P: u16 = 16;

/// Decodes the first PEM block with the given label, ignoring other blocks (e.g. `EC PARAMETERS`).
fn block(text: &str, label: &str) -> Result<(String, Zeroizing<Vec<u8>>), SshError> {
    let begin = format!("-----BEGIN {label}-----");
    let end = format!("-----END {label}-----");
    let from = text.find(&begin).ok_or(SshError::UnknownFormat)?;
    let to = text[from..]
        .find(&end)
        .ok_or_else(|| malformed("missing PEM end line"))?;
    let (l, der) = pem_rfc7468::decode_vec(&text.as_bytes()[from..from + to + end.len()])
        .map_err(malformed)?;
    Ok((l.to_string(), Zeroizing::new(der)))
}

pub fn private(
    text: &str,
    format: SourceFormat,
    passphrase: Option<&str>,
) -> Result<PrivateKey, SshError> {
    let data = match format {
        SourceFormat::Pkcs1 => legacy(text, "RSA PRIVATE KEY", passphrase, rsa_private)?,
        SourceFormat::Sec1 => legacy(text, "EC PRIVATE KEY", passphrase, |d| ec_private(d, None))?,
        SourceFormat::PemDsa => legacy(text, "DSA PRIVATE KEY", passphrase, dsa_private)?,
        _ if text.contains("-----BEGIN ENCRYPTED PRIVATE KEY-----") => {
            pkcs8_encrypted(&block(text, "ENCRYPTED PRIVATE KEY")?.1, passphrase)?
        }
        _ => pkcs8(&block(text, "PRIVATE KEY")?.1)?,
    };
    PrivateKey::new(data, "").map_err(malformed)
}

/// Reads a traditional PEM block, decrypting it first if it has `DEK-Info` headers.
fn legacy(
    text: &str,
    label: &str,
    passphrase: Option<&str>,
    parse: impl FnOnce(&[u8]) -> Result<KeypairData, SshError>,
) -> Result<KeypairData, SshError> {
    if !text.contains("DEK-Info:") {
        return parse(&block(text, label)?.1);
    }
    // Padding can pass by chance (about 1 in 256); the garbage then fails to parse.
    match parse(&legacy_pem::decrypt(text, label, passphrase)?) {
        Err(SshError::Malformed(_)) => Err(SshError::WrongPassphrase),
        other => other,
    }
}

fn dsa_private(der: &[u8]) -> Result<KeypairData, SshError> {
    use der::{Decode, Reader, SliceReader, asn1::UintRef};
    let mut r = SliceReader::new(der).map_err(malformed)?;
    let ints = r
        .sequence(|r| {
            let _version = UintRef::decode(r)?;
            let mut v = Vec::new();
            for _ in 0..5 {
                v.push(
                    Mpint::from_bytes(UintRef::decode(r)?.as_bytes())
                        .map_err(|_| der::Tag::Integer.value_error())?,
                );
            }
            Ok::<_, der::Error>(v)
        })
        .map_err(malformed)?;
    let [p, q, g, y, x]: [Mpint; 5] = ints.try_into().map_err(|_| malformed("DSA key"))?;
    let public = DsaPublicKey::new(p, q, g, y).map_err(malformed)?;
    let private = DsaPrivateKey::new(x).map_err(malformed)?;
    Ok(DsaKeypair::new(public, private).map_err(malformed)?.into())
}

fn pkcs8_encrypted(der: &[u8], passphrase: Option<&str>) -> Result<KeypairData, SshError> {
    let pass = passphrase.ok_or(SshError::PassphraseRequired)?;
    // Schemes pkcs5 cannot even parse (e.g. PKCS#12 PBE) end up here.
    let info = EncryptedPrivateKeyInfoRef::try_from(der)
        .map_err(|e| SshError::Unsupported(format!("PKCS#8 encryption scheme: {e:?}")))?;
    use pkcs8::pkcs5::{EncryptionScheme, pbes2::Kdf};
    use pkcs8::{Error as E, pkcs5::Error as P5};
    // The cost parameters come from the file, so cap them before deriving (hang/OOM).
    let too_large = match &info.encryption_algorithm {
        EncryptionScheme::Pbes2(p) => match &p.kdf {
            Kdf::Pbkdf2(k) => k.iteration_count > MAX_PBKDF2_ITERATIONS,
            Kdf::Scrypt(k) => {
                k.cost_parameter > MAX_SCRYPT_N
                    || k.block_size > MAX_SCRYPT_R
                    || k.parallelization > MAX_SCRYPT_P
            }
            _ => false,
        },
        _ => false,
    };
    if too_large {
        return Err(SshError::Unsupported("kdf parameters too large".into()));
    }
    let plain = info.decrypt(pass).map_err(|e| match e {
        // Wrong key: bad CBC padding, or a plaintext that is no PrivateKeyInfo.
        E::EncryptedPrivateKey(P5::DecryptFailed) | E::Asn1(_) | E::KeyMalformed(_) => {
            SshError::WrongPassphrase
        }
        // Unknown PBES1/PBES2 scheme or bad parameters: not the user's passphrase.
        other => SshError::Unsupported(format!("PKCS#8 encryption: {other:?}")),
    })?;
    // Padding can pass by chance (about 1 in 256), then the plaintext is garbage. A valid one
    // that we cannot convert keeps its own Unsupported/Malformed error.
    let info =
        PrivateKeyInfoRef::try_from(plain.as_bytes()).map_err(|_| SshError::WrongPassphrase)?;
    pkcs8_info(&info)
}

fn pkcs8(der: &[u8]) -> Result<KeypairData, SshError> {
    pkcs8_info(&PrivateKeyInfoRef::try_from(der).map_err(malformed)?)
}

fn pkcs8_info(info: &PrivateKeyInfoRef<'_>) -> Result<KeypairData, SshError> {
    let key = info.private_key.as_bytes();
    match info.algorithm.oid.to_string().as_str() {
        OID_RSA => rsa_private(key),
        OID_EC => {
            let curve = info
                .algorithm
                .parameters
                .as_ref()
                .and_then(|p| p.decode_as::<der::asn1::ObjectIdentifier>().ok())
                .map(|o| o.to_string())
                .ok_or_else(|| SshError::Unsupported("EC key without named curve".into()))?;
            ec_private(key, Some(&curve))
        }
        OID_ED25519 => match key {
            // CurvePrivateKey: OCTET STRING wrapping the 32 byte seed.
            [0x04, 0x20, seed @ ..] if seed.len() == 32 => {
                let seed: [u8; 32] = seed.try_into().map_err(malformed)?;
                Ok(Ed25519Keypair::from_seed(&seed).into())
            }
            _ => Err(SshError::Malformed("bad ed25519 private key".into())),
        },
        other => Err(SshError::Unsupported(format!("PKCS#8 algorithm {other}"))),
    }
}

fn rsa_private(pkcs1: &[u8]) -> Result<KeypairData, SshError> {
    let key = rsa::PrivateKey::from_pkcs1_der(pkcs1).map_err(malformed)?;
    Ok(RsaKeypair::try_from(&key).map_err(malformed)?.into())
}

/// `curve` is only a hint; SEC1 normally carries the curve OID, otherwise the key length decides.
fn ec_private(sec1_der: &[u8], curve: Option<&str>) -> Result<KeypairData, SshError> {
    use der::Decode;
    let ec = EcPrivateKey::from_der(sec1_der).map_err(malformed)?;
    let mut named: Vec<String> = curve.map(str::to_string).into_iter().collect();
    if let Some(sec1::EcParameters::NamedCurve(oid)) = &ec.parameters {
        named.push(oid.to_string());
    }
    let sk = ec.private_key;
    let by_len = match sk.len() {
        32 => OID_P256,
        48 => OID_P384,
        66 => OID_P521,
        n => {
            return Err(SshError::Unsupported(format!(
                "EC private key of {n} bytes"
            )));
        }
    };
    if named.iter().any(|n| n != by_len) {
        return Err(SshError::Unsupported(format!("EC curve {named:?}")));
    }
    ec_keypair(by_len, sk)
}

/// Builds the key pair for the curve with the given OID from the raw private scalar.
pub(super) fn ec_keypair(curve_oid: &str, sk: &[u8]) -> Result<KeypairData, SshError> {
    use elliptic_curve::sec1::ToSec1Point;
    let pair = match curve_oid {
        OID_P256 => {
            let k = p256::SecretKey::from_slice(sk).map_err(malformed)?;
            let public = k.public_key().to_sec1_point(false);
            EcdsaKeypair::NistP256 {
                public,
                private: EcdsaPrivateKey::from(k),
            }
        }
        OID_P384 => {
            let k = p384::SecretKey::from_slice(sk).map_err(malformed)?;
            let public = k.public_key().to_sec1_point(false);
            EcdsaKeypair::NistP384 {
                public,
                private: EcdsaPrivateKey::from(k),
            }
        }
        _ => {
            let k = p521::SecretKey::from_slice(sk).map_err(malformed)?;
            let public = k.public_key().to_sec1_point(false);
            EcdsaKeypair::NistP521 {
                public,
                private: EcdsaPrivateKey::from(k),
            }
        }
    };
    Ok(pair.into())
}

pub fn rfc4716(text: &str) -> Result<PublicKey, SshError> {
    let mut comment = String::new();
    let mut body = String::new();
    let mut continued = false;
    for line in text.lines().skip(1) {
        if line.starts_with("---- END") {
            break;
        }
        if continued || line.contains(':') {
            // Header, possibly continued with a trailing backslash.
            if !continued && let Some(c) = line.strip_prefix("Comment:") {
                comment = c.trim().trim_matches('"').to_string();
            }
            continued = line.ends_with('\\');
        } else {
            body.push_str(line.trim());
        }
    }
    let blob = STANDARD.decode(body).map_err(malformed)?;
    let mut key = PublicKey::from_bytes(&blob).map_err(malformed)?;
    key.set_comment(comment);
    Ok(key)
}

pub fn spki(text: &str) -> Result<PublicKey, SshError> {
    let (_, der) = block(text, "PUBLIC KEY")?;
    let info = SubjectPublicKeyInfoRef::try_from(der.as_slice()).map_err(malformed)?;
    let key = info.subject_public_key.raw_bytes();
    let data: KeyData = match info.algorithm.oid.to_string().as_str() {
        OID_RSA => {
            let k = rsa::PublicKey::from_pkcs1_der(key).map_err(malformed)?;
            RsaPublicKey::try_from(k).map_err(malformed)?.into()
        }
        OID_ED25519 => Ed25519PublicKey::try_from(key).map_err(malformed)?.into(),
        OID_EC => {
            let oid = info
                .algorithm
                .parameters
                .as_ref()
                .and_then(|p| p.decode_as::<der::asn1::ObjectIdentifier>().ok())
                .map(|o| o.to_string());
            let point = match oid.as_deref() {
                Some(OID_P256) => EcdsaPublicKey::NistP256(
                    sec1::point::EncodedPoint::from_bytes(key).map_err(malformed)?,
                ),
                Some(OID_P384) => EcdsaPublicKey::NistP384(
                    sec1::point::EncodedPoint::from_bytes(key).map_err(malformed)?,
                ),
                Some(OID_P521) => EcdsaPublicKey::NistP521(
                    sec1::point::EncodedPoint::from_bytes(key).map_err(malformed)?,
                ),
                other => return Err(SshError::Unsupported(format!("EC curve {other:?}"))),
            };
            point.into()
        }
        other => return Err(SshError::Unsupported(format!("SPKI algorithm {other}"))),
    };
    Ok(PublicKey::new(data, ""))
}
