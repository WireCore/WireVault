//! Traditional OpenSSL PEM encryption (`Proc-Type: 4,ENCRYPTED` + `DEK-Info`), as used by
//! `RSA PRIVATE KEY`, `EC PRIVATE KEY` and `DSA PRIVATE KEY` blocks.

use aes::{Aes128, Aes192, Aes256};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use cbc::cipher::{BlockModeDecrypt, BlockModeEncrypt, KeyIvInit, block_padding::Pkcs7};
use des::TdesEde3;
use md5::{Digest, Md5};
use zeroize::Zeroizing;

use super::{SshError, malformed, unhex};

/// OpenSSL `EVP_BytesToKey` with MD5, one iteration.
fn bytes_to_key(pass: &[u8], salt: &[u8], len: usize) -> Zeroizing<Vec<u8>> {
    let mut key = Zeroizing::new(Vec::with_capacity(len + 16));
    // Fixed size: replacing a Vec would free the previous digest unzeroized.
    let mut prev = Zeroizing::new([0u8; 16]);
    let mut first = true;
    while key.len() < len {
        let mut h = Md5::new();
        if !first {
            h.update(prev.as_slice());
        }
        first = false;
        h.update(pass);
        h.update(salt);
        prev.copy_from_slice(&h.finalize());
        key.extend_from_slice(prev.as_slice());
    }
    key.truncate(len);
    key
}

/// Decrypts the PEM block with the given label. The returned DER is the plain key structure.
pub fn decrypt(
    text: &str,
    label: &str,
    passphrase: Option<&str>,
) -> Result<Zeroizing<Vec<u8>>, SshError> {
    let begin = format!("-----BEGIN {label}-----");
    let end = format!("-----END {label}-----");
    let from = text.find(&begin).ok_or(SshError::UnknownFormat)? + begin.len();
    let to = text[from..]
        .find(&end)
        .ok_or_else(|| malformed("missing PEM end line"))?;
    let mut encrypted = false;
    let mut dek = None;
    let mut body = String::new();
    let mut in_headers = true;
    for line in text[from..from + to].trim_start().lines().map(str::trim) {
        if in_headers && let Some((k, v)) = line.split_once(':') {
            match k {
                "Proc-Type" => encrypted = v.contains("ENCRYPTED"),
                "DEK-Info" => dek = v.trim().split_once(','),
                _ => {}
            }
        } else if line.is_empty() {
            in_headers = false;
        } else {
            in_headers = false;
            body.push_str(line);
        }
    }
    let data = STANDARD.decode(body).map_err(malformed)?;
    if !encrypted {
        return Ok(Zeroizing::new(data));
    }
    let (cipher, iv) = dek.ok_or_else(|| malformed("Proc-Type without DEK-Info"))?;
    let (cipher, iv) = (
        cipher.trim(),
        unhex(iv.trim()).ok_or_else(|| malformed("DEK-Info IV"))?,
    );
    let key_len = match cipher {
        "AES-128-CBC" => 16,
        "AES-192-CBC" => 24,
        "AES-256-CBC" => 32,
        "DES-EDE3-CBC" => 24,
        other => return Err(SshError::Unsupported(other.into())),
    };
    let pass = passphrase.ok_or(SshError::PassphraseRequired)?;
    // OpenSSL uses the first 8 IV bytes as the salt.
    let salt = iv
        .get(..8)
        .ok_or_else(|| malformed("DEK-Info IV too short"))?;
    let key = bytes_to_key(pass.as_bytes(), salt, key_len);
    let mut buf = Zeroizing::new(data);
    let n = {
        macro_rules! run {
            ($c:ty) => {
                cbc::Decryptor::<$c>::new_from_slices(&key, &iv)
                    .map_err(|_| malformed("DEK-Info IV length"))?
                    .decrypt_padded::<Pkcs7>(&mut buf)
                    // Bad padding means the derived key was wrong.
                    .map_err(|_| SshError::WrongPassphrase)?
                    .len()
            };
        }
        match cipher {
            "AES-128-CBC" => run!(Aes128),
            "AES-192-CBC" => run!(Aes192),
            "AES-256-CBC" => run!(Aes256),
            _ => run!(TdesEde3),
        }
    };
    buf.truncate(n);
    Ok(buf)
}

/// Encrypts a DER structure into a `Proc-Type: 4,ENCRYPTED` PEM block (AES-256-CBC).
pub fn encrypt(label: &str, der: &[u8], passphrase: &str) -> Result<Zeroizing<String>, SshError> {
    let mut iv = [0u8; 16];
    getrandom::fill(&mut iv).map_err(malformed)?;
    // OpenSSL uses the first 8 IV bytes as the salt.
    let key = bytes_to_key(passphrase.as_bytes(), &iv[..8], 32);
    let mut buf = Zeroizing::new(vec![0u8; (der.len() / 16 + 1) * 16]);
    buf[..der.len()].copy_from_slice(der);
    let encrypted = cbc::Encryptor::<Aes256>::new_from_slices(&key, &iv)
        .map_err(malformed)?
        .encrypt_padded::<Pkcs7>(&mut buf, der.len())
        .map_err(malformed)?;
    let iv_hex: String = iv.iter().map(|b| format!("{b:02X}")).collect();
    let mut out = Zeroizing::new(format!(
        "-----BEGIN {label}-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,{iv_hex}\n\n"
    ));
    let b64 = STANDARD.encode(encrypted);
    for line in b64.as_bytes().chunks(64) {
        out.push_str(core::str::from_utf8(line).map_err(malformed)?);
        out.push('\n');
    }
    out.push_str(&format!("-----END {label}-----\n"));
    Ok(out)
}
