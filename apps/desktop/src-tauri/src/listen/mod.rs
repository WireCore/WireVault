//! What the app's local listeners share (the SSH agent, the local socket):
//! where they live, binding them for the own user only, who is on the other
//! end, and one approval dialog at a time.
//!
//! - Linux and macOS: a Unix socket `0600` in a folder `0700`
//!   (`unix.rs`); a stale socket nobody listens on is replaced, a foreign
//!   file is left alone and reported.
//! - Windows: a named pipe only the own user may open (`windows.rs`).

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tokio::sync::{Mutex, MutexGuard};
use tokio::time::{Instant, timeout_at};

#[cfg(unix)]
mod unix;
#[cfg(unix)]
pub use unix::{BindError, SocketFile, bind, peer};

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::{pipe, pipe_peer};

/// Linux `$XDG_RUNTIME_DIR/wirevault/<file>`, otherwise and on macOS
/// `~/.wirevault/<file>`; `None` without a home.
pub fn socket_path(file: &str) -> Option<PathBuf> {
    socket_path_in(
        file,
        std::env::var_os("XDG_RUNTIME_DIR"),
        std::env::var_os("HOME"),
        cfg!(target_os = "macos"),
    )
}

fn socket_path_in(
    file: &str,
    runtime: Option<OsString>,
    home: Option<OsString>,
    macos: bool,
) -> Option<PathBuf> {
    // The spec ignores a relative runtime dir; so does this.
    let dir = match runtime.filter(|dir| !macos && Path::new(dir).is_absolute()) {
        Some(dir) => PathBuf::from(dir).join("wirevault"),
        None => {
            PathBuf::from(home.filter(|home| Path::new(home).is_absolute())?).join(".wirevault")
        }
    };
    Some(dir.join(file))
}

/// `\\.\pipe\wirevault-<name>`.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn pipe_name(name: &str) -> String {
    format!(r"\\.\pipe\wirevault-{name}")
}

/// A pipe's security descriptor: full access for `sid` (the own user) and
/// nobody else; `P` keeps inherited entries out.
#[cfg_attr(not(windows), allow(dead_code))]
fn pipe_sddl(sid: &str) -> String {
    format!("D:P(A;;GA;;;{sid})")
}

/// The process on the other end, as far as the platform tells.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Peer {
    pub pid: Option<u32>,
    pub name: Option<String>,
    pub path: Option<String>,
}

impl Peer {
    /// Named after the executable's file name (Windows).
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn from_path(pid: u32, path: Option<PathBuf>) -> Self {
        Self {
            pid: Some(pid),
            name: path
                .as_ref()
                .and_then(|path| path.file_name())
                .map(|name| name.to_string_lossy().into_owned()),
            path: path.map(|path| path.to_string_lossy().into_owned()),
        }
    }
}

/// One approval dialog at a time, in arrival order: tokio's mutex queues
/// its waiters fairly (FIFO). A request that did not get its turn by its
/// deadline gets none (`None`) and never shows a dialog.
#[derive(Default)]
pub struct Queue(Mutex<()>);

impl Queue {
    pub async fn turn(&self, deadline: Instant) -> Option<MutexGuard<'_, ()>> {
        timeout_at(deadline, self.0.lock()).await.ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Duration;

    #[test]
    fn sockets_live_in_the_runtime_dir_on_linux_else_in_the_home() {
        let path = |runtime: Option<&str>, home: Option<&str>, macos| {
            socket_path_in(
                "x.sock",
                runtime.map(Into::into),
                home.map(Into::into),
                macos,
            )
        };
        assert_eq!(
            path(Some("/run/user/1000"), Some("/home/a"), false),
            Some("/run/user/1000/wirevault/x.sock".into())
        );
        for runtime in [None, Some(""), Some("relative")] {
            assert_eq!(
                path(runtime, Some("/home/a"), false),
                Some("/home/a/.wirevault/x.sock".into()),
                "{runtime:?}"
            );
        }
        assert_eq!(
            path(Some("/run/user/501"), Some("/Users/a"), true),
            Some("/Users/a/.wirevault/x.sock".into())
        );
        assert_eq!(path(None, None, false), None);
        assert_eq!(path(None, Some(""), false), None);
        assert_eq!(pipe_name("ssh-agent"), r"\\.\pipe\wirevault-ssh-agent");
    }

    #[test]
    fn the_pipe_admits_only_the_own_user() {
        assert_eq!(
            pipe_sddl("S-1-5-21-1-2-3-1001"),
            "D:P(A;;GA;;;S-1-5-21-1-2-3-1001)"
        );
    }

    #[test]
    fn a_peer_is_named_after_its_executable() {
        let peer = Peer::from_path(42, Some(r"C:\Windows\System32\OpenSSH\ssh.exe".into()));
        // Backslashes only separate on Windows.
        let name = if cfg!(windows) {
            "ssh.exe"
        } else {
            r"C:\Windows\System32\OpenSSH\ssh.exe"
        };
        assert_eq!(peer.name.as_deref(), Some(name));
        assert_eq!(peer.pid, Some(42));
        assert_eq!(
            Peer::from_path(7, None),
            Peer {
                pid: Some(7),
                ..Peer::default()
            }
        );
    }

    #[tokio::test(start_paused = true)]
    async fn the_queue_gives_turns_in_arrival_order_until_the_deadline() {
        let queue = Arc::new(Queue::default());
        let order = Arc::new(std::sync::Mutex::new(Vec::new()));
        let first = queue.turn(Instant::now() + Duration::from_secs(60)).await;
        let mut waiting = Vec::new();
        for i in 0..5 {
            let (queue, order) = (queue.clone(), order.clone());
            waiting.push(tokio::spawn(async move {
                let deadline = Instant::now() + Duration::from_secs(60);
                let turn = queue.turn(deadline).await;
                if turn.is_some() {
                    order.lock().unwrap().push(i);
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                turn.is_some()
            }));
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(Duration::from_millis(57_500)).await;
        drop(first);
        let got: Vec<bool> = futures_join(waiting).await;
        // Three turns of 1 s fit between 57.5 s and the 60 s deadline.
        assert_eq!(got, [true, true, true, false, false]);
        assert_eq!(*order.lock().unwrap(), [0, 1, 2]);
    }

    async fn futures_join(tasks: Vec<tokio::task::JoinHandle<bool>>) -> Vec<bool> {
        let mut out = Vec::new();
        for task in tasks {
            out.push(task.await.unwrap());
        }
        out
    }
}
