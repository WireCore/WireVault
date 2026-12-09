use wirevault_core::CoreError;
use wirevault_core::totp::{TotpAlgorithm, TotpParams, code, parse};
use zeroize::Zeroizing;

fn params(secret: &[u8], algorithm: TotpAlgorithm) -> TotpParams {
    TotpParams {
        secret: Zeroizing::new(secret.to_vec()),
        algorithm,
        digits: 8,
        period: 30,
        issuer: None,
        account: None,
    }
}

#[test]
fn rfc6238_appendix_b_vectors() {
    let sha1 = params(b"12345678901234567890", TotpAlgorithm::Sha1);
    let sha256 = params(b"12345678901234567890123456789012", TotpAlgorithm::Sha256);
    let sha512 = params(
        b"1234567890123456789012345678901234567890123456789012345678901234",
        TotpAlgorithm::Sha512,
    );
    let vectors: [(u64, &str, &str, &str); 6] = [
        (59, "94287082", "46119246", "90693936"),
        (1111111109, "07081804", "68084774", "25091201"),
        (1111111111, "14050471", "67062674", "99943326"),
        (1234567890, "89005924", "91819424", "93441116"),
        (2000000000, "69279037", "90698825", "38618901"),
        (20000000000, "65353130", "77737706", "47863826"),
    ];
    for (t, a, b, c) in vectors {
        assert_eq!(code(&sha1, t).code, a, "sha1 t={t}");
        assert_eq!(code(&sha256, t).code, b, "sha256 t={t}");
        assert_eq!(code(&sha512, t).code, c, "sha512 t={t}");
    }
}

#[test]
fn parses_otpauth_uri_and_bare_base32_with_spaces_and_lowercase() {
    let p = parse(
        "otpauth://totp/Example%20Co:alice%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Example%20Co&algorithm=SHA256&digits=8&period=60",
    )
    .unwrap();
    assert_eq!(&p.secret[..], b"12345678901234567890");
    assert_eq!(p.algorithm, TotpAlgorithm::Sha256);
    assert_eq!((p.digits, p.period), (8, 60));
    assert_eq!(p.issuer.as_deref(), Some("Example Co"));
    assert_eq!(p.account.as_deref(), Some("alice@example.com"));

    let bare = parse("gezd gnbv gy3t qojq gezd gnbv gy3t qojq====").unwrap();
    assert_eq!(&bare.secret[..], b"12345678901234567890");
    assert_eq!(bare.algorithm, TotpAlgorithm::Sha1);
    assert_eq!((bare.digits, bare.period), (6, 30));
    assert_eq!((bare.issuer, bare.account), (None, None));

    // Issuer only in the label prefix
    let p = parse("otpauth://totp/Acme:bob?secret=GEZDGNBV").unwrap();
    assert_eq!(p.issuer.as_deref(), Some("Acme"));
    assert_eq!(p.account.as_deref(), Some("bob"));
}

#[test]
fn rejects_bad_digits_period_algorithm_and_secret() {
    let base = "otpauth://totp/a?secret=GEZDGNBV";
    for q in [
        "&digits=5",
        "&digits=9",
        "&period=0",
        "&period=301",
        "&algorithm=MD5",
    ] {
        assert_eq!(
            parse(&format!("{base}{q}")).unwrap_err(),
            CoreError::TotpInvalid,
            "{q}"
        );
    }
    for s in [
        "!!!",
        "",
        "otpauth://totp/a",
        "otpauth://hotp/a?secret=GEZDGNBV",
    ] {
        assert_eq!(parse(s).unwrap_err(), CoreError::TotpInvalid, "{s}");
    }
    assert_eq!(CoreError::TotpInvalid.code(), "TOTP_INVALID");
}

#[test]
fn remaining_counts_down_to_period_boundary() {
    let p = params(b"12345678901234567890", TotpAlgorithm::Sha1);
    assert_eq!(code(&p, 0).remaining, 30);
    assert_eq!(code(&p, 1).remaining, 29);
    assert_eq!(code(&p, 29).remaining, 1);
    assert_eq!(code(&p, 30).remaining, 30);
}
