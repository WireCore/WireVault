//! The code both sides show when the desktop app and a browser extension
//! pair: the same six digits from both public keys and the pairing nonce.

use hkdf::Hkdf;
use sha2::Sha256;

use super::KEY_LEN;

const INFO: &[u8] = b"wirevault/pair-code/v1";

/// HKDF-SHA256(salt = `nonce`, ikm = lower key || higher key, info), the
/// first 8 bytes as a big-endian integer mod 10^6, with leading zeros. The
/// keys are sorted, so the order of `a` and `b` does not matter; the bias of
/// the reduction is below 10^-13.
pub fn pairing_code(a: &[u8; KEY_LEN], b: &[u8; KEY_LEN], nonce: &[u8]) -> String {
    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
    let mut ikm = [0u8; 2 * KEY_LEN];
    ikm[..KEY_LEN].copy_from_slice(lo);
    ikm[KEY_LEN..].copy_from_slice(hi);
    let mut out = [0u8; 8];
    Hkdf::<Sha256>::new(Some(nonce), &ikm)
        .expand(INFO, &mut out)
        .expect("8 bytes is a valid HKDF-SHA256 output length");
    format!("{:06}", u64::from_be_bytes(out) % 1_000_000)
}
