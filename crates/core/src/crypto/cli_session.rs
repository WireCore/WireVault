//! The CLI's unlock between calls: `wirevault unlock` seals the account key
//! with a random session key, which only the shell's `WIREVAULT_SESSION`
//! holds; the file on disk is worthless without it.

use zeroize::Zeroizing;

use super::{KEY_LEN, Secret32, aad, open, seal};
use crate::CoreError;

/// `wv1.xc20p` envelope of the account key under `session_key`, bound to
/// `aad::cli_session(origin, user_id)`.
pub fn seal_cli_session(
    account_key: &[u8; KEY_LEN],
    session_key: &[u8; KEY_LEN],
    origin: &str,
    user_id: &str,
) -> Result<String, CoreError> {
    seal(session_key, account_key, &aad::cli_session(origin, user_id))
}

/// Another session key, origin or account is `Decrypt`.
pub fn open_cli_session(
    envelope: &str,
    session_key: &[u8; KEY_LEN],
    origin: &str,
    user_id: &str,
) -> Result<Secret32, CoreError> {
    let opened = open(session_key, envelope, &aad::cli_session(origin, user_id))?;
    let bytes: [u8; KEY_LEN] = opened
        .as_slice()
        .try_into()
        .map_err(|_| CoreError::KeyLength)?;
    Ok(Zeroizing::new(bytes))
}
