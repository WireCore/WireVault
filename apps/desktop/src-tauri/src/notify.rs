//! The daily reminder (`notify`, from `reminders.ts`): one system
//! notification. The text is counts only; the page decides when to show it.

use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

#[tauri::command]
pub fn notify(app: AppHandle, title: String, body: String) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|_| "notification".to_string())
}
