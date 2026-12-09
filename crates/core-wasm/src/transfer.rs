//! Export, import and SSH export. Work on plaintext the client already holds; no
//! key material leaves here except the SSH export string the user asked for.
//! Errors are `Error`s whose message is the stable code; `IMPORT_FORMAT` may also
//! carry a numeric `row`. Raw serde text is never exposed.

use serde::de::DeserializeOwned;
use wasm_bindgen::prelude::*;
use wirevault_core::CoreError;
use wirevault_core::crypto::KdfParams;
use wirevault_core::export::{self, ExportPayload};
use wirevault_core::import::{self, ImportOptions};
use wirevault_core::ssh::{self, SshExportFormat};

use crate::vault::to_js_json;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = Reflect, js_name = set)]
    fn reflect_set(target: &JsValue, key: &JsValue, value: &JsValue) -> bool;
}

fn err(e: CoreError) -> JsValue {
    let row = match e {
        CoreError::ImportFormat(Some(r)) => Some(r),
        _ => None,
    };
    let js = JsValue::from(JsError::new(e.code()));
    if let Some(r) = row {
        reflect_set(&js, &JsValue::from_str("row"), &JsValue::from_f64(r as f64));
    }
    js
}

fn from_js<T: DeserializeOwned>(v: JsValue, code: CoreError) -> Result<T, JsValue> {
    serde_wasm_bindgen::from_value(v).map_err(|_| err(code))
}

#[wasm_bindgen(typescript_custom_section)]
const TYPES: &str = r#"
export interface ExportFolderJs { id: string; parentId: string | null; name: string }
export interface ExportHistoryJs { item: ItemJs; createdAt: string }
export interface ExportItemJs {
    item: ItemJs;
    folderId: string | null;
    tags: string[];
    favorite: boolean;
    trashed: boolean;
    createdAt: string;
    updatedAt: string;
    history: ExportHistoryJs[];
}
export interface ExportPayloadJs {
    exportedAt: string;
    folders: ExportFolderJs[];
    items: ExportItemJs[];
}
export type ImportDetectedJs =
    | { kind: 'wireVault' | 'bitwardenCsv' | 'chromeCsv' | 'firefoxCsv' }
    | { kind: 'bitwardenJson'; passwordProtected: boolean }
    | { kind: 'genericCsv'; headers: string[]; delimiter: string };
export interface CsvMappingJs {
    title?: number | null;
    username?: number | null;
    password?: number | null;
    url?: number | null;
    totp?: number | null;
    notes?: number | null;
    folder?: number | null;
}
export interface ImportWarningJs { rowOrIndex: number; code: string; detail: string }
export interface ImportedItemJs {
    item: ItemJs;
    folder: string | null;
    tags: string[];
    favorite: boolean;
    trashed: boolean;
    history: ItemJs[];
    createdAt: string | null;
}
export interface ImportResultJs {
    folders: string[];
    items: ImportedItemJs[];
    warnings: ImportWarningJs[];
}
export type SshExportFormat = 'openssh' | 'pkcs8' | 'pkcs1' | 'ppk3';
"#;

#[wasm_bindgen(js_name = sealExport)]
pub fn seal_export(
    password: &str,
    #[wasm_bindgen(unchecked_param_type = "ExportPayloadJs")] payload: JsValue,
) -> Result<String, JsValue> {
    let payload: ExportPayload = from_js(payload, CoreError::ExportInvalid)?;
    export::seal_export(password, &payload, KdfParams::default()).map_err(err)
}

#[wasm_bindgen(js_name = openExport, unchecked_return_type = "ExportPayloadJs")]
pub fn open_export(password: &str, file: &[u8]) -> Result<JsValue, JsValue> {
    let payload = export::open_export(password, file).map_err(err)?;
    to_js_json(&payload).map_err(|_| err(CoreError::ExportInvalid))
}

#[wasm_bindgen(js_name = exportCsv)]
pub fn export_csv(
    #[wasm_bindgen(unchecked_param_type = "ExportPayloadJs")] payload: JsValue,
) -> Result<String, JsValue> {
    let payload: ExportPayload = from_js(payload, CoreError::ExportInvalid)?;
    Ok(export::to_bitwarden_csv(&payload))
}

#[wasm_bindgen(js_name = detectImport, unchecked_return_type = "ImportDetectedJs")]
pub fn detect_import(file: &[u8]) -> Result<JsValue, JsValue> {
    let d = import::detect(file).map_err(err)?;
    to_js_json(&d).map_err(|_| err(CoreError::ImportFormat(None)))
}

#[wasm_bindgen(js_name = importFile, unchecked_return_type = "ImportResultJs")]
pub fn import_file(
    file: &[u8],
    #[wasm_bindgen(unchecked_param_type = "{ password?: string; mapping?: CsvMappingJs }")]
    options: JsValue,
) -> Result<JsValue, JsValue> {
    let options: ImportOptions = if options.is_undefined() || options.is_null() {
        ImportOptions::default()
    } else {
        from_js(options, CoreError::ImportFormat(None))?
    };
    let result = import::import(file, options).map_err(err)?;
    to_js_json(&result).map_err(|_| err(CoreError::ImportFormat(None)))
}

#[wasm_bindgen(js_name = exportSshKey)]
pub fn export_ssh_key(
    private_openssh: &str,
    #[wasm_bindgen(unchecked_param_type = "SshExportFormat")] format: &str,
    passphrase: Option<String>,
    comment: &str,
) -> Result<String, JsValue> {
    let format: SshExportFormat = from_js(JsValue::from_str(format), CoreError::SshExport)?;
    let out = ssh::export(private_openssh, format, passphrase.as_deref(), comment).map_err(err)?;
    Ok(out.to_string())
}
