//! Fixed SSH keys with the scalar edge cases that break big-integer encodings.
#![allow(dead_code)]

use std::sync::OnceLock;

use elliptic_curve::sec1::ToSec1Point;
use ssh_key::{
    LineEnding, PrivateKey,
    private::{EcdsaKeypair, EcdsaPrivateKey, Ed25519Keypair},
};
use wirevault_core::ssh::{SshGenerateKind, generate};

fn seed(first: &[u8]) -> [u8; 32] {
    let mut s = [0x42u8; 32];
    s[..first.len()].copy_from_slice(first);
    s
}

fn openssh(key: PrivateKey) -> String {
    key.to_openssh(LineEnding::LF).unwrap().to_string()
}

fn ecdsa256(scalar: [u8; 32]) -> String {
    let k = p256::SecretKey::from_slice(&scalar).unwrap();
    let public = k.public_key().to_sec1_point(false);
    let pair = EcdsaKeypair::NistP256 {
        public,
        private: EcdsaPrivateKey::from(k),
    };
    openssh(PrivateKey::new(pair.into(), "ec@host").unwrap())
}

/// Ed25519 seeds with a leading zero, a leading 0x00 0x7f and the high bit set; ECDSA P-256
/// scalars with a leading zero (and the next byte >= 0x80) and with the high bit set; one RSA key.
pub fn fixed_keys() -> Vec<(&'static str, String)> {
    static RSA: OnceLock<String> = OnceLock::new();
    let ed = |name, first: &[u8]| {
        let pair = Ed25519Keypair::from_seed(&seed(first));
        (
            name,
            openssh(PrivateKey::new(pair.into(), "ed@host").unwrap()),
        )
    };
    vec![
        ed("ed25519 seed 00", &[0x00]),
        ed("ed25519 seed 00 7f", &[0x00, 0x7f]),
        ed("ed25519 seed 80", &[0x80]),
        ("ecdsa256 scalar 00 81", ecdsa256(scalar(&[0x00, 0x81]))),
        ("ecdsa256 scalar c1", ecdsa256(scalar(&[0xc1]))),
        ("rsa3072", RSA.get_or_init(rsa_with_p_below_q).clone()),
    ]
}

fn scalar(first: &[u8]) -> [u8; 32] {
    seed(first)
}

/// PPK needs p > q, so the exporter has to swap them: pick a key where OpenSSH has p < q.
fn rsa_with_p_below_q() -> String {
    for _ in 0..16 {
        let text = generate(SshGenerateKind::Rsa3072, "rsa@host")
            .unwrap()
            .private_openssh
            .unwrap()
            .to_string();
        let key = PrivateKey::from_openssh(&text).unwrap();
        let rsa = key.key_data().rsa().unwrap().private();
        // Equal bit sizes, so the big-endian encodings compare like the numbers.
        if rsa.p().as_bytes() < rsa.q().as_bytes() {
            return text;
        }
    }
    panic!("no RSA key with p < q in 16 tries");
}
