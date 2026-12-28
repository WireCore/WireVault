//! Vault, item, TOTP, generator and SSH exports. Keys are opaque handles;
//! envelopes are strings. No logic of its own, see `wirevault-core`.

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use wasm_bindgen::prelude::*;
use wirevault_core::crypto::vault::{self as cv, UserDataKind};
use wirevault_core::{CoreError, crypto, generator, item, ssh, totp};

use crate::{core_err, handles, key32, unknown_handle};

/// Like `to_js`, but JSON objects become plain JS objects (not `Map`s) and
/// `null` stays `null`.
pub(crate) fn to_js_json<T: Serialize>(v: &T) -> Result<JsValue, JsError> {
    let s = serde_wasm_bindgen::Serializer::new()
        .serialize_maps_as_objects(true)
        .serialize_missing_as_null(true);
    v.serialize(&s).map_err(|e| JsError::new(&e.to_string()))
}

fn from_js<T: DeserializeOwned>(v: JsValue, code: CoreError) -> Result<T, JsError> {
    serde_wasm_bindgen::from_value(v).map_err(|_| core_err(code))
}

pub(crate) fn with_key<T>(
    handle: u32,
    f: impl FnOnce(&[u8; 32]) -> Result<T, CoreError>,
) -> Result<T, JsError> {
    handles::with(handle, f)
        .ok_or_else(unknown_handle)?
        .map_err(core_err)
}

/// Runs `f` with the keys behind two handles.
pub(crate) fn with_keys<T>(
    a: u32,
    b: u32,
    f: impl FnOnce(&[u8; 32], &[u8; 32]) -> Result<T, CoreError>,
) -> Result<T, JsError> {
    if !handles::contains(b) {
        return Err(unknown_handle());
    }
    with_key(a, |ka| {
        handles::with(b, |kb| f(ka, kb)).expect("checked above")
    })
}

pub(crate) fn insert_with_key(
    handle: u32,
    f: impl FnOnce(&[u8; 32]) -> Result<crypto::Secret32, CoreError>,
) -> Result<u32, JsError> {
    Ok(handles::insert(with_key(handle, f)?))
}

fn utf8(bytes: &[u8]) -> Result<String, JsError> {
    String::from_utf8(bytes.to_vec()).map_err(|_| core_err(CoreError::ItemInvalid))
}

fn user_data_kind(kind: &str) -> Result<UserDataKind, JsError> {
    match kind {
        "folder" => Ok(UserDataKind::Folder),
        "item-meta" => Ok(UserDataKind::ItemMeta),
        "emergency-pin" => Ok(UserDataKind::EmergencyPin),
        _ => Err(JsError::new("INVALID_USER_DATA_KIND")),
    }
}

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
export type MatchMode = 'domain' | 'host' | 'regex' | 'never';
export interface FieldJs {
    id: string;
    type: string;
    role: string | null;
    label: string | null;
    value?: unknown;
    options?: string[];
    match?: MatchMode;
    [unknown: string]: unknown;
}
export interface SectionJs {
    id: string;
    label: string | null;
    fields: FieldJs[];
    [unknown: string]: unknown;
}
export interface ItemJs {
    type: string;
    templateVersion: number;
    title: string;
    sections: SectionJs[];
    [unknown: string]: unknown;
}
export interface TemplateJs {
    type: string;
    version: number;
    sections: { id: string; fields: { id: string; type: string; role: string | null }[] }[];
}
export interface TemplateDefFieldJs {
    id: string;
    type: string;
    label: string;
    role: string | null;
    required: boolean;
    default: string | boolean | null;
    options: string[] | null;
    [unknown: string]: unknown;
}
export interface TemplateDefJs {
    kind: 'template';
    name: string;
    icon: string;
    version: number;
    sections: {
        id: string;
        label: string | null;
        fields: TemplateDefFieldJs[];
        [unknown: string]: unknown;
    }[];
    [unknown: string]: unknown;
}
export interface CollectionDefJs {
    kind: 'collection';
    name: string;
    parentId?: string;
    [unknown: string]: unknown;
}
export interface VaultFoldersJs {
    folders: {
        id: string;
        parentId: string | null;
        name: string;
        [unknown: string]: unknown;
    }[];
    [unknown: string]: unknown;
}
export type DataRecordJs = TemplateDefJs | CollectionDefJs;
export type ChangeTypeTargetJs =
    | { builtin: string }
    | { templateId: string; template: TemplateDefJs };
export interface TotpCodeJs { code: string; remaining: number; period: number; digits: number }
export interface GeneratedJs { value: string; entropyBits: number }
export interface PasswordOptionsJs {
    length?: number;
    lower?: boolean;
    upper?: boolean;
    digits?: boolean;
    symbols?: boolean;
    avoidAmbiguous?: boolean;
}
export interface PassphraseOptionsJs {
    words?: number;
    separator?: string;
    capitalize?: boolean;
    includeNumber?: boolean;
}
"#;

/// Puts known key bytes behind a handle: the vector tests, and the browser
/// extension taking over the account key that its popup unlocked.
#[wasm_bindgen(js_name = unsafeKeyHandle)]
pub fn key_handle(key: &[u8]) -> Result<u32, JsError> {
    Ok(handles::insert(zeroize::Zeroizing::new(*key32(key)?)))
}

/// The bytes behind a handle. Only for the browser extension: its popup
/// unlocks (Argon2id in a worker) and hands the account key to the
/// background, which keeps it in `storage.session` (a service worker loses
/// its WASM memory when the browser stops it).
#[wasm_bindgen(js_name = unsafeExportKey)]
pub fn export_key(handle: u32) -> Result<Vec<u8>, JsError> {
    with_key(handle, |k| Ok(k.to_vec()))
}

#[wasm_bindgen(js_name = newSymmetricKey)]
pub fn new_symmetric_key() -> Result<u32, JsError> {
    Ok(handles::insert(crypto::random_key().map_err(core_err)?))
}

#[wasm_bindgen(js_name = publicKeyOf)]
pub fn public_key_of(handle: u32) -> Result<Vec<u8>, JsError> {
    with_key(handle, |k| Ok(crypto::public_key_of(k).to_vec()))
}

#[wasm_bindgen(js_name = proveKeyPossession)]
pub fn prove_key_possession(
    account_handle: u32,
    server_public_key: &[u8],
    nonce: &[u8],
) -> Result<Vec<u8>, JsError> {
    let epk = key32(server_public_key)?;
    let nonce = key32(nonce)?;
    with_key(account_handle, |k| {
        crypto::proof::possession_tag(k, epk, nonce).map(|t| t.to_vec())
    })
}

#[wasm_bindgen(js_name = wrapVaultKey)]
pub fn wrap_vault_key(
    vault_key_handle: u32,
    recipient_public: &[u8],
    vault_id: &str,
    version: u32,
) -> Result<String, JsError> {
    let rp = key32(recipient_public)?;
    with_key(vault_key_handle, |k| {
        cv::wrap_vault_key(k, rp, vault_id, version)
    })
}

#[wasm_bindgen(js_name = unwrapVaultKey)]
pub fn unwrap_vault_key(
    account_handle: u32,
    envelope: &str,
    vault_id: &str,
    version: u32,
) -> Result<u32, JsError> {
    insert_with_key(account_handle, |k| {
        cv::unwrap_vault_key(envelope, k, vault_id, version)
    })
}

#[wasm_bindgen(js_name = sealItemKey)]
pub fn seal_item_key(
    vault_key_handle: u32,
    item_key_handle: u32,
    vault_id: &str,
    vault_version: u32,
) -> Result<String, JsError> {
    if !handles::contains(item_key_handle) {
        return Err(unknown_handle());
    }
    with_key(vault_key_handle, |k| {
        handles::with(item_key_handle, |ik| {
            cv::seal_item_key(k, ik, vault_id, vault_version)
        })
        .expect("checked above")
    })
}

#[wasm_bindgen(js_name = openItemKey)]
pub fn open_item_key(
    vault_key_handle: u32,
    envelope: &str,
    vault_id: &str,
    vault_version: u32,
) -> Result<u32, JsError> {
    insert_with_key(vault_key_handle, |k| {
        cv::open_item_key(k, envelope, vault_id, vault_version)
    })
}

/// The new vault key of a rotation sealed under the old one (handles only).
#[wasm_bindgen(js_name = sealVaultKeyLink)]
pub fn seal_vault_key_link(
    old_vault_key_handle: u32,
    new_vault_key_handle: u32,
    vault_id: &str,
    from_version: u32,
    to_version: u32,
) -> Result<String, JsError> {
    if !handles::contains(new_vault_key_handle) {
        return Err(unknown_handle());
    }
    with_key(old_vault_key_handle, |old| {
        handles::with(new_vault_key_handle, |new| {
            cv::seal_vault_key_link(old, new, vault_id, from_version, to_version)
        })
        .expect("checked above")
    })
}

/// Opens the link with the old vault key: a handle to the new one.
#[wasm_bindgen(js_name = openVaultKeyLink)]
pub fn open_vault_key_link(
    old_vault_key_handle: u32,
    envelope: &str,
    vault_id: &str,
    from_version: u32,
    to_version: u32,
) -> Result<u32, JsError> {
    insert_with_key(old_vault_key_handle, |k| {
        cv::open_vault_key_link(k, envelope, vault_id, from_version, to_version)
    })
}

#[wasm_bindgen(js_name = sealItem)]
pub fn seal_item(
    item_key_handle: u32,
    item_id: &str,
    item_key_version: u32,
    #[wasm_bindgen(unchecked_param_type = "ItemJs")] item: JsValue,
) -> Result<String, JsError> {
    let item: item::Item = from_js(item, CoreError::ItemInvalid)?;
    let json = zeroize::Zeroizing::new(item::to_json(&item).map_err(core_err)?);
    with_key(item_key_handle, |k| {
        cv::seal_item_blob(k, item_id, item_key_version, &json)
    })
}

#[wasm_bindgen(js_name = resealItemBlob)]
pub fn reseal_item_blob(
    old_item_key_handle: u32,
    new_item_key_handle: u32,
    envelope: &str,
    item_id: &str,
    old_version: u32,
    new_version: u32,
    schema_version: u32,
) -> Result<String, JsError> {
    if !handles::contains(new_item_key_handle) {
        return Err(unknown_handle());
    }
    with_key(old_item_key_handle, |old| {
        handles::with(new_item_key_handle, |new| {
            cv::reseal_item_blob(
                old,
                new,
                envelope,
                item_id,
                old_version,
                new_version,
                schema_version,
            )
        })
        .expect("checked above")
    })
}

#[wasm_bindgen(js_name = openItem, unchecked_return_type = "ItemJs")]
pub fn open_item(
    item_key_handle: u32,
    envelope: &str,
    item_id: &str,
    item_key_version: u32,
    schema_version: u32,
) -> Result<JsValue, JsError> {
    let plain = with_key(item_key_handle, |k| {
        cv::open_item_blob(k, envelope, item_id, item_key_version, schema_version)
    })?;
    to_js_json(&item::parse(&plain).map_err(core_err)?)
}

/// Seals the org assignment of an item (`ItemOrgMeta`, any JSON value) with
/// its item key.
#[wasm_bindgen(js_name = sealItemOrgMeta)]
pub fn seal_item_org_meta(
    item_key_handle: u32,
    item_id: &str,
    item_key_version: u32,
    #[wasm_bindgen(unchecked_param_type = "unknown")] value: JsValue,
) -> Result<String, JsError> {
    let value: serde_json::Value = from_js(value, CoreError::ItemInvalid)?;
    let json = zeroize::Zeroizing::new(
        serde_json::to_vec(&value).map_err(|_| core_err(CoreError::ItemInvalid))?,
    );
    with_key(item_key_handle, |k| {
        cv::seal_item_org_meta(k, item_id, item_key_version, &json)
    })
}

#[wasm_bindgen(js_name = openItemOrgMeta, unchecked_return_type = "unknown")]
pub fn open_item_org_meta(
    item_key_handle: u32,
    envelope: &str,
    item_id: &str,
    item_key_version: u32,
) -> Result<JsValue, JsError> {
    let plain = with_key(item_key_handle, |k| {
        cv::open_item_org_meta(k, envelope, item_id, item_key_version)
    })?;
    let value: serde_json::Value =
        serde_json::from_slice(&plain).map_err(|_| core_err(CoreError::ItemInvalid))?;
    to_js_json(&value)
}

/// Moves an org meta to a new item key inside wasm (handles only): the
/// plaintext never reaches JS.
#[wasm_bindgen(js_name = resealItemOrgMeta)]
pub fn reseal_item_org_meta(
    old_item_key_handle: u32,
    new_item_key_handle: u32,
    envelope: &str,
    item_id: &str,
    old_version: u32,
    new_version: u32,
) -> Result<String, JsError> {
    if !handles::contains(new_item_key_handle) {
        return Err(unknown_handle());
    }
    with_key(old_item_key_handle, |old| {
        handles::with(new_item_key_handle, |new| {
            cv::reseal_item_org_meta(old, new, envelope, item_id, old_version, new_version)
        })
        .expect("checked above")
    })
}

/// Seals a data vault record like an item (item key, item blob AAD).
#[wasm_bindgen(js_name = sealDataRecord)]
pub fn seal_data_record(
    item_key_handle: u32,
    item_id: &str,
    item_key_version: u32,
    #[wasm_bindgen(unchecked_param_type = "DataRecordJs")] record: JsValue,
) -> Result<String, JsError> {
    let record: item::DataRecord = from_js(record, CoreError::ItemInvalid)?;
    let json = zeroize::Zeroizing::new(item::data_record_to_json(&record).map_err(core_err)?);
    with_key(item_key_handle, |k| {
        cv::seal_item_blob(k, item_id, item_key_version, &json)
    })
}

#[wasm_bindgen(js_name = openDataRecord, unchecked_return_type = "DataRecordJs")]
pub fn open_data_record(
    item_key_handle: u32,
    envelope: &str,
    item_id: &str,
    item_key_version: u32,
    schema_version: u32,
) -> Result<JsValue, JsError> {
    let plain = with_key(item_key_handle, |k| {
        cv::open_item_blob(k, envelope, item_id, item_key_version, schema_version)
    })?;
    to_js_json(&item::parse_data_record(&plain).map_err(core_err)?)
}

#[wasm_bindgen(js_name = sealVaultName)]
pub fn seal_vault_name(
    vault_key_handle: u32,
    vault_id: &str,
    version: u32,
    name: &str,
) -> Result<String, JsError> {
    with_key(vault_key_handle, |k| {
        cv::seal_vault_name(k, name.as_bytes(), vault_id, version)
    })
}

#[wasm_bindgen(js_name = openVaultName)]
pub fn open_vault_name(
    vault_key_handle: u32,
    vault_id: &str,
    version: u32,
    envelope: &str,
) -> Result<String, JsError> {
    let plain = with_key(vault_key_handle, |k| {
        cv::open_vault_name(k, envelope, vault_id, version)
    })?;
    utf8(&plain)
}

#[wasm_bindgen(js_name = sealVaultIcon)]
pub fn seal_vault_icon(
    vault_key_handle: u32,
    vault_id: &str,
    version: u32,
    icon: &str,
) -> Result<String, JsError> {
    with_key(vault_key_handle, |k| {
        cv::seal_vault_icon(k, icon.as_bytes(), vault_id, version)
    })
}

#[wasm_bindgen(js_name = openVaultIcon)]
pub fn open_vault_icon(
    vault_key_handle: u32,
    vault_id: &str,
    version: u32,
    envelope: &str,
) -> Result<String, JsError> {
    let plain = with_key(vault_key_handle, |k| {
        cv::open_vault_icon(k, envelope, vault_id, version)
    })?;
    utf8(&plain)
}

#[wasm_bindgen(js_name = sealVaultFolders)]
pub fn seal_vault_folders(
    vault_key_handle: u32,
    vault_id: &str,
    version: u32,
    #[wasm_bindgen(unchecked_param_type = "VaultFoldersJs")] tree: JsValue,
) -> Result<String, JsError> {
    let tree: item::VaultFolders = from_js(tree, CoreError::ItemInvalid)?;
    let json = zeroize::Zeroizing::new(item::vault_folders_to_json(&tree).map_err(core_err)?);
    with_key(vault_key_handle, |k| {
        cv::seal_vault_folders(k, &json, vault_id, version)
    })
}

#[wasm_bindgen(js_name = openVaultFolders, unchecked_return_type = "VaultFoldersJs")]
pub fn open_vault_folders(
    vault_key_handle: u32,
    vault_id: &str,
    version: u32,
    envelope: &str,
) -> Result<JsValue, JsError> {
    let plain = with_key(vault_key_handle, |k| {
        cv::open_vault_folders(k, envelope, vault_id, version)
    })?;
    to_js_json(&item::parse_vault_folders(&plain).map_err(core_err)?)
}

/// Moves a folder tree to a new vault key inside wasm (handles only),
/// unread: the plaintext never reaches JS.
#[wasm_bindgen(js_name = resealVaultFolders)]
pub fn reseal_vault_folders(
    old_vault_key_handle: u32,
    new_vault_key_handle: u32,
    envelope: &str,
    vault_id: &str,
    old_version: u32,
    new_version: u32,
) -> Result<String, JsError> {
    if !handles::contains(new_vault_key_handle) {
        return Err(unknown_handle());
    }
    with_key(old_vault_key_handle, |old| {
        handles::with(new_vault_key_handle, |new| {
            cv::reseal_vault_folders(old, new, envelope, vault_id, old_version, new_version)
        })
        .expect("checked above")
    })
}

#[wasm_bindgen(js_name = deriveUserDataKey)]
pub fn derive_user_data_key(account_handle: u32) -> Result<u32, JsError> {
    insert_with_key(account_handle, |k| Ok(cv::user_data_key(k)))
}

#[wasm_bindgen(js_name = sealUserData)]
pub fn seal_user_data(
    data_key_handle: u32,
    kind: &str,
    user_id: &str,
    id: &str,
    #[wasm_bindgen(unchecked_param_type = "unknown")] value: JsValue,
) -> Result<String, JsError> {
    let kind = user_data_kind(kind)?;
    let value: serde_json::Value = from_js(value, CoreError::ItemInvalid)?;
    let json = zeroize::Zeroizing::new(
        serde_json::to_vec(&value).map_err(|_| core_err(CoreError::ItemInvalid))?,
    );
    with_key(data_key_handle, |k| {
        cv::seal_user_data(k, kind, user_id, id, &json)
    })
}

#[wasm_bindgen(js_name = openUserData, unchecked_return_type = "unknown")]
pub fn open_user_data(
    data_key_handle: u32,
    kind: &str,
    user_id: &str,
    id: &str,
    envelope: &str,
) -> Result<JsValue, JsError> {
    let kind = user_data_kind(kind)?;
    let plain = with_key(data_key_handle, |k| {
        cv::open_user_data(k, kind, user_id, id, envelope)
    })?;
    let value: serde_json::Value =
        serde_json::from_slice(&plain).map_err(|_| core_err(CoreError::ItemInvalid))?;
    to_js_json(&value)
}

#[wasm_bindgen(js_name = itemTemplates, unchecked_return_type = "TemplateJs[]")]
pub fn item_templates() -> Result<JsValue, JsError> {
    to_js_json(&item::templates())
}

#[wasm_bindgen(js_name = newItem, unchecked_return_type = "ItemJs")]
pub fn new_item(item_type: &str) -> Result<JsValue, JsError> {
    to_js_json(&item::new_item(item_type).map_err(core_err)?)
}

#[wasm_bindgen(js_name = validateItem)]
pub fn validate_item(
    #[wasm_bindgen(unchecked_param_type = "ItemJs")] item: JsValue,
) -> Result<(), JsError> {
    let item: item::Item = from_js(item, CoreError::ItemInvalid)?;
    item::to_json(&item).map(drop).map_err(core_err)
}

#[wasm_bindgen(js_name = mergeItems, unchecked_return_type = "{ item: ItemJs; conflicts: string[] }")]
pub fn merge_items(
    #[wasm_bindgen(unchecked_param_type = "ItemJs")] base: JsValue,
    #[wasm_bindgen(unchecked_param_type = "ItemJs")] mine: JsValue,
    #[wasm_bindgen(unchecked_param_type = "ItemJs")] theirs: JsValue,
) -> Result<JsValue, JsError> {
    let [base, mine, theirs] =
        [base, mine, theirs].map(|v| from_js::<item::Item>(v, CoreError::ItemInvalid));
    to_js_json(&item::merge(&base?, &mine?, &theirs?))
}

/// Parses and validates a data record from its JSON text.
#[wasm_bindgen(js_name = parseDataRecord, unchecked_return_type = "DataRecordJs")]
pub fn parse_data_record(json: &str) -> Result<JsValue, JsError> {
    to_js_json(&item::parse_data_record(json.as_bytes()).map_err(core_err)?)
}

/// Validates a data record and returns its JSON text.
#[wasm_bindgen(js_name = dataRecordToJson)]
pub fn data_record_to_json(
    #[wasm_bindgen(unchecked_param_type = "DataRecordJs")] record: JsValue,
) -> Result<String, JsError> {
    let r: item::DataRecord = from_js(record, CoreError::ItemInvalid)?;
    let json = item::data_record_to_json(&r).map_err(core_err)?;
    Ok(String::from_utf8(json).expect("serde_json writes UTF-8"))
}

/// A template record (`kind: 'template'`) that passes the core's checks, else
/// `ITEM_INVALID` (`ITEM_TOO_LARGE` for a default over the value limit).
fn template(v: JsValue) -> Result<item::TemplateDef, JsError> {
    match from_js(v, CoreError::ItemInvalid)? {
        item::DataRecord::Template(t) => valid_template(t),
        item::DataRecord::Collection(_) => Err(core_err(CoreError::ItemInvalid)),
    }
}

fn valid_template(t: item::TemplateDef) -> Result<item::TemplateDef, JsError> {
    item::validate_template(&t).map_err(core_err)?;
    Ok(t)
}

#[wasm_bindgen(js_name = newItemFromTemplate, unchecked_return_type = "ItemJs")]
pub fn new_item_from_template(
    template_id: &str,
    #[wasm_bindgen(unchecked_param_type = "TemplateDefJs")] def: JsValue,
) -> Result<JsValue, JsError> {
    to_js_json(&item::new_item_from_template(template_id, &template(def)?))
}

#[wasm_bindgen(js_name = reconcileItem, unchecked_return_type = "ItemJs")]
pub fn reconcile_item(
    #[wasm_bindgen(unchecked_param_type = "ItemJs")] it: JsValue,
    #[wasm_bindgen(unchecked_param_type = "TemplateDefJs")] def: JsValue,
) -> Result<JsValue, JsError> {
    let it: item::Item = from_js(it, CoreError::ItemInvalid)?;
    to_js_json(&item::reconcile(&it, &template(def)?))
}

#[derive(Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
enum JsTarget {
    Builtin {
        builtin: String,
    },
    Custom {
        template_id: String,
        template: item::DataRecord,
    },
}

/// `target` is `{ builtin: 'login' }` or `{ templateId, template }` with a
/// template record; an unknown built-in type or an invalid template is
/// `ITEM_INVALID`.
#[wasm_bindgen(js_name = changeItemType, unchecked_return_type = "ItemJs")]
pub fn change_item_type(
    #[wasm_bindgen(unchecked_param_type = "ItemJs")] it: JsValue,
    #[wasm_bindgen(unchecked_param_type = "ChangeTypeTargetJs")] target: JsValue,
) -> Result<JsValue, JsError> {
    let it: item::Item = from_js(it, CoreError::ItemInvalid)?;
    let changed = match from_js(target, CoreError::ItemInvalid)? {
        JsTarget::Builtin { builtin } => item::change_type(&it, item::Target::Builtin(&builtin)),
        JsTarget::Custom {
            template_id,
            template: item::DataRecord::Template(def),
        } => item::change_type(
            &it,
            item::Target::Custom {
                id: &template_id,
                def: &valid_template(def)?,
            },
        ),
        JsTarget::Custom { .. } => return Err(core_err(CoreError::ItemInvalid)),
    }
    .map_err(core_err)?;
    to_js_json(&changed)
}

/// Ids of required template fields that are empty in the item.
#[wasm_bindgen(js_name = missingRequired, unchecked_return_type = "string[]")]
pub fn missing_required(
    #[wasm_bindgen(unchecked_param_type = "ItemJs")] it: JsValue,
    #[wasm_bindgen(unchecked_param_type = "TemplateDefJs")] def: JsValue,
) -> Result<JsValue, JsError> {
    let it: item::Item = from_js(it, CoreError::ItemInvalid)?;
    to_js_json(&item::missing_required(&it, &template(def)?))
}

#[derive(Serialize)]
struct JsTotpCode {
    code: String,
    remaining: u64,
    period: u64,
    digits: u32,
}

#[wasm_bindgen(js_name = totpCode, unchecked_return_type = "TotpCodeJs")]
pub fn totp_code(input: &str, unix_seconds: f64) -> Result<JsValue, JsError> {
    // Always via `parse`: it enforces the period and digit limits `code` relies on.
    let p = totp::parse(input).map_err(core_err)?;
    let c = totp::code(&p, unix_seconds as u64);
    to_js_json(&JsTotpCode {
        code: c.code,
        remaining: c.remaining,
        period: p.period,
        digits: p.digits,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JsGenerated {
    value: String,
    entropy_bits: f64,
}

#[wasm_bindgen(js_name = generatePassword, unchecked_return_type = "GeneratedJs")]
pub fn generate_password(
    #[wasm_bindgen(unchecked_param_type = "PasswordOptionsJs")] opts: JsValue,
) -> Result<JsValue, JsError> {
    let o: generator::PasswordOptions = from_js(opts, CoreError::GeneratorOptions)?;
    let value = generator::password(&o).map_err(core_err)?;
    to_js_json(&JsGenerated {
        value: value.to_string(),
        entropy_bits: generator::entropy_bits(&o),
    })
}

#[wasm_bindgen(js_name = generatePassphrase, unchecked_return_type = "GeneratedJs")]
pub fn generate_passphrase(
    #[wasm_bindgen(unchecked_param_type = "PassphraseOptionsJs")] opts: JsValue,
) -> Result<JsValue, JsError> {
    let o: generator::PassphraseOptions = from_js(opts, CoreError::GeneratorOptions)?;
    let value = generator::passphrase(&o).map_err(core_err)?;
    to_js_json(&JsGenerated {
        value: value.to_string(),
        entropy_bits: generator::entropy_bits(&o),
    })
}

#[wasm_bindgen(js_name = generateSshKey, unchecked_return_type = "SshKey")]
pub fn generate_ssh_key(kind: &str, comment: &str) -> Result<JsValue, JsError> {
    let kind: ssh::SshGenerateKind = from_js(JsValue::from_str(kind), CoreError::SshGenerate)?;
    to_js_json(&ssh::generate(kind, comment).map_err(core_err)?)
}
