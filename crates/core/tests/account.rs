use std::sync::OnceLock;

use wirevault_core::CoreError;
use wirevault_core::account::{
    AccountSetup, RECOVERY_CODE_COUNT, WrapKind, recovery, setup, unlock, wrap_private_key,
};
use wirevault_core::crypto::KdfParams;

const PW: &str = "correct horse";

/// One setup (9 default-cost derivations) shared by all tests.
fn shared() -> &'static AccountSetup {
    static S: OnceLock<AccountSetup> = OnceLock::new();
    S.get_or_init(|| setup("u1", 1, PW).unwrap())
}

fn is_code(c: &str) -> bool {
    const A: &str = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let groups: Vec<&str> = c.split('-').collect();
    groups.len() == 6
        && groups
            .iter()
            .all(|g| g.len() == 4 && g.chars().all(|x| A.contains(x)))
}

#[test]
fn setup_then_unlock_with_password() {
    let s = shared();
    let k = unlock("u1", 1, WrapKind::Password, PW, &s.password, &s.public_key).unwrap();
    assert_eq!(*k, *s.private_key);
}

#[test]
fn setup_creates_eight_distinct_recovery_codes_with_labels() {
    let s = shared();
    assert_eq!(s.recovery.len(), RECOVERY_CODE_COUNT);
    let mut codes: Vec<&str> = s.recovery.iter().map(|r| r.code.as_str()).collect();
    for r in &s.recovery {
        assert!(is_code(&r.code));
        assert_eq!(r.label, r.code[..4]);
    }
    let mut labels: Vec<&str> = s.recovery.iter().map(|r| r.label.as_str()).collect();
    labels.sort();
    labels.dedup();
    assert_eq!(labels.len(), RECOVERY_CODE_COUNT);
    codes.sort();
    codes.dedup();
    assert_eq!(codes.len(), RECOVERY_CODE_COUNT);
}

#[test]
fn unlock_with_each_recovery_code_tolerates_lowercase_and_spaces() {
    let s = shared();
    for r in &s.recovery {
        let typed = r.code.to_lowercase().replace('-', " ");
        let k = unlock(
            "u1",
            1,
            WrapKind::RecoveryCode,
            &typed,
            &r.wrap,
            &s.public_key,
        )
        .unwrap();
        assert_eq!(*k, *s.private_key);
    }
}

#[test]
fn unlock_with_nfd_password_matches_nfc_setup() {
    let w = wrap_private_key("u1", 1, WrapKind::Password, "Müller🔑", &[5; 32]).unwrap();
    let pk = wirevault_core::crypto::public_key_of(&[5; 32]);
    assert!(unlock("u1", 1, WrapKind::Password, "Mu\u{0308}ller🔑", &w, &pk).is_ok());
}

#[test]
fn wrong_password_is_decrypt_failed() {
    let s = shared();
    let r = unlock(
        "u1",
        1,
        WrapKind::Password,
        "nope",
        &s.password,
        &s.public_key,
    );
    assert!(matches!(r, Err(CoreError::Decrypt)));
}

#[test]
fn wrap_of_other_user_or_key_id_does_not_open() {
    let s = shared();
    for (u, k) in [("u2", 1), ("u1", 2)] {
        let r = unlock(u, k, WrapKind::Password, PW, &s.password, &s.public_key);
        assert!(matches!(r, Err(CoreError::Decrypt)));
    }
}

#[test]
fn recovery_wrap_used_as_password_wrap_does_not_open() {
    let s = shared();
    let r = &s.recovery[0];
    let res = unlock("u1", 1, WrapKind::Password, &r.code, &r.wrap, &s.public_key);
    assert!(matches!(res, Err(CoreError::Decrypt)));
}

#[test]
fn tampered_public_key_is_key_mismatch() {
    let s = shared();
    let mut pk = s.public_key;
    pk[0] ^= 1;
    let r = unlock("u1", 1, WrapKind::Password, PW, &s.password, &pk);
    assert!(matches!(r, Err(CoreError::KeyMismatch)));
    assert_eq!(CoreError::KeyMismatch.code(), "KEY_MISMATCH");
}

#[test]
fn server_supplied_weak_params_are_rejected_before_deriving() {
    let s = shared();
    let mut w = s.password.clone();
    w.kdf_params = KdfParams {
        m: 1024,
        t: 1,
        p: 1,
    };
    let r = unlock("u1", 1, WrapKind::Password, PW, &w, &s.public_key);
    assert!(matches!(r, Err(CoreError::KdfParams)));
}

#[test]
fn rewrap_with_new_password_keeps_the_key() {
    let s = shared();
    let w = wrap_private_key("u1", 1, WrapKind::Password, "new pw", &s.private_key).unwrap();
    let k = unlock("u1", 1, WrapKind::Password, "new pw", &w, &s.public_key).unwrap();
    assert_eq!(*k, *s.private_key);
}

#[test]
fn normalize_maps_ambiguous_characters() {
    assert_eq!(
        &*recovery::normalize("abcd efgh-ijkl mnop qrst vwxy"),
        "ABCD-EFGH-1JK1-MN0P-QRST-VWXY"
    );
}

#[test]
fn code_with_character_outside_the_alphabet_does_not_unlock() {
    let s = shared();
    let r = &s.recovery[0];
    let mut bad = r.code.to_string();
    bad.replace_range(0..1, "U");
    let res = unlock(
        "u1",
        1,
        WrapKind::RecoveryCode,
        &bad,
        &r.wrap,
        &s.public_key,
    );
    assert!(matches!(res, Err(CoreError::Decrypt)));
}

#[test]
fn recovery_label_is_first_group() {
    assert_eq!(recovery::label(" wt7k-4m2p"), "WT7K");
}

#[test]
fn serde_shape_is_pinned() {
    let w = shared().password.clone();
    // serde_json has no bytes type; a bytes-aware serializer would not emit a sequence.
    let v = serde_json::to_value(&w).unwrap();
    for k in ["kdfSalt", "kdfParams", "envelope"] {
        assert!(v.get(k).is_some(), "{k}");
    }
    assert_eq!(
        serde_json::to_string(&WrapKind::Password).unwrap(),
        "\"password\""
    );
    assert_eq!(
        serde_json::to_string(&WrapKind::RecoveryCode).unwrap(),
        "\"recovery_code\""
    );
    // kind text in serde must equal the AAD text
    for k in [WrapKind::Password, WrapKind::RecoveryCode] {
        let json = serde_json::to_string(&k).unwrap();
        let aad = wirevault_core::crypto::aad::user_key("u", 1, k);
        let text = json.trim_matches('"').as_bytes();
        assert!(aad.windows(text.len()).any(|x| x == text));
    }
}
