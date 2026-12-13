// No console window beside the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // The browser's native messaging host: before Tauri and its
    // single-instance hand-over, so it shows no window and wakes none.
    if let Some(code) = wirevault_desktop_lib::native_host() {
        std::process::exit(code);
    }
    wirevault_desktop_lib::run()
}
