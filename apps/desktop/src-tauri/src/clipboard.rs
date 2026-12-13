//! Copies from the app (`clipboard_copy`, from `navigator.clipboard`): written
//! as secrets, which clipboard managers and the Windows clipboard history
//! leave out, and cleared after 30 s if the clipboard still holds the copy.
//! Only its hash waits that long.

use std::time::Duration;

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Runtime};
use tauri_plugin_clipboard_manager::ClipboardExt;

const CLEAR_AFTER: Duration = Duration::from_secs(30);

/// What clearing needs of a clipboard.
trait Clipboard {
    /// The text it holds; `None` if it holds none (or cannot be read).
    fn read(&self) -> Option<String>;
    fn empty(&self);
}

impl<R: Runtime> Clipboard for tauri_plugin_clipboard_manager::Clipboard<R> {
    fn read(&self) -> Option<String> {
        self.read_text().ok()
    }
    fn empty(&self) {
        let _ = self.clear();
    }
}

/// Empties `clipboard` if it holds the text whose hash is `copied`; another
/// copy since then stays.
fn clear_if_unchanged(clipboard: &impl Clipboard, copied: &[u8]) {
    if clipboard
        .read()
        .is_some_and(|text| Sha256::digest(text).as_slice() == copied)
    {
        clipboard.empty();
    }
}

#[tauri::command]
pub fn clipboard_copy(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard()
        .write_secret(text.as_str())
        .map_err(|_| "clipboard")?;
    let copied = Sha256::digest(&text);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(CLEAR_AFTER).await;
        clear_if_unchanged(app.clipboard(), &copied);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Fake(RefCell<Option<String>>);
    impl Clipboard for Fake {
        fn read(&self) -> Option<String> {
            self.0.borrow().clone()
        }
        fn empty(&self) {
            *self.0.borrow_mut() = Some(String::new());
        }
    }
    const fn holding(text: Option<String>) -> Fake {
        Fake(RefCell::new(text))
    }

    #[test]
    fn the_copy_is_cleared_only_while_the_clipboard_still_holds_it() {
        let copied = Sha256::digest("s3cret");
        let clipboard = holding(Some("s3cret".into()));
        clear_if_unchanged(&clipboard, &copied);
        assert_eq!(clipboard.read().as_deref(), Some(""));

        // Something else was copied meanwhile, or nothing readable is there.
        for other in [Some("s3cret ".to_string()), Some("other".into()), None] {
            let clipboard = holding(other.clone());
            clear_if_unchanged(&clipboard, &copied);
            assert_eq!(clipboard.read(), other);
        }
    }
}
