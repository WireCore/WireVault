//! Platform-neutral core of WireVault: no Tauri, no file system, no OS key store.

pub mod account;
pub mod breach;
pub mod crypto;
pub mod error;
pub mod export;
pub mod generator;
pub mod import;
pub mod item;
pub mod passkey;
pub mod ssh;
pub mod totp;

pub use error::CoreError;
