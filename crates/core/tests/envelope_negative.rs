//! Pins the strict envelope parser: every malformed input is `InvalidEnvelope`.

use wirevault_core::CoreError;
use wirevault_core::crypto::{generate_key_pair, open, seal, unwrap_key, wrap_key};

const K: [u8; 32] = [9; 32];
const N24: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // 24 bytes
const N23: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // 23 bytes
const N25: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // 25 bytes
const CT16: &str = "AAAAAAAAAAAAAAAAAAAAAA"; // 16 bytes
const B32: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // 32 bytes
const B31: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // 31 bytes
const B33: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // 33 bytes
const CT48: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // 48 bytes
const CT47: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // 47 bytes
const CT49: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; // 49 bytes

#[test]
fn open_rejects_malformed_envelopes() {
    let valid = seal(&K, b"hi", b"").unwrap();
    let (head, ct) = valid.rsplit_once('.').unwrap();
    let nonce = head.rsplit_once('.').unwrap().1;
    let cases = [
        format!("{head}.{ct}="),
        format!("{}=.{ct}", head),
        format!("wv1.xc20p.{N24}"),
        format!("wv1.xc20p.{N24}.{CT16}.{CT16}"),
        format!("wv1.xc20p..{CT16}"),
        format!("wv1.xc20p.{N24}."),
        "wv1.xc20p..".to_string(),
        format!("wv1.xc20p.{N23}.{CT16}"),
        format!("wv1.xc20p.{N25}.{CT16}"),
        format!("wv1.aesgcm.{N24}.{CT16}"),
        format!("wv2.xc20p.{N24}.{CT16}"),
        format!("wv1.xc20p.{N24}.{}+", &CT16[1..]),
        format!("wv1.xc20p.{N24}.{}/", &CT16[1..]),
        format!("wv1.xc20p.{}+.{CT16}", &nonce[1..]),
        // shorter than the 16-byte tag, checked before decrypting
        format!("wv1.xc20p.{N24}.AAAAAAAAAAA"),
        format!("wv1.xc20p.{N24}.AA"),
    ];
    for c in cases {
        assert!(
            matches!(open(&K, &c, b""), Err(CoreError::InvalidEnvelope)),
            "{c}"
        );
    }
}

#[test]
fn unwrap_rejects_malformed_envelopes() {
    let kp = generate_key_pair().unwrap();
    let w = wrap_key(&K, &kp.public, b"").unwrap();
    assert!(unwrap_key(&w, &kp.private, b"").is_ok());
    let p = "wv1.x25519-xc20p";
    let cases = [
        format!("{p}.{B32}.{N24}"),
        format!("{p}.{B32}.{N24}.{CT48}.{CT48}"),
        format!("{p}.{B31}.{N24}.{CT48}"),
        format!("{p}.{B33}.{N24}.{CT48}"),
        format!("wv1.x25519-aesgcm.{B32}.{N24}.{CT48}"),
        format!("{p}.{B32}.{N24}.{CT47}"),
        format!("{p}.{B32}.{N24}.{CT49}"),
        format!("{p}.{B32}.{N24}."),
        format!("{p}..{N24}.{CT48}"),
    ];
    for c in cases {
        assert!(
            matches!(
                unwrap_key(&c, &kp.private, b""),
                Err(CoreError::InvalidEnvelope)
            ),
            "{c}"
        );
    }
}

#[test]
fn wrap_to_low_order_point_is_rejected() {
    assert!(wrap_key(&K, &[0u8; 32], b"").is_err());
}

#[test]
fn wrap_to_low_order_point_has_its_own_code() {
    assert!(matches!(
        wrap_key(&K, &[0u8; 32], b""),
        Err(CoreError::InvalidPublicKey)
    ));
    assert_eq!(CoreError::InvalidPublicKey.code(), "INVALID_PUBLIC_KEY");
}
