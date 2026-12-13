//! The native messaging host `com.wirecore.wirevault`: the browser starts
//! this very binary with the extension's origin (Chrome, Edge) or the
//! manifest path and the add-on id (Firefox). It then runs before Tauri,
//! the single-instance plugin and any window: a relay between the browser's
//! stdio and the app's local socket (`relay.rs`), for `hello` and the
//! `extension.*` ops only. Without the running app it ends at once and the
//! extension unlocks with its password as before.
//!
//! `manifests.rs` registers the host with the browsers when the user
//! switches on "Mit der Browser-Extension zusammenarbeiten".

pub mod manifests;
pub mod relay;

use std::ffi::OsString;

pub const HOST: &str = "com.wirecore.wirevault";

/// Whether the arguments are a browser's start of the host.
pub fn is_host(args: &[OsString]) -> bool {
    let manifest = format!("{HOST}.json");
    // Chrome and Edge: the extension's origin (on Windows a window handle
    // after it). Firefox: the path of our manifest, then the add-on id.
    args.iter()
        .skip(1)
        .any(|arg| arg.to_string_lossy().starts_with("chrome-extension://"))
        || args
            .get(1)
            .is_some_and(|arg| arg.to_string_lossy().rsplit(['/', '\\']).next() == Some(&*manifest))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<OsString> {
        list.iter().map(OsString::from).collect()
    }

    #[test]
    fn the_browsers_start_the_host_and_nothing_else_does() {
        for host in [
            // Chrome and Edge on Linux and macOS.
            &[
                "/opt/WireVault/wirevault",
                "chrome-extension://ajipnaobnafjlgdloanihggglndkaled/",
            ][..],
            // On Windows with the window handle.
            &[
                r"C:\Program Files\WireVault\wirevault.exe",
                "chrome-extension://ajipnaobnafjlgdloanihggglndkaled/",
                "--parent-window=0",
            ],
            // Firefox: the manifest and the add-on id.
            &[
                "/usr/bin/wirevault",
                "/home/ann/.mozilla/native-messaging-hosts/com.wirecore.wirevault.json",
                "wirevault@wirecore.net",
            ],
            &[
                r"C:\WireVault\wirevault.exe",
                r"C:\Users\ann\AppData\Local\com.wirecore.wirevault\native-messaging\firefox\com.wirecore.wirevault.json",
                "wirevault@wirecore.net",
            ],
        ] {
            assert!(is_host(&args(host)), "{host:?}");
        }
        for app in [
            &["/usr/bin/wirevault"][..],
            &["/usr/bin/wirevault", "--minimized"],
            &["/usr/bin/wirevault", "https://vault.example"],
            &["/usr/bin/wirevault", "/tmp/some.json"],
        ] {
            assert!(!is_host(&args(app)), "{app:?}");
        }
    }
}
