use getrandom::SysRng;
use rand_core::UnwrapErr;
use ssh_key::{
    Algorithm, Kdf, PrivateKey,
    private::{KeypairData, SkEd25519},
    public::{self, Ed25519PublicKey},
};
use wirevault_core::CoreError;
use wirevault_core::ssh::{SshError, SshExportFormat, SshGenerateKind, export, generate, import};

const PASS: &str = "correct horse";

fn key(kind: SshGenerateKind) -> String {
    generate(kind, "me@host")
        .unwrap()
        .private_openssh
        .unwrap()
        .to_string()
}

fn fingerprint(private_openssh: &str) -> String {
    import(private_openssh.as_bytes(), None)
        .unwrap()
        .fingerprint_sha256
}

/// Exports in all given formats, with and without passphrase, and re-imports each result.
fn roundtrip(kind: SshGenerateKind, formats: &[SshExportFormat]) {
    let private = key(kind);
    let want = fingerprint(&private);
    for &format in formats {
        for pass in [None, Some(PASS)] {
            let out = export(&private, format, pass, "me@host").unwrap();
            let got = match pass {
                None => import(out.as_bytes(), None).unwrap(),
                Some(p) => {
                    let err = import(out.as_bytes(), None).unwrap_err();
                    assert_eq!(err, SshError::PassphraseRequired, "{kind:?} {format:?}");
                    let err = import(out.as_bytes(), Some("wrong")).unwrap_err();
                    assert_eq!(err, SshError::WrongPassphrase, "{kind:?} {format:?}");
                    import(out.as_bytes(), Some(p)).unwrap()
                }
            };
            assert_eq!(got.fingerprint_sha256, want, "{kind:?} {format:?} {pass:?}");
        }
    }
}

use SshExportFormat::{Openssh, Pkcs1, Pkcs8, Ppk3};

#[test]
fn ed25519_reimports_with_the_same_fingerprint() {
    roundtrip(SshGenerateKind::Ed25519, &[Openssh, Pkcs8, Ppk3]);
}

#[test]
fn ecdsa256_reimports_with_the_same_fingerprint() {
    roundtrip(SshGenerateKind::Ecdsa256, &[Openssh, Pkcs8, Ppk3]);
}

#[test]
fn ecdsa_other_curves_reimport() {
    for kind in [SshGenerateKind::Ecdsa384, SshGenerateKind::Ecdsa521] {
        let private = key(kind);
        for format in [Openssh, Pkcs8, Ppk3] {
            let out = export(&private, format, None, "c").unwrap();
            assert_eq!(
                import(out.as_bytes(), None).unwrap().fingerprint_sha256,
                fingerprint(&private)
            );
        }
    }
}

#[test]
fn rsa3072_reimports_with_the_same_fingerprint() {
    roundtrip(SshGenerateKind::Rsa3072, &[Openssh, Pkcs8, Pkcs1, Ppk3]);
}

#[test]
fn comment_is_kept_where_the_format_has_one() {
    let private = key(SshGenerateKind::Ed25519);
    for format in [Openssh, Ppk3] {
        let out = export(&private, format, None, "new comment").unwrap();
        assert_eq!(import(out.as_bytes(), None).unwrap().comment, "new comment");
    }
}

#[test]
fn openssh_passphrase_uses_16_bcrypt_rounds() {
    let out = export(&key(SshGenerateKind::Ed25519), Openssh, Some(PASS), "").unwrap();
    let parsed = PrivateKey::from_openssh(out.as_str()).unwrap();
    assert!(
        matches!(parsed.kdf(), Kdf::Bcrypt { rounds, .. } if *rounds == 16),
        "{:?}",
        parsed.kdf()
    );
}

#[test]
fn pkcs1_uses_dek_info_aes256_and_pkcs8_uses_pbes2() {
    let private = key(SshGenerateKind::Rsa3072);
    let out = export(&private, Pkcs1, Some(PASS), "").unwrap();
    assert!(out.contains(
        "-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,"
    ));
    let out = export(&private, Pkcs8, Some(PASS), "").unwrap();
    assert!(out.starts_with("-----BEGIN ENCRYPTED PRIVATE KEY-----\n"));
    let out = export(&private, Ppk3, Some(PASS), "").unwrap();
    assert!(out.contains(
        "Key-Derivation: Argon2id\nArgon2-Memory: 8192\nArgon2-Passes: 21\nArgon2-Parallelism: 1\n"
    ));
}

#[test]
fn pkcs1_for_non_rsa_is_ssh_export() {
    for kind in [SshGenerateKind::Ed25519, SshGenerateKind::Ecdsa256] {
        let err = export(&key(kind), Pkcs1, None, "").unwrap_err();
        assert_eq!(err, CoreError::SshExport);
    }
    assert_eq!(CoreError::SshExport.code(), "SSH_EXPORT");
}

#[test]
fn dsa_exports_only_as_openssh() {
    let dsa = PrivateKey::random(&mut UnwrapErr(SysRng), Algorithm::Dsa).unwrap();
    let private = dsa.to_openssh(ssh_key::LineEnding::LF).unwrap();
    let out = export(&private, Openssh, None, "d").unwrap();
    assert_eq!(
        import(out.as_bytes(), None).unwrap().fingerprint_sha256,
        fingerprint(&private)
    );
    for format in [Pkcs8, Pkcs1, Ppk3] {
        assert_eq!(
            export(&private, format, None, "").unwrap_err(),
            CoreError::SshExport
        );
    }
}

#[test]
fn sk_keys_export_only_as_openssh() {
    let public = public::SkEd25519::new(Ed25519PublicKey([7; 32]), "ssh:");
    let sk = SkEd25519::new(public, 1, vec![1, 2, 3]).unwrap();
    let private = PrivateKey::new(KeypairData::SkEd25519(sk), "sk@host")
        .unwrap()
        .to_openssh(ssh_key::LineEnding::LF)
        .unwrap();
    let out = export(&private, Openssh, Some(PASS), "sk@host").unwrap();
    assert_eq!(
        import(out.as_bytes(), Some(PASS))
            .unwrap()
            .fingerprint_sha256,
        fingerprint(&private)
    );
    for format in [Pkcs8, Pkcs1, Ppk3] {
        assert_eq!(
            export(&private, format, None, "").unwrap_err(),
            CoreError::SshExport
        );
    }
}

#[test]
fn garbage_input_is_ssh_export() {
    assert_eq!(
        export("nope", Openssh, None, "").unwrap_err(),
        CoreError::SshExport
    );
}

#[test]
fn ppk3_scalar_encoding_holds_for_many_keys() {
    // About half the scalars have the high bit set and 1 in 256 a leading zero byte.
    for kind in [SshGenerateKind::Ed25519, SshGenerateKind::Ecdsa256] {
        for _ in 0..40 {
            let private = key(kind);
            let out = export(&private, Ppk3, None, "").unwrap();
            let got = import(out.as_bytes(), None).unwrap();
            assert_eq!(got.fingerprint_sha256, fingerprint(&private));
        }
    }
}
