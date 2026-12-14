// Automation service accounts: the token `wvs_<tokenId>_<secret>`, its auth
// and wrap keys, the account key sealed per token (AAD `service-token`), and
// the account key's org wrap and the membership key's wrap.
// Vectors in vectors/service-token.json, written by
// `node scripts/vectors/service-token.mjs` (Node's HKDF, SHA-256 and X25519,
// XChaCha20-Poly1305 from @noble/ciphers: independent of this crate).
use serde_json::Value;
use wirevault_core::CoreError;
use wirevault_core::crypto::service::{
    format_service_token, new_service_token, open_service_key, parse_service_token,
    seal_service_key, service_token_keys, unwrap_service_account_key,
    unwrap_service_membership_key, wrap_service_account_key, wrap_service_membership_key,
};
use wirevault_core::crypto::{aad, generate_key_pair, public_key_of, random_key, testing};

fn vectors() -> Value {
    serde_json::from_str(include_str!("vectors/service-token.json")).unwrap()
}

fn h(v: &Value, k: &str) -> Vec<u8> {
    hex::decode(v[k].as_str().unwrap()).unwrap()
}

fn h32(v: &Value, k: &str) -> [u8; 32] {
    h(v, k).try_into().unwrap()
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap()
}

const ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

#[test]
fn vectors_service_token_json() {
    use base64::Engine;
    let std64 = base64::engine::general_purpose::STANDARD;
    for c in vectors()["tokens"].as_array().unwrap() {
        let secret = h32(c, "secret_hex");
        let (auth_key, wrap_key) = service_token_keys(&secret);
        assert_eq!(hex::encode(*auth_key), s(c, "auth_key_hex"));
        assert_eq!(hex::encode(*wrap_key), s(c, "wrap_key_hex"));

        assert_eq!(
            *format_service_token(s(c, "token_id"), &secret).unwrap(),
            s(c, "token")
        );
        let (id, parsed) = parse_service_token(s(c, "token")).unwrap();
        assert_eq!(id, s(c, "token_id"));
        assert_eq!(*parsed, secret);

        let bound = aad::service_token(s(c, "token_id"));
        assert_eq!(hex::encode(&bound), s(c, "aad_hex"));
        let key = h32(c, "key_hex");
        assert_eq!(hex::encode(public_key_of(&key)), s(c, "public_key_hex"));
        let built = testing::seal_with_nonce(
            &wrap_key,
            &h(c, "nonce_hex").try_into().unwrap(),
            &key,
            &bound,
        );
        assert_eq!(built, s(c, "envelope"));
        let opened = open_service_key(s(c, "envelope"), &wrap_key, s(c, "token_id")).unwrap();
        assert_eq!(*opened, key);

        // All of it at once, as the creating client makes a token.
        let made = testing::new_service_token_with(
            &key,
            s(c, "token_id"),
            &secret,
            &h(c, "nonce_hex").try_into().unwrap(),
        );
        assert_eq!(*made.token, s(c, "token"));
        assert_eq!(std64.encode(made.auth_key_hash), s(c, "auth_key_hash_b64"));
        assert_eq!(made.wrapped_key, s(c, "envelope"));
    }
    for c in vectors()["aad"].as_array().unwrap() {
        let key_id = c["key_id"].as_u64().unwrap() as u32;
        assert_eq!(
            hex::encode(aad::service_account_key(s(c, "org_id"), key_id)),
            s(c, "service_account_key_hex")
        );
        assert_eq!(
            hex::encode(aad::service_membership_key(s(c, "org_id"), key_id)),
            s(c, "service_membership_key_hex")
        );
    }
}

#[test]
fn a_new_token_opens_the_account_key_with_its_own_secret_only() {
    let account = random_key().unwrap();
    let made = new_service_token(&account, ID).unwrap();
    assert!(made.token.starts_with(&format!("wvs_{ID}_")));
    assert!(made.wrapped_key.starts_with("wv1.xc20p."));
    let (id, secret) = parse_service_token(&made.token).unwrap();
    assert_eq!(id, ID);
    let (_, wrap_key) = service_token_keys(&secret);
    assert_eq!(
        *open_service_key(&made.wrapped_key, &wrap_key, ID).unwrap(),
        *account
    );
    // Bound to its token id; another secret's key does not open it.
    let other_id = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
    assert_eq!(
        open_service_key(&made.wrapped_key, &wrap_key, other_id).unwrap_err(),
        CoreError::Decrypt
    );
    let (_, other_key) = service_token_keys(&[9; 32]);
    assert_eq!(
        open_service_key(&made.wrapped_key, &other_key, ID).unwrap_err(),
        CoreError::Decrypt
    );
    // Auth and wrap key differ: the server's hash says nothing of the wrap key.
    let (auth_key, _) = service_token_keys(&secret);
    assert_ne!(*auth_key, *wrap_key);
    // Each token gets its own secret.
    let again = new_service_token(&account, ID).unwrap();
    assert_ne!(*again.token, *made.token);
    // Sealing by hand gives an envelope the same open accepts.
    let sealed = seal_service_key(&account, &wrap_key, ID).unwrap();
    assert_eq!(*open_service_key(&sealed, &wrap_key, ID).unwrap(), *account);
}

#[test]
fn malformed_tokens_are_refused() {
    let good = format_service_token(ID, &[7; 32]).unwrap().to_string();
    assert!(parse_service_token(&good).is_ok());
    let secret = &good[41..];
    for bad in [
        String::new(),
        format!("wvx_{ID}_{secret}"),
        format!("WVS_{ID}_{secret}"),
        format!("wvs_{ID}-{secret}"),
        format!("wvs_{ID}_"),
        format!("wvs_{ID}_{secret}="),
        format!("wvs_{ID}_{secret}A"),
        format!("wvs_{ID}_{}", &secret[1..]),
        format!(" {good}"),
        format!("{good}\n"),
        // Not canonical: the last character carries bits beyond 32 bytes.
        format!("wvs_{ID}_{}B", &secret[..secret.len() - 1]),
        format!("wvs_{ID}_{}", secret.replace('B', "+")),
        format!("wvs_0f8fad5b-d9cb-469f-a165-70867728950_{secret}"),
        format!("wvs_0f8fad5bxd9cb-469f-a165-70867728950e_{secret}"),
        format!("wvs_0f8fad5b-d9cb-469f-a165-70867728950g_{secret}"),
    ] {
        assert_eq!(
            parse_service_token(&bad).unwrap_err(),
            CoreError::InvalidInput,
            "{bad:?}"
        );
    }
    for bad_id in ["", "not-a-uuid", "0f8fad5b-d9cb-469f-a165-70867728950e0"] {
        assert_eq!(
            format_service_token(bad_id, &[7; 32]).unwrap_err(),
            CoreError::InvalidInput
        );
        assert_eq!(
            new_service_token(&[7; 32], bad_id).err(),
            Some(CoreError::InvalidInput)
        );
    }
}

#[test]
fn the_org_wrap_opens_with_the_org_key_for_its_org_and_key_id_only() {
    let account = random_key().unwrap();
    let org = generate_key_pair().unwrap();
    let envelope = wrap_service_account_key(&account, &org.public, "o1", 2).unwrap();
    assert!(envelope.starts_with("wv1.x25519-xc20p."));
    assert_eq!(
        *unwrap_service_account_key(&envelope, &org.private, "o1", 2).unwrap(),
        *account
    );
    let other = generate_key_pair().unwrap();
    for (private, org_id, key_id) in [
        (&other.private, "o1", 2),
        (&org.private, "o2", 2),
        (&org.private, "o1", 1),
    ] {
        assert_eq!(
            unwrap_service_account_key(&envelope, private, org_id, key_id).unwrap_err(),
            CoreError::Decrypt
        );
    }
}

#[test]
fn the_membership_wrap_opens_with_the_account_key_for_its_org_and_key_id_only() {
    let account = generate_key_pair().unwrap();
    let membership = random_key().unwrap();
    let envelope = wrap_service_membership_key(&membership, &account.public, "o1", 1).unwrap();
    assert_eq!(
        *unwrap_service_membership_key(&envelope, &account.private, "o1", 1).unwrap(),
        *membership
    );
    assert_eq!(
        unwrap_service_membership_key(&envelope, &account.private, "o2", 1).unwrap_err(),
        CoreError::Decrypt
    );
    assert_eq!(
        unwrap_service_membership_key(&envelope, &account.private, "o1", 2).unwrap_err(),
        CoreError::Decrypt
    );
    // Domains apart: a member's membership AAD does not open it.
    assert_ne!(
        aad::service_membership_key("o1", 1),
        aad::service_account_key("o1", 1)
    );
}
