//! The tray icon with its menu, and closing the window into the tray.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{Menu, MenuEvent, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Runtime, Window, WindowEvent};

use crate::EVENT_LOCK;
use crate::idle::AutoLock;

/// What keeps running with the window closed: the SSH agent sets its flag
/// (`agent_enable`), the local socket the other (`ipc_enable`,
/// `ipc_extension`).
#[derive(Default)]
pub struct Background {
    pub ssh_agent: AtomicBool,
    pub socket: AtomicBool,
}

impl Background {
    /// Closing the window hides it into the tray while the agent or the
    /// socket runs; otherwise the app quits.
    pub fn hide_on_close(&self) -> bool {
        self.ssh_agent.load(Ordering::Relaxed) || self.socket.load(Ordering::Relaxed)
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, "open", "Öffnen", true, None::<&str>)?,
            &MenuItem::with_id(app, "lock", "Sperren", true, None::<&str>)?,
            &MenuItem::with_id(app, "quit", "Beenden", true, None::<&str>)?,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("WireVault")
        .menu(&menu)
        .on_menu_event(|app, event: MenuEvent| on_menu(app, event.id().as_ref()));
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn on_menu<R: Runtime>(app: &AppHandle<R>, id: &str) {
    match id {
        "open" => show_main(app),
        "lock" => {
            // Sent again on every tick until the frontend confirms (idle.rs).
            app.state::<AutoLock>().request();
            let _ = app.emit(EVENT_LOCK, ());
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

/// Brings the main window to the front (tray "Öffnen", a second start).
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event
        && window.state::<Background>().hide_on_close()
    {
        api.prevent_close();
        let _ = window.hide();
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tauri::Listener;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    use super::*;

    // "Öffnen" and "Beenden" call window and app methods that the mock
    // runtime does not carry out (show is a no-op, exit is unimplemented):
    // the second-start E2E covers show_main, the menu itself is a hand test.
    #[test]
    fn the_lock_item_asks_for_the_lock_and_tells_the_window() {
        let app = mock_builder()
            .manage(AutoLock::default())
            .build(mock_context(noop_assets()))
            .unwrap();
        let heard = Arc::new(AtomicBool::new(false));
        let flag = heard.clone();
        app.listen_any(EVENT_LOCK, move |_| flag.store(true, Ordering::SeqCst));

        on_menu(app.handle(), "unknown");
        assert!(!app.state::<AutoLock>().pending());
        on_menu(app.handle(), "lock");
        assert!(app.state::<AutoLock>().pending());
        assert!(heard.load(Ordering::SeqCst));
    }

    #[test]
    fn close_hides_only_while_agent_or_socket_run() {
        for (agent, socket, hide) in [
            (false, false, false),
            (true, false, true),
            (false, true, true),
            (true, true, true),
        ] {
            let background = Background::default();
            background.ssh_agent.store(agent, Ordering::Relaxed);
            background.socket.store(socket, Ordering::Relaxed);
            assert_eq!(background.hide_on_close(), hide, "{agent} {socket}");
        }
    }
}
