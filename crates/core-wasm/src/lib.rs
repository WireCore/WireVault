//! Thin wasm-bindgen wrapper around `wirevault-core`; no logic of its own.
//! Errors are thrown as JS `Error`s whose message is the stable error code.

use serde::Serialize;
use wasm_bindgen::prelude::*;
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

#[wasm_bindgen(js_name = deriveKey)]
pub fn derive_key(password: &str, salt: &[u8], m: u32, t: u32, p: u32) -> Result<Vec<u8>, JsError> {
    let key =
        crypto::derive_key(password, salt, crypto::KdfParams { m, t, p }).map_err(core_err)?;
    Ok(key.to_vec())
}

#[wasm_bindgen]
pub fn seal(key: &[u8], plaintext: &[u8], aad: &[u8]) -> Result<String, JsError> {
    crypto::seal(key32(key)?, plaintext, aad).map_err(core_err)
}

#[wasm_bindgen]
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
"#;

#[wasm_bindgen(js_name = generateKeyPair, unchecked_return_type = "KeyPair")]
pub fn generate_key_pair() -> Result<JsValue, JsError> {
    let pair = crypto::generate_key_pair().map_err(core_err)?;
    to_js(&JsKeyPair {
        private_key: pair.private.to_vec(),
        public_key: pair.public.to_vec(),
    })
}

#[wasm_bindgen(js_name = wrapKey)]
pub fn wrap_key(key: &[u8], recipient_public: &[u8], aad: &[u8]) -> Result<String, JsError> {
    crypto::wrap_key(key32(key)?, key32(recipient_public)?, aad).map_err(core_err)
}

#[wasm_bindgen(js_name = unwrapKey)]
pub fn unwrap_key(envelope: &str, private_key: &[u8], aad: &[u8]) -> Result<Vec<u8>, JsError> {
    let key = crypto::unwrap_key(envelope, key32(private_key)?, aad).map_err(core_err)?;
    Ok(key.to_vec())
}

#[wasm_bindgen(js_name = aadItemBlob)]
pub fn aad_item_blob(item_id: &str, item_key_version: u32, schema_version: u32) -> Vec<u8> {
    crypto::aad::item_blob(item_id, item_key_version, schema_version)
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
