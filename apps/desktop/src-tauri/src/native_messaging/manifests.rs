//! The host manifests that tell Chrome, Chromium, Edge and Firefox where the
//! host `com.wirecore.wirevault` is (this binary) and which extensions may
//! start it: only [`CHROMIUM_IDS`] and [`FIREFOX_IDS`], in debug builds also
//! [`DEV_CHROMIUM_ID`].
//!
//! - Linux: `~/.config/{google-chrome,chromium,microsoft-edge}/NativeMessagingHosts/`
//!   and `~/.mozilla/native-messaging-hosts/`;
//! - macOS: `~/Library/Application Support/{Google/Chrome,Chromium,Microsoft
//!   Edge,Mozilla}/NativeMessagingHosts/`;
//!   on both only for browsers whose folder exists;
//! - Windows: the files under `%LOCALAPPDATA%\com.wirecore.wirevault\
//!   native-messaging\`, and per browser the key
//!   `HKCU\Software\…\NativeMessagingHosts\com.wirecore.wirevault` with the
//!   file as its default value.
//!
//! Written when the user switches on "Mit der Browser-Extension
//! zusammenarbeiten" (and again at every start with it on, so a moved binary
//! is found). Switching off leaves them: the host then finds no socket and
//! ends, and the extension stays as without the app.

use std::io;
use std::path::{Path, PathBuf};

use super::HOST;

/// Chromium extension ids: the Chrome Web Store and Edge Add-ons ids, added
/// here once the stores assigned them (docs/releasing.md); none yet.
pub const CHROMIUM_IDS: &[&str] = &[];
/// The id of the public `key` in `apps/extension/wxt.config.ts`: anyone can
/// load an extension with it, so only debug builds (dev and e2e) allow it.
pub const DEV_CHROMIUM_ID: &str = "ajipnaobnafjlgdloanihggglndkaled";

/// The Chromium ids this build allows.
fn chromium_ids(debug: bool) -> Vec<&'static str> {
    let mut ids = CHROMIUM_IDS.to_vec();
    if debug {
        ids.push(DEV_CHROMIUM_ID);
    }
    ids
}
/// Firefox add-on ids (`browser_specific_settings.gecko.id`).
pub const FIREFOX_IDS: &[&str] = &["wirevault@wirecore.net"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Os {
    Linux,
    Mac,
    Windows,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Manifest {
    pub file: PathBuf,
    /// Linux and macOS: written only if this browser folder exists.
    pub browser: Option<PathBuf>,
    /// Windows: the `HKCU` key whose default value names `file`.
    pub registry: Option<String>,
    pub json: String,
}

struct Browser {
    linux: &'static str,
    macos: &'static str,
    windows: &'static str,
    firefox: bool,
}

const BROWSERS: [Browser; 4] = [
    Browser {
        linux: ".config/google-chrome",
        macos: "Library/Application Support/Google/Chrome",
        windows: r"Software\Google\Chrome",
        firefox: false,
    },
    Browser {
        linux: ".config/chromium",
        macos: "Library/Application Support/Chromium",
        windows: r"Software\Chromium",
        firefox: false,
    },
    Browser {
        linux: ".config/microsoft-edge",
        macos: "Library/Application Support/Microsoft Edge",
        windows: r"Software\Microsoft\Edge",
        firefox: false,
    },
    Browser {
        linux: ".mozilla",
        macos: "Library/Application Support/Mozilla",
        windows: r"Software\Mozilla",
        firefox: true,
    },
];

/// The manifest for Firefox or the Chromium browsers.
pub fn json(exe: &Path, firefox: bool) -> String {
    let mut manifest = serde_json::json!({
        "name": HOST,
        "description": "WireVault",
        "path": exe,
        "type": "stdio",
    });
    if firefox {
        manifest["allowed_extensions"] = FIREFOX_IDS.into();
    } else {
        let origins: Vec<String> = chromium_ids(cfg!(debug_assertions))
            .iter()
            .map(|id| format!("chrome-extension://{id}/"))
            .collect();
        manifest["allowed_origins"] = origins.into();
    }
    serde_json::to_string_pretty(&manifest).expect("serializable")
}

/// Where the manifests go: `home` for Linux and macOS, `data` (the app's
/// local data folder) for Windows.
pub fn plan(os: Os, home: &Path, data: &Path, exe: &Path) -> Vec<Manifest> {
    let name = format!("{HOST}.json");
    BROWSERS
        .iter()
        .map(|b| {
            let json = json(exe, b.firefox);
            match os {
                Os::Windows => Manifest {
                    file: data
                        .join("native-messaging")
                        .join(if b.firefox { "firefox" } else { "chromium" })
                        .join(&name),
                    browser: None,
                    registry: Some(format!(r"{}\NativeMessagingHosts\{HOST}", b.windows)),
                    json,
                },
                Os::Linux | Os::Mac => {
                    let dir = home.join(if os == Os::Linux { b.linux } else { b.macos });
                    let hosts = if b.firefox && os == Os::Linux {
                        "native-messaging-hosts"
                    } else {
                        "NativeMessagingHosts"
                    };
                    Manifest {
                        file: dir.join(hosts).join(&name),
                        browser: Some(dir),
                        registry: None,
                        json,
                    }
                }
            }
        })
        .collect()
}

/// Writes the manifests (skipping browsers that are not there) and sets the
/// registry keys through `set_key(key, file)`; how many were written.
pub fn write(
    manifests: &[Manifest],
    mut set_key: impl FnMut(&str, &Path) -> io::Result<()>,
) -> io::Result<usize> {
    let mut written = 0;
    for manifest in manifests {
        if manifest.browser.as_ref().is_some_and(|dir| !dir.is_dir()) {
            continue;
        }
        if let Some(dir) = manifest.file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(&manifest.file, &manifest.json)?;
        if let Some(key) = &manifest.registry {
            set_key(key, &manifest.file)?;
        }
        written += 1;
    }
    Ok(written)
}

/// This binary: on Linux the AppImage itself (its mount changes per start).
fn exe() -> io::Result<PathBuf> {
    match std::env::var_os("APPIMAGE") {
        Some(image) => Ok(image.into()),
        None => std::env::current_exe(),
    }
}

/// Registers this binary with the browsers of the current user.
pub fn install() -> Result<(), String> {
    let exe = exe().map_err(|e| e.to_string())?;
    let var = |name| {
        std::env::var_os(name)
            .map(PathBuf::from)
            .unwrap_or_default()
    };
    let (os, home, data) = if cfg!(windows) {
        (
            Os::Windows,
            PathBuf::new(),
            var("LOCALAPPDATA").join("com.wirecore.wirevault"),
        )
    } else if cfg!(target_os = "macos") {
        (Os::Mac, var("HOME"), PathBuf::new())
    } else {
        (Os::Linux, var("HOME"), PathBuf::new())
    };
    if !home.is_absolute() && !data.is_absolute() {
        return Err("no home folder".into());
    }
    write(&plan(os, &home, &data, &exe), set_default)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// `HKCU\<key>` with `file` as its default value (`REG_SZ`).
#[cfg(windows)]
fn set_default(key: &str, file: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, REG_SZ, RegSetKeyValueW};
    let wide = |s: &std::ffi::OsStr| s.encode_wide().chain([0]).collect::<Vec<u16>>();
    let (key, value) = (wide(key.as_ref()), wide(file.as_os_str()));
    // SAFETY: both are NUL-terminated UTF-16 buffers that outlive the call;
    // the size is the value's in bytes, its NUL included.
    let status = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            std::ptr::null(),
            REG_SZ,
            value.as_ptr().cast(),
            (value.len() * 2) as u32,
        )
    };
    match status {
        0 => Ok(()),
        error => Err(io::Error::from_raw_os_error(error as i32)),
    }
}

#[cfg(not(windows))]
fn set_default(_key: &str, _file: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn exe() -> PathBuf {
        PathBuf::from("/opt/WireVault/wirevault")
    }

    #[test]
    fn the_manifests_allow_only_the_configured_extensions() {
        let chromium: Value = serde_json::from_str(&json(&exe(), false)).unwrap();
        assert_eq!(
            chromium,
            json!({
                "name": "com.wirecore.wirevault",
                "description": "WireVault",
                "path": "/opt/WireVault/wirevault",
                "type": "stdio",
                "allowed_origins": ["chrome-extension://ajipnaobnafjlgdloanihggglndkaled/"],
            })
        );
        let firefox: Value = serde_json::from_str(&json(&exe(), true)).unwrap();
        assert_eq!(
            firefox,
            json!({
                "name": "com.wirecore.wirevault",
                "description": "WireVault",
                "path": "/opt/WireVault/wirevault",
                "type": "stdio",
                "allowed_extensions": ["wirevault@wirecore.net"],
            })
        );
    }

    #[test]
    fn only_debug_builds_allow_the_development_id() {
        assert!(!chromium_ids(false).contains(&DEV_CHROMIUM_ID));
        assert_eq!(chromium_ids(false), CHROMIUM_IDS);
        assert!(chromium_ids(true).contains(&DEV_CHROMIUM_ID));
        // These tests are a debug build.
        assert!(json(&exe(), false).contains(DEV_CHROMIUM_ID));
    }

    #[test]
    fn where_each_os_reads_them() {
        let home = Path::new("/home/ann");
        let files = |os, home: &Path, data: &Path| -> Vec<(PathBuf, Option<String>)> {
            plan(os, home, data, &exe())
                .into_iter()
                .map(|m| (m.file, m.registry))
                .collect()
        };
        let name = "com.wirecore.wirevault.json";
        assert_eq!(
            files(Os::Linux, home, Path::new("")),
            [
                (
                    home.join(".config/google-chrome/NativeMessagingHosts")
                        .join(name),
                    None
                ),
                (
                    home.join(".config/chromium/NativeMessagingHosts")
                        .join(name),
                    None
                ),
                (
                    home.join(".config/microsoft-edge/NativeMessagingHosts")
                        .join(name),
                    None
                ),
                (
                    home.join(".mozilla/native-messaging-hosts").join(name),
                    None
                ),
            ]
        );
        let mac = Path::new("/Users/ann");
        let support = mac.join("Library/Application Support");
        assert_eq!(
            files(Os::Mac, mac, Path::new("")),
            [
                (
                    support
                        .join("Google/Chrome/NativeMessagingHosts")
                        .join(name),
                    None
                ),
                (
                    support.join("Chromium/NativeMessagingHosts").join(name),
                    None
                ),
                (
                    support
                        .join("Microsoft Edge/NativeMessagingHosts")
                        .join(name),
                    None
                ),
                (
                    support.join("Mozilla/NativeMessagingHosts").join(name),
                    None
                ),
            ]
        );
        let data = Path::new("/data");
        let key = |browser: &str| {
            Some(format!(
                r"Software\{browser}\NativeMessagingHosts\com.wirecore.wirevault"
            ))
        };
        let chromium = data.join("native-messaging/chromium").join(name);
        assert_eq!(
            files(Os::Windows, Path::new(""), data),
            [
                (chromium.clone(), key("Google\\Chrome")),
                (chromium.clone(), key("Chromium")),
                (chromium, key("Microsoft\\Edge")),
                (
                    data.join("native-messaging/firefox").join(name),
                    key("Mozilla")
                ),
            ]
        );
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wv-nm-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn only_installed_browsers_get_one_and_windows_gets_its_keys() {
        let home = temp("home");
        std::fs::create_dir_all(home.join(".mozilla")).unwrap();
        std::fs::create_dir_all(home.join(".config/google-chrome")).unwrap();
        let mut keys = Vec::new();
        let written = write(&plan(Os::Linux, &home, Path::new(""), &exe()), |k, _| {
            keys.push(k.to_owned());
            Ok(())
        })
        .unwrap();
        assert_eq!(written, 2);
        assert!(keys.is_empty());
        let firefox = home.join(".mozilla/native-messaging-hosts/com.wirecore.wirevault.json");
        let found: Value =
            serde_json::from_str(&std::fs::read_to_string(firefox).unwrap()).unwrap();
        assert_eq!(
            found["allowed_extensions"],
            json!(["wirevault@wirecore.net"])
        );
        assert!(
            home.join(".config/google-chrome/NativeMessagingHosts/com.wirecore.wirevault.json")
                .is_file()
        );
        assert!(
            !home.join(".config/chromium").exists(),
            "no folder made for a missing browser"
        );

        let data = temp("data");
        let mut keys = Vec::new();
        let written = write(
            &plan(Os::Windows, Path::new(""), &data, &exe()),
            |k, file| {
                keys.push((k.to_owned(), file.to_owned()));
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(written, 4);
        assert_eq!(keys.len(), 4);
        assert!(keys.iter().all(|(_, file)| file.is_file()));
        std::fs::remove_dir_all(home).unwrap();
        std::fs::remove_dir_all(data).unwrap();
    }
}
