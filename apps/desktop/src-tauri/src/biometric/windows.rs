//! The Windows Hello store (`KeyCredentialManager`). Its keys are RSA-2048
//! and sign with PKCS#1 v1.5 (SHA-256), which is deterministic: the wrap key
//! derived from a signature is the same on every unlock.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use windows::Security::Credentials::{
    KeyCredentialCreationOption, KeyCredentialManager, KeyCredentialStatus,
};
use windows::Security::Cryptography::CryptographicBuffer;
use windows::core::{Array, HSTRING};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    FindWindowW, GetForegroundWindow, SetForegroundWindow,
};
use zeroize::Zeroizing;

use super::{HelloError, HelloKey};

pub struct Hello;

pub fn available() -> bool {
    KeyCredentialManager::IsSupportedAsync()
        .and_then(|operation| operation.join())
        .unwrap_or(false)
}

fn status(status: KeyCredentialStatus) -> Result<(), HelloError> {
    match status {
        KeyCredentialStatus::Success => Ok(()),
        KeyCredentialStatus::UserCanceled | KeyCredentialStatus::UserPrefersPassword => {
            Err(HelloError::Canceled)
        }
        KeyCredentialStatus::NotFound => Err(HelloError::Missing),
        _ => Err(HelloError::Failed),
    }
}

fn failed(_: windows::core::Error) -> HelloError {
    HelloError::Failed
}

impl HelloKey for Hello {
    fn create(&self, name: &str) -> Result<(), HelloError> {
        let operation = KeyCredentialManager::RequestCreateAsync(
            &HSTRING::from(name),
            KeyCredentialCreationOption::ReplaceExisting,
        )
        .map_err(failed)?;
        let created = in_front(|| operation.join()).map_err(failed)?;
        status(created.Status().map_err(failed)?)
    }

    fn sign(&self, name: &str, data: &[u8]) -> Result<Zeroizing<Vec<u8>>, HelloError> {
        let opened = KeyCredentialManager::OpenAsync(&HSTRING::from(name))
            .and_then(|operation| operation.join())
            .map_err(failed)?;
        status(opened.Status().map_err(failed)?)?;
        let credential = opened.Credential().map_err(failed)?;
        let buffer = CryptographicBuffer::CreateFromByteArray(data).map_err(failed)?;
        let operation = credential.RequestSignAsync(&buffer).map_err(failed)?;
        let signed = in_front(|| operation.join()).map_err(failed)?;
        status(signed.Status().map_err(failed)?)?;
        let mut out = Array::<u8>::new();
        CryptographicBuffer::CopyToByteArray(&signed.Result().map_err(failed)?, &mut out)
            .map_err(failed)?;
        Ok(Zeroizing::new(out.to_vec()))
    }

    fn delete(&self, name: &str) -> Result<(), HelloError> {
        KeyCredentialManager::DeleteAsync(&HSTRING::from(name))
            .and_then(|operation| operation.join())
            .map_err(failed)
    }
}

/// Runs `wait` while bringing the Hello prompt to the front: from a Win32
/// app it opens behind all windows (a Windows bug; Chromium's
/// `HelloDialogForegrounder` does the same). Polls every 100 ms for the
/// prompt's window class until `wait` returns.
fn in_front<T>(wait: impl FnOnce() -> T) -> T {
    let done = Arc::new(AtomicBool::new(false));
    let watching = done.clone();
    let watcher = std::thread::spawn(move || {
        let class: Vec<u16> = "Credential Dialog Xaml Host\0".encode_utf16().collect();
        while !watching.load(Ordering::Relaxed) {
            // SAFETY: a NUL-terminated class name and no title; the handle is
            // only compared and passed back to the system.
            unsafe {
                let prompt = FindWindowW(class.as_ptr(), std::ptr::null());
                if !prompt.is_null() && GetForegroundWindow() != prompt {
                    SetForegroundWindow(prompt);
                }
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    });
    let result = wait();
    done.store(true, Ordering::Relaxed);
    let _ = watcher.join();
    result
}
