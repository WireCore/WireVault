//! The provisioner's key file: its account private key and API token as JSON,
//! readable by its owner only. No error message carries a value of the file.

use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use serde::{Deserialize, Serialize};
use wirevault_core::crypto::Secret32;
use zeroize::Zeroizing;

/// A file that is missing, malformed or readable by others: exit code 2.
#[derive(Debug)]
pub struct ConfigError(pub String);

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

pub struct KeyFile {
    pub version: u32,
    pub server: String,
    pub user_id: String,
    pub org_id: String,
    pub member_id: String,
    pub api_token: String,
    pub private_key: Secret32,
}

/// The file as stored; `privateKey` is standard base64.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    version: u32,
    server: String,
    user_id: String,
    org_id: String,
    member_id: String,
    api_token: String,
    private_key: Zeroizing<String>,
}

/// Reads the key file: version 1, a 32-byte key and, under Unix, no access
/// for group or others (0600 or 0400).
pub fn read(path: &Path) -> Result<KeyFile, ConfigError> {
    let name = path.display();
    let metadata = fs::metadata(path)
        .map_err(|e| ConfigError(format!("cannot read key file {name}: {}", e.kind())))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = metadata.permissions().mode() & 0o777;
        if mode & 0o077 != 0 {
            return Err(ConfigError(format!(
                "key file {name} must have mode 0600 or 0400, has {mode:04o}"
            )));
        }
    }
    #[cfg(not(unix))]
    let _ = metadata;
    let text = Zeroizing::new(
        fs::read_to_string(path)
            .map_err(|e| ConfigError(format!("cannot read key file {name}: {}", e.kind())))?,
    );
    // serde_json's messages may quote a value of the file; only the position.
    let stored: Stored = serde_json::from_str(&text).map_err(|e| {
        ConfigError(format!(
            "key file {name} is not a valid key file (line {}, column {})",
            e.line(),
            e.column()
        ))
    })?;
    if stored.version != 1 {
        return Err(ConfigError(format!(
            "key file {name} has version {}, this provisioner reads version 1",
            stored.version
        )));
    }
    let bytes = Zeroizing::new(
        B64.decode(stored.private_key.as_bytes())
            .unwrap_or_default(),
    );
    let private_key: [u8; 32] = bytes.as_slice().try_into().map_err(|_| {
        ConfigError(format!(
            "key file {name}: privateKey must be 32 bytes of base64"
        ))
    })?;
    Ok(KeyFile {
        version: stored.version,
        server: stored.server,
        user_id: stored.user_id,
        org_id: stored.org_id,
        member_id: stored.member_id,
        api_token: stored.api_token,
        private_key: Zeroizing::new(private_key),
    })
}

/// Creates the key file with mode 0600, still empty; an existing file stays
/// untouched. `init` takes it before the setup token is spent.
pub fn create_new(path: &Path) -> Result<File, ConfigError> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path).map_err(|e| {
        ConfigError(format!(
            "cannot create key file {}: {}",
            path.display(),
            e.kind()
        ))
    })
}

/// Writes the content into the file from `create_new`.
pub fn write(mut out: File, file: &KeyFile) -> Result<(), ConfigError> {
    let json = Zeroizing::new(
        serde_json::to_string_pretty(&Stored {
            version: file.version,
            server: file.server.clone(),
            user_id: file.user_id.clone(),
            org_id: file.org_id.clone(),
            member_id: file.member_id.clone(),
            api_token: file.api_token.clone(),
            private_key: Zeroizing::new(B64.encode(file.private_key.as_slice())),
        })
        .expect("a key file serialises"),
    );
    out.write_all(json.as_bytes())
        .and_then(|()| out.write_all(b"\n"))
        .and_then(|()| out.sync_all())
        .map_err(|e| ConfigError(format!("cannot write key file: {}", e.kind())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wirevault-cli-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        let _ = fs::remove_file(&path);
        path
    }

    fn write_new(path: &Path, file: &KeyFile) -> Result<(), ConfigError> {
        write(create_new(path)?, file)
    }

    fn sample() -> KeyFile {
        KeyFile {
            version: 1,
            server: "https://vault.example".into(),
            user_id: "u1".into(),
            org_id: "o1".into(),
            member_id: "m1".into(),
            api_token: "wvapi_x".into(),
            private_key: Zeroizing::new([7; 32]),
        }
    }

    #[test]
    fn write_new_then_read_gives_the_same_values() {
        let path = temp("roundtrip.json");
        write_new(&path, &sample()).unwrap();
        let read = read(&path).unwrap();
        assert_eq!(read.version, 1);
        assert_eq!(read.server, "https://vault.example");
        assert_eq!(read.user_id, "u1");
        assert_eq!(read.org_id, "o1");
        assert_eq!(read.member_id, "m1");
        assert_eq!(read.api_token, "wvapi_x");
        assert_eq!(*read.private_key, [7; 32]);
        let json: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(json["userId"], "u1");
        assert_eq!(json["apiToken"], "wvapi_x");
    }

    #[test]
    fn create_new_refuses_an_existing_file() {
        let path = temp("exists.json");
        fs::write(&path, "keep").unwrap();
        assert!(write_new(&path, &sample()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "keep");
    }

    #[cfg(unix)]
    #[test]
    fn create_new_makes_mode_0600_and_read_refuses_0644() {
        use std::os::unix::fs::PermissionsExt;
        let path = temp("mode.json");
        write_new(&path, &sample()).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        let err = read(&path).err().unwrap();
        assert!(err.0.contains("0600 or 0400"), "{err}");
    }

    fn write_raw(name: &str, json: serde_json::Value) -> PathBuf {
        let path = temp(name);
        write_new(&path, &sample()).unwrap();
        fs::write(&path, json.to_string()).unwrap();
        path
    }

    fn valid() -> serde_json::Value {
        serde_json::json!({
            "version": 1,
            "server": "https://vault.example",
            "userId": "u1",
            "orgId": "o1",
            "memberId": "m1",
            "apiToken": "wvapi_secret",
            "privateKey": "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
        })
    }

    #[test]
    fn read_refuses_another_version() {
        let mut json = valid();
        json["version"] = 2.into();
        let err = read(&write_raw("version.json", json)).err().unwrap();
        assert!(err.0.contains("version"), "{err}");
    }

    #[test]
    fn read_refuses_a_key_that_is_not_32_bytes() {
        let mut json = valid();
        json["privateKey"] = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcH".into();
        let err = read(&write_raw("short.json", json)).err().unwrap();
        assert!(err.0.contains("32 bytes"), "{err}");
        assert!(!err.0.contains("BwcH"), "{err}");
    }

    #[test]
    fn read_names_no_value_of_a_malformed_file() {
        let mut json = valid();
        json["version"] = "wvapi_secret".into();
        let err = read(&write_raw("malformed.json", json)).err().unwrap();
        assert!(!err.0.contains("secret"), "{err}");
    }

    #[test]
    fn read_of_a_missing_file_fails() {
        assert!(read(&temp("missing.json")).is_err());
    }
}
