//! The OpenSSH certificate of a stored SSH key (the `certificate` of an `sshKey` value): whether
//! the agents offer it next to the key, and what the editor shows. The CA's signature is the
//! server's to check; here only the key, the type and the validity count.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Serialize;
use ssh_key::{Certificate, PublicKey};

use super::{MAX_IMPORT_BYTES, SshError, malformed};

/// How far a certificate's start may lie ahead of this clock: CAs date certificates from their
/// own clock (some backdate a minute for skew), so one issued just now still counts on a device
/// whose clock is a little behind. The end is exact, as OpenSSH's sshd checks it: an expired
/// certificate is never offered.
pub const CLOCK_SKEW_SECS: u64 = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SshCertificateStatus {
    Valid,
    Expired,
    NotYetValid,
    /// Certifies another key than the stored one.
    OtherKey,
    /// A host certificate: no use for logging in.
    HostCertificate,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshCertificate {
    /// At the `now` it was read with; only `Valid` is offered.
    pub status: SshCertificateStatus,
    pub key_id: String,
    pub principals: Vec<String>,
    /// Unix seconds; `None`: no start.
    pub valid_after: Option<u64>,
    /// Unix seconds, the first one it is no longer valid; `None`: forever.
    pub valid_before: Option<u64>,
    /// The wire blob the agent lists and gets back in SIGN_REQUEST.
    #[serde(skip)]
    pub blob: Vec<u8>,
}

/// Reads `certificate` (one OpenSSH certificate line) for the key whose wire blob is
/// `public_blob`, at `now` (Unix seconds). Malformed or truncated: an error, never a status.
pub fn read_certificate(
    certificate: &str,
    public_blob: &[u8],
    now: u64,
) -> Result<SshCertificate, SshError> {
    if certificate.len() > MAX_IMPORT_BYTES {
        return Err(SshError::TooLarge);
    }
    let cert = Certificate::from_openssh(certificate.trim()).map_err(malformed)?;
    // The bytes as the CA signed them: a re-encoding may differ (a redundant leading zero in an
    // mpint), and the server checks the signature over these.
    let blob = certificate
        .split_whitespace()
        .nth(1)
        .and_then(|b64| STANDARD.decode(b64).ok())
        .ok_or_else(|| malformed("base64"))?;
    let key = PublicKey::from_bytes(public_blob).map_err(malformed)?;
    let (after, before) = (cert.valid_after(), cert.valid_before());
    let status = if cert.public_key() != key.key_data() {
        SshCertificateStatus::OtherKey
    } else if cert.cert_type().is_host() {
        SshCertificateStatus::HostCertificate
    } else if now >= before {
        SshCertificateStatus::Expired
    } else if after > now.saturating_add(CLOCK_SKEW_SECS) {
        SshCertificateStatus::NotYetValid
    } else {
        SshCertificateStatus::Valid
    };
    Ok(SshCertificate {
        status,
        key_id: cert.key_id().to_string(),
        principals: cert.valid_principals().to_vec(),
        valid_after: (after != 0).then_some(after),
        valid_before: (before != u64::MAX).then_some(before),
        blob,
    })
}

/// The certificate's blob an agent lists next to the key `public_blob` at `now`: only a valid
/// user certificate of that very key, else `None`.
pub fn agent_certificate_blob(certificate: &str, public_blob: &[u8], now: u64) -> Option<Vec<u8>> {
    read_certificate(certificate, public_blob, now)
        .ok()
        .filter(|c| c.status == SshCertificateStatus::Valid)
        .map(|c| c.blob)
}
