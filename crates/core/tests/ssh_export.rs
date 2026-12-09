use getrandom::SysRng;
use pkcs8::{
    EncryptedPrivateKeyInfoRef,
    pkcs5::{
        EncryptionScheme,
        pbes2::{EncryptionScheme as Pbes2Cipher, Kdf as Pbes2Kdf},
    },
};
use rand_core::UnwrapErr;
use ssh_key::{
    Algorithm, Kdf, PrivateKey,
    private::{KeypairData, SkEd25519},
    public::{self, Ed25519PublicKey},
};
mod common;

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
    let (label, der) = pem_rfc7468::decode_vec(out.as_bytes()).unwrap();
    assert_eq!(label, "ENCRYPTED PRIVATE KEY");
    let info = EncryptedPrivateKeyInfoRef::try_from(der.as_slice()).unwrap();
    let EncryptionScheme::Pbes2(p) = &info.encryption_algorithm else {
        panic!("not PBES2");
    };
    let Pbes2Kdf::Scrypt(k) = &p.kdf else {
        panic!("not scrypt");
    };
    assert_eq!(
        (k.cost_parameter, k.block_size, k.parallelization),
        (1 << 14, 8, 1)
    );
    assert!(matches!(p.encryption, Pbes2Cipher::Aes256Cbc { .. }));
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
fn ppk3_scalar_edge_cases_reimport() {
    for (name, private) in common::fixed_keys() {
        if name == "rsa3072" {
            continue;
        }
        let out = export(&private, Ppk3, None, "").unwrap();
        let got = import(out.as_bytes(), None).unwrap();
        assert_eq!(got.fingerprint_sha256, fingerprint(&private), "{name}");
        // Same private key bytes (the PPK comment is empty here).
        let plain = export(&private, Openssh, None, "").unwrap();
        assert_eq!(
            got.private_openssh.unwrap().as_str(),
            plain.as_str(),
            "{name}"
        );
    }
}

#[test]
fn empty_passphrase_means_none() {
    let private = key(SshGenerateKind::Ed25519);
    for format in [Openssh, Pkcs8, Ppk3] {
        let out = export(&private, format, Some(""), "").unwrap();
        import(out.as_bytes(), None).unwrap();
    }
}

#[test]
fn ppk3_comment_line_breaks_become_spaces() {
    let private = key(SshGenerateKind::Ed25519);
    let out = export(&private, Ppk3, None, "a\r\nb\nc").unwrap();
    assert!(out.contains("Comment: a  b c\n"));
    assert_eq!(import(out.as_bytes(), None).unwrap().comment, "a  b c");
}
