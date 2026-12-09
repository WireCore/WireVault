//! Password and passphrase generator. All randomness uses rejection sampling, never modulo.

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::CoreError;

const WORDLIST: &str = include_str!("eff_large.txt");
const LOWER: &str = "abcdefghijklmnopqrstuvwxyz";
const UPPER: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS: &str = "0123456789";
const SYMBOLS: &str = "!@#$%^&*-_=+?";
const AMBIGUOUS: [char; 5] = ['0', 'O', '1', 'l', 'I'];

/// The EFF large wordlist (7776 words), see `THIRD_PARTY_NOTICES.md`.
pub static WORDS: std::sync::LazyLock<Vec<&'static str>> =
    std::sync::LazyLock::new(|| WORDLIST.lines().collect());

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PasswordOptions {
    pub length: usize,
    pub lower: bool,
    pub upper: bool,
    pub digits: bool,
    pub symbols: bool,
    pub avoid_ambiguous: bool,
}

impl Default for PasswordOptions {
    fn default() -> Self {
        Self {
            length: 20,
            lower: true,
            upper: true,
            digits: true,
            symbols: true,
            avoid_ambiguous: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PassphraseOptions {
    pub words: usize,
    pub separator: String,
    pub capitalize: bool,
    pub include_number: bool,
}

impl Default for PassphraseOptions {
    fn default() -> Self {
        Self {
            words: 5,
            separator: "-".into(),
            capitalize: false,
            include_number: false,
        }
    }
}

/// Uniform value in `0..n` (`n > 0`) by rejection sampling.
fn below(n: usize) -> Result<usize, CoreError> {
    let n = n as u64;
    // Largest multiple of n that fits in 2^64; values at or above it are rejected.
    let zone = u64::MAX - (u64::MAX % n + 1) % n;
    loop {
        let x = u64::from_le_bytes(crate::crypto::random_array()?);
        if x <= zone {
            return Ok((x % n) as usize);
        }
    }
}

fn classes(o: &PasswordOptions) -> Vec<Vec<char>> {
    [
        (o.lower, LOWER),
        (o.upper, UPPER),
        (o.digits, DIGITS),
        (o.symbols, SYMBOLS),
    ]
    .into_iter()
    .filter(|(on, _)| *on)
    .map(|(_, s)| {
        s.chars()
            .filter(|c| !(o.avoid_ambiguous && AMBIGUOUS.contains(c)))
            .collect()
    })
    .collect()
}

fn check_password(o: &PasswordOptions) -> Result<Vec<Vec<char>>, CoreError> {
    let classes = classes(o);
    if !(4..=128).contains(&o.length) || classes.is_empty() {
        return Err(CoreError::GeneratorOptions);
    }
    Ok(classes)
}

pub fn password(o: &PasswordOptions) -> Result<Zeroizing<String>, CoreError> {
    let classes = check_password(o)?;
    let all: Vec<char> = classes.iter().flatten().copied().collect();
    let mut chars: Vec<char> = Vec::with_capacity(o.length);
    for c in &classes {
        chars.push(c[below(c.len())?]);
    }
    while chars.len() < o.length {
        chars.push(all[below(all.len())?]);
    }
    // Fisher-Yates, so the guaranteed characters do not sit at the front.
    for i in (1..chars.len()).rev() {
        chars.swap(i, below(i + 1)?);
    }
    let out: String = chars.iter().collect();
    zeroize::Zeroize::zeroize(&mut chars);
    Ok(Zeroizing::new(out))
}

pub fn passphrase(o: &PassphraseOptions) -> Result<Zeroizing<String>, CoreError> {
    if !(3..=20).contains(&o.words) {
        return Err(CoreError::GeneratorOptions);
    }
    // An empty separator is only readable when the words are capitalized.
    let sep = o.separator.chars().count();
    if sep > 3 || (sep == 0 && !o.capitalize) {
        return Err(CoreError::GeneratorOptions);
    }
    let mut words = Zeroizing::new(Vec::<String>::with_capacity(o.words));
    for _ in 0..o.words {
        let w = WORDS[below(WORDS.len())?];
        words.push(if o.capitalize {
            let mut c = w.chars();
            c.next().map_or_else(String::new, |f| {
                f.to_ascii_uppercase().to_string() + c.as_str()
            })
        } else {
            w.to_string()
        });
    }
    if o.include_number {
        let i = below(o.words)?;
        words[i].push_str(&below(10)?.to_string());
    }
    Ok(Zeroizing::new(words.join(&o.separator)))
}

pub trait GeneratorOptions {
    fn entropy_bits(&self) -> f64;
}

impl GeneratorOptions for PasswordOptions {
    /// Ignores the at-least-one-per-class constraint, which lowers the real value slightly.
    fn entropy_bits(&self) -> f64 {
        let pool: usize = classes(self).iter().map(Vec::len).sum();
        self.length as f64 * (pool.max(1) as f64).log2()
    }
}

impl GeneratorOptions for PassphraseOptions {
    fn entropy_bits(&self) -> f64 {
        let mut bits = self.words as f64 * (WORDS.len() as f64).log2();
        if self.include_number {
            bits += (10.0 * self.words as f64).log2();
        }
        bits
    }
}

pub fn entropy_bits(o: &impl GeneratorOptions) -> f64 {
    o.entropy_bits()
}
