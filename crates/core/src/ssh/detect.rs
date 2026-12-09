//! Input normalisation and format detection.

use zeroize::Zeroizing;

use super::{SourceFormat, SshError};

pub enum Detected {
    OpenSshPrivate,
    Pem(SourceFormat),
    Ppk,
    OpenSshPublic,
    Rfc4716,
    Spki,
    Certificate,
}

/// Strips BOM and surrounding whitespace, converts CRLF to LF.
pub fn normalize(data: &[u8]) -> Result<Zeroizing<String>, SshError> {
    let text = std::str::from_utf8(data).map_err(|_| SshError::UnknownFormat)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text).trim();
    // Pre-sized so it never reallocates (a realloc would leave an unzeroized copy behind).
    let mut out = Zeroizing::new(String::with_capacity(text.len()));
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' && chars.peek() == Some(&'\n') {
            continue;
        }
        out.push(c);
    }
    Ok(out)
}

pub fn detect(text: &str) -> Result<Detected, SshError> {
    let has = |label: &str| text.contains(&format!("-----BEGIN {label}-----"));
    if has("OPENSSH PRIVATE KEY") {
        return Ok(Detected::OpenSshPrivate);
    }
    // Legacy encrypted PEM (Proc-Type/DEK-Info headers) is handled inside `pem::private`.
    if has("RSA PRIVATE KEY") {
        return Ok(Detected::Pem(SourceFormat::Pkcs1));
    }
    if has("EC PRIVATE KEY") {
        return Ok(Detected::Pem(SourceFormat::Sec1));
    }
    if has("DSA PRIVATE KEY") {
        return Ok(Detected::Pem(SourceFormat::PemDsa));
    }
    if has("PRIVATE KEY") || has("ENCRYPTED PRIVATE KEY") {
        return Ok(Detected::Pem(SourceFormat::Pkcs8));
    }
    if has("PUBLIC KEY") {
        return Ok(Detected::Spki);
    }
    if text.starts_with("---- BEGIN SSH2 PUBLIC KEY ----") {
        return Ok(Detected::Rfc4716);
    }
    if text.starts_with("PuTTY-User-Key-File-") {
        return Ok(Detected::Ppk);
    }
    let first = text.split_whitespace().next().unwrap_or("");
    if first.ends_with("-cert-v01@openssh.com") {
        return Ok(Detected::Certificate);
    }
    if first.starts_with("ssh-") || first.starts_with("ecdsa-sha2-") || first.starts_with("sk-") {
        return Ok(Detected::OpenSshPublic);
    }
    Err(SshError::UnknownFormat)
}
