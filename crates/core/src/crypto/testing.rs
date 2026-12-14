//! Deterministic variants for the test vectors only. Never use outside tests.

pub fn seal_with_nonce(key: &[u8; 32], nonce: &[u8; 24], plaintext: &[u8], aad: &[u8]) -> String {
    super::aead::seal_with_nonce(key, nonce, plaintext, aad)
}

pub fn wrap_with(
    key: &[u8; 32],
    recipient_public: &[u8; 32],
    ephemeral_private: &[u8; 32],
    nonce: &[u8; 24],
    aad: &[u8],
) -> String {
    super::wrap::wrap_with(key, recipient_public, ephemeral_private, nonce, aad)
        .expect("fixed vector inputs are valid")
}

pub fn wrap_from_with(
    key: &[u8; 32],
    sender_private: &[u8; 32],
    recipient_public: &[u8; 32],
    ephemeral_private: &[u8; 32],
    nonce: &[u8; 24],
    aad: &[u8],
) -> String {
    super::wrap::wrap_from_with(
        key,
        sender_private,
        recipient_public,
        ephemeral_private,
        nonce,
        aad,
    )
    .expect("fixed vector inputs are valid")
}

/// Deterministic user data key wrap: fixed nonce.
pub fn user_data_key_wrap_with(
    data_key: &[u8; 32],
    user_private: &[u8; 32],
    user_id: &str,
    key_id: u32,
    nonce: &[u8; 24],
) -> String {
    crate::account::wrap_user_data_key_with(data_key, user_private, user_id, key_id, nonce)
}

/// Deterministic account wrap: fixed salt, params and nonce.
#[allow(clippy::too_many_arguments)]
pub fn account_wrap_with(
    user_id: &str,
    key_id: u32,
    kind: crate::account::WrapKind,
    secret: &str,
    private_key: &[u8; 32],
    salt: [u8; 16],
    params: super::KdfParams,
    nonce: &[u8; 24],
) -> crate::account::SecretWrap {
    crate::account::build_wrap(
        user_id,
        key_id,
        kind,
        secret,
        private_key,
        salt,
        params,
        nonce,
    )
    .expect("fixed vector inputs are valid")
}

/// Export file with fixed salt and nonce.
pub fn seal_export_with(
    password: &str,
    payload: &crate::export::ExportPayload,
    params: super::KdfParams,
    salt: [u8; 16],
    nonce: &[u8; 24],
) -> String {
    crate::export::seal_export_with(password, payload, params, salt, nonce)
        .expect("fixed vector inputs are valid")
}

/// Export file without item validation, to build files other clients might produce.
pub fn seal_export_unchecked(
    password: &str,
    payload: &crate::export::ExportPayload,
    params: super::KdfParams,
) -> String {
    crate::export::seal_file(password, payload, params, [7; 16], &[9; 24])
        .expect("fixed inputs are valid")
}

/// A service token with a fixed secret and nonce.
pub fn new_service_token_with(
    account_key: &[u8; 32],
    token_id: &str,
    secret: &[u8; 32],
    nonce: &[u8; 24],
) -> super::service::NewServiceToken {
    super::service::new_service_token_with(account_key, token_id, secret, nonce)
        .expect("fixed vector inputs are valid")
}

/// A file block with a fixed nonce.
pub fn seal_block_with_nonce(
    key: &[u8; 32],
    kind: super::block::BlockKind,
    object_id: &str,
    index: u32,
    last: bool,
    nonce: &[u8; 24],
    plaintext: &[u8],
) -> Vec<u8> {
    super::block::seal_block_with_nonce(key, kind, object_id, index, last, nonce, plaintext)
        .expect("fixed vector inputs are valid")
}

/// Attachment metadata with a fixed nonce.
pub fn seal_attachment_meta_with(
    item_key: &[u8; 32],
    item_id: &str,
    attachment_id: &str,
    meta: &super::attachment::AttachmentMeta,
    nonce: &[u8; 24],
) -> String {
    super::attachment::seal_attachment_meta_with(item_key, item_id, attachment_id, meta, nonce)
        .expect("fixed vector inputs are valid")
}
