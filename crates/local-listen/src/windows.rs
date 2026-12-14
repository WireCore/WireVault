//! Named pipes only the own user may open, and who opened one.

use std::ffi::{OsString, c_void};
use std::io;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{AsRawHandle, RawHandle};
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::time::Duration;

use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::task::JoinSet;
use windows_sys::Win32::Foundation::{CloseHandle, FALSE, HANDLE, LocalFree};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    TokenUser,
};
use windows_sys::Win32::System::Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};

use super::{MAX_CONNECTIONS, Peer, Running, pipe_sddl};

pub type Stream = NamedPipeServer;

/// Serves the pipe `path` with `serve` until the returned [`Running`] is
/// dropped, one instance after the other; at most [`MAX_CONNECTIONS`]
/// clients at once, one more is closed at once. Errors: `in_use` (another
/// process has the pipe), `failed`.
pub fn start<S, F>(path: &Path, serve: S) -> Result<Running, &'static str>
where
    S: Fn(Stream, Peer) -> F + Send + 'static,
    F: Future<Output = ()> + Send + 'static,
{
    let name = path.to_string_lossy().into_owned();
    // The first instance fails if the pipe exists: another process has it.
    let mut server = pipe(&name, true).map_err(|error| match error.kind() {
        io::ErrorKind::PermissionDenied => "in_use",
        _ => "failed",
    })?;
    let task = tokio::spawn(async move {
        let mut connections = JoinSet::new();
        loop {
            let connected = server.connect().await;
            // The next client's instance, before this one is handed on.
            let Ok(next) = pipe(&name, false) else {
                eprintln!("listener: no new instance of {name}, stopped");
                return;
            };
            let client = std::mem::replace(&mut server, next);
            while connections.try_join_next().is_some() {}
            if connected.is_err() {
                tokio::time::sleep(Duration::from_millis(100)).await;
            } else if connections.len() < MAX_CONNECTIONS {
                let peer = pipe_peer(&client);
                connections.spawn(serve(client, peer));
            }
            // Over the bound, `client` is dropped here: closed.
        }
    });
    Ok(Running { task })
}

/// One instance of the pipe `name` with a DACL for the own user only, local
/// clients only. `first`: the first instance, which fails if the pipe exists
/// already (another process has it).
pub fn pipe(name: &str, first: bool) -> io::Result<NamedPipeServer> {
    let sddl: Vec<u16> = pipe_sddl(&user_sid()?)
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
    // SAFETY: `sddl` is NUL-terminated and outlives the call; the
    // descriptor it allocates is freed below.
    let made = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            null_mut(),
        )
    };
    if made == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor,
        bInheritHandle: FALSE,
    };
    // SAFETY: `attributes` and its descriptor are valid for the call, which
    // copies them into the pipe.
    let pipe = unsafe {
        ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(name, (&raw mut attributes).cast::<c_void>())
    };
    // SAFETY: allocated by the conversion above, not used after this.
    unsafe { LocalFree(descriptor) };
    pipe
}

/// The SID of the user this process runs as, as text (`S-1-5-21-…`).
fn user_sid() -> io::Result<String> {
    // SAFETY: the pseudo handle of the own process needs no closing.
    sid_of(unsafe { GetCurrentProcess() })
}

/// Whether the server of the connected client pipe `pipe` runs as the own
/// user. Anything that cannot be told (the process is gone, its token
/// cannot be read) counts as another user.
pub fn pipe_server_is_own_user(pipe: RawHandle) -> bool {
    let mut pid = 0u32;
    // SAFETY: the caller's handle is valid for the call.
    if unsafe { GetNamedPipeServerProcessId(pipe, &mut pid) } == 0 {
        return false;
    }
    // SAFETY: plain call; a null handle is checked, a real one closed.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid) };
    if process.is_null() {
        return false;
    }
    let theirs = sid_of(process);
    // SAFETY: opened above.
    unsafe { CloseHandle(process) };
    matches!((theirs, user_sid()), (Ok(theirs), Ok(own)) if theirs == own)
}

/// The SID of the user `process` runs as, as text.
fn sid_of(process: HANDLE) -> io::Result<String> {
    let mut token: HANDLE = null_mut();
    // SAFETY: a valid process handle; `token` is closed below.
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // u64: TOKEN_USER holds a pointer and must be aligned for it. A SID is
    // at most 68 bytes, so 512 bytes are plenty.
    let mut buffer = [0u64; 64];
    let mut len = 0u32;
    // SAFETY: `buffer` is writable for the size given.
    let got = unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            size_of_val(&buffer) as u32,
            &mut len,
        )
    };
    let error = io::Error::last_os_error();
    // SAFETY: opened above.
    unsafe { CloseHandle(token) };
    if got == 0 {
        return Err(error);
    }
    // SAFETY: GetTokenInformation(TokenUser) filled a TOKEN_USER in; its
    // SID points into `buffer`, which lives on.
    let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
    let mut text = null_mut();
    // SAFETY: a valid SID; `text` is freed below.
    if unsafe { ConvertSidToStringSidW(user.User.Sid, &mut text) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a NUL-terminated string from the call above.
    let sid = unsafe {
        let len = (0..).take_while(|&i| *text.add(i) != 0).count();
        String::from_utf16_lossy(std::slice::from_raw_parts(text, len))
    };
    // SAFETY: allocated by ConvertSidToStringSidW.
    unsafe { LocalFree(text.cast()) };
    Ok(sid)
}

/// The client of a connected pipe: its pid and executable.
pub fn pipe_peer(pipe: &NamedPipeServer) -> Peer {
    let mut pid = 0u32;
    // SAFETY: the pipe's handle is valid while `pipe` lives.
    if unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid) } == 0 {
        return Peer::default();
    }
    Peer::from_path(pid, image(pid))
}

fn image(pid: u32) -> Option<PathBuf> {
    // SAFETY: plain call; a null handle is checked, a real one closed.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid) };
    if process.is_null() {
        return None;
    }
    let mut buffer = vec![0u16; 32_768];
    let mut len = buffer.len() as u32;
    // SAFETY: `buffer` is writable for `len` characters.
    let got = unsafe {
        QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buffer.as_mut_ptr(), &mut len)
    };
    // SAFETY: opened above.
    unsafe { CloseHandle(process) };
    (got != 0).then(|| OsString::from_wide(&buffer[..len as usize]).into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_handle_that_is_no_pipe_has_no_own_server() {
        let file = std::fs::File::open(std::env::current_exe().unwrap()).unwrap();
        assert!(!pipe_server_is_own_user(file.as_raw_handle()));
    }

    #[tokio::test]
    async fn a_pipe_of_the_own_user_is_ours() {
        let name = super::super::pipe_name(&format!("own-test-{}", std::process::id()));
        let _server = pipe(&name, true).unwrap();
        let client = tokio::net::windows::named_pipe::ClientOptions::new()
            .open(&name)
            .unwrap();
        assert!(pipe_server_is_own_user(client.as_raw_handle()));
    }
}
