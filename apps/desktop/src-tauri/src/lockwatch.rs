//! The system locks the session or suspends: the vault locks at once
//! (`idle.rs` decides whether). Windows: `WTS_SESSION_LOCK` and
//! `PBT_APMSUSPEND`; Linux: logind's `Lock` for the own session, its
//! `LockedHint` turning true (GNOME and KDE lock the screen themselves and
//! only set the hint) and `PrepareForSleep(true)`. macOS is not watched: the
//! idle limit still applies there.
//!
//! On Linux the app holds a delay inhibitor for sleep (logind's `Inhibit`):
//! at `PrepareForSleep(true)` it locks, waits until the frontend confirmed
//! the lock (at most [`SLEEP_GRACE`], within logind's default 5 s), then
//! lets the system sleep; after the resume it takes a new one.

use std::time::Duration;

/// How long the system's sleep waits for the vault's lock.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const SLEEP_GRACE: Duration = Duration::from_secs(4);

// The Windows messages that lock, here so their test runs everywhere.
const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
const WTS_SESSION_LOCK: usize = 0x7;
const WM_POWERBROADCAST: u32 = 0x0218;
const PBT_APMSUSPEND: usize = 0x4;

/// The log line when the Windows watch cannot start: which call failed
/// and its error code.
#[cfg_attr(not(windows), allow(dead_code))]
fn start_failure(step: &str, code: u32) -> String {
    format!("WireVault: no lock on system lock or suspend: {step} failed (error {code})")
}

#[cfg_attr(not(windows), allow(dead_code))]
fn is_lock_message(message: u32, wparam: usize) -> bool {
    matches!(
        (message, wparam),
        (WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK) | (WM_POWERBROADCAST, PBT_APMSUSPEND)
    )
}

/// Watches in the background; `on_lock` runs on every lock and suspend.
/// `locked`: no lock waits for the frontend any more (a suspend waits for
/// it). Without a system bus or logind (containers), nothing is watched.
#[cfg(target_os = "linux")]
pub fn start(
    on_lock: impl Fn() + Send + Sync + 'static,
    locked: impl Fn() -> bool + Send + Sync + 'static,
) {
    tauri::async_runtime::spawn(async move {
        let watched = async { watch(zbus::Connection::system().await?, &on_lock, &locked).await };
        if let Err(error) = watched.await {
            eprintln!("WireVault: no lock on system lock or suspend: {error}");
        }
    });
}

#[cfg(target_os = "linux")]
#[zbus::proxy(
    interface = "org.freedesktop.login1.Manager",
    default_service = "org.freedesktop.login1",
    default_path = "/org/freedesktop/login1"
)]
trait Manager {
    fn get_session(&self, id: &str) -> zbus::Result<zbus::zvariant::OwnedObjectPath>;
    fn inhibit(
        &self,
        what: &str,
        who: &str,
        why: &str,
        mode: &str,
    ) -> zbus::Result<zbus::zvariant::OwnedFd>;
    #[zbus(signal)]
    fn prepare_for_sleep(&self, start: bool) -> zbus::Result<()>;
}

#[cfg(target_os = "linux")]
#[zbus::proxy(
    interface = "org.freedesktop.login1.Session",
    default_service = "org.freedesktop.login1"
)]
trait Session {
    #[zbus(signal)]
    fn lock(&self) -> zbus::Result<()>;
    #[zbus(property)]
    fn locked_hint(&self) -> zbus::Result<bool>;
}

/// Until the bus goes away. Signals count only from logind itself (the
/// proxies match its name), and `Lock` and `LockedHint` only for the app's
/// session: "auto"
/// is the caller's session, or the user's graphical one when the app runs
/// outside of one (GNOME starts apps in their own scope). The sleep delay
/// inhibitor is held while the system is awake (closing it lets the
/// suspend go on); without one, a suspend still locks, only not first.
#[cfg(target_os = "linux")]
async fn watch(
    bus: zbus::Connection,
    on_lock: &(impl Fn() + Sync),
    locked: &(impl Fn() -> bool + Sync),
) -> zbus::Result<()> {
    use futures_util::StreamExt;

    let manager = ManagerProxy::new(&bus).await?;
    let inhibit = async || {
        manager
            .inhibit("sleep", "WireVault", "Locks the vault first", "delay")
            .await
            .inspect_err(|error| eprintln!("WireVault: no sleep delay: {error}"))
            .ok()
    };
    let mut sleep = manager.receive_prepare_for_sleep().await?;
    let mut inhibitor = inhibit().await;
    let session = SessionProxy::builder(&bus)
        .path(manager.get_session("auto").await?)?
        .build()
        .await?;
    let mut hint = session.receive_locked_hint_changed().await;
    let mut lock = session.receive_lock().await?;
    loop {
        tokio::select! {
            Some(signal) = sleep.next() => match signal.args() {
                Ok(args) if args.start => {
                    on_lock();
                    let until = tokio::time::Instant::now() + SLEEP_GRACE;
                    while !locked() && tokio::time::Instant::now() < until {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                    // Closed: the system goes to sleep.
                    inhibitor = None;
                }
                Ok(_) if inhibitor.is_none() => inhibitor = inhibit().await,
                _ => {}
            },
            Some(_) = lock.next() => on_lock(),
            Some(change) = hint.next() => {
                if change.get().await.unwrap_or(false) {
                    on_lock();
                }
            }
            else => return Ok(()),
        }
    }
}

/// A hidden window on its own thread gets the session and power messages.
/// Windows gives no delay for a suspend; `locked` goes unused.
#[cfg(windows)]
pub fn start(on_lock: impl Fn() + Send + Sync + 'static, _locked: impl Fn() -> bool) {
    if windows::ON_LOCK.set(Box::new(on_lock)).is_ok() {
        std::thread::spawn(windows::run);
    }
}

#[cfg(windows)]
mod windows {
    use std::ptr::{null, null_mut};
    use std::sync::OnceLock;

    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::RemoteDesktop::{
        NOTIFY_FOR_THIS_SESSION, WTSRegisterSessionNotification,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging as wm;

    const _: () = assert!(
        super::WM_WTSSESSION_CHANGE == wm::WM_WTSSESSION_CHANGE
            && super::WTS_SESSION_LOCK == wm::WTS_SESSION_LOCK as usize
            && super::WM_POWERBROADCAST == wm::WM_POWERBROADCAST
            && super::PBT_APMSUSPEND == wm::PBT_APMSUSPEND as usize
    );

    pub static ON_LOCK: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

    /// Logged once if the watch cannot start (the code only, nothing of
    /// the vault).
    fn failed(step: &str) {
        // SAFETY: reads the calling thread's last error.
        let code = unsafe { windows_sys::Win32::Foundation::GetLastError() };
        eprintln!("{}", super::start_failure(step, code));
    }

    pub fn run() {
        let class: Vec<u16> = "WireVaultLockWatch\0".encode_utf16().collect();
        // SAFETY: plain Win32 calls; `class` outlives the window, which lives
        // as long as this thread's message loop.
        unsafe {
            let instance = GetModuleHandleW(null());
            let window_class = wm::WNDCLASSW {
                lpfnWndProc: Some(window_proc),
                hInstance: instance,
                lpszClassName: class.as_ptr(),
                ..std::mem::zeroed()
            };
            if wm::RegisterClassW(&window_class) == 0 {
                return failed("RegisterClassW");
            }
            // Top-level, never shown: a message-only window would not get
            // the power broadcast.
            let window = wm::CreateWindowExW(
                0,
                class.as_ptr(),
                class.as_ptr(),
                0,
                0,
                0,
                0,
                0,
                null_mut(),
                null_mut(),
                instance,
                null(),
            );
            if window.is_null() {
                return failed("CreateWindowExW");
            }
            if WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION) == 0 {
                return failed("WTSRegisterSessionNotification");
            }
            let mut message: wm::MSG = std::mem::zeroed();
            while wm::GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
                wm::DispatchMessageW(&message);
            }
        }
    }

    unsafe extern "system" fn window_proc(
        window: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if super::is_lock_message(message, wparam)
            && let Some(on_lock) = ON_LOCK.get()
        {
            on_lock();
        }
        // SAFETY: the arguments as Windows passed them.
        unsafe { wm::DefWindowProcW(window, message, wparam, lparam) }
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
pub fn start(_on_lock: impl Fn() + Send + Sync + 'static, _locked: impl Fn() -> bool) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_windows_watch_that_cannot_start_names_the_call_and_its_code() {
        assert_eq!(
            start_failure("WTSRegisterSessionNotification", 1008),
            "WireVault: no lock on system lock or suspend: \
             WTSRegisterSessionNotification failed (error 1008)"
        );
    }

    #[test]
    fn windows_session_lock_and_suspend_are_lock_messages() {
        // WTS_SESSION_LOCK, PBT_APMSUSPEND.
        assert!(is_lock_message(0x02B1, 0x7));
        assert!(is_lock_message(0x0218, 0x4));
        // WTS_SESSION_UNLOCK, PBT_APMRESUMESUSPEND, WM_TIMER with 7.
        assert!(!is_lock_message(0x02B1, 0x8));
        assert!(!is_lock_message(0x0218, 0x7));
        assert!(!is_lock_message(0x0113, 0x7));
    }

    /// A private bus with a fake `org.freedesktop.login1`, started for the
    /// test (the container has no logind): on the session that
    /// `GetSession("auto")` names, `Lock` and `LockedHint` turning true lock,
    /// and so does `PrepareForSleep(true)`; `PrepareForSleep(false)`
    /// (resume), `LockedHint` turning false and another session's `Lock` or
    /// hint do not.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn logind_lock_locked_hint_and_sleep_lock() {
        use std::io::{BufRead, BufReader};
        use std::process::{Command, Stdio};
        use std::time::Duration;
        use tokio::sync::mpsc;
        use tokio::time::timeout;
        use zbus::object_server::SignalEmitter;

        // The app's ends of the inhibitors it took: its side closed, a read
        // here gives 0 bytes.
        type Taken = std::sync::Arc<std::sync::Mutex<Vec<std::os::unix::net::UnixStream>>>;
        struct Manager(Taken);
        #[zbus::interface(name = "org.freedesktop.login1.Manager")]
        impl Manager {
            fn get_session(&self, id: &str) -> zbus::zvariant::OwnedObjectPath {
                assert_eq!(id, "auto");
                OWN.try_into().unwrap()
            }
            fn inhibit(
                &self,
                what: &str,
                who: &str,
                _why: &str,
                mode: &str,
            ) -> zbus::zvariant::OwnedFd {
                assert_eq!((what, who, mode), ("sleep", "WireVault", "delay"));
                let (ours, theirs) = std::os::unix::net::UnixStream::pair().unwrap();
                ours.set_nonblocking(true).unwrap();
                self.0.lock().unwrap().push(ours);
                std::os::fd::OwnedFd::from(theirs).into()
            }
            #[zbus(signal)]
            async fn prepare_for_sleep(
                emitter: &SignalEmitter<'_>,
                start: bool,
            ) -> zbus::Result<()>;
        }
        #[derive(Default)]
        struct Session {
            locked: bool,
        }
        #[zbus::interface(name = "org.freedesktop.login1.Session")]
        impl Session {
            #[zbus(signal)]
            async fn lock(emitter: &SignalEmitter<'_>) -> zbus::Result<()>;
            #[zbus(property)]
            fn locked_hint(&self) -> bool {
                self.locked
            }
        }
        const MANAGER: &str = "/org/freedesktop/login1";
        const OWN: &str = "/org/freedesktop/login1/session/_31";
        const OTHER: &str = "/org/freedesktop/login1/session/_32";

        // Ends with the test, also a failed one.
        struct Daemon(std::process::Child);
        impl Drop for Daemon {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let mut daemon = Daemon(
            Command::new("dbus-daemon")
                .args(["--session", "--nofork", "--print-address"])
                .stdout(Stdio::piped())
                .spawn()
                .expect("dbus-daemon (desktop container)"),
        );
        let mut address = String::new();
        BufReader::new(daemon.0.stdout.take().unwrap())
            .read_line(&mut address)
            .unwrap();
        let address = address.trim();

        let taken = Taken::default();
        // Whether the app still holds inhibitor `n` (`None`: not taken).
        let holds = |n: usize| {
            use std::io::Read;
            let mut taken = taken.lock().unwrap();
            let end = taken.get_mut(n)?;
            Some(!matches!(end.read(&mut [0]), Ok(0)))
        };
        let logind = zbus::connection::Builder::address(address)
            .unwrap()
            .name("org.freedesktop.login1")
            .unwrap()
            .serve_at(MANAGER, Manager(taken.clone()))
            .unwrap()
            .serve_at(OWN, Session::default())
            .unwrap()
            .serve_at(OTHER, Session::default())
            .unwrap()
            .build()
            .await
            .unwrap();
        let app = zbus::connection::Builder::address(address)
            .unwrap()
            .build()
            .await
            .unwrap();
        let (locked, mut locks) = mpsc::unbounded_channel();
        // The frontend's confirmation of the lock.
        let confirmed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let confirm = confirmed.clone();
        tokio::spawn(async move {
            watch(app, &move || locked.send(()).unwrap(), &move || {
                confirm.load(std::sync::atomic::Ordering::SeqCst)
            })
            .await
        });

        let emitter = |path| SignalEmitter::new(&logind, path).unwrap();
        async fn heard(locks: &mut mpsc::UnboundedReceiver<()>, ms: u64) -> bool {
            timeout(Duration::from_millis(ms), locks.recv())
                .await
                .is_ok()
        }
        // The watch subscribes in the background: repeat until it is heard.
        let mut first = false;
        for _ in 0..50 {
            Session::lock(&emitter(OWN)).await.unwrap();
            if heard(&mut locks, 100).await {
                first = true;
                break;
            }
        }
        assert!(first, "Lock not heard");
        while heard(&mut locks, 300).await {}

        // Subscribed before the session lookup, so listening by now; the
        // sleep inhibitor was taken before too.
        assert_eq!(holds(0), Some(true), "no delay inhibitor");
        Manager::prepare_for_sleep(&emitter(MANAGER), false)
            .await
            .unwrap();
        Session::lock(&emitter(OTHER)).await.unwrap();
        assert!(
            !heard(&mut locks, 500).await,
            "resume or another session locked"
        );
        assert_eq!(holds(1), None, "a second inhibitor while holding one");
        // Suspend: the lock goes out, the inhibitor stays until the
        // frontend confirmed it, then it is let go.
        confirmed.store(false, std::sync::atomic::Ordering::SeqCst);
        Manager::prepare_for_sleep(&emitter(MANAGER), true)
            .await
            .unwrap();
        assert!(
            heard(&mut locks, 2000).await,
            "PrepareForSleep(true) not heard"
        );
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(holds(0), Some(true), "let go before the lock");
        confirmed.store(true, std::sync::atomic::Ordering::SeqCst);
        let mut released = false;
        for _ in 0..40 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            if holds(0) == Some(false) {
                released = true;
                break;
            }
        }
        assert!(released, "not let go after the lock");
        // Resumed: a new inhibitor for the next suspend.
        Manager::prepare_for_sleep(&emitter(MANAGER), false)
            .await
            .unwrap();
        let mut again = false;
        for _ in 0..40 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            if holds(1) == Some(true) {
                again = true;
                break;
            }
        }
        assert!(again, "no new inhibitor after the resume");

        // GNOME and KDE: only the hint changes (PropertiesChanged).
        let hint = async |path: &str, locked: bool| {
            let session = logind
                .object_server()
                .interface::<_, Session>(path)
                .await
                .unwrap();
            session.get_mut().await.locked = locked;
            let emitter = session.signal_emitter();
            session
                .get()
                .await
                .locked_hint_changed(emitter)
                .await
                .unwrap();
        };
        hint(OTHER, true).await;
        assert!(
            !heard(&mut locks, 500).await,
            "another session's hint locked"
        );
        hint(OWN, true).await;
        assert!(heard(&mut locks, 2000).await, "LockedHint true not heard");
        hint(OWN, false).await;
        assert!(!heard(&mut locks, 500).await, "LockedHint false locked");
    }
}
