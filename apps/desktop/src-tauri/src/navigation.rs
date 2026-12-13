//! Keeps the main window on the app's own pages. A link to another
//! website (a note's URL, a WireCloud link) would otherwise turn the window
//! into that site until a restart: http(s) targets open in the system
//! browser instead, anything else is refused. New windows likewise.

use tauri::utils::config::WindowConfig;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Runtime, WebviewWindowBuilder};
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
/// by scheme, host and port: `tauri://` has no web origin to compare.
pub fn decide(app: &Url, target: &Url) -> Navigation {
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
    let (navigating, opening) = (app.clone(), app.clone());
    let new_window_origin = origin.clone();
    WebviewWindowBuilder::from_config(app, config)?
        .on_navigation(move |url| follow(&navigating, &origin, url))
        .on_new_window(move |url, _| {
            // Never a second window, not even of the app's own pages.
            if decide(&new_window_origin, &url) == Navigation::Browser {
                let _ = opening.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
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
