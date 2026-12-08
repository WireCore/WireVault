//! Fingerprints over the SSH wire blob, in the format of `ssh-keygen -l`.

use base64::Engine;
use base64::engine::general_purpose::STANDARD_NO_PAD;
use md5::{Digest as _, Md5};
use sha2::Sha256;

pub fn sha256(blob: &[u8]) -> String {
    format!("SHA256:{}", STANDARD_NO_PAD.encode(Sha256::digest(blob)))
}

pub fn md5(blob: &[u8]) -> String {
    let hex: Vec<String> = Md5::digest(blob)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("MD5:{}", hex.join(":"))
}
