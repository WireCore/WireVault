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
