//! `wirevault item attachment get <ref> <name|id> -o <file> [--force]`: one
//! attachment of an item into a file (mode 0600), standalone or token mode.
//! The desktop mode has no file transfer over its socket (exit code 6).
//!
//! The file is opened block by block into a temp file beside the target and
//! renamed over it only after the block reader saw the last block: a
//! stream cut anywhere, a wrong block or metadata that does not open leave
//! no file behind (and an existing one as it was). The temp file (and the
//! reserved target) is a [`Pending`] file: removed when dropped unless kept,
//! and by the handler of Ctrl-C and SIGTERM (`ctrlc`, as in `agent.rs`).

use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once};
use std::time::Duration;

use serde::Deserialize;
use wirevault_core::crypto::attachment::open_attachment_meta;
use wirevault_core::crypto::block::{BlockKind, BlockReader, SEALED_BLOCK_SIZE};

use crate::api::Error;
use crate::config::Config;
use crate::inject::{failed, options, reserve, temp_path};
use crate::mode::{self, Chosen, Mode};
use crate::reference::{self, Candidate, Reference};
use crate::sync::{ItemDto, View};

/// A file of 100 MB on a slow line takes longer than the API's 30 s.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);

/// The files of this process that must not stay: a plaintext temp file, a
/// reserved empty target.
static PENDING: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// Removes every pending file (the signal handler; then the process ends).
fn remove_pending() {
    let paths = std::mem::take(&mut *PENDING.lock().unwrap_or_else(|e| e.into_inner()));
    for path in paths {
        let _ = fs::remove_file(path);
    }
}

/// Ctrl-C and SIGTERM (Windows: Ctrl-C and close) remove the pending files
/// before the process ends (exit code 130).
fn remove_on_signal() {
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        let _ = ctrlc::set_handler(|| {
            remove_pending();
            std::process::exit(130);
        });
    });
}

/// A file that is removed when this drops, unless [`Pending::keep`] ran
/// (or by [`remove_pending`] on a signal).
struct Pending {
    path: PathBuf,
    kept: bool,
}

impl Pending {
    fn new(path: PathBuf) -> Self {
        PENDING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(path.clone());
        Pending { path, kept: false }
    }

    fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        PENDING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|p| p != &self.path);
        if !self.kept {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// What the sync lists of an attachment.
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentDto {
    pub id: String,
    /// Sealed bytes.
    pub size: u64,
    pub meta: String,
    pub item_key_version: u32,
}

/// An attachment as `item get` shows it: never the file key.
pub struct Listed {
    pub id: String,
    /// `None`: the metadata does not open.
    pub name: Option<String>,
    pub size: Option<u64>,
    pub mime: Option<String>,
}

/// The attachments of `dto`, their metadata opened with the item key.
pub fn list(view: &View, dto: &ItemDto) -> Vec<Listed> {
    let key = view.open_item_key(dto).ok();
    dto.attachments
        .iter()
        .map(|a| {
            let meta = key
                .as_ref()
                .filter(|_| a.item_key_version == dto.item_key_version)
                .and_then(|k| open_attachment_meta(k, &a.meta, &dto.id, &a.id).ok());
            Listed {
                id: a.id.clone(),
                name: meta.as_ref().map(|m| m.name.clone()),
                size: meta.as_ref().map(|m| m.size),
                mime: meta.map(|m| m.mime),
            }
        })
        .collect()
}

pub fn get(
    config: &Config,
    text: &str,
    which: &str,
    output: &Path,
    force: bool,
    insecure_http: bool,
    forced: Option<Mode>,
) -> Result<(), Error> {
    let reference = Reference::parse_item(text)?;
    let token = match mode::choose(forced)? {
        Chosen::Desktop(_) => {
            return Err(Error::Denied(
                "the desktop mode cannot transfer files; use --mode standalone \
                 (after `wirevault login` and `wirevault unlock`) or a service token"
                    .into(),
            ));
        }
        Chosen::Token(token) => Some(token),
        Chosen::Standalone => None,
    };
    remove_on_signal();
    // Before any request: an existing file without --force. Removed again
    // unless the download replaces it.
    let reserved = if force {
        None
    } else {
        Some(Pending::new(reserve(output)?))
    };
    fetch(
        config,
        token.as_deref().map(String::as_str),
        insecure_http,
        &reference,
        which,
        output,
    )?;
    if let Some(reserved) = reserved {
        reserved.keep();
    }
    Ok(())
}

fn fetch(
    config: &Config,
    token: Option<&str>,
    insecure_http: bool,
    reference: &Reference,
    which: &str,
    output: &Path,
) -> Result<(), Error> {
    let (view, api, _session) = mode::view_and_api(config, token, insecure_http, DOWNLOAD_TIMEOUT)?;
    let (item_id, _) = reference::resolve_item(&view, reference)?;
    let dto = view
        .item(&item_id)
        .ok_or_else(|| Error::NotFound(format!("no item {item_id}")))?;
    let key = view.open_item_key(dto)?;
    // The id wins; a name must be unique. Metadata that does not open has
    // no name: only its id finds it (and then it fails to open below).
    let candidates = dto
        .attachments
        .iter()
        .map(|a| Candidate {
            id: a.id.clone(),
            name: (a.item_key_version == dto.item_key_version)
                .then(|| open_attachment_meta(&key, &a.meta, &dto.id, &a.id).ok())
                .flatten()
                .map(|m| m.name),
            value: a,
        })
        .collect();
    let found = reference::pick("attachment", which, candidates)?;
    let unreadable = || Error::Other(format!("attachment {} cannot be opened", found.id));
    if found.item_key_version != dto.item_key_version {
        return Err(unreadable());
    }
    let meta =
        open_attachment_meta(&key, &found.meta, &dto.id, &found.id).map_err(|_| unreadable())?;
    let body = api.download(&format!(
        "/api/v1/items/{}/attachments/{}",
        dto.id, found.id
    ))?;
    let reader = BlockReader::new(&meta.file_key, BlockKind::Attachment, &found.id);
    // Never more than the sync says is stored.
    let body = body.into_reader().take(found.size);
    write_opened(reader, body, meta.size, output)
}

/// Opens `body` with `reader` into a temp file beside `path` and renames it
/// over `path` once the last block opened and `size` bytes came out; on any
/// failure the temp file goes.
fn write_opened(
    mut reader: BlockReader,
    mut body: impl Read,
    size: u64,
    path: &Path,
) -> Result<(), Error> {
    let temp = temp_path(path)?;
    // A file already at the temp path is not ours: left alone.
    let mut file = options().open(&temp).map_err(|e| failed(path, e))?;
    // From here on the temp file goes on every way out but the rename.
    let pending = Pending::new(temp.clone());
    let broken = || Error::Other("the file is damaged or incomplete; nothing was written".into());
    let mut written = 0u64;
    let mut block = vec![0u8; SEALED_BLOCK_SIZE];
    let result = loop {
        let filled = match fill(&mut body, &mut block) {
            Ok(n) => n,
            Err(e) => break Err(Error::Other(format!("the download failed: {}", e.kind()))),
        };
        if filled == 0 {
            break Ok(());
        }
        match reader.push(&block[..filled]) {
            Ok(plain) => {
                written += plain.len() as u64;
                if let Err(e) = file.write_all(&plain) {
                    break Err(failed(path, e));
                }
            }
            Err(_) => break Err(broken()),
        }
        if filled < block.len() {
            break Ok(());
        }
    };
    let done = result
        .and_then(|()| reader.finish().map_err(|_| broken()))
        .and_then(|()| {
            if written == size {
                Ok(())
            } else {
                Err(broken())
            }
        })
        .and_then(|()| file.sync_all().map_err(|e| failed(path, e)));
    drop(file);
    done?;
    fs::rename(&temp, path).map_err(|e| failed(path, e))?;
    pending.keep();
    Ok(())
}

/// Reads until `buf` is full or the body ends; the bytes read.
fn fill(body: &mut impl Read, buf: &mut [u8]) -> io::Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        match body.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(filled)
}

#[cfg(test)]
mod tests {
    use super::*;
    use wirevault_core::crypto::block::{BLOCK_SIZE, BlockWriter};

    const ID: &str = "01890a5d-ac96-774b-bcce-b302099a8057";

    // The pending files are one list per process: these tests take turns,
    // so `remove_pending` in one never removes another's temp file.
    static SERIAL: Mutex<()> = Mutex::new(());
    fn serial() -> std::sync::MutexGuard<'static, ()> {
        SERIAL.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn sealed(key: &[u8; 32], plain: &[u8]) -> Vec<u8> {
        let mut writer = BlockWriter::new(key, BlockKind::Attachment, ID);
        let chunks: Vec<_> = plain.chunks(BLOCK_SIZE).collect();
        let mut out = Vec::new();
        for (n, chunk) in chunks.iter().enumerate() {
            out.extend(writer.push(chunk, n + 1 == chunks.len()).unwrap());
        }
        out
    }

    fn dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("wv-att-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn reader(key: &[u8; 32]) -> BlockReader {
        BlockReader::new(key, BlockKind::Attachment, ID)
    }

    #[test]
    fn a_whole_stream_lands_in_the_file_and_nothing_else_stays() {
        let _serial = serial();
        let key = [7u8; 32];
        let plain: Vec<u8> = (0..BLOCK_SIZE + 5).map(|i| (i % 251) as u8).collect();
        let dir = dir("whole");
        let path = dir.join("out.bin");
        write_opened(
            reader(&key),
            &sealed(&key, &plain)[..],
            plain.len() as u64,
            &path,
        )
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), plain);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    }

    /// A body that fails after `after` bytes (a connection reset).
    struct Failing<'a> {
        data: &'a [u8],
        after: usize,
    }

    impl Read for Failing<'_> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.after == 0 {
                return Err(io::ErrorKind::ConnectionReset.into());
            }
            let n = buf.len().min(self.after).min(self.data.len());
            buf[..n].copy_from_slice(&self.data[..n]);
            self.data = &self.data[n..];
            self.after -= n;
            Ok(n)
        }
    }

    #[test]
    fn an_error_in_the_middle_leaves_no_file() {
        let _serial = serial();
        let key = [7u8; 32];
        let plain = vec![1u8; 2 * BLOCK_SIZE + 5];
        let stream = sealed(&key, &plain);
        let dir = dir("error");
        let path = dir.join("out.bin");
        // After the first block was opened and written to the temp file.
        let body = Failing {
            data: &stream,
            after: SEALED_BLOCK_SIZE + 10,
        };
        let e = write_opened(reader(&key), body, plain.len() as u64, &path).unwrap_err();
        assert!(e.to_string().contains("the download failed"), "{e}");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
    }

    #[test]
    fn a_pending_file_goes_on_drop_and_on_a_signal_unless_kept() {
        let _serial = serial();
        let dir = dir("pending");
        let file = |name: &str| {
            let path = dir.join(name);
            fs::write(&path, b"plaintext").unwrap();
            path
        };
        drop(Pending::new(file("dropped")));
        Pending::new(file("kept")).keep();
        // The signal handler's work, while the download still runs.
        let running = Pending::new(file("running"));
        remove_pending();
        assert!(!dir.join("running").exists());
        drop(running);
        let mut left: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        left.sort();
        assert_eq!(left, ["kept"]);
    }

    #[test]
    fn a_stream_cut_at_a_block_boundary_leaves_no_file() {
        let _serial = serial();
        let key = [7u8; 32];
        let plain = vec![1u8; 2 * BLOCK_SIZE + 5];
        let stream = sealed(&key, &plain);
        let dir = dir("cut");
        let path = dir.join("out.bin");
        for cut in [SEALED_BLOCK_SIZE, 2 * SEALED_BLOCK_SIZE, 100, 0] {
            let e = write_opened(reader(&key), &stream[..cut], plain.len() as u64, &path);
            assert!(e.is_err(), "{cut}");
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 0, "{cut}");
        }
        // Another key: the first block does not open.
        let e = write_opened(reader(&[8u8; 32]), &stream[..], plain.len() as u64, &path);
        assert!(e.is_err());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
    }
}
