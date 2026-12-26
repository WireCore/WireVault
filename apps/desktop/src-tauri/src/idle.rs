//! Auto-lock: the decision when to lock lives here.
//!
//! The frontend sends the connected account's minutes while the vault is
//! unlocked and 0 otherwise (`auto_lock`, with `unlock: true` when the vault
//! just opened: the idle clock starts anew and a lock still pending from
//! before is dropped), and every use of the app (`auto_lock_activity`). A tick compares the idle time with the minutes
//! and sends `vault://lock`; so does a system lock or suspend
//! (`lockwatch.rs`), unless the setting is "only when the app quits", and the
//! tray's "Sperren". A lock stays pending, and every tick sends it again,
//! until the frontend confirms it with `auto_lock(0)`: a missed event (a
//! reload, a suspended renderer) cannot leave the vault open.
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
    // A lock was sent and the frontend has not confirmed it yet.
    pending: bool,
}

impl Default for AutoLock {
    fn default() -> Self {
        Self(Mutex::new(Limit {
            after: None,
            used: SystemTime::now(),
            pending: false,
        }))
    }
}

impl AutoLock {
    /// `minutes` 0: never, and confirms a pending lock (the frontend is
    /// locked). Counts as use (unlocking).
    pub fn set(&self, minutes: u32, now: SystemTime) {
        let mut limit = self.limit();
        limit.after = (minutes > 0).then(|| Duration::from_secs(u64::from(minutes) * 60));
        limit.used = now;
        limit.pending &= minutes > 0;
    }

    /// The vault just opened: the idle clock starts now, and a lock still
    /// pending from before (an unconfirmed one) no longer counts.
    pub fn unlocked(&self, minutes: u32, now: SystemTime) {
        self.set(minutes, now);
        self.limit().pending = false;
    }

    pub fn used(&self, now: SystemTime) {
        self.limit().used = now;
    }

    /// Whether to send the lock now (every tick). `system_idle`: the time
    /// since the last input on the computer, `None` where the platform does
    /// not say. Yes while a lock is pending.
    pub fn due(&self, now: SystemTime, system_idle: Option<Duration>) -> bool {
        let mut limit = self.limit();
        if limit.pending {
            return true;
        }
        let Some(after) = limit.after else {
            return false;
        };
        let app = now.duration_since(limit.used).unwrap_or_default();
        // Input in the app is input on the computer: the shorter one counts.
        if system_idle.map_or(app, |system| system.min(app)) < after {
            return false;
        }
        limit.after = None;
        limit.pending = true;
        true
    }

    /// The system locks or suspends: whether to send the lock at once (not
    /// with "only when the app quits", locked, or pending already).
    pub fn system_locked(&self) -> bool {
        let mut limit = self.limit();
        let lock = limit.after.take().is_some();
        limit.pending |= lock;
        lock
    }

    /// The tray's "Sperren": always, pending until confirmed.
    pub fn request(&self) {
        let mut limit = self.limit();
        limit.after = None;
        limit.pending = true;
    }

    pub fn pending(&self) -> bool {
        self.limit().pending
    }

    fn limit(&self) -> MutexGuard<'_, Limit> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[tauri::command]
pub fn auto_lock(auto_lock: State<'_, AutoLock>, minutes: u32, unlock: Option<bool>) {
    if unlock == Some(true) {
        auto_lock.unlocked(minutes, SystemTime::now());
    } else {
        auto_lock.set(minutes, SystemTime::now());
    }
}

/// Whether a lock waits for the frontend (asked when the window shows).
#[tauri::command]
pub fn auto_lock_pending(auto_lock: State<'_, AutoLock>) -> bool {
    auto_lock.pending()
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
                .due(SystemTime::now(), since_last_input());
            if due {
                let _ = ticking.emit(EVENT_LOCK, ());
            }
        }
    });
    let (watching, confirming) = (app.clone(), app.clone());
    lockwatch::start(
        move || {
            if watching.state::<AutoLock>().system_locked() {
                let _ = watching.emit(EVENT_LOCK, ());
            }
        },
        move || !confirming.state::<AutoLock>().pending(),
    );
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
    fn system_idle_over_the_limit_locks_until_the_frontend_confirms() {
        let (auto_lock, start) = unlocked(5);
        // The app was not used for an hour, but the computer was.
        assert!(!auto_lock.due(start + 60 * MIN, Some(4 * MIN)));
        assert!(auto_lock.due(start + 60 * MIN, Some(5 * MIN)));
        // Not confirmed (the event was missed): every tick says it again.
        assert!(auto_lock.due(start + 61 * MIN, Some(Duration::ZERO)));
        assert!(auto_lock.pending());
        // The frontend locked: quiet until it sends the minutes again.
        auto_lock.set(0, start + 62 * MIN);
        assert!(!auto_lock.pending());
        assert!(!auto_lock.due(start + 63 * MIN, Some(60 * MIN)));
        auto_lock.set(5, start + 64 * MIN);
        assert!(!auto_lock.due(start + 65 * MIN, Some(60 * MIN)));
        assert!(auto_lock.due(start + 69 * MIN, Some(60 * MIN)));
    }

    #[test]
    fn only_0_confirms_new_minutes_do_not() {
        // A settings change from a frontend that missed the event.
        let (auto_lock, start) = unlocked(5);
        assert!(auto_lock.due(start + 5 * MIN, None));
        auto_lock.set(30, start + 6 * MIN);
        assert!(auto_lock.due(start + 6 * MIN, None));
    }

    #[test]
    fn without_a_system_source_the_app_activity_counts() {
        let (auto_lock, start) = unlocked(5);
        assert!(!auto_lock.due(start + 4 * MIN, None));
        auto_lock.used(start + 4 * MIN);
        assert!(!auto_lock.due(start + 8 * MIN, None));
        assert!(auto_lock.due(start + 9 * MIN, None));
    }

    #[test]
    fn unlocking_counts_as_use_even_if_the_computer_was_idle() {
        let (auto_lock, start) = unlocked(5);
        assert!(!auto_lock.due(start + MIN, Some(60 * MIN)));
    }

    #[test]
    fn system_lock_and_suspend_lock_at_once_while_unlocked_until_confirmed() {
        let (auto_lock, start) = unlocked(240);
        assert!(auto_lock.system_locked());
        // Pending already: the ticks repeat it, no second event at once.
        assert!(!auto_lock.system_locked());
        assert!(auto_lock.due(start, Some(Duration::ZERO)));
        auto_lock.set(0, start);
        assert!(!auto_lock.due(start, Some(Duration::ZERO)));
        auto_lock.set(15, start);
        assert!(auto_lock.system_locked());
    }

    #[test]
    fn the_tray_lock_holds_until_confirmed_whatever_the_setting() {
        // 0: locked, or unlocked with "only when the app quits".
        let (auto_lock, start) = unlocked(0);
        auto_lock.request();
        assert!(auto_lock.due(start, Some(Duration::ZERO)));
        assert!(auto_lock.pending());
        auto_lock.set(0, start);
        assert!(!auto_lock.due(start, Some(Duration::ZERO)));
    }

    #[test]
    fn only_on_quit_and_locked_never_lock() {
        // 0: "only when the app quits", and what the frontend sends while
        // the vault is locked.
        let (auto_lock, start) = unlocked(0);
        assert!(!auto_lock.due(start + 1000 * 60 * MIN, Some(1000 * 60 * MIN)));
        assert!(!auto_lock.due(start + 1000 * 60 * MIN, None));
        assert!(!auto_lock.system_locked());
        assert!(!auto_lock.pending());
        assert!(!AutoLock::default().system_locked());
    }

    #[test]
    fn unlocking_starts_the_idle_clock_anew_and_drops_an_old_lock() {
        let (auto_lock, start) = unlocked(5);
        // A lock went out whose confirmation never arrived (a lost ack, a
        // lock that ran while the frontend locked anyway).
        assert!(auto_lock.due(start + 5 * MIN, None));
        // The vault opens again, also after the computer was idle long.
        auto_lock.unlocked(5, start + 60 * MIN);
        assert!(!auto_lock.pending());
        assert!(!auto_lock.due(start + 60 * MIN, Some(120 * MIN)));
        assert!(!auto_lock.due(start + 64 * MIN, None));
        assert!(auto_lock.due(start + 65 * MIN, None));
        // A settings change while unlocked still keeps a pending lock.
        auto_lock.set(10, start + 66 * MIN);
        assert!(auto_lock.pending());
    }

    #[test]
    fn a_clock_set_back_does_not_lock() {
        let (auto_lock, start) = unlocked(1);
        assert!(!auto_lock.due(start - 60 * MIN, None));
    }
}
