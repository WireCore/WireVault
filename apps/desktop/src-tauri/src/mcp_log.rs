//! The audit log the CLI's MCP server writes (`mcp-audit.log` in the CLI's
//! config folder, one JSON line per tool call, never a value), for the
//! settings page. Read only; `mcpLog.ts` parses it.

use std::fs::File;
use std::io::{self, ErrorKind, Read, Seek, SeekFrom};
use std::path::Path;

use tauri::{AppHandle, Manager};

/// The end of the log is enough for the page: thousands of calls.
const TAIL: u64 = 1024 * 1024;

fn tail(path: &Path, max: u64) -> io::Result<String> {
    let mut file = match File::open(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(String::new()),
        file => file?,
    };
    let start = file.metadata()?.len().saturating_sub(max);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(max).read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes);
    // Cut in the middle of a line: that line goes.
    Ok(match text.split_once('\n') {
        Some((_, rest)) if start > 0 => rest.to_owned(),
        _ => text.into_owned(),
    })
}

/// The last calls, oldest first; empty without a log.
#[tauri::command]
pub async fn mcp_log(app: AppHandle) -> Result<String, String> {
    let dir = app.path().config_dir().map_err(|e| e.to_string())?;
    tail(&dir.join("wirevault").join("mcp-audit.log"), TAIL).map_err(|e| e.kind().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tail_of_the_log_starts_at_a_whole_line() {
        let path = std::env::temp_dir().join(format!("wv-mcp-log-{}", std::process::id()));
        assert_eq!(tail(&path, 10).unwrap(), "");
        std::fs::write(&path, "first\nsecond\nthird\n").unwrap();
        let (all, cut) = (tail(&path, 100), tail(&path, 10));
        std::fs::remove_file(&path).unwrap();
        assert_eq!(all.unwrap(), "first\nsecond\nthird\n");
        assert_eq!(cut.unwrap(), "third\n");
    }
}
