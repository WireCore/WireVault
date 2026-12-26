//! OpenSSH certificates of stored SSH keys. Vectors: `fixtures/ssh-cert/`, made by OpenSSH's
//! `ssh-keygen -s` with `scripts/vectors/ssh-certificates.sh`; `expected.json` is what
//! `ssh-keygen -L` reads from each.

use std::fs;
use std::path::PathBuf;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use wirevault_core::ssh::{
    CLOCK_SKEW_SECS, SshCertificateStatus as Status, SshError, agent_certificate_blob,
    agent_host_key, agent_public_blob, agent_sign, agent_verify, host_key_fingerprint,
    read_certificate,
};

fn fixture(path: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(path);
    fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn cert(name: &str) -> String {
    fixture(&format!("ssh-cert/{name}-cert.pub"))
}

fn key(name: &str) -> Vec<u8> {
    agent_public_blob(&fixture(&format!("ssh/openssh_{name}.pub"))).unwrap()
}

/// The stored key each certificate is checked against.
fn key_of(file: &str) -> Vec<u8> {
    match file {
        "ecdsa256-cert.pub" => key("ecdsa256"),
        "rsa3072-cert.pub" => key("rsa3072"),
        _ => key("ed25519"),
    }
}

// 2026-12-23
const NOW: u64 = 1_798_000_000;

#[test]
fn reads_what_ssh_keygen_lists() {
    let expected: Value = serde_json::from_str(&fixture("ssh-cert/expected.json")).unwrap();
    for e in expected.as_array().unwrap() {
        let file = e["file"].as_str().unwrap();
        let text = fixture(&format!("ssh-cert/{file}"));
        let c = read_certificate(&text, &key_of(file), NOW).unwrap();
        assert_eq!(c.key_id, e["keyId"].as_str().unwrap(), "{file}");
        let principals: Vec<&str> = e["principals"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p.as_str().unwrap())
            .collect();
        assert_eq!(c.principals, principals, "{file}");
        assert_eq!(c.valid_after, e["validAfter"].as_u64(), "{file}");
        assert_eq!(c.valid_before, e["validBefore"].as_u64(), "{file}");
        assert_eq!(
            c.status == Status::HostCertificate,
            e["certType"] == "host",
            "{file}"
        );
        // The blob is the certificate's base64, byte for byte.
        let b64 = text.split_whitespace().nth(1).unwrap();
        assert_eq!(c.blob, STANDARD.decode(b64).unwrap(), "{file}");
    }
}

#[test]
fn status_follows_key_type_and_validity() {
    for (name, status) in [
        ("ed25519", Status::Valid),
        ("ecdsa256", Status::Valid),
        ("rsa3072", Status::Valid),
        ("window", Status::Valid),
        ("expired", Status::Expired),
        ("future", Status::NotYetValid),
        ("host", Status::HostCertificate),
        ("foreign", Status::OtherKey),
    ] {
        let file = format!("{name}-cert.pub");
        let c = read_certificate(&cert(name), &key_of(&file), NOW).unwrap();
        assert_eq!(c.status, status, "{name}");
        assert_eq!(
            agent_certificate_blob(&cert(name), &key_of(&file), NOW).is_some(),
            status == Status::Valid,
            "{name}"
        );
    }
    // Another stored key than the certified one.
    let c = read_certificate(&cert("ed25519"), &key("rsa3072"), NOW).unwrap();
    assert_eq!(c.status, Status::OtherKey);
    assert_eq!(
        agent_certificate_blob(&cert("rsa3072"), &key("ecdsa256"), NOW),
        None
    );
}

#[test]
fn a_non_canonical_certificate_is_handed_out_byte_for_byte() {
    // rsa3072 with a redundant zero in the key's `e`: it reads the same, but re-encoded it would
    // lose that byte and with it the CA's signature.
    let text = cert("noncanonical");
    let original = STANDARD
        .decode(text.split_whitespace().nth(1).unwrap())
        .unwrap();
    let canonical = STANDARD
        .decode(cert("rsa3072").split_whitespace().nth(1).unwrap())
        .unwrap();
    assert_eq!(original.len(), canonical.len() + 1);
    let c = read_certificate(&text, &key("rsa3072"), NOW).unwrap();
    assert_eq!(c.status, Status::Valid);
    assert_eq!(c.blob, original);
    assert_eq!(
        agent_certificate_blob(&text, &key("rsa3072"), NOW),
        Some(original)
    );
}

#[test]
fn a_session_bind_takes_a_host_certificate_as_its_key() {
    let blob = |name: &str| {
        STANDARD
            .decode(cert(name).split_whitespace().nth(1).unwrap())
            .unwrap()
    };
    // host: a host certificate of the ed25519 fixture.
    let host = agent_host_key(&blob("host")).unwrap();
    assert_eq!(host, key("ed25519"));
    assert_eq!(
        host_key_fingerprint(&host),
        host_key_fingerprint(&key("ed25519"))
    );
    // The host signs the session id with its key, as sshd does.
    let signed = agent_sign(&fixture("ssh/openssh_ed25519"), b"session-id", 0).unwrap();
    assert!(agent_verify(&host, b"session-id", &signed));
    // A plain key stays as it is; a user certificate or junk is no host key.
    assert_eq!(agent_host_key(&key("rsa3072")), Some(key("rsa3072")));
    assert_eq!(agent_host_key(&blob("ed25519")), None);
    assert_eq!(agent_host_key(b"junk"), None);
}

#[test]
fn the_window_allows_a_start_slightly_ahead_and_ends_exactly() {
    // window: 2025-01-01T00:00:00Z to 2045-01-01T00:00:00Z.
    let (after, before) = (1_735_689_600, 2_366_841_600);
    for (now, status) in [
        (after - CLOCK_SKEW_SECS - 1, Status::NotYetValid),
        (after - CLOCK_SKEW_SECS, Status::Valid),
        (after, Status::Valid),
        (before - 1, Status::Valid),
        (before, Status::Expired),
        (u64::MAX, Status::Expired),
    ] {
        let c = read_certificate(&cert("window"), &key("ed25519"), now).unwrap();
        assert_eq!(c.status, status, "{now}");
    }
    // "forever" holds at any time.
    for now in [0, NOW, u64::MAX - 1] {
        let c = read_certificate(&cert("ed25519"), &key("ed25519"), now).unwrap();
        assert_eq!(c.status, Status::Valid, "{now}");
    }
}

#[test]
fn malformed_or_truncated_certificates_are_errors() {
    let text = cert("ed25519");
    let mut parts = text.split_whitespace();
    let (kind, b64) = (parts.next().unwrap(), parts.next().unwrap());
    let blob = STANDARD.decode(b64).unwrap();
    let truncated = format!("{kind} {}", STANDARD.encode(&blob[..blob.len() - 10]));
    let trailing = format!("{kind} {}", STANDARD.encode([&blob[..], b"x"].concat()));
    let flipped = {
        let mut b = blob.clone();
        // The certified key's length prefix.
        let at = 4 + kind.len() + 4 + 32 + 3;
        b[at] ^= 0x40;
        format!("{kind} {}", STANDARD.encode(b))
    };
    let other_type = format!("ssh-rsa-cert-v01@openssh.com {b64}");
    for (what, bad) in [
        ("empty", String::new()),
        ("garbage", "not a certificate".to_string()),
        (
            "half the base64",
            format!("{kind} {}", &b64[..b64.len() / 2]),
        ),
        ("truncated", truncated),
        ("trailing bytes", trailing),
        ("a broken length", flipped),
        ("another type tag", other_type),
        ("a plain key", fixture("ssh/openssh_ed25519.pub")),
        ("a private key", fixture("ssh/openssh_ed25519")),
    ] {
        let read = read_certificate(&bad, &key("ed25519"), NOW);
        assert!(
            matches!(read, Err(SshError::Malformed(_))),
            "{what}: {read:?}"
        );
        assert_eq!(agent_certificate_blob(&bad, &key("ed25519"), NOW), None);
    }
    assert_eq!(
        read_certificate(&"a".repeat(65537), &key("ed25519"), NOW).unwrap_err(),
        SshError::TooLarge
    );
    // A stored public key that does not parse.
    assert!(read_certificate(&text, b"junk", NOW).is_err());
}

#[test]
fn surrounding_whitespace_and_crlf_are_fine() {
    let text = format!("\n  {}\r\n\r\n", cert("ed25519").trim_end());
    let c = read_certificate(&text, &key("ed25519"), NOW).unwrap();
    assert_eq!(c.status, Status::Valid);
}

#[test]
fn serializes_for_the_editor_without_the_blob() {
    let c = read_certificate(&cert("future"), &key("ed25519"), NOW).unwrap();
    assert_eq!(
        serde_json::to_value(&c).unwrap(),
        json!({
            "status": "notYetValid",
            "keyId": "wirevault-future",
            "principals": ["tester"],
            "validAfter": 4_070_908_800u64,
            "validBefore": 4_102_444_800u64,
        })
    );
    let c = read_certificate(&cert("ed25519"), &key("ed25519"), NOW).unwrap();
    let v = serde_json::to_value(&c).unwrap();
    assert_eq!(
        (&v["validAfter"], &v["validBefore"]),
        (&json!(null), &json!(null))
    );
    let c = read_certificate(&cert("foreign"), &key("ed25519"), NOW).unwrap();
    assert_eq!(serde_json::to_value(c).unwrap()["status"], "otherKey");
    let c = read_certificate(&cert("host"), &key("ed25519"), NOW).unwrap();
    assert_eq!(
        serde_json::to_value(c).unwrap()["status"],
        "hostCertificate"
    );
}
