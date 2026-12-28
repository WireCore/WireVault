//! The request table: each arm does what the same request does in the web
//! app's workers over core-wasm (`crates/core-wasm/src/*.rs`, `fileStreams.ts`).

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use wirevault_core::account::{self, SecretWrap, WrapKind};
use wirevault_core::crypto::attachment::{self, AttachmentMeta};
use wirevault_core::crypto::block::{BlockKind, BlockReader, BlockWriter};
use wirevault_core::crypto::vault::{self as cv, UserDataKind};
use wirevault_core::crypto::{
    self, KdfParams, Secret32, emergency, grant, org, proof, send, service, team,
};
use wirevault_core::{CoreError, breach, generator, item, passkey, ssh, totp};
use zeroize::{Zeroize, Zeroizing};

use crate::StreamReply;
use crate::state::{State, Stream, state};

/// An error answer: the code JS sees as the `Error` message.
type Fail = String;

enum Out {
    /// The worker answers `undefined`.
    Unit,
    /// JSON as is.
    Json(Value),
    /// JSON with `{ "$b64" }` byte arrays.
    Bytes(Value),
}

type Res = Result<Out, Fail>;

fn code(e: CoreError) -> Fail {
    e.code().to_owned()
}

fn unknown_handle() -> Fail {
    "UNKNOWN_KEY_HANDLE".into()
}

fn b64(bytes: &[u8]) -> Value {
    json!({ "$b64": STANDARD.encode(bytes) })
}

fn bytes(bytes: &[u8]) -> Res {
    Ok(Out::Bytes(b64(bytes)))
}

fn num(n: impl Into<Value>) -> Res {
    Ok(Out::Json(n.into()))
}

/// core-wasm's `to_js_json`: `null` stays.
fn js_json(v: &impl Serialize) -> Res {
    serde_json::to_value(v)
        .map(Out::Json)
        .map_err(|e| e.to_string())
}

/// core-wasm's `to_js`: `None` becomes `undefined`, so it is left out.
fn js(v: &impl Serialize) -> Res {
    fn strip(v: Value) -> Value {
        match v {
            Value::Object(o) => Value::Object(
                o.into_iter()
                    .filter(|(_, x)| !x.is_null())
                    .map(|(k, x)| (k, strip(x)))
                    .collect(),
            ),
            Value::Array(a) => Value::Array(a.into_iter().map(strip).collect()),
            v => v,
        }
    }
    serde_json::to_value(v)
        .map(|v| Out::Json(strip(v)))
        .map_err(|e| e.to_string())
}

/// The arguments of a request.
struct Args(Vec<Value>);

impl Args {
    fn get(&self, i: usize) -> &Value {
        self.0.get(i).unwrap_or(&Value::Null)
    }

    fn bad(&self, i: usize, what: &str) -> Fail {
        format!("INVALID_ARGUMENT {i}: {what}")
    }

    fn str(&self, i: usize) -> Result<&str, Fail> {
        self.get(i).as_str().ok_or_else(|| self.bad(i, "string"))
    }

    fn opt_str(&self, i: usize) -> Result<Option<&str>, Fail> {
        match self.get(i) {
            Value::Null => Ok(None),
            _ => self.str(i).map(Some),
        }
    }

    fn u32(&self, i: usize) -> Result<u32, Fail> {
        self.get(i)
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or_else(|| self.bad(i, "u32"))
    }

    fn opt_u32(&self, i: usize) -> Result<Option<u32>, Fail> {
        match self.get(i) {
            Value::Null => Ok(None),
            _ => self.u32(i).map(Some),
        }
    }

    fn f64(&self, i: usize) -> Result<f64, Fail> {
        self.get(i).as_f64().ok_or_else(|| self.bad(i, "number"))
    }

    fn bool(&self, i: usize) -> Result<bool, Fail> {
        self.get(i).as_bool().ok_or_else(|| self.bad(i, "boolean"))
    }

    fn bytes(&self, i: usize) -> Result<Zeroizing<Vec<u8>>, Fail> {
        unb64(self.get(i)).ok_or_else(|| self.bad(i, "bytes"))
    }

    /// core-wasm's `key32`: `KEY_LENGTH` unless 32 bytes.
    fn key32(&self, i: usize) -> Result<Zeroizing<[u8; 32]>, Fail> {
        let b = self.bytes(i)?;
        let k: [u8; 32] = b
            .as_slice()
            .try_into()
            .map_err(|_| code(CoreError::KeyLength))?;
        Ok(Zeroizing::new(k))
    }

    /// A JSON value deserialized as core-wasm's `from_js`: `on_error` if it
    /// does not fit.
    fn json<T: DeserializeOwned>(&self, i: usize, on_error: CoreError) -> Result<T, Fail> {
        T::deserialize(self.get(i)).map_err(|_| code(on_error))
    }
}

fn unb64(v: &Value) -> Option<Zeroizing<Vec<u8>>> {
    let o = v.as_object()?;
    if o.len() != 1 {
        return None;
    }
    STANDARD
        .decode(o.get("$b64")?.as_str()?)
        .ok()
        .map(Zeroizing::new)
}

/// `f` with the key behind `handle`.
fn with_key<T>(
    s: &State,
    handle: u32,
    f: impl FnOnce(&[u8; 32]) -> Result<T, CoreError>,
) -> Result<T, Fail> {
    f(s.key(handle).ok_or_else(unknown_handle)?).map_err(code)
}

/// `f` with the keys behind two handles (both must exist).
fn with_keys<T>(
    s: &State,
    a: u32,
    b: u32,
    f: impl FnOnce(&[u8; 32], &[u8; 32]) -> Result<T, CoreError>,
) -> Result<T, Fail> {
    let kb = s.key(b).ok_or_else(unknown_handle)?;
    with_key(s, a, |ka| f(ka, kb))
}

fn insert_with_key(
    s: &mut State,
    handle: u32,
    f: impl FnOnce(&[u8; 32]) -> Result<Secret32, CoreError>,
) -> Res {
    let key = with_key(s, handle, f)?;
    num(s.insert(key))
}

fn string(r: Result<String, Fail>) -> Res {
    r.map(|s| Out::Json(Value::String(s)))
}

fn user_data_kind(kind: &str) -> Result<UserDataKind, Fail> {
    match kind {
        "folder" => Ok(UserDataKind::Folder),
        "item-meta" => Ok(UserDataKind::ItemMeta),
        "emergency-pin" => Ok(UserDataKind::EmergencyPin),
        _ => Err("INVALID_USER_DATA_KIND".into()),
    }
}

fn block_kind(kind: &str) -> Result<BlockKind, Fail> {
    match kind {
        "send" => Ok(BlockKind::Send),
        "attachment" => Ok(BlockKind::Attachment),
        _ => Err(code(CoreError::InvalidInput)),
    }
}

/// `WrapJs`: `{ kdfSalt: Uint8Array, kdfParams, envelope }`.
fn wrap_js(w: &SecretWrap) -> Value {
    json!({ "kdfSalt": b64(&w.kdf_salt), "kdfParams": w.kdf_params, "envelope": w.envelope })
}

fn wrap_arg(a: &Args, i: usize) -> Result<SecretWrap, Fail> {
    let v = a.get(i);
    let salt = unb64(&v["kdfSalt"]).ok_or_else(|| a.bad(i, "WrapJs"))?;
    Ok(SecretWrap {
        kdf_salt: salt.as_slice().try_into().map_err(|_| a.bad(i, "WrapJs"))?,
        kdf_params: KdfParams::deserialize(&v["kdfParams"]).map_err(|_| a.bad(i, "WrapJs"))?,
        envelope: v["envelope"]
            .as_str()
            .ok_or_else(|| a.bad(i, "WrapJs"))?
            .to_owned(),
    })
}

fn recovery_js(codes: Vec<account::RecoveryCode>) -> Value {
    codes
        .into_iter()
        .map(|c| json!({ "code": c.code.as_str(), "label": c.label, "wrap": wrap_js(&c.wrap) }))
        .collect()
}

/// The worker's `keep`: at most one account handle is alive.
fn keep(s: &mut State, handle: u32) {
    if let Some(old) = s.active.filter(|&old| old != handle) {
        s.remove(old);
    }
    s.active = Some(handle);
}

/// A JSON value as the core seals it (`ItemOrgMeta`, user data).
fn json_bytes(a: &Args, i: usize) -> Result<Zeroizing<Vec<u8>>, Fail> {
    let v: Value = a.json(i, CoreError::ItemInvalid)?;
    serde_json::to_vec(&v)
        .map(Zeroizing::new)
        .map_err(|_| code(CoreError::ItemInvalid))
}

fn parse_json(plain: &[u8]) -> Res {
    let v: Value = serde_json::from_slice(plain).map_err(|_| code(CoreError::ItemInvalid))?;
    js_json(&v)
}

/// The device secret of the biometric unlock: at least 32 bytes, so a short
/// PIN-like value cannot stand in for a key.
fn device_secret(a: &Args, i: usize) -> Result<Zeroizing<Vec<u8>>, Fail> {
    let secret = a.bytes(i)?;
    if secret.len() < 32 {
        return Err(code(CoreError::KeyLength));
    }
    Ok(secret)
}

/// A template record that passes the core's checks, else `ITEM_INVALID`.
fn template(a: &Args, i: usize) -> Result<item::TemplateDef, Fail> {
    match a.json(i, CoreError::ItemInvalid)? {
        item::DataRecord::Template(t) => valid_template(t),
        item::DataRecord::Collection(_) => Err(code(CoreError::ItemInvalid)),
    }
}

fn valid_template(t: item::TemplateDef) -> Result<item::TemplateDef, Fail> {
    item::validate_template(&t).map_err(code)?;
    Ok(t)
}

/// The largest integer a JS number holds exactly (2^53 - 1).
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

fn byte_count(size: f64) -> Result<u64, Fail> {
    if size.fract() == 0.0 && (0.0..=MAX_SAFE_INTEGER as f64).contains(&size) {
        Ok(size as u64)
    } else {
        Err(code(CoreError::InvalidInput))
    }
}

/// Requests of the import worker: import and export stay in the web app.
const UNSUPPORTED: &[&str] = &[
    "detectImport",
    "importFile",
    "previewCsv",
    "sealExport",
    "exportCsv",
    "newExportKey",
    "sealExportWithKey",
    "openExportKey",
    "importExportWithKey",
];

fn handle(ty: &str, a: &Args) -> Res {
    let mut guard = state();
    let s = &mut *guard;
    match ty {
        // Account.
        "setupAccount" | "setupNextAccount" => {
            let r = account::setup(a.str(0)?, a.u32(1)?, a.str(2)?).map_err(code)?;
            let handle = s.insert(r.private_key);
            if ty == "setupAccount" {
                keep(s, handle);
            }
            Ok(Out::Bytes(json!({
                "publicKey": b64(&r.public_key),
                "password": wrap_js(&r.password),
                "recovery": recovery_js(r.recovery),
                "keyHandle": handle,
            })))
        }
        "unlockAccount" | "openSealedAccount" => {
            let kind: WrapKind = serde_json::from_value(json!(a.str(2)?))
                .map_err(|_| "INVALID_WRAP_KIND".to_owned())?;
            let wrap = wrap_arg(a, 4)?;
            let expected = a.key32(5)?;
            let key = account::unlock(a.str(0)?, a.u32(1)?, kind, a.str(3)?, &wrap, &expected)
                .map_err(code)?;
            let handle = s.insert(key);
            if ty == "unlockAccount" {
                keep(s, handle);
            }
            num(handle)
        }
        "rewrapPassword" => {
            let (user_id, key_id, password) = (a.str(1)?, a.u32(2)?, a.str(3)?);
            let wrap = with_key(s, a.u32(0)?, |k| {
                account::wrap_private_key(user_id, key_id, WrapKind::Password, password, k)
            })?;
            Ok(Out::Bytes(wrap_js(&wrap)))
        }
        "newRecoveryCodes" => {
            let (user_id, key_id) = (a.str(1)?, a.u32(2)?);
            let codes = with_key(s, a.u32(0)?, |k| {
                account::new_recovery_codes(user_id, key_id, k)
            })?;
            Ok(Out::Bytes(recovery_js(codes)))
        }
        "releaseKey" => {
            let handle = a.u32(0)?;
            s.remove(handle);
            if s.active == Some(handle) {
                s.active = None;
            }
            Ok(Out::Unit)
        }
        "lockAll" => {
            s.clear();
            Ok(Out::Unit)
        }
        "breachQuery" => {
            let q = breach::breach_query(a.str(0)?);
            js(&json!({ "prefix": q.prefix, "suffix": q.suffix }))
        }
        "breachCount" => num(breach::breach_count(a.str(0)?, a.str(1)?)),
        "publicKeyOf" => bytes(&with_key(s, a.u32(0)?, |k| Ok(crypto::public_key_of(k)))?),
        "proveKeyPossession" => {
            let (epk, nonce) = (a.key32(1)?, a.key32(2)?);
            bytes(&with_key(s, a.u32(0)?, |k| {
                proof::possession_tag(k, &epk, &nonce)
            })?)
        }
        // The mobile app's own requests. The biometric unlock: the account
        // key sealed under a device secret (the app keeps the secret behind
        // the Android Keystore / iOS Keychain, the envelope anywhere), as the
        // desktop app's Windows Hello unlock; the raw key never reaches JS.
        "sealBiometric" => {
            let (secret, origin, user_id) = (device_secret(a, 1)?, a.str(2)?, a.str(3)?);
            string(with_key(s, a.u32(0)?, |k| {
                crypto::seal_biometric(k, &secret, origin, user_id)
            }))
        }
        // `sealBiometric` backwards: the account handle, checked against the
        // account's public key and kept like `unlockAccount`'s.
        "openBiometric" => {
            let (envelope, secret) = (a.str(0)?, device_secret(a, 1)?);
            let (origin, user_id, expected) = (a.str(2)?, a.str(3)?, a.key32(4)?);
            let key = crypto::open_biometric(envelope, &secret, origin, user_id).map_err(code)?;
            if crypto::public_key_of(&key) != *expected {
                return Err(code(CoreError::KeyMismatch));
            }
            let handle = s.insert(key);
            keep(s, handle);
            num(handle)
        }
        // `publicKeyHash` without `crypto.subtle`.
        "sha256" => bytes(&crypto::sha256(&a.bytes(0)?)),
        // Passkeys for the Credential Manager provider, in the field format
        // of the extension (which signs with WebCrypto): ids and WebAuthn
        // data base64url, the private key (PKCS#8) standard base64.
        "passkeyCreate" => {
            let made = passkey::create(a.str(0)?).map_err(code)?;
            js_json(&json!({
                "credentialId": URL_SAFE_NO_PAD.encode(&made.credential_id),
                "privateKey": STANDARD.encode(&*made.private_key),
                "authenticatorData": URL_SAFE_NO_PAD.encode(&made.authenticator_data),
                "attestationObject": URL_SAFE_NO_PAD.encode(&made.attestation_object),
                "publicKey": URL_SAFE_NO_PAD.encode(&made.public_key),
            }))
        }
        "passkeySign" => {
            let key = Zeroizing::new(
                STANDARD
                    .decode(a.str(0)?)
                    .map_err(|_| code(CoreError::InvalidInput))?,
            );
            let signed = passkey::sign(&key, a.str(1)?, &a.bytes(2)?).map_err(code)?;
            js_json(&json!({
                "authenticatorData": URL_SAFE_NO_PAD.encode(&signed.authenticator_data),
                "signature": URL_SAFE_NO_PAD.encode(&signed.signature),
            }))
        }
        // Raw key bytes in and out of a handle: only for the parity tests
        // (as core-wasm's `unsafeKeyHandle` / `unsafeExportKey`).
        #[cfg(feature = "test-keys")]
        "importKey" => num(s.insert(a.key32(0)?)),
        #[cfg(feature = "test-keys")]
        "exportKey" => bytes(&with_key(s, a.u32(0)?, |k| Ok(Zeroizing::new(*k)))?[..]),

        // Vault keys, item keys, items.
        "newSymmetricKey" => num(s.insert(crypto::random_key().map_err(code)?)),
        "wrapVaultKey" => {
            let (rp, vault_id, version) = (a.key32(1)?, a.str(2)?, a.u32(3)?);
            string(with_key(s, a.u32(0)?, |k| {
                cv::wrap_vault_key(k, &rp, vault_id, version)
            }))
        }
        "unwrapVaultKey" => {
            let (envelope, vault_id, version) = (a.str(1)?, a.str(2)?, a.u32(3)?);
            insert_with_key(s, a.u32(0)?, |k| {
                cv::unwrap_vault_key(envelope, k, vault_id, version)
            })
        }
        "sealItemKey" => {
            let (vault_id, version) = (a.str(2)?, a.u32(3)?);
            string(with_keys(s, a.u32(0)?, a.u32(1)?, |k, ik| {
                cv::seal_item_key(k, ik, vault_id, version)
            }))
        }
        "openItemKey" => {
            let (envelope, vault_id, version) = (a.str(1)?, a.str(2)?, a.u32(3)?);
            insert_with_key(s, a.u32(0)?, |k| {
                cv::open_item_key(k, envelope, vault_id, version)
            })
        }
        "sealVaultKeyLink" => {
            let (vault_id, from, to) = (a.str(2)?, a.u32(3)?, a.u32(4)?);
            string(with_keys(s, a.u32(0)?, a.u32(1)?, |old, new| {
                cv::seal_vault_key_link(old, new, vault_id, from, to)
            }))
        }
        "openVaultKeyLink" => {
            let (envelope, vault_id, from, to) = (a.str(1)?, a.str(2)?, a.u32(3)?, a.u32(4)?);
            insert_with_key(s, a.u32(0)?, |k| {
                cv::open_vault_key_link(k, envelope, vault_id, from, to)
            })
        }
        "sealItem" => {
            let (item_id, version) = (a.str(1)?, a.u32(2)?);
            let it: item::Item = a.json(3, CoreError::ItemInvalid)?;
            let json = Zeroizing::new(item::to_json(&it).map_err(code)?);
            string(with_key(s, a.u32(0)?, |k| {
                cv::seal_item_blob(k, item_id, version, &json)
            }))
        }
        "resealItemBlob" => {
            let (envelope, item_id) = (a.str(2)?, a.str(3)?);
            let (old_v, new_v, schema) = (a.u32(4)?, a.u32(5)?, a.u32(6)?);
            string(with_keys(s, a.u32(0)?, a.u32(1)?, |old, new| {
                cv::reseal_item_blob(old, new, envelope, item_id, old_v, new_v, schema)
            }))
        }
        "openItem" => {
            let (envelope, item_id, version, schema) = (a.str(1)?, a.str(2)?, a.u32(3)?, a.u32(4)?);
            let plain = with_key(s, a.u32(0)?, |k| {
                cv::open_item_blob(k, envelope, item_id, version, schema)
            })?;
            js_json(&item::parse(&plain).map_err(code)?)
        }
        "sealItemOrgMeta" => {
            let (item_id, version) = (a.str(1)?, a.u32(2)?);
            let json = json_bytes(a, 3)?;
            string(with_key(s, a.u32(0)?, |k| {
                cv::seal_item_org_meta(k, item_id, version, &json)
            }))
        }
        "openItemOrgMeta" => {
            let (envelope, item_id, version) = (a.str(1)?, a.str(2)?, a.u32(3)?);
            let plain = with_key(s, a.u32(0)?, |k| {
                cv::open_item_org_meta(k, envelope, item_id, version)
            })?;
            parse_json(&plain)
        }
        "resealItemOrgMeta" => {
            let (envelope, item_id, old_v, new_v) = (a.str(2)?, a.str(3)?, a.u32(4)?, a.u32(5)?);
            string(with_keys(s, a.u32(0)?, a.u32(1)?, |old, new| {
                cv::reseal_item_org_meta(old, new, envelope, item_id, old_v, new_v)
            }))
        }
        "sealDataRecord" => {
            let (item_id, version) = (a.str(1)?, a.u32(2)?);
            let record: item::DataRecord = a.json(3, CoreError::ItemInvalid)?;
            let json = Zeroizing::new(item::data_record_to_json(&record).map_err(code)?);
            string(with_key(s, a.u32(0)?, |k| {
                cv::seal_item_blob(k, item_id, version, &json)
            }))
        }
        "openDataRecord" => {
            let (envelope, item_id, version, schema) = (a.str(1)?, a.str(2)?, a.u32(3)?, a.u32(4)?);
            let plain = with_key(s, a.u32(0)?, |k| {
                cv::open_item_blob(k, envelope, item_id, version, schema)
            })?;
            js_json(&item::parse_data_record(&plain).map_err(code)?)
        }
        "sealVaultName" => {
            let (vault_id, version, name) = (a.str(1)?, a.u32(2)?, a.str(3)?);
            string(with_key(s, a.u32(0)?, |k| {
                cv::seal_vault_name(k, name.as_bytes(), vault_id, version)
            }))
        }
        "openVaultName" => {
            let (vault_id, version, envelope) = (a.str(1)?, a.u32(2)?, a.str(3)?);
            let plain = with_key(s, a.u32(0)?, |k| {
                cv::open_vault_name(k, envelope, vault_id, version)
            })?;
            string(String::from_utf8(plain.to_vec()).map_err(|_| code(CoreError::ItemInvalid)))
        }
        "sealVaultIcon" => {
            let (vault_id, version, icon) = (a.str(1)?, a.u32(2)?, a.str(3)?);
            string(with_key(s, a.u32(0)?, |k| {
                cv::seal_vault_icon(k, icon.as_bytes(), vault_id, version)
            }))
        }
        "openVaultIcon" => {
            let (vault_id, version, envelope) = (a.str(1)?, a.u32(2)?, a.str(3)?);
            let plain = with_key(s, a.u32(0)?, |k| {
                cv::open_vault_icon(k, envelope, vault_id, version)
            })?;
            string(String::from_utf8(plain.to_vec()).map_err(|_| code(CoreError::ItemInvalid)))
        }
        "sealVaultFolders" => {
            let (vault_id, version) = (a.str(1)?, a.u32(2)?);
            let tree: item::VaultFolders = a.json(3, CoreError::ItemInvalid)?;
            let json = Zeroizing::new(item::vault_folders_to_json(&tree).map_err(code)?);
            string(with_key(s, a.u32(0)?, |k| {
                cv::seal_vault_folders(k, &json, vault_id, version)
            }))
        }
        "openVaultFolders" => {
            let (vault_id, version, envelope) = (a.str(1)?, a.u32(2)?, a.str(3)?);
            let plain = with_key(s, a.u32(0)?, |k| {
                cv::open_vault_folders(k, envelope, vault_id, version)
            })?;
            js_json(&item::parse_vault_folders(&plain).map_err(code)?)
        }
        "resealVaultFolders" => {
            let (envelope, vault_id, old_v, new_v) = (a.str(2)?, a.str(3)?, a.u32(4)?, a.u32(5)?);
            string(with_keys(s, a.u32(0)?, a.u32(1)?, |old, new| {
                cv::reseal_vault_folders(old, new, envelope, vault_id, old_v, new_v)
            }))
        }
        "deriveUserDataKey" => insert_with_key(s, a.u32(0)?, |k| Ok(cv::user_data_key(k))),
        "sealUserData" => {
            let kind = user_data_kind(a.str(1)?)?;
            let (user_id, id) = (a.str(2)?, a.str(3)?);
            let json = json_bytes(a, 4)?;
            string(with_key(s, a.u32(0)?, |k| {
                cv::seal_user_data(k, kind, user_id, id, &json)
            }))
        }
        "openUserData" => {
            let kind = user_data_kind(a.str(1)?)?;
            let (user_id, id, envelope) = (a.str(2)?, a.str(3)?, a.str(4)?);
            let plain = with_key(s, a.u32(0)?, |k| {
                cv::open_user_data(k, kind, user_id, id, envelope)
            })?;
            parse_json(&plain)
        }

        // Organisations, teams, service accounts.
        "newKeyPair" => {
            let kp = crypto::generate_key_pair().map_err(code)?;
            let handle = s.insert(kp.private);
            Ok(Out::Bytes(
                json!({ "handle": handle, "publicKey": b64(&kp.public) }),
            ))
        }
        "wrapMembershipKey" => {
            let (up, user_id, org_id, key_id) = (a.key32(1)?, a.str(2)?, a.str(3)?, a.u32(4)?);
            string(with_key(s, a.u32(0)?, |k| {
                org::wrap_membership_key(k, &up, user_id, org_id, key_id)
            }))
        }
        "unwrapMembershipKey" => {
            let (envelope, user_id, org_id, key_id) = (a.str(1)?, a.str(2)?, a.str(3)?, a.u32(4)?);
            insert_with_key(s, a.u32(0)?, |k| {
                org::unwrap_membership_key(envelope, k, user_id, org_id, key_id)
            })
        }
        "wrapOrgKey" => {
            let (mp, org_id, key_id, member_id) = (a.key32(1)?, a.str(2)?, a.u32(3)?, a.str(4)?);
            string(with_key(s, a.u32(0)?, |k| {
                org::wrap_org_key(k, &mp, org_id, key_id, member_id)
            }))
        }
        "unwrapOrgKey" => {
            let (envelope, org_id, key_id, member_id) =
                (a.str(1)?, a.str(2)?, a.u32(3)?, a.str(4)?);
            insert_with_key(s, a.u32(0)?, |k| {
                org::unwrap_org_key(envelope, k, org_id, key_id, member_id)
            })
        }
        "fingerprint" => string(Ok(org::fingerprint(&*a.key32(0)?))),
        "wrapMembershipRecovery" => {
            let (op, org_id, org_key_id) = (a.key32(1)?, a.str(2)?, a.u32(3)?);
            let (member_id, membership_key_id) = (a.str(4)?, a.u32(5)?);
            string(with_key(s, a.u32(0)?, |k| {
                org::wrap_membership_recovery(
                    k,
                    &op,
                    org_id,
                    org_key_id,
                    member_id,
                    membership_key_id,
                )
            }))
        }
        "unwrapMembershipRecovery" => {
            let (envelope, org_id, org_key_id) = (a.str(1)?, a.str(2)?, a.u32(3)?);
            let (member_id, membership_key_id) = (a.str(4)?, a.u32(5)?);
            insert_with_key(s, a.u32(0)?, |k| {
                org::unwrap_membership_recovery(
                    envelope,
                    k,
                    org_id,
                    org_key_id,
                    member_id,
                    membership_key_id,
                )
            })
        }
        "wrapUserDataKey" => {
            let (user_id, key_id) = (a.str(2)?, a.u32(3)?);
            string(with_keys(s, a.u32(0)?, a.u32(1)?, |k, up| {
                account::wrap_user_data_key(k, up, user_id, key_id)
            }))
        }
        "unwrapUserDataKey" => {
            let (envelope, user_id, key_id) = (a.str(1)?, a.str(2)?, a.u32(3)?);
            insert_with_key(s, a.u32(0)?, |k| {
                account::unwrap_user_data_key(envelope, k, user_id, key_id)
            })
        }
        "wrapTeamKey" => {
            let (rp, team_id, key_id) = (a.key32(1)?, a.str(2)?, a.u32(3)?);
            let (grantee_type, grantee_id) = (a.str(4)?, a.str(5)?);
            string(with_key(s, a.u32(0)?, |k| {
                team::wrap_team_key(k, &rp, team_id, key_id, grantee_type, grantee_id)
            }))
        }
        "unwrapTeamKey" => {
            let (envelope, team_id, key_id) = (a.str(1)?, a.str(2)?, a.u32(3)?);
            let (grantee_type, grantee_id) = (a.str(4)?, a.str(5)?);
            insert_with_key(s, a.u32(0)?, |k| {
                team::unwrap_team_key(envelope, k, team_id, key_id, grantee_type, grantee_id)
            })
        }
        "newServiceToken" => {
            let token_id = a.str(1)?;
            let made = with_key(s, a.u32(0)?, |k| service::new_service_token(k, token_id))?;
            Ok(Out::Bytes(json!({
                "token": made.token.as_str(),
                "authKeyHash": b64(&made.auth_key_hash),
                "wrappedKey": made.wrapped_key,
            })))
        }
        "openServiceToken" => {
            let (token_id, secret) = service::parse_service_token(a.str(0)?).map_err(code)?;
            let (_, wrap_key) = service::service_token_keys(&secret);
            let key = service::open_service_key(a.str(1)?, &wrap_key, &token_id).map_err(code)?;
            num(s.insert(key))
        }
        "wrapServiceAccountKey" => {
            let (op, org_id, org_key_id) = (a.key32(1)?, a.str(2)?, a.u32(3)?);
            string(with_key(s, a.u32(0)?, |k| {
                service::wrap_service_account_key(k, &op, org_id, org_key_id)
            }))
        }
        "unwrapServiceAccountKey" => {
            let (envelope, org_id, org_key_id) = (a.str(1)?, a.str(2)?, a.u32(3)?);
            insert_with_key(s, a.u32(0)?, |k| {
                service::unwrap_service_account_key(envelope, k, org_id, org_key_id)
            })
        }
        "wrapServiceMembershipKey" => {
            let (ap, org_id, key_id) = (a.key32(1)?, a.str(2)?, a.u32(3)?);
            string(with_key(s, a.u32(0)?, |k| {
                service::wrap_service_membership_key(k, &ap, org_id, key_id)
            }))
        }

        // Item grants and emergency access.
        "wrapItemGrant" => {
            let (rp, item_id, version) = (a.key32(2)?, a.str(3)?, a.u32(4)?);
            string(with_keys(s, a.u32(0)?, a.u32(1)?, |k, sender| {
                grant::wrap_item_grant(k, sender, &rp, item_id, version)
            }))
        }
        "unwrapItemGrant" => {
            let (envelope, sp, item_id, version) = (a.str(1)?, a.key32(2)?, a.str(3)?, a.u32(4)?);
            insert_with_key(s, a.u32(0)?, |k| {
                grant::unwrap_item_grant(envelope, k, &sp, item_id, version)
            })
        }
        "wrapEmergencyVaultKey" => {
            let (tp, contact_id, vault_id, version) =
                (a.key32(2)?, a.str(3)?, a.str(4)?, a.u32(5)?);
            string(with_keys(s, a.u32(0)?, a.u32(1)?, |k, owner| {
                emergency::wrap_emergency_vault_key(k, owner, &tp, contact_id, vault_id, version)
            }))
        }
        "unwrapEmergencyVaultKey" => {
            let (envelope, op) = (a.str(1)?, a.key32(2)?);
            let (contact_id, vault_id, version) = (a.str(3)?, a.str(4)?, a.u32(5)?);
            insert_with_key(s, a.u32(0)?, |k| {
                emergency::unwrap_emergency_vault_key(
                    envelope, k, &op, contact_id, vault_id, version,
                )
            })
        }
        "wrapEmergencyAccountKey" => {
            let (tp, contact_id, version) = (a.key32(1)?, a.str(2)?, a.u32(3)?);
            string(with_key(s, a.u32(0)?, |k| {
                emergency::wrap_emergency_account_key(k, &tp, contact_id, version)
            }))
        }
        "unwrapEmergencyAccountKey" => {
            let (envelope, op, contact_id, version) =
                (a.str(1)?, a.key32(2)?, a.str(3)?, a.u32(4)?);
            insert_with_key(s, a.u32(0)?, |k| {
                emergency::unwrap_emergency_account_key(envelope, k, &op, contact_id, version)
            })
        }

        // Templates, merge, TOTP, generators, SSH.
        "itemTemplates" => js_json(&item::templates()),
        "newItem" => js_json(&item::new_item(a.str(0)?).map_err(code)?),
        "validateItem" => {
            let it: item::Item = a.json(0, CoreError::ItemInvalid)?;
            item::to_json(&it).map_err(code)?;
            Ok(Out::Unit)
        }
        "mergeItems" => {
            let [base, mine, theirs] =
                [0, 1, 2].map(|i| a.json::<item::Item>(i, CoreError::ItemInvalid));
            js_json(&item::merge(&base?, &mine?, &theirs?))
        }
        "parseDataRecord" => js_json(&item::parse_data_record(a.str(0)?.as_bytes()).map_err(code)?),
        "dataRecordToJson" => {
            let r: item::DataRecord = a.json(0, CoreError::ItemInvalid)?;
            let json = item::data_record_to_json(&r).map_err(code)?;
            string(Ok(String::from_utf8(json).expect("serde_json writes UTF-8")))
        }
        "newItemFromTemplate" => {
            js_json(&item::new_item_from_template(a.str(0)?, &template(a, 1)?))
        }
        "reconcileItem" => {
            let it: item::Item = a.json(0, CoreError::ItemInvalid)?;
            js_json(&item::reconcile(&it, &template(a, 1)?))
        }
        "changeItemType" => change_item_type(a),
        "missingRequired" => {
            let it: item::Item = a.json(0, CoreError::ItemInvalid)?;
            js_json(&item::missing_required(&it, &template(a, 1)?))
        }
        "totpCode" => {
            let p = totp::parse(a.str(0)?).map_err(code)?;
            let c = totp::code(&p, a.f64(1)? as u64);
            js_json(&json!({
                "code": c.code,
                "remaining": c.remaining,
                "period": p.period,
                "digits": p.digits,
            }))
        }
        "generatePassword" => {
            let o: generator::PasswordOptions = a.json(0, CoreError::GeneratorOptions)?;
            let value = generator::password(&o).map_err(code)?;
            js_json(&json!({ "value": value.as_str(), "entropyBits": generator::entropy_bits(&o) }))
        }
        "generatePassphrase" => {
            let o: generator::PassphraseOptions = a.json(0, CoreError::GeneratorOptions)?;
            let value = generator::passphrase(&o).map_err(code)?;
            js_json(&json!({ "value": value.as_str(), "entropyBits": generator::entropy_bits(&o) }))
        }
        "generateSshKey" => {
            let kind: ssh::SshGenerateKind = serde_json::from_value(json!(a.str(0)?))
                .map_err(|_| code(CoreError::SshGenerate))?;
            js_json(&ssh::generate(kind, a.str(1)?).map_err(code)?)
        }
        "importSshKey" => {
            let key = ssh::import(&a.bytes(0)?, a.opt_str(1)?).map_err(|e| e.code().to_owned())?;
            js(&key)
        }
        "sshCertificate" => {
            let err = |e: ssh::SshError| e.code().to_owned();
            let blob = ssh::agent_public_blob(a.str(1)?).map_err(err)?;
            js_json(&ssh::read_certificate(a.str(0)?, &blob, a.f64(2)? as u64).map_err(err)?)
        }
        "exportSshKey" => {
            let format: ssh::SshExportFormat =
                serde_json::from_value(json!(a.str(1)?)).map_err(|_| code(CoreError::SshExport))?;
            let out = ssh::export(a.str(0)?, format, a.opt_str(2)?, a.str(3)?).map_err(code)?;
            string(Ok(out.to_string()))
        }

        // Attachments and file block streams.
        "sealAttachmentMeta" => {
            let (item_id, attachment_id, name) = (a.str(2)?, a.str(3)?, a.str(4)?);
            let size = byte_count(a.f64(5)?)?;
            let mime = a.str(6)?;
            string(with_keys(s, a.u32(0)?, a.u32(1)?, |ik, fk| {
                let meta = AttachmentMeta {
                    file_key: Zeroizing::new(*fk),
                    name: name.to_owned(),
                    size,
                    mime: mime.to_owned(),
                };
                attachment::seal_attachment_meta(ik, item_id, attachment_id, &meta)
            }))
        }
        "openAttachmentMeta" => {
            let (envelope, item_id, attachment_id) = (a.str(1)?, a.str(2)?, a.str(3)?);
            let meta = with_key(s, a.u32(0)?, |k| {
                attachment::open_attachment_meta(k, envelope, item_id, attachment_id)
            })?;
            // Checked before the handle exists, so a bad size leaves none behind.
            if meta.size > MAX_SAFE_INTEGER {
                return Err(code(CoreError::InvalidEnvelope));
            }
            let handle = s.insert(meta.file_key);
            js(
                &json!({ "fileKeyHandle": handle, "name": meta.name, "size": meta.size, "mime": meta.mime }),
            )
        }
        "resealAttachmentMeta" => {
            let (envelope, item_id, attachment_id) = (a.str(2)?, a.str(3)?, a.str(4)?);
            string(with_keys(s, a.u32(0)?, a.u32(1)?, |old, new| {
                attachment::reseal_attachment_meta(old, new, envelope, item_id, attachment_id)
            }))
        }
        "fileWriterOpen" | "fileReaderOpen" => {
            let handle = a.u32(0)?;
            let (kind, object_id) = (block_kind(a.str(1)?)?, a.str(2)?);
            let key = s.key(handle).ok_or_else(unknown_handle)?;
            let stream = if ty == "fileWriterOpen" {
                Stream::Writer(handle, BlockWriter::new(key, kind, object_id))
            } else {
                Stream::Reader(handle, BlockReader::new(key, kind, object_id))
            };
            num(s.open_stream(stream))
        }
        "fileWriterPush" => {
            let (id, plain, last) = (a.u32(0)?, a.bytes(1)?, a.bool(2)?);
            push(s, id, &plain, last, true).and_then(|b| bytes(&b))
        }
        "fileReaderPush" => {
            let (id, sealed) = (a.u32(0)?, a.bytes(1)?);
            push(s, id, &sealed, false, false).and_then(|b| bytes(&b))
        }
        // Checks the end and frees the stream either way.
        "fileStreamFinish" => {
            let stream = s.streams.remove(&a.u32(0)?).ok_or("UNKNOWN_STREAM")?;
            match stream {
                Stream::Writer(_, w) => w.finish(),
                Stream::Reader(_, r) => r.finish(),
            }
            .map_err(code)?;
            Ok(Out::Unit)
        }
        "fileStreamFree" => {
            s.streams.remove(&a.u32(0)?);
            Ok(Out::Unit)
        }

        // Send and Reverse Send.
        "newSendLinkKey" => bytes(&crypto::random_key().map_err(code)?[..]),
        "sendPasswordKey" => {
            let (salt, params) = (
                a.bytes(1)?,
                KdfParams {
                    m: a.u32(2)?,
                    t: a.u32(3)?,
                    p: a.u32(4)?,
                },
            );
            num(s.insert(crypto::derive_key(a.str(0)?, &salt, params).map_err(code)?))
        }
        "sendProof" => {
            let link = a.key32(0)?;
            bytes(&with_key(s, a.u32(1)?, |k| Ok(send::send_proof(&link, k)))?)
        }
        "sendKey" => {
            let link = a.key32(0)?;
            let key = match a.opt_u32(1)? {
                None => send::send_key(&link, None),
                Some(h) => with_key(s, h, |pw| Ok(send::send_key(&link, Some(pw))))?,
            };
            num(s.insert(key))
        }
        "sealSendMeta" => {
            let (id, plain) = (a.str(1)?, a.bytes(2)?);
            string(with_key(s, a.u32(0)?, |k| {
                send::seal_send_meta(k, id, &plain)
            }))
        }
        "openSendMeta" => {
            let (envelope, id) = (a.str(1)?, a.str(2)?);
            bytes(&with_key(s, a.u32(0)?, |k| {
                send::open_send_meta(k, envelope, id)
            })?)
        }
        "sealSendOwnerMeta" => {
            let (id, plain) = (a.str(1)?, a.bytes(2)?);
            string(with_key(s, a.u32(0)?, |k| {
                send::seal_send_owner_meta(k, id, &plain)
            }))
        }
        "openSendOwnerMeta" => {
            let (envelope, id) = (a.str(1)?, a.str(2)?);
            bytes(&with_key(s, a.u32(0)?, |k| {
                send::open_send_owner_meta(k, envelope, id)
            })?)
        }
        "sealSendRequestKey" => {
            let request_id = a.str(2)?;
            string(with_keys(s, a.u32(0)?, a.u32(1)?, |k, rk| {
                send::seal_send_request_key(k, rk, request_id)
            }))
        }
        "openSendRequestKey" => {
            let (envelope, request_id) = (a.str(1)?, a.str(2)?);
            insert_with_key(s, a.u32(0)?, |k| {
                send::open_send_request_key(k, envelope, request_id)
            })
        }
        "wrapSubmissionKey" => {
            let (rp, request_id) = (a.key32(1)?, a.str(2)?);
            string(with_key(s, a.u32(0)?, |k| {
                send::wrap_submission_key(k, &rp, request_id)
            }))
        }
        "unwrapSubmissionKey" => {
            let (envelope, request_id) = (a.str(1)?, a.str(2)?);
            insert_with_key(s, a.u32(0)?, |k| {
                send::unwrap_submission_key(envelope, k, request_id)
            })
        }

        _ if UNSUPPORTED.contains(&ty) => Err("UNSUPPORTED".into()),
        _ => Err(format!("unknown request {ty}")),
    }
}

/// `{ builtin }` or `{ templateId, template }`, as core-wasm's `changeItemType`.
fn change_item_type(a: &Args) -> Res {
    let it: item::Item = a.json(0, CoreError::ItemInvalid)?;
    let target = a.get(1);
    let changed = match (
        target.get("builtin"),
        target.get("templateId"),
        target.get("template"),
    ) {
        (Some(Value::String(builtin)), _, _) => {
            item::change_type(&it, item::Target::Builtin(builtin))
        }
        (_, Some(Value::String(id)), Some(def)) => {
            match item::DataRecord::deserialize(def).map_err(|_| code(CoreError::ItemInvalid))? {
                item::DataRecord::Template(def) => item::change_type(
                    &it,
                    item::Target::Custom {
                        id,
                        def: &valid_template(def)?,
                    },
                ),
                item::DataRecord::Collection(_) => return Err(code(CoreError::ItemInvalid)),
            }
        }
        _ => return Err(code(CoreError::ItemInvalid)),
    }
    .map_err(code)?;
    js_json(&changed)
}

/// One block into a writer (`last`) or reader, as `fileStreams.ts`.
fn push(s: &mut State, id: u32, data: &[u8], last: bool, writer: bool) -> Result<Vec<u8>, Fail> {
    let key_alive = |h: u32| s.key(h).is_some();
    let alive = match s.streams.get(&id) {
        Some(Stream::Writer(h, _)) if writer => key_alive(*h),
        Some(Stream::Reader(h, _)) if !writer => key_alive(*h),
        _ => return Err("UNKNOWN_STREAM".into()),
    };
    if !alive {
        return Err(unknown_handle());
    }
    match s.streams.get_mut(&id) {
        Some(Stream::Writer(_, w)) => w.push(data, last).map_err(code),
        Some(Stream::Reader(_, r)) => r.push(data).map(|p| p.to_vec()).map_err(code),
        None => unreachable!("checked above"),
    }
}

/// Answers one request in the wire format of `lib.rs`, or a `batch` of them.
/// The request text and its arguments are wiped afterwards; they may hold
/// passwords and plaintext.
pub fn answer(request_json: &str) -> String {
    let mut reply = match serde_json::from_str::<Value>(request_json) {
        Ok(mut request) if request["type"] == "batch" => {
            let list = request
                .get_mut("args")
                .and_then(|a| a.get_mut(0))
                .map(Value::take);
            wipe(&mut request);
            match list {
                Some(Value::Array(list)) => {
                    let answers = list.into_iter().map(|mut sub| {
                        // One level only: the JS side never nests them.
                        let out = if sub["type"] == "batch" {
                            Err("INVALID_REQUEST".into())
                        } else {
                            run(&mut sub)
                        };
                        wipe(&mut sub);
                        reply_of(out)
                    });
                    reply_of(Ok(Out::Json(answers.collect())))
                }
                other => {
                    // Not a list: wiped like any argument.
                    if let Some(mut v) = other {
                        wipe(&mut v);
                    }
                    reply_of(Err("INVALID_REQUEST".into()))
                }
            }
        }
        Ok(mut request) => {
            let out = run(&mut request);
            wipe(&mut request);
            reply_of(out)
        }
        Err(_) => reply_of(Err("INVALID_REQUEST".into())),
    };
    // The answer may hold plaintext (items, Send text, generated passwords):
    // its JSON tree is wiped; the string itself goes to JS.
    let text = reply.to_string();
    wipe(&mut reply);
    text
}

/// One `{ type, args }` request; its arguments are wiped afterwards.
fn run(request: &mut Value) -> Res {
    let ty = request["type"].as_str().unwrap_or_default().to_owned();
    let args = match request.get_mut("args").map(Value::take) {
        Some(Value::Array(args)) => args,
        _ => Vec::new(),
    };
    let mut args = Args(args);
    let out = handle(&ty, &args);
    args.0.iter_mut().for_each(wipe);
    out
}

/// A request's outcome as its answer object (alone or inside a batch).
fn reply_of(out: Res) -> Value {
    let mut o = Map::new();
    match out {
        Ok(Out::Unit) => {}
        Ok(Out::Json(v)) => {
            o.insert("result".into(), v);
        }
        Ok(Out::Bytes(v)) => {
            o.insert("bytes".into(), v);
        }
        Err(e) => {
            o.insert("error".into(), e.into());
        }
    }
    Value::Object(o)
}

/// `fileWriterPush` / `fileReaderPush` (`push`) with raw bytes (`dispatch_stream`).
pub fn stream_push(push_type: &str, stream_id: u32, data: &[u8], last: bool) -> StreamReply {
    let result = match push_type {
        "fileWriterPush" => push(&mut state(), stream_id, data, last, true),
        "fileReaderPush" => push(&mut state(), stream_id, data, false, false),
        _ => Err(format!("unknown request {push_type}")),
    };
    match result {
        Ok(data) => StreamReply { data, error: None },
        Err(e) => StreamReply {
            data: Vec::new(),
            error: Some(e),
        },
    }
}

/// Overwrites every string in a request or an answer tree.
fn wipe(v: &mut Value) {
    match v {
        Value::String(s) => s.zeroize(),
        Value::Array(a) => a.iter_mut().for_each(wipe),
        Value::Object(o) => o.values_mut().for_each(wipe),
        _ => {}
    }
}
