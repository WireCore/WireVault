//! The desktop app's Rust side: window, tray and what the WebView cannot do.
//!
//! Names shared with the frontend, fixed once they exist:
//! - Commands are snake_case functions (`connect_server`), registered in [`run`].
//! - Events are `<area>://<event>` (`vault://lock`), as constants here.

mod tray;

/// The vault should lock (tray "Sperren"); the frontend locks.
pub const EVENT_LOCK: &str = "vault://lock";

pub fn run() {
    tauri::Builder::default()
        // First: a second start hands over to the running app and exits
        // before anything else starts.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main(app)
        }))
        .plugin(tauri_plugin_http::init())
        .manage(tray::Background::default())
        .setup(|app| Ok(tray::create(app.handle())?))
        .on_window_event(tray::on_window_event)
        .run(tauri::generate_context!())
        .expect("error while running WireVault");
}
