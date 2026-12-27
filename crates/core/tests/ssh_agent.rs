//! SSH agent signing. Vectors: `vectors/ssh-agent.json`, regenerated in the dev container with
//! `node scripts/vectors/ssh-agent.mjs` (OpenSSH 9.2p1). Ed25519 and RSA blobs are the answers of
//! OpenSSH's own ssh-agent. ECDSA and DSA (random nonce in OpenSSH) are our RFC 6979 output, pasted
//! by hand from a failing `known_answers` run. Every signature is checked by ssh-key and by
//! `ssh-keygen -Y check-novalidate` (skipped without ssh-keygen, a failure when `CI` is set;
//! algorithms the local OpenSSH lacks, DSA since OpenSSH 10, are skipped and named).

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use rsa::signature::Verifier;
use serde_json::Value;
use ssh_key::{HashAlg, LineEnding, PublicKey, Signature, SshSig};
use wirevault_core::ssh::{
    SshError, agent_public_blob, agent_sign, agent_verify, host_key_fingerprint,
};

const KEYS: [&str; 6] = [
    "openssh_ed25519",
    "openssh_rsa3072",
    "openssh_ecdsa256",
    "openssh_ecdsa384",
    "openssh_ecdsa521",
    "openssh_dsa",
];

fn fixture(name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/ssh")
        .join(name);
    fs::read_to_string(&path).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn vectors() -> Value {
    serde_json::from_str(include_str!("vectors/ssh-agent.json")).unwrap()
}

fn data(v: &Value) -> Vec<u8> {
    hex::decode(v["data_hex"].as_str().unwrap()).unwrap()
}

#[test]
fn data_is_the_sshsig_signed_data_of_the_message() {
    let v = vectors();
    let message = v["message"].as_str().unwrap().as_bytes();
    let signed = SshSig::signed_data("file", HashAlg::Sha512, message).unwrap();
    assert_eq!(signed, data(&v));
}

#[test]
fn known_answers() {
    let v = vectors();
    let data = data(&v);
    for c in v["cases"].as_array().unwrap() {
        let key = c["key"].as_str().unwrap();
        let flags = c["flags"].as_u64().unwrap() as u32;
        let tag = format!("{key} flags {flags}");
        let blob =
            agent_sign(&fixture(key), &data, flags).unwrap_or_else(|e| panic!("{tag}: {e:?}"));
        assert_eq!(hex::encode(&blob), c["blob_hex"].as_str().unwrap(), "{tag}");
        let sig = Signature::try_from(&blob[..]).unwrap();
        assert_eq!(
            sig.algorithm().as_str(),
            c["alg"].as_str().unwrap(),
            "{tag}"
        );
        let public = PublicKey::from_openssh(&fixture(&format!("{key}.pub"))).unwrap();
        Verifier::verify(public.key_data(), &data, &sig).unwrap_or_else(|e| panic!("{tag}: {e}"));
    }
}

#[test]
fn verify_takes_the_openssh_answers_and_nothing_else() {
    let v = vectors();
    let data = data(&v);
    let other = agent_public_blob(&fixture("openssh_ecdsa256.pub")).unwrap();
    for c in v["cases"].as_array().unwrap() {
        let key = c["key"].as_str().unwrap();
        let tag = format!("{key} {}", c["alg"]);
        let public = agent_public_blob(&fixture(&format!("{key}.pub"))).unwrap();
        let signature = hex::decode(c["blob_hex"].as_str().unwrap()).unwrap();
        assert!(agent_verify(&public, &data, &signature), "{tag}");
        let mut changed = data.clone();
        changed[0] ^= 1;
        assert!(!agent_verify(&public, &changed, &signature), "{tag} data");
        if key != "openssh_ecdsa256" {
            assert!(!agent_verify(&other, &data, &signature), "{tag} key");
        }
        assert!(
            !agent_verify(&public, &data, &signature[..signature.len() - 1]),
            "{tag} cut"
        );
    }
    assert!(!agent_verify(b"", &data, b""));
}

#[test]
fn every_algorithm_and_rsa_flag_has_a_vector() {
    let v = vectors();
    let cases = v["cases"].as_array().unwrap();
    for key in KEYS {
        assert!(cases.iter().any(|c| c["key"] == key), "{key}");
    }
    for alg in ["ssh-rsa", "rsa-sha2-256", "rsa-sha2-512"] {
        assert!(cases.iter().any(|c| c["alg"] == alg), "{alg}");
    }
}

#[test]
fn signatures_pass_ssh_keygen_check_novalidate() {
    if Command::new("ssh-keygen")
        .arg("-?")
        .stderr(Stdio::null())
        .status()
        .is_err()
    {
        // The only interop proof for ECDSA and DSA, so CI must not skip it.
        assert!(
            std::env::var_os("CI").is_none(),
            "ssh-keygen is not installed"
        );
        eprintln!("skipping ssh-keygen checks: not installed");
        return;
    }
    // The signature algorithms of the same OpenSSH build; without `ssh`, every case is checked.
    let supported = Command::new("ssh")
        .args(["-Q", "sig"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned());
    let mut skipped = Vec::new();
    let v = vectors();
    let message = v["message"].as_str().unwrap();
    let dir = std::env::temp_dir().join(format!("wv-agent-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    for c in v["cases"].as_array().unwrap() {
        // sshsig only takes the SHA-2 RSA signatures; ssh-rsa is covered by the agent's answer.
        if c["alg"] == "ssh-rsa" {
            continue;
        }
        let alg = c["alg"].as_str().unwrap();
        if supported
            .as_ref()
            .is_some_and(|s| !s.lines().any(|l| l == alg))
        {
            skipped.push(alg);
            continue;
        }
        let key = c["key"].as_str().unwrap();
        let blob = agent_sign(
            &fixture(key),
            &data(&v),
            c["flags"].as_u64().unwrap() as u32,
        )
        .unwrap();
        let public = agent_public_blob(&fixture(&format!("{key}.pub"))).unwrap();
        let sshsig = SshSig::new(
            PublicKey::from_bytes(&public).unwrap().key_data().clone(),
            "file",
            HashAlg::Sha512,
            Signature::try_from(&blob[..]).unwrap(),
        )
        .unwrap();
        let file = dir.join("msg.sig");
        fs::write(&file, sshsig.to_pem(LineEnding::LF).unwrap()).unwrap();
        let mut check = Command::new("ssh-keygen")
            .args(["-Y", "check-novalidate", "-n", "file", "-s"])
            .arg(&file)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        check
            .stdin
            .take()
            .unwrap()
            .write_all(message.as_bytes())
            .unwrap();
        let out = check.wait_with_output().unwrap();
        assert!(
            out.status.success(),
            "{key} {}: {}",
            c["alg"],
            String::from_utf8_lossy(&out.stderr)
        );
    }
    fs::remove_dir_all(&dir).unwrap();
    if !skipped.is_empty() {
        eprintln!("skipped ssh-keygen checks, not supported by the local OpenSSH: {skipped:?}");
    }
}

#[test]
fn non_rsa_keys_ignore_the_flags() {
    let data = data(&vectors());
    for key in ["openssh_ed25519", "openssh_ecdsa256", "openssh_dsa"] {
        let plain = agent_sign(&fixture(key), &data, 0).unwrap();
        for flags in [2, 4, 6, 0xffff_ffff] {
            assert_eq!(
                agent_sign(&fixture(key), &data, flags).unwrap(),
                plain,
                "{key} {flags}"
            );
        }
    }
}

#[test]
fn unknown_flag_bits_are_ignored_for_rsa() {
    let (rsa, data) = (fixture("openssh_rsa3072"), data(&vectors()));
    for (flags, plain) in [(0x1, 0), (0x8, 0), (0x2 | 0x8, 2), (0x4 | 0x10, 4)] {
        assert_eq!(
            agent_sign(&rsa, &data, flags).unwrap(),
            agent_sign(&rsa, &data, plain).unwrap(),
            "{flags:#x}"
        );
    }
}

#[test]
fn public_blob_fingerprints_match_ssh_keygen() {
    let expected: Vec<Value> = serde_json::from_str(&fixture("expected.json")).unwrap();
    for key in KEYS {
        let file = format!("{key}.pub");
        let blob = agent_public_blob(&fixture(&file)).unwrap();
        let want = expected.iter().find(|e| e["file"] == file).unwrap();
        // expected.json holds `ssh-keygen -lf` output.
        assert_eq!(
            host_key_fingerprint(&blob),
            want["fingerprintSha256"],
            "{file}"
        );
        let base64 = fixture(&file)
            .split_whitespace()
            .nth(1)
            .unwrap()
            .to_string();
        assert_eq!(
            blob,
            base64::Engine::decode(&base64::engine::general_purpose::STANDARD, base64).unwrap(),
            "{file}"
        );
    }
}

#[test]
fn encrypted_private_keys_need_a_passphrase() {
    for key in KEYS {
        let file = format!("{key}_enc");
        assert_eq!(
            agent_sign(&fixture(&file), b"x", 0),
            Err(SshError::PassphraseRequired),
            "{file}"
        );
    }
}

#[test]
fn missing_or_wrong_keys_fail_without_panic() {
    for (name, text) in [
        ("empty", String::new()),
        ("garbage", "not a key".to_string()),
        ("public key", fixture("openssh_ed25519.pub")),
        ("pkcs8", fixture("pkcs8_ed25519.pem")),
        ("truncated", fixture("openssh_ed25519")[..200].to_string()),
    ] {
        assert!(
            matches!(agent_sign(&text, b"x", 0), Err(SshError::Malformed(_))),
            "{name}"
        );
    }
    assert!(matches!(
        agent_sign(&fixture("ed25519_sk1"), b"x", 0),
        Err(SshError::Unsupported(_))
    ));
    for text in ["", "ssh-ed25519 !!!", &fixture("openssh_ed25519")] {
        assert!(
            matches!(agent_public_blob(text), Err(SshError::Malformed(_))),
            "{text:.20}"
        );
    }
}
