//! Platform-neutral core of WireVault: no Tauri, no file system, no OS key store.

pub mod crypto;
pub mod error;
pub mod ssh;

pub use error::CoreError;
