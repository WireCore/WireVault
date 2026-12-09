//! Small RFC 4180 reader (the `csv` crate is not needed for this subset).

use super::{MAX_FILE_BYTES, MAX_ITEMS};
use crate::CoreError;

/// Checks size and encoding and strips the UTF-8 BOM.
pub(crate) fn text(file: &[u8]) -> Result<&str, CoreError> {
    if file.len() > MAX_FILE_BYTES {
        return Err(CoreError::ImportTooLarge);
    }
    let head = &file[..file.len().min(64)];
    // UTF-16 BOMs, or NUL bytes in what should be text.
    if file.starts_with(&[0xff, 0xfe]) || file.starts_with(&[0xfe, 0xff]) || head.contains(&0) {
        return Err(CoreError::ImportEncoding);
    }
    let file = file.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(file);
    std::str::from_utf8(file).map_err(|_| CoreError::ImportEncoding)
}

/// `;` wins only when the header line has more of them than commas.
pub(crate) fn delimiter(text: &str) -> u8 {
    let line = text.lines().next().unwrap_or("");
    let n = |c| line.matches(c).count();
    if n(';') > n(',') { b';' } else { b',' }
}

pub(crate) struct Reader<'a> {
    b: &'a [u8],
    pos: usize,
    delim: u8,
    row: usize,
}

impl<'a> Reader<'a> {
    pub fn new(text: &'a str) -> Self {
        Self {
            b: text.as_bytes(),
            pos: 0,
            delim: delimiter(text),
            row: 0,
        }
    }

    pub fn delim(&self) -> u8 {
        self.delim
    }

    /// Next record; blank lines are skipped. More than header + `MAX_ITEMS` records
    /// give `ImportTooLarge` while reading, not after.
    pub fn next_record(&mut self) -> Result<Option<Vec<String>>, CoreError> {
        loop {
            if self.pos >= self.b.len() {
                return Ok(None);
            }
            self.row += 1;
            if self.row > MAX_ITEMS + 1 {
                return Err(CoreError::ImportTooLarge);
            }
            let rec = self.record()?;
            if !(rec.len() == 1 && rec[0].is_empty()) {
                return Ok(Some(rec));
            }
        }
    }

    fn record(&mut self) -> Result<Vec<String>, CoreError> {
        let mut rec = Vec::new();
        loop {
            let mut f = Vec::new();
            if self.b.get(self.pos) == Some(&b'"') {
                self.pos += 1;
                loop {
                    match self.b.get(self.pos) {
                        None => return Err(CoreError::ImportFormat(Some(self.row))),
                        Some(b'"') if self.b.get(self.pos + 1) == Some(&b'"') => {
                            f.push(b'"');
                            self.pos += 2;
                        }
                        Some(b'"') => {
                            self.pos += 1;
                            break;
                        }
                        Some(&c) => {
                            f.push(c);
                            self.pos += 1;
                        }
                    }
                }
            }
            // Unquoted text, or stray text after a closing quote (kept leniently).
            while let Some(&c) = self.b.get(self.pos) {
                if c == self.delim || c == b'\r' || c == b'\n' {
                    break;
                }
                f.push(c);
                self.pos += 1;
            }
            // Cuts happen only at ASCII bytes, so the bytes stay valid UTF-8.
            rec.push(String::from_utf8(f).map_err(|_| CoreError::ImportEncoding)?);
            match self.b.get(self.pos) {
                Some(&c) if c == self.delim => self.pos += 1,
                Some(b'\r') => {
                    self.pos += 1;
                    if self.b.get(self.pos) == Some(&b'\n') {
                        self.pos += 1;
                    }
                    return Ok(rec);
                }
                Some(b'\n') => {
                    self.pos += 1;
                    return Ok(rec);
                }
                _ => return Ok(rec),
            }
        }
    }
}

/// Header plus data rows, each data row with its 1-based number.
type Table = (Vec<String>, Vec<(usize, Vec<String>)>);

pub(crate) fn read_all(text: &str) -> Result<Table, CoreError> {
    let mut r = Reader::new(text);
    let header = r.next_record()?.ok_or(CoreError::ImportFormat(None))?;
    let mut rows = Vec::new();
    while let Some(rec) = r.next_record()? {
        rows.push((rows.len() + 1, rec));
    }
    Ok((header, rows))
}
