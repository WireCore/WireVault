//! SSH key import: detects the format, decrypts if needed and normalises to OpenSSH.

mod agent;
mod certificate;
mod detect;
mod export;
mod fingerprint;
mod generate;
mod legacy_pem;
mod openssh;
mod pem;
mod ppk;

use serde::Serialize;
use ssh_key::{Algorithm, LineEnding, PrivateKey, PublicKey, public::KeyData};
use zeroize::Zeroizing;

pub use agent::{
    agent_host_key, agent_public_blob, agent_sign, agent_verify, host_key_fingerprint,
};
pub use certificate::{
    CLOCK_SKEW_SECS, SshCertificate, SshCertificateStatus, agent_certificate_blob, read_certificate,
};
use detect::Detected;
pub use export::{SshExportFormat, export};
pub use generate::{SshGenerateKind, generate};

/// Inputs larger than this are rejected before any parsing.
pub const MAX_IMPORT_BYTES: usize = 65536;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SshKeyKind {
    Private,
    Public,
    Certificate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SourceFormat {
    OpenSsh,
    Pkcs1,
    Pkcs8,
    Sec1,
    PemDsa,
    PuttyV2,
    PuttyV3,
    OpenSshPublic,
    Rfc4716Public,
    SpkiPublic,
    OpenSshCertificate,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SshError {
    TooLarge,
    UnknownFormat,
    PassphraseRequired,
    WrongPassphrase,
    Unsupported(String),
    Malformed(String),
}

impl SshError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::TooLarge => "SSH_TOO_LARGE",
            Self::UnknownFormat => "SSH_UNKNOWN_FORMAT",
            Self::PassphraseRequired => "SSH_PASSPHRASE_REQUIRED",
            Self::WrongPassphrase => "SSH_WRONG_PASSPHRASE",
            Self::Unsupported(_) => "SSH_UNSUPPORTED",
            Self::Malformed(_) => "SSH_MALFORMED",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKey {
    pub kind: SshKeyKind,
    /// OpenSSH algorithm name, e.g. `ssh-ed25519` or `sk-ssh-ed25519@openssh.com`.
    pub algorithm: String,
    pub bits: Option<u32>,
    pub comment: String,
    pub public_openssh: String,
    pub fingerprint_sha256: String,
    pub fingerprint_md5: String,
    /// Always the unencrypted OpenSSH private key (what the vault stores).
    pub private_openssh: Option<Zeroizing<String>>,
    pub security_key: bool,
    pub source_format: SourceFormat,
}

pub(crate) fn malformed(e: impl core::fmt::Debug) -> SshError {
    SshError::Malformed(format!("{e:?}"))
}

pub(crate) fn unhex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) || !s.is_ascii() {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}

pub fn import(data: &[u8], passphrase: Option<&str>) -> Result<SshKey, SshError> {
    if data.len() > MAX_IMPORT_BYTES {
        return Err(SshError::TooLarge);
    }
    let text = detect::normalize(data)?;
    match detect::detect(&text)? {
        Detected::OpenSshPrivate => {
            private(&openssh::private(&text, passphrase)?, SourceFormat::OpenSsh)
        }
        Detected::Pem(format) => private(&pem::private(&text, format, passphrase)?, format),
        Detected::Ppk => {
            let (key, format) = ppk::private(&text, passphrase)?;
            private(&key, format)
        }
        Detected::OpenSshPublic => public(&openssh::public(&text)?, SourceFormat::OpenSshPublic),
        Detected::Rfc4716 => public(&pem::rfc4716(&text)?, SourceFormat::Rfc4716Public),
        Detected::Spki => public(&pem::spki(&text)?, SourceFormat::SpkiPublic),
        Detected::Certificate => certificate(&text),
    }
}

fn bits(key: &KeyData) -> Option<u32> {
    match key {
        KeyData::Rsa(k) => Some(k.key_size()),
        KeyData::Dsa(k) => u32::try_from(k.p().as_bytes().len() * 8).ok(),
        KeyData::Ed25519(_) | KeyData::SkEd25519(_) | KeyData::SkEcdsaSha2NistP256(_) => Some(256),
        KeyData::Ecdsa(k) => match k.algorithm().as_str() {
            "ecdsa-sha2-nistp256" => Some(256),
            "ecdsa-sha2-nistp384" => Some(384),
            "ecdsa-sha2-nistp521" => Some(521),
            _ => None,
        },
        _ => None,
    }
}

fn build(
    kind: SshKeyKind,
    key: &KeyData,
    comment: &str,
    public_openssh: String,
    blob: &[u8],
    private_openssh: Option<Zeroizing<String>>,
    source_format: SourceFormat,
) -> SshKey {
    let algorithm = key.algorithm();
    SshKey {
        kind,
        algorithm: algorithm.as_str().to_string(),
        bits: bits(key),
        comment: comment.to_string(),
        public_openssh,
        fingerprint_sha256: fingerprint::sha256(blob),
        fingerprint_md5: fingerprint::md5(blob),
        private_openssh,
        security_key: matches!(
            algorithm,
            Algorithm::SkEd25519 | Algorithm::SkEcdsaSha2NistP256
        ),
        source_format,
    }
}

fn private(key: &PrivateKey, format: SourceFormat) -> Result<SshKey, SshError> {
    let public = key.public_key();
    Ok(build(
        SshKeyKind::Private,
        public.key_data(),
        key.comment().as_ref(),
        public.to_openssh().map_err(malformed)?,
        &public.to_bytes().map_err(malformed)?,
        Some(key.to_openssh(LineEnding::LF).map_err(malformed)?),
        format,
    ))
}

fn public(key: &PublicKey, format: SourceFormat) -> Result<SshKey, SshError> {
    Ok(build(
        SshKeyKind::Public,
        key.key_data(),
        key.comment().as_ref(),
        key.to_openssh().map_err(malformed)?,
        &key.to_bytes().map_err(malformed)?,
        None,
        format,
    ))
}

fn certificate(text: &str) -> Result<SshKey, SshError> {
    let cert = openssh::certificate(text)?;
    // Like `ssh-keygen -l`, fingerprint the certified key, not the certificate blob.
    let plain = PublicKey::new(cert.public_key().clone(), "");
    Ok(build(
        SshKeyKind::Certificate,
        cert.public_key(),
        cert.comment(),
        cert.to_openssh().map_err(malformed)?,
        &plain.to_bytes().map_err(malformed)?,
        None,
        SourceFormat::OpenSshCertificate,
    ))
}

// Manual impl: the derived one would print the unencrypted private key.
impl core::fmt::Debug for SshKey {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("SshKey")
            .field("kind", &self.kind)
            .field("algorithm", &self.algorithm)
            .field("bits", &self.bits)
            .field("comment", &self.comment)
            .field("public_openssh", &self.public_openssh)
            .field("fingerprint_sha256", &self.fingerprint_sha256)
            .field("fingerprint_md5", &self.fingerprint_md5)
            .field(
                "private_openssh",
                &self.private_openssh.as_ref().map(|_| "<redacted>"),
            )
            .field("security_key", &self.security_key)
            .field("source_format", &self.source_format)
            .finish()
    }
}
