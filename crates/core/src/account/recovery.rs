//! Recovery codes: Crockford Base32 without I, L, O and U, 6 groups of 4 characters.
//! Ported from WireTerm `cloud/crypto.rs`.

use zeroize::Zeroizing;

use crate::CoreError;
use crate::crypto::random_array;

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const GROUPS: usize = 6;
const GROUP_LEN: usize = 4;

/// 120 bits, shown with hyphens: `WT7K-4M2P-9XQD-R3FV-8HLN-2JWC`.
pub fn new_code() -> Result<Zeroizing<String>, CoreError> {
    let raw = Zeroizing::new(random_array::<{ GROUPS * GROUP_LEN }>()?);
    // Pre-sized so pushing never reallocates (a realloc would leave an unzeroed copy).
    let mut out = Zeroizing::new(String::with_capacity(GROUPS * (GROUP_LEN + 1)));
    for (i, b) in raw.iter().enumerate() {
        if i > 0 && i % GROUP_LEN == 0 {
            out.push('-');
        }
        // 32 divides 256, so the mapping is unbiased.
        out.push(ALPHABET[(*b % 32) as usize] as char);
    }
    Ok(out)
}

/// Upper case, no spaces or hyphens, I/L -> 1 and O -> 0, regrouped with hyphens.
/// Characters outside the alphabet stay: such a code fails at `open`, never panics.
pub fn normalize(code: &str) -> Zeroizing<String> {
    let n = code.chars().filter(char::is_ascii_alphanumeric).count();
    let mut out = Zeroizing::new(String::with_capacity(n + n / GROUP_LEN));
    for (i, c) in code.chars().filter(char::is_ascii_alphanumeric).enumerate() {
        if i > 0 && i % GROUP_LEN == 0 {
            out.push('-');
        }
        out.push(match c.to_ascii_uppercase() {
            'I' | 'L' => '1',
            'O' => '0',
            u => u,
        });
    }
    out
}

/// First group in plaintext: tells the matching wrap apart without eight Argon2 runs.
/// It gives away 20 of 120 bits.
pub fn label(code: &str) -> String {
    normalize(code).chars().take(GROUP_LEN).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_code_has_six_groups_in_the_alphabet() {
        let c = new_code().unwrap();
        let g: Vec<&str> = c.split('-').collect();
        assert_eq!(g.len(), GROUPS);
        assert!(g.iter().all(|g| g.len() == GROUP_LEN));
        assert!(c.bytes().all(|b| b == b'-' || ALPHABET.contains(&b)));
    }
}
