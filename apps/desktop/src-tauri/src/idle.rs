//! Auto-lock: the decision when to lock lives here.
//!
//! The frontend sends the connected account's minutes while the vault is
//! unlocked and 0 otherwise (`auto_lock`), and every use of the app
//! (`auto_lock_activity`). A tick compares the idle time with the minutes
//! and sends `vault://lock`; so does a system lock or suspend
//! (`lockwatch.rs`), unless the setting is "only when the app quits".
//!
//! What counts is the time nobody was at the computer, not the time the app
//! had nothing to do (as WireTerm's `cloud/idle.rs`). Windows answers that
//! with `GetLastInputInfo`; elsewhere the app's own activity is the measure.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use tauri::{AppHandle, Emitter, Manager, State};

use crate::{EVENT_LOCK, lockwatch};

/// How often the idle time is compared: a lock comes at most this late.
const TICK: Duration = Duration::from_secs(5);

/// The limit while the vault is unlocked; `None` never locks (locked, or
/// "only when the app quits"). Wall-clock times, so a suspend nobody
/// reported counts too; a clock set back counts as use.
pub struct AutoLock(Mutex<Limit>);

struct Limit {
    after: Option<Duration>,
    used: SystemTime,
}

impl Default for AutoLock {
    fn default() -> Self {
        Self(Mutex::new(Limit {
            after: None,
            used: SystemTime::now(),
        }))
    }
}

impl AutoLock {
    /// `minutes` 0: never. Counts as use (unlocking).
    pub fn set(&self, minutes: u32, now: SystemTime) {
        let mut limit = self.limit();
        limit.after = (minutes > 0).then(|| Duration::from_secs(u64::from(minutes) * 60));
        limit.used = now;
    }

    pub fn used(&self, now: SystemTime) {
        self.limit().used = now;
    }

    /// Whether to lock now. `system_idle`: the time since the last input on
    /// the computer, `None` where the platform does not say. Says yes once,
    /// then nothing until the frontend sends the minutes again.
    pub fn idle_due(&self, now: SystemTime, system_idle: Option<Duration>) -> bool {
        let mut limit = self.limit();
        let Some(after) = limit.after else {
            return false;
        };
        let app = now.duration_since(limit.used).unwrap_or_default();
        // Input in the app is input on the computer: the shorter one counts.
        if system_idle.map_or(app, |system| system.min(app)) < after {
            return false;
        }
        limit.after = None;
        true
    }

    /// The system locks or suspends: whether to lock (once).
    pub fn system_locked(&self) -> bool {
        self.limit().after.take().is_some()
    }

    fn limit(&self) -> MutexGuard<'_, Limit> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[tauri::command]
pub fn auto_lock(auto_lock: State<'_, AutoLock>, minutes: u32) {
    auto_lock.set(minutes, SystemTime::now());
}

#[tauri::command]
pub fn auto_lock_activity(auto_lock: State<'_, AutoLock>) {
    auto_lock.used(SystemTime::now());
}

/// Ticks for the idle limit and watches the system's lock and suspend.
pub fn start(app: &AppHandle) {
    let ticking = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(TICK);
        loop {
            tick.tick().await;
            let due = ticking
                .state::<AutoLock>()
                .idle_due(SystemTime::now(), since_last_input());
            if due {
                let _ = ticking.emit(EVENT_LOCK, ());
            }
        }
    });
    let watching = app.clone();
    lockwatch::start(move || {
        if watching.state::<AutoLock>().system_locked() {
            let _ = watching.emit(EVENT_LOCK, ());
        }
    });
}

/// How long ago the last input on the computer was (keyboard and mouse of
/// the own session, across all windows).
///
/// `None` does not mean "just now" but "this platform does not say": Linux
/// (no portable way across X11 and Wayland) and macOS.
#[cfg(windows)]
fn since_last_input() -> Option<Duration> {
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    let mut info = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: `info` lives on the stack for the call, is initialized and
    // `cbSize` tells the API its size.
    if unsafe { GetLastInputInfo(&mut info) } == 0 {
        return None;
    }
    // Both count milliseconds since boot and wrap after 49.7 days together:
    // `wrapping_sub` gives the right distance across that edge as well.
    let since = unsafe { GetTickCount() }.wrapping_sub(info.dwTime);
    Some(Duration::from_millis(u64::from(since)))
}

#[cfg(not(windows))]
fn since_last_input() -> Option<Duration> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: Duration = Duration::from_secs(60);

    fn unlocked(minutes: u32) -> (AutoLock, SystemTime) {
        let start = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000);
        let auto_lock = AutoLock::default();
        auto_lock.set(minutes, start);
        (auto_lock, start)
    }

    #[test]
    fn system_idle_over_the_limit_locks_once() {
        let (auto_lock, start) = unlocked(5);
        // The app was not used for an hour, but the computer was.
        assert!(!auto_lock.idle_due(start + 60 * MIN, Some(4 * MIN)));
        assert!(auto_lock.idle_due(start + 60 * MIN, Some(5 * MIN)));
        // Locked: quiet until the frontend sends the minutes again.
        assert!(!auto_lock.idle_due(start + 61 * MIN, Some(60 * MIN)));
        auto_lock.set(5, start + 62 * MIN);
        assert!(!auto_lock.idle_due(start + 63 * MIN, Some(60 * MIN)));
        assert!(auto_lock.idle_due(start + 67 * MIN, Some(60 * MIN)));
    }

    #[test]
    fn without_a_system_source_the_app_activity_counts() {
        let (auto_lock, start) = unlocked(5);
        assert!(!auto_lock.idle_due(start + 4 * MIN, None));
        auto_lock.used(start + 4 * MIN);
        assert!(!auto_lock.idle_due(start + 8 * MIN, None));
        assert!(auto_lock.idle_due(start + 9 * MIN, None));
    }

    #[test]
    fn unlocking_counts_as_use_even_if_the_computer_was_idle() {
        let (auto_lock, start) = unlocked(5);
        assert!(!auto_lock.idle_due(start + MIN, Some(60 * MIN)));
    }

    #[test]
    fn system_lock_and_suspend_lock_at_once_while_unlocked() {
        let (auto_lock, start) = unlocked(240);
        assert!(auto_lock.system_locked());
        // Once: the frontend is locking already.
        assert!(!auto_lock.system_locked());
        auto_lock.set(15, start);
        assert!(auto_lock.system_locked());
    }

    #[test]
    fn only_on_quit_and_locked_never_lock() {
        // 0: "only when the app quits", and what the frontend sends while
        // the vault is locked.
        let (auto_lock, start) = unlocked(0);
        assert!(!auto_lock.idle_due(start + 1000 * 60 * MIN, Some(1000 * 60 * MIN)));
        assert!(!auto_lock.idle_due(start + 1000 * 60 * MIN, None));
        assert!(!auto_lock.system_locked());
        assert!(!AutoLock::default().system_locked());
    }

    #[test]
    fn a_clock_set_back_does_not_lock() {
        let (auto_lock, start) = unlocked(1);
        assert!(!auto_lock.idle_due(start - 60 * MIN, None));
    }
}
