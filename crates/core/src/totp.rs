//! TOTP (RFC 6238): parses `otpauth://totp/...` URIs and bare Base32 secrets, computes codes.

use hmac::{Hmac, KeyInit, Mac};
use sha1::Sha1;
use sha2::{Sha256, Sha512};
use zeroize::Zeroizing;

use crate::CoreError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TotpAlgorithm {
    Sha1,
    Sha256,
    Sha512,
}

pub struct TotpParams {
    pub secret: Zeroizing<Vec<u8>>,
    pub algorithm: TotpAlgorithm,
    pub digits: u32,
    pub period: u64,
    pub issuer: Option<String>,
    pub account: Option<String>,
}

// Manual impl: the secret must not end up in logs.
impl core::fmt::Debug for TotpParams {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("TotpParams")
            .field("secret", &"<redacted>")
            .field("algorithm", &self.algorithm)
            .field("digits", &self.digits)
            .field("period", &self.period)
            .field("issuer", &self.issuer)
            .field("account", &self.account)
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TotpCode {
    pub code: String,
    /// Seconds until the code changes.
    pub remaining: u64,
}

fn percent_decode(s: &str, plus_is_space: bool) -> Result<String, CoreError> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' => {
                let hex = s.get(i + 1..i + 3).ok_or(CoreError::TotpInvalid)?;
                out.push(u8::from_str_radix(hex, 16).map_err(|_| CoreError::TotpInvalid)?);
                i += 3;
                continue;
            }
            b'+' if plus_is_space => out.push(b' '),
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8(out).map_err(|_| CoreError::TotpInvalid)
}

/// RFC 4648 Base32; case-insensitive, whitespace and `=` padding tolerated.
fn base32_decode(s: &str) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    let mut out = Zeroizing::new(Vec::new());
    let (mut buf, mut bits) = (0u32, 0u32);
    for c in s.chars().filter(|c| !c.is_whitespace()) {
        let v = match c.to_ascii_uppercase() {
            c @ 'A'..='Z' => c as u32 - 'A' as u32,
            c @ '2'..='7' => c as u32 - '2' as u32 + 26,
            '=' => continue,
            _ => return Err(CoreError::TotpInvalid),
        };
        buf = (buf << 5) | v;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    if out.is_empty() {
        return Err(CoreError::TotpInvalid);
    }
    Ok(out)
}

pub fn parse(input: &str) -> Result<TotpParams, CoreError> {
    let input = input.trim();
    let Some(rest) = input.strip_prefix("otpauth://") else {
        return Ok(TotpParams {
            secret: base32_decode(input)?,
            algorithm: TotpAlgorithm::Sha1,
            digits: 6,
            period: 30,
            issuer: None,
            account: None,
        });
    };
    let rest = rest.strip_prefix("totp/").ok_or(CoreError::TotpInvalid)?;
    let (label, query) = rest.split_once('?').unwrap_or((rest, ""));
    let label = percent_decode(label, false)?;
    let (mut issuer, account) = match label.split_once(':') {
        Some((i, a)) => (Some(i.trim().to_string()), a.trim().to_string()),
        None => (None, label.trim().to_string()),
    };
    let mut p = TotpParams {
        secret: Zeroizing::new(Vec::new()),
        algorithm: TotpAlgorithm::Sha1,
        digits: 6,
        period: 30,
        issuer: None,
        account: (!account.is_empty()).then_some(account),
    };
    let mut have_secret = false;
    for pair in query.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let v = Zeroizing::new(percent_decode(v, true)?);
        match k.to_ascii_lowercase().as_str() {
            "secret" => {
                p.secret = base32_decode(&v)?;
                have_secret = true;
            }
            "issuer" => issuer = Some(v.to_string()),
            "algorithm" => {
                p.algorithm = match v.to_ascii_uppercase().as_str() {
                    "SHA1" => TotpAlgorithm::Sha1,
                    "SHA256" => TotpAlgorithm::Sha256,
                    "SHA512" => TotpAlgorithm::Sha512,
                    _ => return Err(CoreError::TotpInvalid),
                }
            }
            "digits" => {
                p.digits = v.parse().map_err(|_| CoreError::TotpInvalid)?;
                if !(6..=8).contains(&p.digits) {
                    return Err(CoreError::TotpInvalid);
                }
            }
            "period" => {
                p.period = v.parse().map_err(|_| CoreError::TotpInvalid)?;
                if !(1..=300).contains(&p.period) {
                    return Err(CoreError::TotpInvalid);
                }
            }
            _ => {}
        }
    }
    if !have_secret {
        return Err(CoreError::TotpInvalid);
    }
    p.issuer = issuer.filter(|i| !i.is_empty());
    Ok(p)
}

fn mac<M: Mac + KeyInit>(key: &[u8], msg: &[u8]) -> Zeroizing<Vec<u8>> {
    // HMAC accepts any key length, so this cannot fail.
    let mut m = <M as KeyInit>::new_from_slice(key).expect("hmac key length");
    m.update(msg);
    Zeroizing::new(m.finalize().into_bytes().to_vec())
}

pub fn code(params: &TotpParams, unix_seconds: u64) -> TotpCode {
    let counter = (unix_seconds / params.period).to_be_bytes();
    let key = &params.secret[..];
    let h = match params.algorithm {
        TotpAlgorithm::Sha1 => mac::<Hmac<Sha1>>(key, &counter),
        TotpAlgorithm::Sha256 => mac::<Hmac<Sha256>>(key, &counter),
        TotpAlgorithm::Sha512 => mac::<Hmac<Sha512>>(key, &counter),
    };
    let o = (h[h.len() - 1] & 0x0f) as usize;
    let bin = u32::from_be_bytes([h[o] & 0x7f, h[o + 1], h[o + 2], h[o + 3]]);
    let n = bin % 10u32.pow(params.digits);
    TotpCode {
        code: format!("{n:0width$}", width = params.digits as usize),
        remaining: params.period - unix_seconds % params.period,
    }
}
