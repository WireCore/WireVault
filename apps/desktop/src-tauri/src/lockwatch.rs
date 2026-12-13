//! The system locks the session or suspends: the vault locks at once
//! (`idle.rs` decides whether). Windows: `WTS_SESSION_LOCK` and
//! `PBT_APMSUSPEND`; Linux: logind's `Lock` for the own session, its
//! `LockedHint` turning true (GNOME and KDE lock the screen themselves and
//! only set the hint) and `PrepareForSleep(true)`. macOS is not watched: the
//! idle limit still applies there.

// The Windows messages that lock, here so their test runs everywhere.
const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
const WTS_SESSION_LOCK: usize = 0x7;
const WM_POWERBROADCAST: u32 = 0x0218;
const PBT_APMSUSPEND: usize = 0x4;

#[cfg_attr(not(windows), allow(dead_code))]
fn is_lock_message(message: u32, wparam: usize) -> bool {
    matches!(
        (message, wparam),
        (WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK) | (WM_POWERBROADCAST, PBT_APMSUSPEND)
    )
}

/// Watches in the background; `on_lock` runs on every lock and suspend.
/// Without a system bus or logind (containers), nothing is watched.
#[cfg(target_os = "linux")]
pub fn start(on_lock: impl Fn() + Send + Sync + 'static) {
    tauri::async_runtime::spawn(async move {
        let watched = async { watch(zbus::Connection::system().await?, &on_lock).await };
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
/// outside of one (GNOME starts apps in their own scope).
#[cfg(target_os = "linux")]
async fn watch(bus: zbus::Connection, on_lock: &(impl Fn() + Sync)) -> zbus::Result<()> {
    use futures_util::StreamExt;

    let manager = ManagerProxy::new(&bus).await?;
    let mut sleep = manager.receive_prepare_for_sleep().await?;
    let session = SessionProxy::builder(&bus)
        .path(manager.get_session("auto").await?)?
        .build()
        .await?;
    let mut hint = session.receive_locked_hint_changed().await;
    let mut lock = session.receive_lock().await?;
    loop {
        tokio::select! {
            Some(signal) = sleep.next() => {
                if signal.args().is_ok_and(|args| args.start) {
                    on_lock();
                }
            }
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
#[cfg(windows)]
pub fn start(on_lock: impl Fn() + Send + Sync + 'static) {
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
                return;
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
            if window.is_null()
                || WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION) == 0
            {
                return;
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
pub fn start(_on_lock: impl Fn() + Send + Sync + 'static) {}

#[cfg(test)]
mod tests {
    use super::*;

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

        struct Manager;
        #[zbus::interface(name = "org.freedesktop.login1.Manager")]
        impl Manager {
            fn get_session(&self, id: &str) -> zbus::zvariant::OwnedObjectPath {
                assert_eq!(id, "auto");
                OWN.try_into().unwrap()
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

        let logind = zbus::connection::Builder::address(address)
            .unwrap()
            .name("org.freedesktop.login1")
            .unwrap()
            .serve_at(MANAGER, Manager)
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
        tokio::spawn(async move { watch(app, &move || locked.send(()).unwrap()).await });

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

        // Subscribed before the session lookup, so listening by now.
        Manager::prepare_for_sleep(&emitter(MANAGER), false)
            .await
            .unwrap();
        Session::lock(&emitter(OTHER)).await.unwrap();
        assert!(
            !heard(&mut locks, 500).await,
            "resume or another session locked"
        );
        Manager::prepare_for_sleep(&emitter(MANAGER), true)
            .await
            .unwrap();
        assert!(
            heard(&mut locks, 2000).await,
            "PrepareForSleep(true) not heard"
        );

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
