//! The app's side of its local listeners (the SSH agent, the local socket):
//! switching one on or off for the settings, and the requests waiting for
//! the frontend's answer. Binding for the own user only, bounds, peers and
//! the dialog queue are the `local-listen` crate's.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::PoisonError;
use std::sync::atomic::{AtomicU64, Ordering};

#[cfg(test)]
pub use local_listen::MAX_QUEUED;
#[cfg(any(windows, test))]
pub use local_listen::pipe_name;
#[cfg(unix)]
pub use local_listen::socket_path;
pub use local_listen::{IDLE, Peer, Queue, Running, start};
#[cfg(all(test, unix))]
pub use local_listen::{MAX_CONNECTIONS, fill};
use serde::Serialize;
use tokio::sync::oneshot;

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
