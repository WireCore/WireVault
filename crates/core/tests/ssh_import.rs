use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::Value;
use wirevault_core::ssh::{MAX_IMPORT_BYTES, SshError, SshKeyKind, import};

const PASS: &str = "wirevault-test";

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/ssh")
}

fn read(name: &str) -> Vec<u8> {
    fs::read(dir().join(name)).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn expected() -> Vec<Value> {
    serde_json::from_slice(&read("expected.json")).unwrap()
}

fn fingerprint_of(file: &str) -> String {
    let all = expected();
    let e = all.iter().find(|e| e["file"] == file).unwrap();
    e["fingerprintSha256"].as_str().unwrap().to_string()
}

#[test]
fn every_fixture_matches_expected() {
    let all = expected();
    assert!(all.len() > 100, "expected.json looks truncated");
    for e in &all {
        let file = e["file"].as_str().unwrap();
        let pass = e["encrypted"].as_bool().unwrap().then_some(PASS);
        let k = import(&read(file), pass).unwrap_or_else(|err| panic!("{file}: {err:?}"));
        let v = serde_json::to_value(&k).unwrap();
        assert_eq!(v["kind"], e["kind"], "{file} kind");
        assert_eq!(v["algorithm"], e["algorithm"], "{file} algorithm");
        assert_eq!(v["bits"], e["bits"], "{file} bits");
        assert_eq!(v["sourceFormat"], e["format"], "{file} format");
        assert_eq!(
            v["fingerprintSha256"], e["fingerprintSha256"],
            "{file} sha256"
        );
        assert_eq!(v["fingerprintMd5"], e["fingerprintMd5"], "{file} md5");
        if k.kind == SshKeyKind::Private {
            let p = k.private_openssh.as_ref().expect(file);
            assert!(
                p.starts_with("-----BEGIN OPENSSH PRIVATE KEY-----"),
                "{file}"
            );
            let again = import(p.as_bytes(), None).unwrap();
            assert_eq!(
                again.fingerprint_sha256, k.fingerprint_sha256,
                "{file} re-import"
            );
        } else {
            assert!(k.private_openssh.is_none(), "{file}");
        }
    }
}

#[test]
fn encrypted_without_passphrase_is_passphrase_required() {
    for f in ["openssh_ed25519_enc", "pkcs8_rsa_enc.pem"] {
        assert!(
            matches!(import(&read(f), None), Err(SshError::PassphraseRequired)),
            "{f}"
        );
    }
}

#[test]
fn encrypted_with_wrong_passphrase_is_wrong_passphrase() {
    let d = read("openssh_ed25519_enc");
    assert!(matches!(
        import(&d, Some("nope")),
        Err(SshError::WrongPassphrase)
    ));
}

#[test]
fn pkcs8_encrypted_wrong_passphrase_is_wrong_passphrase() {
    let d = read("pkcs8_rsa_enc.pem");
    assert!(matches!(
        import(&d, Some("nope")),
        Err(SshError::WrongPassphrase)
    ));
}

#[test]
fn crlf_bom_and_surrounding_whitespace_are_accepted() {
    let mut d = b"\xEF\xBB\xBF\r\n  ".to_vec();
    d.extend(
        String::from_utf8(read("openssh_ed25519"))
            .unwrap()
            .replace('\n', "\r\n")
            .bytes(),
    );
    d.extend(b"\r\n\r\n");
    let k = import(&d, None).unwrap();
    assert_eq!(k.fingerprint_sha256, fingerprint_of("openssh_ed25519"));
}

#[test]
fn oversized_input_is_rejected_quickly() {
    let d = vec![b'A'; MAX_IMPORT_BYTES + 1];
    let t = Instant::now();
    assert!(matches!(import(&d, None), Err(SshError::TooLarge)));
    assert!(t.elapsed() < Duration::from_millis(50));
}

#[test]
fn random_bytes_are_unknown_format() {
    assert!(matches!(
        import(&[0x13u8; 4096], None),
        Err(SshError::UnknownFormat)
    ));
}

#[test]
fn security_keys_are_marked() {
    let k = import(&read("ed25519_sk1"), None).unwrap();
    assert!(k.security_key);
    assert_eq!(k.algorithm, "sk-ssh-ed25519@openssh.com");
    assert!(!import(&read("openssh_ed25519"), None).unwrap().security_key);
}

#[test]
fn error_codes_are_stable() {
    assert_eq!(SshError::TooLarge.code(), "SSH_TOO_LARGE");
    assert_eq!(SshError::UnknownFormat.code(), "SSH_UNKNOWN_FORMAT");
    assert_eq!(
        SshError::PassphraseRequired.code(),
        "SSH_PASSPHRASE_REQUIRED"
    );
    assert_eq!(SshError::WrongPassphrase.code(), "SSH_WRONG_PASSPHRASE");
    assert_eq!(
        SshError::Unsupported(String::new()).code(),
        "SSH_UNSUPPORTED"
    );
    assert_eq!(SshError::Malformed(String::new()).code(), "SSH_MALFORMED");
}

#[test]
fn unsupported_curves_are_not_mistaken_for_p256() {
    // PKCS#8 (curve only in the algorithm parameters) and SEC1 (curve in the inner key).
    for f in ["pkcs8_secp256k1.pem", "sec1_secp256k1.pem"] {
        assert!(
            matches!(import(&read(f), None), Err(SshError::Unsupported(_))),
            "{f}"
        );
    }
}

#[test]
fn encrypted_pkcs8_with_right_passphrase_but_unsupported_content_is_unsupported() {
    // Ed448 key (unsupported type) and a PBES1 scheme; neither may look like a wrong passphrase.
    for f in ["pkcs8_ed448_enc.pem", "pkcs8_ed25519_pbes1.pem"] {
        let r = import(&read(f), Some(PASS));
        assert!(matches!(r, Err(SshError::Unsupported(_))), "{f}: {r:?}");
    }
}

#[test]
fn debug_output_does_not_leak_the_private_key() {
    let k = import(&read("openssh_ed25519"), None).unwrap();
    assert!(k.private_openssh.is_some());
    let d = format!("{k:?}");
    assert!(
        !d.contains("PRIVATE KEY") && !d.contains("b3BlbnNzaC1rZXk"),
        "{d}"
    );
}

fn text(name: &str) -> String {
    String::from_utf8(read(name)).unwrap()
}

#[test]
fn ppk_v3_wrong_passphrase_is_wrong_passphrase() {
    assert!(matches!(
        import(&read("ppk3_ed25519_enc.ppk"), Some("nope")),
        Err(SshError::WrongPassphrase)
    ));
}

#[test]
fn ppk_v2_without_passphrase_is_passphrase_required() {
    assert!(matches!(
        import(&read("ppk2_rsa3072_enc.ppk"), None),
        Err(SshError::PassphraseRequired)
    ));
}

#[test]
fn ppk_v2_wrong_passphrase_is_wrong_passphrase() {
    assert!(matches!(
        import(&read("ppk2_ecdsa256_enc.ppk"), Some("nope")),
        Err(SshError::WrongPassphrase)
    ));
}

#[test]
fn ppk_with_broken_mac_is_malformed() {
    for f in ["ppk2_ed25519.ppk", "ppk3_ed25519.ppk"] {
        // Flip one character in the (unencrypted) private lines.
        let t = text(f);
        let at = t.find("Private-Lines:").unwrap();
        let line = t[at..].lines().nth(1).unwrap();
        let tampered = t.replacen(
            line,
            &line.replacen(&line[..1], if line.starts_with('A') { "B" } else { "A" }, 1),
            1,
        );
        assert_ne!(t, tampered);
        assert!(
            matches!(
                import(tampered.as_bytes(), None),
                Err(SshError::Malformed(_))
            ),
            "{f}"
        );
    }
}

#[test]
fn ppk_v3_argon2_parameters_above_the_cap_are_rejected_fast() {
    let t = text("ppk3_ed25519_enc.ppk");
    for (key, value) in [
        ("Argon2-Memory", "4194304"),
        ("Argon2-Passes", "65"),
        ("Argon2-Parallelism", "17"),
    ] {
        let line = t.lines().find(|l| l.starts_with(key)).unwrap();
        let edited = t.replace(line, &format!("{key}: {value}"));
        let start = Instant::now();
        let r = import(edited.as_bytes(), Some(PASS));
        assert!(matches!(r, Err(SshError::Unsupported(_))), "{key}: {r:?}");
        assert!(start.elapsed() < Duration::from_millis(500), "{key}");
    }
}

#[test]
fn legacy_pem_wrong_passphrase_is_wrong_passphrase() {
    for f in [
        "legacy_rsa_aes256.pem",
        "legacy_rsa_des3.pem",
        "legacy_ec256_aes128.pem",
        "dsa_enc.pem",
    ] {
        assert!(
            matches!(
                import(&read(f), Some("nope")),
                Err(SshError::WrongPassphrase)
            ),
            "{f}"
        );
        assert!(
            matches!(import(&read(f), None), Err(SshError::PassphraseRequired)),
            "{f}"
        );
    }
}

#[test]
fn legacy_pem_with_unsupported_cipher_is_unsupported() {
    let r = import(&read("legacy_rsa_camellia.pem"), Some(PASS));
    assert!(matches!(r, Err(SshError::Unsupported(_))), "{r:?}");
}

#[test]
fn dsa_imports_with_algorithm_ssh_dss() {
    let k = import(&read("dsa.pem"), None).unwrap();
    assert_eq!(k.algorithm, "ssh-dss");
    assert_eq!(k.bits, Some(1024));
}

// --- KDF cost caps for OpenSSH and PKCS#8 (parameters come from the file) ---

fn b64(d: &[u8]) -> String {
    use base64::Engine;
    let flat = base64::engine::general_purpose::STANDARD.encode(d);
    let lines: Vec<&str> = flat
        .as_bytes()
        .chunks(64)
        .map(|c| std::str::from_utf8(c).unwrap())
        .collect();
    lines.join("\n")
}

fn tlv(tag: u8, content: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    match content.len() {
        n if n < 128 => out.push(n as u8),
        n if n < 256 => out.extend([0x81, n as u8]),
        n => out.extend([0x82, (n >> 8) as u8, n as u8]),
    }
    out.extend(content);
    out
}

fn int(v: u64) -> Vec<u8> {
    let mut b: Vec<u8> = v
        .to_be_bytes()
        .into_iter()
        .skip_while(|x| *x == 0)
        .collect();
    if b.first().is_none_or(|x| x & 0x80 != 0) {
        b.insert(0, 0);
    }
    tlv(0x02, &b)
}

fn oid(bytes: &[u8]) -> Vec<u8> {
    tlv(0x06, bytes)
}

/// Builds an ENCRYPTED PRIVATE KEY PEM with PBES2 whose KDF parameters are given as DER.
fn pbes2_pem(kdf_oid: &[u8], kdf_params: &[u8]) -> String {
    const AES256_CBC: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x01, 0x2a];
    let kdf = tlv(0x30, &[oid(kdf_oid), tlv(0x30, kdf_params)].concat());
    let enc = tlv(0x30, &[oid(AES256_CBC), tlv(0x04, &[7; 16])].concat());
    const PBES2: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x05, 0x0d];
    let alg = tlv(
        0x30,
        &[oid(PBES2), tlv(0x30, &[kdf, enc].concat())].concat(),
    );
    let der = tlv(0x30, &[alg, tlv(0x04, &[0; 48])].concat());
    format!(
        "-----BEGIN ENCRYPTED PRIVATE KEY-----\n{}\n-----END ENCRYPTED PRIVATE KEY-----\n",
        b64(&der)
    )
}

fn pbkdf2_pem(iterations: u64) -> String {
    const PBKDF2: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x05, 0x0c];
    const HMAC_SHA256: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x02, 0x09];
    let prf = tlv(0x30, &[oid(HMAC_SHA256), tlv(0x05, &[])].concat());
    let params = [tlv(0x04, &[1; 8]), int(iterations), prf].concat();
    pbes2_pem(PBKDF2, &params)
}

fn scrypt_pem(n: u64, r: u64, p: u64) -> String {
    const SCRYPT: &[u8] = &[0x2b, 0x06, 0x01, 0x04, 0x01, 0xda, 0x47, 0x04, 0x0b];
    pbes2_pem(
        SCRYPT,
        &[tlv(0x04, &[1; 8]), int(n), int(r), int(p)].concat(),
    )
}

fn assert_kdf_capped_fast(label: &str, pem: &str) {
    let start = Instant::now();
    let r = import(pem.as_bytes(), Some(PASS));
    assert!(
        matches!(&r, Err(SshError::Unsupported(m)) if m == "kdf parameters too large"),
        "{label}: {r:?}"
    );
    assert!(start.elapsed() < Duration::from_millis(500), "{label}");
}

#[test]
fn pkcs8_kdf_parameters_above_the_caps_are_rejected_fast() {
    assert_kdf_capped_fast("pbkdf2 iterations", &pbkdf2_pem(10_000_001));
    assert_kdf_capped_fast("scrypt N", &scrypt_pem(2_097_152, 8, 1));
    assert_kdf_capped_fast("scrypt r", &scrypt_pem(16_384, 17, 1));
    assert_kdf_capped_fast("scrypt p", &scrypt_pem(16_384, 8, 17));
}

#[test]
fn openssh_bcrypt_rounds_above_the_cap_are_rejected_fast() {
    use base64::Engine;
    let t = text("openssh_ed25519_enc");
    let body: String = t.lines().filter(|l| !l.starts_with("-----")).collect();
    let mut raw = base64::engine::general_purpose::STANDARD
        .decode(body)
        .unwrap();
    // magic(15) + cipher(4+10) + kdf(4+6) + kdfoptions length(4) + salt length(4) + salt(16)
    let at = 15 + 14 + 10 + 4 + 4 + 16;
    assert_eq!(&raw[at..at + 4], &4u32.to_be_bytes(), "fixture layout");
    raw[at..at + 4].copy_from_slice(&1025u32.to_be_bytes());
    let pem = format!(
        "-----BEGIN OPENSSH PRIVATE KEY-----\n{}\n-----END OPENSSH PRIVATE KEY-----\n",
        b64(&raw)
    );
    assert_kdf_capped_fast("bcrypt rounds", &pem);
}
