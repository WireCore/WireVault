//! The desktop app's Rust side: window, tray and what the WebView cannot do.
//!
//! Names shared with the frontend, fixed once they exist:
//! - Commands are snake_case functions (`connect_server`), registered in [`run`].
//! - Events are `<area>://<event>` (`vault://lock`), as constants here.
//!
//! Commands:
//! - `connect_start(server) -> { server, insecure }`: checks the address,
//!   opens the loopback listener and the browser on `/connect-desktop`.
//! - `connect_wait() -> { code, verifier }`, `connect_cancel()`.
//! - `session_token(server) -> token | null` (rejects without a keyring),
//!   `session_store(token) -> stored`, `session_forget()`.
//! - `open_web_app(path)`: opens `<server><path>` of the connected server in
//!   the system browser; any other origin is refused (`address`).
//! - `auto_lock(minutes)`: 0 while locked or "only on quit", which also
//!   confirms a lock; `auto_lock_pending() -> bool`; `auto_lock_activity()`
//!   on every use of the app (`idle.rs`).
//! - `clipboard_copy(text)`: copies, cleared after 30 s if unchanged
//!   (`clipboard.rs`).
//! - `update_check() -> { enabled, reason, current, update: { version, notes }
//!   | null, failed }`; `update_install()` installs what the last check found and
//!   restarts (`update.rs`).
//! - `agent_enable(on)`, `agent_offer(keys)`, `agent_answer(requestId,
//!   decision, privateKey?)`, `agent_show()`; event `agent://request`: the
//!   SSH agent (`agent/`).
//! - `ipc_enable(on)`, `ipc_account(account)`, `ipc_answer(requestId,
//!   answer)`, `ipc_show()`; event `ipc://request`: the local socket for
//!   desktop integration (`ipc/`).
//! - `ipc_extension(on)`, `extension_forget(server, userId)`: the browser
//!   extension's ops on that socket and its pairing key (`ipc/extension.rs`);
//!   the same binary is the native messaging host (`native_messaging/`).
//! - `biometric_available()`, `biometric_status(server, userId)`,
//!   `biometric_enable(server, userId, stamp, accountKey)`,
//!   `biometric_unlock(server, userId, stamp) -> accountKey`,
//!   `biometric_disable(server, userId)`: unlocking with Windows Hello
//!   (`biometric/`).

mod agent;
mod biometric;
mod clipboard;
mod connect;
mod idle;
mod ipc;
mod listen;
mod lockwatch;
mod mcp_log;
mod native_messaging;
mod navigation;
mod notify;
mod secrets;
mod tray;
mod update;

/// The vault should lock (tray "Sperren", auto-lock, system lock or
/// suspend); the frontend locks and confirms with `auto_lock(0)`, else it
/// comes again on the next tick.
pub const EVENT_LOCK: &str = "vault://lock";

/// Host mode: a browser started this binary as its native messaging host.
/// Runs the relay and gives the exit code; `None` for a normal start. Must
/// run before [`run`]: no Tauri, no single-instance hand-over, no window.
pub fn native_host() -> Option<i32> {
    let args: Vec<_> = std::env::args_os().collect();
    native_messaging::is_host(&args).then(native_messaging::relay::run)
}

pub fn run() {
    let context = tauri::generate_context!();
    let builder = tauri::Builder::default()
        // First: a second start hands over to the running app and exits
        // before anything else starts.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tray::show_main(app)
        }))
        .plugin(tauri_plugin_http::init())
        // For Rust only (clipboard.rs): no capability grants its commands.
        .plugin(tauri_plugin_clipboard_manager::init())
        // For Rust only (notify.rs): no capability grants its commands.
        .plugin(tauri_plugin_notification::init())
        // Without its click script: the WebView may not call the opener; links
        // reach the navigation guard (navigation.rs), which opens them.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        );
    // One approval dialog at a time across the SSH agent and the socket.
    let dialogs = std::sync::Arc::new(listen::Queue::default());
    update::register(builder, &context.config().plugins)
        .manage(tray::Background::default())
        .manage(connect::Connection::default())
        .manage(idle::AutoLock::default())
        .manage(std::sync::Arc::new(agent::Agent::with_dialogs(
            dialogs.clone(),
        )))
        .manage(std::sync::Arc::new(ipc::Ipc::with_dialogs(dialogs)))
        .invoke_handler(tauri::generate_handler![
            connect::connect_start,
            connect::connect_wait,
            connect::connect_cancel,
            connect::session_token,
            connect::session_store,
            connect::session_forget,
            connect::open_web_app,
            tray::tray_texts,
            idle::auto_lock,
            idle::auto_lock_activity,
            idle::auto_lock_pending,
            clipboard::clipboard_copy,
            mcp_log::mcp_log,
            notify::notify,
            update::update_check,
            update::update_install,
            agent::agent_enable,
            agent::agent_offer,
            agent::agent_answer,
            agent::agent_show,
            ipc::ipc_enable,
            ipc::ipc_account,
            ipc::ipc_answer,
            ipc::ipc_show,
            ipc::ipc_extension,
            ipc::extension_forget,
            biometric::biometric_available,
            biometric::biometric_status,
            biometric::biometric_enable,
            biometric::biometric_unlock,
            biometric::biometric_disable,
        ])
        .setup(|app| {
            let main = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .cloned()
                .ok_or("no main window in tauri.conf.json")?;
            navigation::create_main(app.handle(), &main)?;
            idle::start(app.handle());
            Ok(tray::create(app.handle())?)
        })
        .on_window_event(tray::on_window_event)
        .run(context)
        .expect("error while running WireVault");
}
