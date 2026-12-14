//! The CLI's folder `<config>/wirevault` (`dirs::config_dir()`, mode 0700)
//! and its files (mode 0600): `config.json` with the server and the MCP
//! switch `mcp.revealSecret`, per server the token file (without a keyring)
//! and the session file of `unlock`, and `mcp-audit.log`.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::api::Error;

/// The configuration: where the files live and which server they belong to.
pub struct Config {
    /// `<config>/wirevault`.
    pub dir: PathBuf,
    /// The server's origin, set by `login`.
    pub server: Option<String>,
    /// Whether tokens go to the OS keyring first. Off in tests: they must
    /// not touch the developer's keyring.
    pub keyring: bool,
    /// `mcp.revealSecret`: the MCP tool `reveal_secret` is switched on (it
    /// still needs the desktop mode and the app's approval). Off by default.
    pub reveal_secret: bool,
}

#[derive(Serialize, Deserialize)]
struct Stored {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    server: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mcp: Option<Mcp>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mcp {
    #[serde(default)]
    reveal_secret: bool,
}

impl Config {
    /// The configuration of this user, empty if `login` never ran.
    pub fn load() -> Result<Self, Error> {
        let dir = dirs::config_dir()
            .ok_or_else(|| Error::Other("this system has no config folder".into()))?
            .join("wirevault");
        let mut config = Self::load_from(dir)?;
        config.keyring = true;
        Ok(config)
    }

    /// The configuration in `dir`, without the keyring.
    pub fn load_from(dir: PathBuf) -> Result<Self, Error> {
        let path = dir.join("config.json");
        let stored = match fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str::<Stored>(&text).map_err(|_| {
                Error::Config(format!("{} is not a valid config file", path.display()))
            })?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => Stored {
                server: None,
                mcp: None,
            },
            Err(e) => {
                return Err(Error::Config(format!(
                    "cannot read {}: {}",
                    path.display(),
                    e.kind()
                )));
            }
        };
        Ok(Config {
            dir,
            server: stored.server,
            keyring: false,
            reveal_secret: stored.mcp.is_some_and(|m| m.reveal_secret),
        })
    }

    pub fn save(&self) -> Result<(), Error> {
        let Some(server) = &self.server else {
            return Ok(());
        };
        let text = serde_json::to_string(&Stored {
            server: Some(server.clone()),
            // Kept as the user set it.
            mcp: self.reveal_secret.then_some(Mcp {
                reveal_secret: true,
            }),
        })
        .expect("a string serializes");
        write_private(&self.dir.join("config.json"), text.as_bytes())
    }

    /// The configured server; without one, nobody signed in.
    pub fn origin(&self) -> Result<&str, Error> {
        self.server.as_deref().ok_or_else(|| {
            Error::SignedOut("not signed in; run `wirevault login --server <url>`".into())
        })
    }

    /// `<dir>/<name>-<hash>`: the file `name` of the configured server, so
    /// two servers never share one.
    pub fn file(&self, name: &str) -> Result<PathBuf, Error> {
        let digest = Sha256::digest(self.origin()?.as_bytes());
        let hash: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
        Ok(self.dir.join(format!("{name}-{hash}")))
    }
}

/// Makes `dir` if it is missing; on Unix mode 0700, also for one that
/// existed with a wider mode.
pub fn ensure_dir(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        builder.mode(0o700);
        builder.create(dir)?;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
    }
    #[cfg(not(unix))]
    builder.create(dir)
}

/// Temp files of this process: two threads never pick the same name.
static TEMP: AtomicU64 = AtomicU64::new(0);

/// Writes `path` atomically with mode 0600: a temp file beside it, then a
/// rename. A reader sees the old or the new content, never a part; of two
/// writers at once, the last rename wins whole.
pub fn write_private(path: &Path, bytes: &[u8]) -> Result<(), Error> {
    let failed =
        |e: io::Error| Error::Other(format!("cannot write {}: {}", path.display(), e.kind()));
    let dir = path.parent().expect("a file in the config folder");
    ensure_dir(dir).map_err(failed)?;
    let temp = path.with_extension(format!(
        "{}-{}.tmp",
        std::process::id(),
        TEMP.fetch_add(1, Ordering::Relaxed)
    ));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = options.open(&temp).and_then(|mut file| {
        file.write_all(bytes)?;
        file.sync_all()
    });
    if let Err(e) = written.and_then(|()| fs::rename(&temp, path)) {
        let _ = fs::remove_file(&temp);
        return Err(failed(e));
    }
    Ok(())
}

/// Deletes `path`; a missing file is fine.
pub fn remove(path: &Path) -> Result<(), Error> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(Error::Other(format!(
            "cannot delete {}: {}",
            path.display(),
            e.kind()
        ))),
        _ => Ok(()),
    }
}

#[cfg(test)]
pub mod testing {
    use std::path::PathBuf;

    use super::Config;

    /// An empty config folder of its own, signed in to `server`.
    pub fn config(name: &str, server: Option<&str>) -> Config {
        let dir: PathBuf =
            std::env::temp_dir().join(format!("wirevault-cli-unit-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        Config {
            dir: dir.join("wirevault"),
            server: server.map(str::to_owned),
            keyring: false,
            reveal_secret: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_server_survives_a_reload_and_files_are_private() {
        let mut config = testing::config("reload", None);
        assert!(matches!(config.origin(), Err(Error::SignedOut(_))));
        config.server = Some("https://vault.example".into());
        config.save().unwrap();
        let again = Config::load_from(config.dir.clone()).unwrap();
        assert_eq!(again.server.as_deref(), Some("https://vault.example"));
        assert!(!again.reveal_secret);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&config.dir), 0o700);
            assert_eq!(mode(&config.dir.join("config.json")), 0o600);
        }
        // A folder that existed wider is tightened.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&config.dir, fs::Permissions::from_mode(0o755)).unwrap();
            config.save().unwrap();
            let mode = fs::metadata(&config.dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700);
        }
        // Nothing left behind but the file itself.
        let names: Vec<_> = fs::read_dir(&config.dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, ["config.json"]);
    }

    #[test]
    fn each_server_has_files_of_its_own() {
        let mut config = testing::config("files", Some("https://a.example"));
        let a = config.file("session").unwrap();
        config.server = Some("https://b.example".into());
        let b = config.file("session").unwrap();
        assert_ne!(a, b);
        assert!(
            a.file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("session-")
        );
        assert_eq!(a.parent(), Some(config.dir.as_path()));
    }

    #[test]
    fn the_mcp_switch_is_read_and_survives_a_save() {
        let mut config = testing::config("mcp", None);
        fs::create_dir_all(&config.dir).unwrap();
        fs::write(
            config.dir.join("config.json"),
            r#"{"mcp":{"revealSecret":true}}"#,
        )
        .unwrap();
        let loaded = Config::load_from(config.dir.clone()).unwrap();
        assert!(loaded.reveal_secret && loaded.server.is_none());
        config.reveal_secret = true;
        config.server = Some("https://vault.example".into());
        config.save().unwrap();
        let again = Config::load_from(config.dir.clone()).unwrap();
        assert!(again.reveal_secret);
        assert_eq!(again.server.as_deref(), Some("https://vault.example"));
    }

    #[test]
    fn a_broken_config_file_is_a_usage_error() {
        let config = testing::config("broken", None);
        fs::create_dir_all(&config.dir).unwrap();
        fs::write(config.dir.join("config.json"), "{").unwrap();
        assert!(matches!(
            Config::load_from(config.dir.clone()),
            Err(Error::Config(_))
        ));
    }
}
