//! The local MCP audit log `<config>/wirevault/mcp-audit.log` (mode 0600):
//! one JSON line per tool call with `time` (Unix seconds), `client` (the
//! name from `initialize`, the client's own claim), `tool`, `references`
//! (the `wv://` references the call named, never a value), `command` (only
//! `run_with_secrets`: the program, never its arguments, which may hold a
//! secret), `outcome` (`ok` or `error`) and, for an error, `code` (the CLI's
//! exit code). The server sees no read (zero knowledge), so reads are
//! logged only here; writes also land in the server's audit log.

use std::fs::OpenOptions;
use std::io::{self, Write};
use std::path::Path;

use serde_json::json;

use crate::config;
use crate::read;

pub const FILE: &str = "mcp-audit.log";

pub struct Entry<'a> {
    pub client: &'a str,
    pub tool: &'a str,
    pub references: &'a [String],
    pub command: Option<&'a str>,
    /// `Err(exit code)` for a call that failed.
    pub outcome: Result<(), u8>,
}

/// Appends `entry` to the log in `dir`.
pub fn append(dir: &Path, entry: &Entry) -> io::Result<()> {
    let mut line = json!({
        "time": read::now(),
        "client": entry.client,
        "tool": entry.tool,
        "references": entry.references,
        "outcome": if entry.outcome.is_ok() { "ok" } else { "error" },
    });
    if let Some(command) = entry.command {
        line["command"] = json!(command);
    }
    if let Err(code) = entry.outcome {
        line["code"] = json!(code);
    }
    config::ensure_dir(dir)?;
    let mut options = OpenOptions::new();
    options.append(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(dir.join(FILE))?;
    // Also a file that existed with a wider mode.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    // One write per line: appends of two servers do not interleave.
    let mut text = line.to_string();
    text.push('\n');
    file.write_all(text.as_bytes())
}
