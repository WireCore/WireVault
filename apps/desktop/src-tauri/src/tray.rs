//! The tray icon with its menu, and closing the window into the tray.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{Menu, MenuEvent, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Window, WindowEvent};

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
        .on_menu_event(on_menu_event);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    match event.id().as_ref() {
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
pub fn show_main(app: &AppHandle) {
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
    use super::*;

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
