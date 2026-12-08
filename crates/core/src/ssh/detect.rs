//! Input normalisation and format detection.

use zeroize::Zeroizing;

use super::{SourceFormat, SshError};

pub enum Detected {
    OpenSshPrivate,
    Pem(SourceFormat),
    OpenSshPublic,
    Rfc4716,
    Spki,
    Certificate,
    Unsupported(&'static str),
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
    let legacy_encrypted = text.contains("DEK-Info:") || text.contains("Proc-Type:");
    if has("OPENSSH PRIVATE KEY") {
        return Ok(Detected::OpenSshPrivate);
    }
    if has("RSA PRIVATE KEY") || has("EC PRIVATE KEY") {
        if legacy_encrypted {
            return Ok(Detected::Unsupported(
                "legacy encrypted PEM (DEK-Info), follows in Task 4",
            ));
        }
        return Ok(Detected::Pem(if has("RSA PRIVATE KEY") {
            SourceFormat::Pkcs1
        } else {
            SourceFormat::Sec1
        }));
    }
    if has("DSA PRIVATE KEY") {
        return Ok(Detected::Unsupported("DSA PEM, follows in Task 4"));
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
        return Ok(Detected::Unsupported("PuTTY PPK, follows in Task 4"));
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
