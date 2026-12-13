//! What the app's local listeners share (the SSH agent, the local socket):
//! where they live, binding them for the own user only, who is on the other
//! end, and one approval dialog at a time.
//!
//! - Linux and macOS: a Unix socket `0600` in a folder `0700`
//!   (`unix.rs`); a stale socket nobody listens on is replaced, a foreign
//!   file is left alone and reported.
//! - Windows: a named pipe only the own user may open (`windows.rs`).
//!
//! Bounds, the same for every listener: at most [`MAX_CONNECTIONS`] clients
//! at once (one more is closed at once), at most [`MAX_QUEUED`] requests
//! waiting for the dialog (one more is refused), and a client that sends no
//! complete message for [`IDLE`] is closed.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::PoisonError;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Duration;

use serde::Serialize;
use tokio::sync::{Mutex, MutexGuard, oneshot};
use tokio::task::JoinHandle;
use tokio::time::{Instant, timeout_at};

#[cfg(unix)]
mod unix;
#[cfg(all(test, unix))]
pub use unix::tests::fill;
#[cfg(unix)]
pub use unix::{SocketFile, start};

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::start;

/// Clients served at once per listener; one more is closed right away.
pub const MAX_CONNECTIONS: usize = 32;
/// Requests waiting for their dialog per listener, besides the one shown;
/// one more is refused at once.
pub const MAX_QUEUED: usize = 16;
/// How long a client may take for its next complete message.
pub const IDLE: Duration = Duration::from_secs(60);

/// A running listener: its accept loop and (Unix) its socket file. Dropping
/// it stops the loop and its connections and removes the file.
pub struct Running {
    task: JoinHandle<()>,
    #[cfg(unix)]
    _file: SocketFile,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// What switching a listener on or off gives the settings. `error`:
/// `in_use` (another process listens there), `foreign` (a file that is not
/// ours is in the way), `failed`.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Status {
    pub running: bool,
    pub address: Option<String>,
    pub error: Option<&'static str>,
}

/// Starts (`start` at `address`) or stops the listener kept in `running`.
pub fn enable(
    running: &std::sync::Mutex<Option<Running>>,
    address: Option<PathBuf>,
    on: bool,
    start: impl FnOnce(&Path) -> Result<Running, &'static str>,
) -> Status {
    let mut running = running.lock().unwrap_or_else(PoisonError::into_inner);
    let shown = address.as_ref().map(|a| a.display().to_string());
    let mut error = None;
    if !on {
        *running = None;
    } else if running.is_none() {
        match address.as_deref().map(start) {
            Some(Ok(started)) => *running = Some(started),
            Some(Err(e)) => error = Some(e),
            None => error = Some("failed"),
        }
        if let Some(error) = error {
            eprintln!("listener: not started at {shown:?}: {error}");
        }
    }
    Status {
        running: running.is_some(),
        address: shown,
        error,
    }
}

/// Linux `$XDG_RUNTIME_DIR/wirevault/<file>`, otherwise and on macOS
/// `~/.wirevault/<file>`; `None` without a home. Windows uses [`pipe_name`].
#[cfg(unix)]
pub fn socket_path(file: &str) -> Option<PathBuf> {
    socket_path_in(
        file,
        std::env::var_os("XDG_RUNTIME_DIR"),
        std::env::var_os("HOME"),
        cfg!(target_os = "macos"),
    )
}

#[cfg(unix)]
fn socket_path_in(
    file: &str,
    runtime: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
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
/// deadline gets none (`None`) and never shows a dialog; so does one that
/// finds [`MAX_QUEUED`] others waiting.
#[derive(Default)]
pub struct Queue {
    turn: Mutex<()>,
    waiting: AtomicUsize,
}

impl Queue {
    pub async fn turn(&self, deadline: Instant) -> Option<MutexGuard<'_, ()>> {
        struct Waiter<'a>(&'a AtomicUsize);
        impl Drop for Waiter<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::SeqCst);
            }
        }
        let before = self.waiting.fetch_add(1, Ordering::SeqCst);
        let _waiter = Waiter(&self.waiting);
        if before >= MAX_QUEUED {
            return None;
        }
        timeout_at(deadline, self.turn.lock()).await.ok()
    }
}

/// Requests waiting for the frontend's answer, by id. An answer for an id
/// nobody waits for (timed out, cleared) is dropped.
pub struct Pending<T> {
    next: AtomicU64,
    waiting: std::sync::Mutex<HashMap<u64, oneshot::Sender<T>>>,
}

impl<T> Default for Pending<T> {
    fn default() -> Self {
        Self {
            next: AtomicU64::default(),
            waiting: std::sync::Mutex::default(),
        }
    }
}

/// A registered request: its answer; the entry goes when this is dropped.
pub struct Waiting<'a, T>(pub oneshot::Receiver<T>, &'a Pending<T>, u64);

impl<T> Drop for Waiting<'_, T> {
    fn drop(&mut self) {
        self.1.map().remove(&self.2);
    }
}

impl<T> Pending<T> {
    pub fn register(&self) -> (u64, Waiting<'_, T>) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (send, receive) = oneshot::channel();
        self.map().insert(id, send);
        (id, Waiting(receive, self, id))
    }

    pub fn answer(&self, id: u64, answer: T) {
        if let Some(waiting) = self.map().remove(&id) {
            let _ = waiting.send(answer);
        }
    }

    /// Every waiting request ends without an answer (a lock).
    pub fn clear(&self) {
        self.map().clear();
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.map().is_empty()
    }

    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<u64, oneshot::Sender<T>>> {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Duration;

    #[cfg(unix)]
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

    #[tokio::test(start_paused = true)]
    async fn the_queue_refuses_a_request_when_max_queued_wait() {
        let queue = Arc::new(Queue::default());
        let deadline = Instant::now() + Duration::from_secs(60);
        let shown = queue.turn(deadline).await.unwrap();
        let spawn = || {
            let queue = queue.clone();
            tokio::spawn(async move { queue.turn(deadline).await.is_some() })
        };
        let mut waiting: Vec<_> = (0..MAX_QUEUED).map(|_| spawn()).collect();
        tokio::time::sleep(Duration::from_millis(10)).await;
        let started = Instant::now();
        assert!(queue.turn(deadline).await.is_none(), "one more");
        assert_eq!(started.elapsed(), Duration::ZERO, "refused at once");
        // One that gives up (its client hung up) frees its place.
        waiting.pop().unwrap().abort();
        tokio::time::sleep(Duration::from_millis(10)).await;
        waiting.push(spawn());
        tokio::time::sleep(Duration::from_millis(10)).await;
        assert!(queue.turn(deadline).await.is_none());
        drop(shown);
        assert_eq!(futures_join(waiting).await, [true; MAX_QUEUED]);
        assert!(queue.turn(deadline).await.is_some(), "free again");
    }

    async fn futures_join(tasks: Vec<tokio::task::JoinHandle<bool>>) -> Vec<bool> {
        let mut out = Vec::new();
        for task in tasks {
            out.push(task.await.unwrap());
        }
        out
    }
}
