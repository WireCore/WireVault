//! Thin wasm-bindgen wrapper around `wirevault-core`; no logic of its own.
//! Errors are thrown as JS `Error`s whose message is the stable error code.

mod extension;
mod grant;
mod handles;
mod org;
mod send;
mod service;
mod team;
mod transfer;
mod vault;

use serde::Serialize;
use wasm_bindgen::prelude::*;
use wirevault_core::account::{self, SecretWrap, WrapKind};
use wirevault_core::item::{self, MatchMode, PublicSuffix};
use wirevault_core::{CoreError, breach, crypto, ssh};

fn key32(key: &[u8]) -> Result<&[u8; 32], JsError> {
    key.try_into()
        .map_err(|_| JsError::new(CoreError::KeyLength.code()))
}

fn core_err(e: CoreError) -> JsError {
    JsError::new(e.code())
}

fn to_js<T: Serialize>(v: &T) -> Result<JsValue, JsError> {
    serde_wasm_bindgen::to_value(v).map_err(|e| JsError::new(&e.to_string()))
}

#[wasm_bindgen(js_name = unsafeDeriveKey)]
pub fn derive_key(password: &str, salt: &[u8], m: u32, t: u32, p: u32) -> Result<Vec<u8>, JsError> {
    let key =
        crypto::derive_key(password, salt, crypto::KdfParams { m, t, p }).map_err(core_err)?;
    Ok(key.to_vec())
}

#[wasm_bindgen(js_name = unsafeOpen)]
pub fn open(key: &[u8], envelope: &str, aad: &[u8]) -> Result<Vec<u8>, JsError> {
    let plain = crypto::open(key32(key)?, envelope, aad).map_err(core_err)?;
    Ok(plain.to_vec())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsKeyPair {
    #[serde(with = "serde_bytes")]
    private_key: Vec<u8>,
    #[serde(with = "serde_bytes")]
    public_key: Vec<u8>,
}

#[derive(Serialize)]
struct JsBreachQuery {
    prefix: String,
    suffix: String,
}

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
export interface KeyPair { privateKey: Uint8Array; publicKey: Uint8Array }
export interface WrapJs {
    kdfSalt: Uint8Array;
    kdfParams: { m: number; t: number; p: number };
    envelope: string;
}
export interface RecoveryCodeJs { code: string; label: string; wrap: WrapJs }
export interface AccountSetupJs {
    publicKey: Uint8Array;
    password: WrapJs;
    recovery: RecoveryCodeJs[];
    keyHandle: number;
}
export interface BreachQuery { prefix: string; suffix: string }
export interface SshKey {
    kind: string;
    algorithm: string;
    bits?: number;
    comment: string;
    publicOpenssh: string;
    fingerprintSha256: string;
    fingerprintMd5: string;
    privateOpenssh?: string;
    securityKey: boolean;
    sourceFormat: string;
}
export type SshCertificateStatus = 'valid' | 'expired' | 'notYetValid' | 'otherKey' | 'hostCertificate';
export interface SshCertificate {
    status: SshCertificateStatus;
    keyId: string;
    principals: string[];
    /** Unix seconds; null: no start. */
    validAfter: number | null;
    /** Unix seconds, the first one it is no longer valid; null: forever. */
    validBefore: number | null;
}
"#;

#[wasm_bindgen(js_name = unsafeGenerateKeyPair, unchecked_return_type = "KeyPair")]
pub fn generate_key_pair() -> Result<JsValue, JsError> {
    let pair = crypto::generate_key_pair().map_err(core_err)?;
    to_js(&JsKeyPair {
        private_key: pair.private.to_vec(),
        public_key: pair.public.to_vec(),
    })
}

#[wasm_bindgen(js_name = unsafeUnwrapKey)]
pub fn unwrap_key(envelope: &str, private_key: &[u8], aad: &[u8]) -> Result<Vec<u8>, JsError> {
    let key = crypto::unwrap_key(envelope, key32(private_key)?, aad).map_err(core_err)?;
    Ok(key.to_vec())
}

#[wasm_bindgen(js_name = aadItemBlob)]
pub fn aad_item_blob(item_id: &str, item_key_version: u32, schema_version: u32) -> Vec<u8> {
    crypto::aad::item_blob(item_id, item_key_version, schema_version)
}

#[wasm_bindgen(js_name = aadItemOrgMeta)]
pub fn aad_item_org_meta(item_id: &str, item_key_version: u32) -> Vec<u8> {
    crypto::aad::item_org_meta(item_id, item_key_version)
}

#[wasm_bindgen(js_name = aadItemKey)]
pub fn aad_item_key(vault_id: &str, vault_key_version: u32) -> Vec<u8> {
    crypto::aad::item_key(vault_id, vault_key_version)
}

#[wasm_bindgen(js_name = importSshKey, unchecked_return_type = "SshKey")]
pub fn import_ssh_key(data: &[u8], passphrase: Option<String>) -> Result<JsValue, JsError> {
    let key = ssh::import(data, passphrase.as_deref()).map_err(|e| JsError::new(e.code()))?;
    to_js(&key)
}

/// The OpenSSH certificate `certificate` of the key `public_openssh` at
/// `unix_seconds`, as the SSH agents judge it. Throws an `SSH_*` code when
/// either does not parse.
#[wasm_bindgen(js_name = sshCertificate, unchecked_return_type = "SshCertificate")]
pub fn ssh_certificate(
    certificate: &str,
    public_openssh: &str,
    unix_seconds: f64,
) -> Result<JsValue, JsError> {
    let err = |e: ssh::SshError| JsError::new(e.code());
    let blob = ssh::agent_public_blob(public_openssh).map_err(err)?;
    let cert = ssh::read_certificate(certificate, &blob, unix_seconds as u64).map_err(err)?;
    vault::to_js_json(&cert)
}

#[wasm_bindgen(js_name = breachQuery, unchecked_return_type = "BreachQuery")]
pub fn breach_query(password: &str) -> Result<JsValue, JsError> {
    let q = breach::breach_query(password);
    to_js(&JsBreachQuery {
        prefix: q.prefix,
        suffix: q.suffix,
    })
}

#[wasm_bindgen(js_name = breachCount)]
pub fn breach_count(range_body: &str, suffix: &str) -> u32 {
    breach::breach_count(range_body, suffix)
}

#[derive(Serialize)]
struct JsRecoveryCode {
    code: String,
    label: String,
    wrap: SecretWrap,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsAccountSetup {
    #[serde(with = "serde_bytes")]
    public_key: Vec<u8>,
    password: SecretWrap,
    recovery: Vec<JsRecoveryCode>,
    key_handle: u32,
}

fn recovery_js(codes: Vec<account::RecoveryCode>) -> Vec<JsRecoveryCode> {
    codes
        .into_iter()
        .map(|c| JsRecoveryCode {
            code: c.code.to_string(),
            label: c.label,
            wrap: c.wrap,
        })
        .collect()
}

fn unknown_handle() -> JsError {
    JsError::new("UNKNOWN_KEY_HANDLE")
}

#[wasm_bindgen(js_name = setupAccount, unchecked_return_type = "AccountSetupJs")]
pub fn setup_account(
    user_id: &str,
    key_id: u32,
    master_password: &str,
) -> Result<JsValue, JsError> {
    let s = account::setup(user_id, key_id, master_password).map_err(core_err)?;
    to_js(&JsAccountSetup {
        public_key: s.public_key.to_vec(),
        password: s.password,
        recovery: recovery_js(s.recovery),
        key_handle: handles::insert(s.private_key),
    })
}

#[wasm_bindgen(js_name = unlockAccount)]
pub fn unlock_account(
    user_id: &str,
    key_id: u32,
    kind: &str,
    secret: &str,
    #[wasm_bindgen(unchecked_param_type = "WrapJs")] wrap: JsValue,
    expected_public_key: &[u8],
) -> Result<u32, JsError> {
    let kind: WrapKind = serde_wasm_bindgen::from_value(JsValue::from_str(kind))
        .map_err(|_| JsError::new("INVALID_WRAP_KIND"))?;
    let wrap: SecretWrap =
        serde_wasm_bindgen::from_value(wrap).map_err(|e| JsError::new(&e.to_string()))?;
    let key = account::unlock(
        user_id,
        key_id,
        kind,
        secret,
        &wrap,
        key32(expected_public_key)?,
    )
    .map_err(core_err)?;
    Ok(handles::insert(key))
}

#[wasm_bindgen(js_name = rewrapPassword, unchecked_return_type = "WrapJs")]
pub fn rewrap_password(
    handle: u32,
    user_id: &str,
    key_id: u32,
    new_password: &str,
) -> Result<JsValue, JsError> {
    let wrap = handles::with(handle, |k| {
        account::wrap_private_key(user_id, key_id, WrapKind::Password, new_password, k)
    })
    .ok_or_else(unknown_handle)?
    .map_err(core_err)?;
    to_js(&wrap)
}

#[wasm_bindgen(js_name = newRecoveryCodes, unchecked_return_type = "RecoveryCodeJs[]")]
pub fn new_recovery_codes(handle: u32, user_id: &str, key_id: u32) -> Result<JsValue, JsError> {
    let codes = handles::with(handle, |k| account::new_recovery_codes(user_id, key_id, k))
        .ok_or_else(unknown_handle)?
        .map_err(core_err)?;
    to_js(&recovery_js(codes))
}

#[wasm_bindgen(js_name = releaseKey)]
pub fn release_key(handle: u32) {
    handles::remove(handle);
}

#[wasm_bindgen(js_name = lockAll)]
pub fn lock_all() {
    handles::clear();
}

#[wasm_bindgen(js_name = hasKey)]
pub fn has_key(handle: u32) -> bool {
    handles::contains(handle)
}

/// The registrable-domain lookup the caller passes in (the extension: `tldts`).
struct JsSuffix<'a>(&'a js_sys::Function);

impl PublicSuffix for JsSuffix<'_> {
    fn registrable_domain(&self, host: &str) -> Option<String> {
        // A throwing lookup counts as "none": exact-host matching.
        self.0
            .call1(&JsValue::NULL, &JsValue::from_str(host))
            .ok()?
            .as_string()
    }
}

#[wasm_bindgen(js_name = urlMatches)]
pub fn url_matches(
    value: &str,
    #[wasm_bindgen(unchecked_param_type = "MatchMode")] mode: JsValue,
    page_url: &str,
    #[wasm_bindgen(unchecked_param_type = "(host: string) => string | null")]
    registrable_domain: &js_sys::Function,
) -> Result<bool, JsError> {
    let mode: MatchMode =
        serde_wasm_bindgen::from_value(mode).map_err(|_| core_err(CoreError::ItemInvalid))?;
    Ok(item::url_matches(
        value,
        mode,
        page_url,
        &JsSuffix(registrable_domain),
    ))
}

#[wasm_bindgen(js_name = isHttpDowngrade)]
pub fn is_http_downgrade(value: &str, page_url: &str) -> bool {
    item::is_http_downgrade(value, page_url)
}
