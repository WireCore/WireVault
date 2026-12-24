//! Keeps the main window on the app's own pages. A link to another
//! website (a note's URL, a WireCloud link) would otherwise turn the window
//! into that site until a restart: http(s) targets open in the system
//! browser instead, anything else is refused. New windows likewise. The
//! app's own downloads (export, SSH key: `blob:` URLs of its pages) are
//! saved to the Downloads folder under a name every system accepts, never
//! over an existing file. On Windows they carry the Mark-of-the-Web, as
//! attachments and Sends come from other people.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use tauri::utils::config::WindowConfig;
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{AppHandle, Manager, Runtime, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;
use url::Url;

#[derive(Debug, PartialEq, Eq)]
pub enum Navigation {
    Stay,
    Browser,
    Refuse,
}

/// Where the app's pages come from, as Tauri serves them: the dev server
/// (`devUrl`) in development, otherwise its protocol, `tauri://localhost`,
/// on Windows `http(s)://tauri.localhost` (the window's `useHttpsScheme`).
pub fn app_origin(dev_url: Option<&Url>, dev: bool, windows: bool, https: bool) -> Url {
    if let (true, Some(url)) = (dev, dev_url) {
        return url.clone();
    }
    let origin = match (windows, https) {
        (false, _) => "tauri://localhost",
        (true, false) => "http://tauri.localhost",
        (true, true) => "https://tauri.localhost",
    };
    Url::parse(origin).expect("valid origin")
}

/// What happens to a navigation of the main window to `target`. Compared
/// by scheme, host and port: `tauri://` has no web origin to compare. A
/// `blob:` URL (the app's own downloads: export, SSH key) counts as its
/// inner URL, but never goes to the browser.
pub fn decide(app: &Url, target: &Url) -> Navigation {
    if target.scheme() == "blob" {
        return match Url::parse(target.path()) {
            Ok(inner) if inner.scheme() != "blob" && decide(app, &inner) == Navigation::Stay => {
                Navigation::Stay
            }
            _ => Navigation::Refuse,
        };
    }
    if target.scheme() == app.scheme()
        && target.host_str() == app.host_str()
        && target.port_or_known_default() == app.port_or_known_default()
    {
        Navigation::Stay
    } else if matches!(target.scheme(), "http" | "https") {
        Navigation::Browser
    } else {
        Navigation::Refuse
    }
}

/// A download the app's own page started (a `blob:` of its origin).
pub fn own_download(app: &Url, target: &Url) -> bool {
    target.scheme() == "blob" && decide(app, target) == Navigation::Stay
}

/// Longest file name kept, in UTF-8 bytes (never fewer than UTF-16 units,
/// so both Windows' 255 units and Linux' 255 bytes hold), and ` (n)` may
/// still be added.
const MAX_NAME: usize = 200;

/// Device names Windows reserves, with or without an extension.
const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "COM0", "COM1", "COM2", "COM3", "COM4",
    "COM5", "COM6", "COM7", "COM8", "COM9", "COM¹", "COM²", "COM³", "LPT0", "LPT1", "LPT2", "LPT3",
    "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "LPT¹", "LPT²", "LPT³",
];

/// A name every system saves as given (names come from item titles and
/// from other people's files): bidi controls and zero-width characters go
/// (`a\u{202E}fdp.exe` would show as `aexe.pdf`), `<>:"/\|?*` and control
/// characters become `_` (a `:` would write an alternate data stream on
/// NTFS), a trailing dot or space goes, a reserved
/// device name gets a leading `_`, and a long base name is cut to
/// [`MAX_NAME`] with its extension kept. Empty becomes `download`.
fn safe_name(name: &str) -> String {
    let name: String = name
        .chars()
        .filter(|c| {
            !matches!(c, '\u{061C}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}'
                | '\u{2060}'..='\u{2069}' | '\u{FEFF}')
        })
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let units = |s: &str| s.len();
    let mut name = name.trim_end_matches(['.', ' ']).to_string();
    if units(&name) > MAX_NAME {
        let (base, ext) = match name.find('.') {
            Some(dot) if units(&name[dot..]) < MAX_NAME / 2 => name.split_at(dot),
            _ => (name.as_str(), ""),
        };
        let room = MAX_NAME - units(ext);
        let mut used = 0;
        let base: String = base
            .chars()
            .take_while(|c| {
                used += c.len_utf8();
                used <= room
            })
            .collect();
        name = format!("{}{ext}", base.trim_end_matches(['.', ' ']));
    }
    let stem = name.split('.').next().unwrap_or_default().trim_end();
    if RESERVED.iter().any(|r| r.eq_ignore_ascii_case(stem)) {
        name.insert(0, '_');
    }
    if name.is_empty() {
        name = "download".into();
    }
    name
}

/// `<dir>/<name>`, or `<base> (n)<ext>` if that exists (`ext` from the
/// first dot, so `.wvx.json` stays whole). Never an existing file. The name
/// is made safe first ([`safe_name`]).
pub fn download_path(dir: &Path, name: Option<&OsStr>) -> PathBuf {
    let name = safe_name(&name.map_or("download".into(), |n| n.to_string_lossy()));
    let (base, ext) = match name.split_once('.') {
        Some((base, ext)) if !base.is_empty() => (base.to_string(), format!(".{ext}")),
        _ => (name.clone(), String::new()),
    };
    let mut path = dir.join(&name);
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("{base} ({n}){ext}"));
        n += 1;
    }
    path
}

/// Marks a downloaded file as coming from the internet (`ZoneId=3` in its
/// `Zone.Identifier` stream), so Windows warns before it runs.
#[cfg_attr(not(windows), allow(dead_code))]
fn mark_of_the_web(path: &Path) -> std::io::Result<()> {
    let mut stream = path.as_os_str().to_owned();
    stream.push(":Zone.Identifier");
    std::fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n")
}

/// The user's Downloads folder; `~/Downloads` where the system names none.
fn downloads_dir<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let paths = app.path();
    let dir = paths
        .download_dir()
        .or_else(|_| paths.home_dir().map(|home| home.join("Downloads")))
        .ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

/// Whether the window may follow; a foreign web page opens in the browser.
fn follow<R: Runtime>(app: &AppHandle<R>, origin: &Url, target: &Url) -> bool {
    match decide(origin, target) {
        Navigation::Stay => true,
        Navigation::Browser => {
            let _ = app.opener().open_url(target.as_str(), None::<&str>);
            false
        }
        Navigation::Refuse => false,
    }
}

/// Builds the main window from its config (`create: false` there) with the
/// navigation and new-window guards.
pub fn create_main<R: Runtime>(app: &AppHandle<R>, config: &WindowConfig) -> tauri::Result<()> {
    let origin = app_origin(
        app.config().build.dev_url.as_ref(),
        tauri::is_dev(),
        cfg!(windows),
        config.use_https_scheme,
    );
    let (navigating, opening, saving) = (app.clone(), app.clone(), app.clone());
    let (new_window_origin, download_origin) = (origin.clone(), origin.clone());
    WebviewWindowBuilder::from_config(app, config)?
        .on_navigation(move |url| follow(&navigating, &origin, url))
        .on_new_window(move |url, _| {
            // Never a second window, not even of the app's own pages.
            if decide(&new_window_origin, &url) == Navigation::Browser {
                let _ = opening.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_, event| match event {
            DownloadEvent::Requested { url, destination } => {
                if !own_download(&download_origin, &url) {
                    return false;
                }
                let Some(dir) = downloads_dir(&saving) else {
                    return false;
                };
                *destination = download_path(&dir, destination.file_name());
                true
            }
            #[cfg(windows)]
            DownloadEvent::Finished {
                path: Some(path),
                success: true,
                ..
            } => {
                let _ = mark_of_the_web(&path);
                true
            }
            _ => true,
        })
        .build()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn the_app_s_origin_comes_from_the_config_and_the_platform() {
        let dev = Some(url("http://localhost:1420"));
        assert_eq!(
            app_origin(dev.as_ref(), true, false, false),
            url("http://localhost:1420")
        );
        assert_eq!(
            app_origin(dev.as_ref(), false, false, false),
            url("tauri://localhost")
        );
        assert_eq!(
            app_origin(None, false, true, false),
            url("http://tauri.localhost")
        );
        assert_eq!(
            app_origin(None, false, true, true),
            url("https://tauri.localhost")
        );
    }

    #[test]
    fn the_app_s_own_pages_stay_in_the_window() {
        let app = url("tauri://localhost");
        for target in ["tauri://localhost", "tauri://localhost/index.html#/items/1"] {
            assert_eq!(decide(&app, &url(target)), Navigation::Stay, "{target}");
        }
        let dev = url("http://localhost:1420");
        assert_eq!(
            decide(&dev, &url("http://localhost:1420/#/settings")),
            Navigation::Stay
        );
        let windows = url("http://tauri.localhost");
        assert_eq!(
            decide(&windows, &url("http://tauri.localhost/index.html")),
            Navigation::Stay
        );
    }

    #[test]
    fn foreign_web_pages_go_to_the_browser() {
        let app = url("tauri://localhost");
        for target in [
            "https://evil.example/login",
            "http://example.com",
            "https://vault.example/settings",
            "http://localhost:1420/",
            "https://tauri.localhost/",
            "http://localhost/",
        ] {
            assert_eq!(decide(&app, &url(target)), Navigation::Browser, "{target}");
        }
        // Another port of the dev server's host is another origin.
        let dev = url("http://localhost:1420");
        assert_eq!(
            decide(&dev, &url("http://localhost:8080/")),
            Navigation::Browser
        );
    }

    #[test]
    fn the_app_s_own_downloads_stay_others_are_refused() {
        let app = url("tauri://localhost");
        assert_eq!(
            decide(&app, &url("blob:tauri://localhost/5f0c")),
            Navigation::Stay
        );
        for target in [
            "blob:https://evil.example/5f0c",
            "blob:tauri://evil/5f0c",
            "blob:blob:tauri://localhost/5f0c",
            "blob:null/5f0c",
        ] {
            assert_eq!(decide(&app, &url(target)), Navigation::Refuse, "{target}");
        }
        let windows = url("http://tauri.localhost");
        assert_eq!(
            decide(&windows, &url("blob:http://tauri.localhost/5f0c")),
            Navigation::Stay
        );
    }

    #[test]
    fn only_the_app_s_own_blob_downloads_are_saved() {
        let app = url("tauri://localhost");
        assert!(own_download(&app, &url("blob:tauri://localhost/5f0c")));
        for target in [
            "blob:https://evil.example/5f0c",
            "https://evil.example/file.zip",
            "tauri://localhost/index.html",
            "data:text/plain,x",
        ] {
            assert!(!own_download(&app, &url(target)), "{target}");
        }
    }

    #[test]
    fn a_download_never_overwrites_and_stays_in_its_folder() {
        let dir = std::env::temp_dir().join(format!("wirevault-dl-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = download_path(&dir, Some(std::ffi::OsStr::new("Deploy-Key.pub")));
        assert_eq!(first, dir.join("Deploy-Key.pub"));
        std::fs::write(&first, "1").unwrap();
        let second = download_path(&dir, Some(std::ffi::OsStr::new("Deploy-Key.pub")));
        assert_eq!(second, dir.join("Deploy-Key (1).pub"));
        std::fs::write(&second, "2").unwrap();
        assert_eq!(
            download_path(&dir, Some(std::ffi::OsStr::new("Deploy-Key.pub"))),
            dir.join("Deploy-Key (2).pub")
        );
        // Double extensions stay together; a name without one gets the number.
        std::fs::write(dir.join("wirevault-export.wvx.json"), "x").unwrap();
        assert_eq!(
            download_path(
                &dir,
                Some(std::ffi::OsStr::new("wirevault-export.wvx.json"))
            ),
            dir.join("wirevault-export (1).wvx.json")
        );
        assert_eq!(download_path(&dir, None), dir.join("download"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn download_names_are_safe_on_windows() {
        for (given, safe) in [
            ("Deploy-Key.pub", "Deploy-Key.pub"),
            ("CON", "_CON"),
            ("nul.txt", "_nul.txt"),
            ("Com1.pub", "_Com1.pub"),
            ("LPT9 .pub", "_LPT9 .pub"),
            ("COM²", "_COM²"),
            ("CONSOLE.pub", "CONSOLE.pub"),
            ("key.pub. . ", "key.pub"),
            ("a:b.pub", "a_b.pub"),
            ("x.pub:hidden", "x.pub_hidden"),
            (r#"a<b>c"d/e\f|g?h*i.pub"#, "a_b_c_d_e_f_g_h_i.pub"),
            ("tab\tnew\nline", "tab_new_line"),
            ("...", "download"),
            ("..", "download"),
            ("", "download"),
            ("rechnung\u{202E}fdp.exe", "rechnungfdp.exe"),
            ("a\u{200B}b\u{FEFF}c\u{2066}d\u{061C}.txt", "abcd.txt"),
            ("c1\u{009B}x", "c1_x"),
            ("a/b\\c", "a_b_c"),
        ] {
            assert_eq!(safe_name(given), safe, "{given:?}");
        }
        // A long base is cut, its extension kept; a long extension is cut
        // as part of the name. Counted in UTF-8 bytes, which is never less
        // than the UTF-16 units Windows counts.
        let long = format!("{}.wvx.json", "k".repeat(300));
        let cut = safe_name(&long);
        assert_eq!(cut, format!("{}.wvx.json", "k".repeat(MAX_NAME - 9)));
        let wide = safe_name(&"😀".repeat(150));
        assert_eq!(wide.len(), MAX_NAME);
        let accents = safe_name(&format!("{}.pdf", "é".repeat(300)));
        assert!(accents.len() <= MAX_NAME && accents.ends_with("é.pdf"));
        let ext = safe_name(&format!("a.{}", "e".repeat(300)));
        assert_eq!(ext.len(), MAX_NAME);
        assert!(ext.starts_with("a.e"));
        let dir = std::env::temp_dir();
        assert_eq!(
            download_path(&dir, Some(std::ffi::OsStr::new("aux.json"))),
            dir.join("_aux.json")
        );
    }

    #[test]
    fn a_download_gets_the_mark_of_the_web() {
        let file = std::env::temp_dir().join(format!("wirevault-motw-{}.exe", std::process::id()));
        std::fs::write(&file, "x").unwrap();
        mark_of_the_web(&file).unwrap();
        // An alternate data stream on NTFS, a sibling file elsewhere.
        let stream = format!("{}:Zone.Identifier", file.display());
        assert_eq!(
            std::fs::read_to_string(&stream).unwrap(),
            "[ZoneTransfer]\r\nZoneId=3\r\n"
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "x");
        let _ = std::fs::remove_file(&stream);
        std::fs::remove_file(&file).unwrap();
    }

    #[test]
    fn look_alike_hosts_are_not_the_app() {
        let app = url("tauri://localhost");
        assert_eq!(
            decide(&app, &url("tauri://localhost.evil/")),
            Navigation::Refuse
        );
        let windows = url("http://tauri.localhost");
        assert_ne!(
            decide(&windows, &url("http://tauri.localhost@evil/")),
            Navigation::Stay
        );
        assert_ne!(
            decide(&windows, &url("http://tauri.localhost.evil/")),
            Navigation::Stay
        );
    }

    #[test]
    fn other_schemes_are_refused() {
        let app = url("tauri://localhost");
        for target in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<p>x</p>",
            "about:blank",
            "ssh://host",
            "tauri://evil",
        ] {
            assert_eq!(decide(&app, &url(target)), Navigation::Refuse, "{target}");
        }
    }
}
