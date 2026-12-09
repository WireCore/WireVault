use wirevault_core::CoreError;
use wirevault_core::ssh::{SshGenerateKind, SshKeyKind, generate, import};

#[test]
fn generated_keys_reimport_with_same_fingerprint() {
    let kinds = [
        (SshGenerateKind::Ed25519, "ssh-ed25519", 256),
        (SshGenerateKind::Rsa3072, "ssh-rsa", 3072),
        (SshGenerateKind::Ecdsa256, "ecdsa-sha2-nistp256", 256),
        (SshGenerateKind::Ecdsa384, "ecdsa-sha2-nistp384", 384),
        (SshGenerateKind::Ecdsa521, "ecdsa-sha2-nistp521", 521),
    ];
    for (kind, algorithm, bits) in kinds {
        let key = generate(kind, "me@host").unwrap();
        assert_eq!(key.kind, SshKeyKind::Private);
        assert_eq!(key.algorithm, algorithm);
        assert_eq!(key.bits, Some(bits));
        assert_eq!(key.comment, "me@host");
        let private = key.private_openssh.as_ref().unwrap();
        let again = import(private.as_bytes(), None).unwrap();
        assert_eq!(again.fingerprint_sha256, key.fingerprint_sha256);
        assert_eq!(again.fingerprint_md5, key.fingerprint_md5);
        assert_eq!(again.public_openssh, key.public_openssh);
    }
    assert_eq!(CoreError::SshGenerate.code(), "SSH_GENERATE");
}

#[test]
#[ignore = "slow in debug builds, run with --release"]
fn rsa4096_generates() {
    let key = generate(SshGenerateKind::Rsa4096, "").unwrap();
    assert_eq!(key.bits, Some(4096));
}
