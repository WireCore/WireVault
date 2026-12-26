//! Auto-update, checked and installed from Rust: the WebView needs no
//! updater permission.
//!
//! Off without a key: the committed `tauri.conf.json` has no
//! `plugins.updater`; the release build adds it with `tauri build --config`
//! (docs/releasing.md). The plugin refuses to start without a `pubkey` or
//! with a config it cannot read, which would end the app at every start; so
//! it is registered only when the build carries a key and a valid config.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tauri::utils::config::PluginConfig;
use tauri::{AppHandle, Builder, Manager, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};

/// How long a check may take: offline, the button answers after this.
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

/// The update the last check found; `update_install` installs it.
#[derive(Default)]
pub struct Found(Mutex<Option<Update>>);

impl Found {
    fn get(&self) -> MutexGuard<'_, Option<Update>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Why the updater is off: `"key"` without an update key (development),
/// `"config"` with a release config the plugin would refuse; `None` is on
/// (also the E2E build, `apps/desktop/e2e/updater.json`).
pub fn off(plugins: &PluginConfig) -> Option<&'static str> {
    let Some(updater) = plugins.0.get("updater") else {
        return Some("key");
    };
    let key = updater.get("pubkey").and_then(|key| key.as_str());
    if key.is_none_or(|key| key.trim().is_empty()) {
        return Some("key");
    }
    // The plugin's own reading, endpoint checks included.
    serde_json::from_value::<tauri_plugin_updater::Config>(updater.clone())
        .err()
        .map(|_| "config")
}

/// Adds the updater when the build carries a key and a valid config.
pub fn register<R: Runtime>(builder: Builder<R>, plugins: &PluginConfig) -> Builder<R> {
    let builder = builder.manage(Found::default());
    if off(plugins).is_none() {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    }
}

#[derive(Serialize)]
pub struct Status {
    enabled: bool,
    /// Why it is off (`off`).
    reason: Option<&'static str>,
    current: String,
    update: Option<Release>,
    /// The check failed (offline, 404, a broken `latest.json`).
    failed: bool,
}

#[derive(Serialize)]
pub struct Release {
    version: String,
    notes: Option<String>,
}

/// Checks the release's `latest.json`; whether a failure is shown is the
/// frontend's choice (only on "Nach Updates suchen").
#[tauri::command]
pub async fn update_check<R: Runtime>(app: AppHandle<R>) -> Status {
    let reason = off(&app.config().plugins);
    let mut status = Status {
        enabled: reason.is_none(),
        reason,
        current: app.package_info().version.to_string(),
        update: None,
        failed: false,
    };
    if !status.enabled {
        return status;
    }
    let checked = async {
        app.updater_builder()
            .timeout(CHECK_TIMEOUT)
            .build()?
            .check()
            .await
    };
    match checked.await {
        Ok(update) => {
            status.update = update.as_ref().map(|update| Release {
                version: update.version.clone(),
                notes: update.body.clone(),
            });
            *app.state::<Found>().get() = update;
        }
        Err(_) => status.failed = true,
    }
    status
}

/// Downloads what the last check found, installs it only if its signature
/// matches the built-in key, and restarts (Windows' installer restarts the
/// app itself).
#[tauri::command]
pub async fn update_install<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let update = app.state::<Found>().get().clone().ok_or("none")?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|_| "install")?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use serde_json::{Value, json};
    use tauri::Manager;
    use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    const ARTIFACT: &[u8] = b"WireVault 0.2.0, not a real build";

    /// A throwaway key pair made for this test run only; the base64 public
    /// key as `tauri signer generate` prints it.
    struct Key {
        public: String,
        secret: minisign::SecretKey,
    }

    fn key() -> Key {
        let pair = minisign::KeyPair::generate_unencrypted_keypair().unwrap();
        Key {
            public: STANDARD.encode(pair.pk.to_box().unwrap().to_string()),
            secret: pair.sk,
        }
    }

    /// The base64 signature file, as `tauri signer sign` writes it.
    fn sign(key: &Key, data: &[u8]) -> String {
        let signature = minisign::sign(None, &key.secret, data, None, None).unwrap();
        STANDARD.encode(signature.to_string())
    }

    /// `latest.json` as the release publishes it, for this platform.
    fn latest(base: &str, version: &str, signature: String) -> String {
        let os = if cfg!(target_os = "macos") {
            "darwin"
        } else {
            std::env::consts::OS
        };
        json!({
            "version": version,
            "notes": "Neu: Updates",
            "pub_date": "2026-12-13T00:00:00Z",
            "platforms": {
                format!("{os}-{}", std::env::consts::ARCH): {
                    "url": format!("{base}/wirevault.AppImage"),
                    "signature": signature,
                },
            },
        })
        .to_string()
    }

    /// Serves `/latest.json` and the artifact; anything else is a 404.
    async fn serve(listener: TcpListener, latest: String) {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut head = [0; 4096];
            let n = stream.read(&mut head).await.unwrap();
            let head = String::from_utf8_lossy(&head[..n]);
            let (status, body) = match head.split(' ').nth(1) {
                Some("/latest.json") => ("200 OK", latest.as_bytes()),
                Some("/wirevault.AppImage") => ("200 OK", ARTIFACT),
                _ => ("404 Not Found", &b""[..]),
            };
            let head = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            stream.write_all(head.as_bytes()).await.unwrap();
            stream.write_all(body).await.unwrap();
        }
    }

    /// A local update server announcing `version`, signed with `signer`.
    async fn server(version: &str, signer: &Key) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let latest = latest(&base, version, sign(signer, ARTIFACT));
        tokio::spawn(serve(listener, latest));
        base
    }

    /// The release build's `plugins.updater`, pointed at `endpoint`.
    fn updater(key: &Key, endpoint: String) -> Value {
        json!({
            "pubkey": key.public,
            "endpoints": [endpoint],
            "dangerousInsecureTransportProtocol": true,
        })
    }

    /// The app as `run` registers the updater; the mock is version 0.1.0.
    fn app(updater: Option<Value>) -> tauri::App<MockRuntime> {
        let mut context = mock_context(noop_assets());
        if let Some(updater) = updater {
            context
                .config_mut()
                .plugins
                .0
                .insert("updater".into(), updater);
        }
        let plugins = context.config().plugins.clone();
        register(mock_builder(), &plugins).build(context).unwrap()
    }

    fn plugins(updater: Value) -> PluginConfig {
        PluginConfig(HashMap::from([("updater".into(), updater)]))
    }

    #[test]
    fn only_a_build_with_a_public_key_and_a_valid_config_has_the_updater() {
        let committed: tauri::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(off(&committed.plugins), Some("key"));
        assert_eq!(off(&plugins(json!({ "pubkey": " " }))), Some("key"));
        assert_eq!(
            off(&plugins(json!({ "windows": { "installMode": "passive" } }))),
            Some("key")
        );
        assert_eq!(off(&plugins(json!({ "pubkey": "dW50cnVzdGVk" }))), None);
        // The release config as scripts/updater.mjs writes it.
        let release = json!({
            "pubkey": "dW50cnVzdGVk",
            "endpoints": ["https://github.com/WireCore/WireVault/releases/latest/download/latest.json"],
            "requireSignedVersion": true,
            "windows": { "installMode": "passive" },
        });
        assert_eq!(off(&plugins(release)), None);
        for broken in [
            json!({ "pubkey": "dW50cnVzdGVk", "endpoints": "https://example.com/latest.json" }),
            json!({ "pubkey": "dW50cnVzdGVk", "endpoints": ["not a url"] }),
            json!({ "pubkey": "dW50cnVzdGVk", "windows": { "installMode": "Passive" } }),
        ] {
            assert_eq!(off(&plugins(broken)), Some("config"));
        }
    }

    #[tokio::test]
    async fn a_broken_release_config_starts_with_the_updater_off_and_says_why() {
        let key = key();
        let app = app(Some(json!({
            "pubkey": key.public,
            "endpoints": "https://example.com/latest.json",
        })));
        let status = update_check(app.handle().clone()).await;
        assert!(!status.enabled && status.update.is_none());
        assert_eq!(status.reason, Some("config"));
        assert!(update_install(app.handle().clone()).await.is_err());

        // What the gate prevents: the plugin itself fails the app's start.
        let mut context = mock_context(noop_assets());
        context.config_mut().plugins.0.insert(
            "updater".into(),
            json!({ "pubkey": key.public, "endpoints": "https://example.com/latest.json" }),
        );
        let plugin = tauri_plugin_updater::Builder::new().build();
        assert!(mock_builder().plugin(plugin).build(context).is_err());
    }

    #[tokio::test]
    async fn without_a_key_the_updater_is_off_and_installs_nothing() {
        let app = app(None);
        let status = update_check(app.handle().clone()).await;
        assert!(!status.enabled && !status.failed && status.update.is_none());
        assert_eq!(status.reason, Some("key"));
        assert_eq!(status.current, "0.1.0");
        assert!(update_install(app.handle().clone()).await.is_err());
    }

    #[tokio::test]
    async fn a_newer_version_is_found_with_its_notes_and_its_artifact_verifies() {
        let key = key();
        let base = server("0.2.0", &key).await;
        let app = app(Some(updater(&key, format!("{base}/latest.json"))));

        let status = update_check(app.handle().clone()).await;
        assert!(status.enabled && !status.failed && status.reason.is_none());
        assert_eq!(status.current, "0.1.0");
        let release = status.update.unwrap();
        assert_eq!(release.version, "0.2.0");
        assert_eq!(release.notes.as_deref(), Some("Neu: Updates"));

        // Only the download: installing would replace the test binary.
        let found = app.state::<Found>().get().clone().unwrap();
        assert_eq!(found.download(|_, _| {}, || {}).await.unwrap(), ARTIFACT);
    }

    #[tokio::test]
    async fn the_same_version_is_no_update() {
        let key = key();
        let base = server("0.1.0", &key).await;
        let app = app(Some(updater(&key, format!("{base}/latest.json"))));
        let status = update_check(app.handle().clone()).await;
        assert!(status.enabled && !status.failed && status.update.is_none());
    }

    #[tokio::test]
    async fn an_artifact_signed_with_another_key_is_not_installed() {
        let (key, other) = (key(), key());
        let base = server("0.2.0", &other).await;
        let app = app(Some(updater(&key, format!("{base}/latest.json"))));

        let status = update_check(app.handle().clone()).await;
        assert_eq!(status.update.unwrap().version, "0.2.0");
        let found = app.state::<Found>().get().clone().unwrap();
        assert!(matches!(
            found.download(|_, _| {}, || {}).await,
            Err(tauri_plugin_updater::Error::Minisign(_))
        ));
        // The signature is checked before anything is installed.
        assert_eq!(
            update_install(app.handle().clone()).await,
            Err("install".into())
        );
    }

    #[tokio::test]
    async fn an_unreachable_server_or_a_missing_latest_json_fails_the_check() {
        let key = key();
        let base = server("0.2.0", &key).await;
        // Bound, then closed again: nothing listens there.
        let closed = {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            format!("http://{}/latest.json", listener.local_addr().unwrap())
        };
        for endpoint in [format!("{base}/missing.json"), closed] {
            let app = app(Some(updater(&key, endpoint)));
            let status = update_check(app.handle().clone()).await;
            assert!(status.enabled && status.failed && status.update.is_none());
        }
    }
}
