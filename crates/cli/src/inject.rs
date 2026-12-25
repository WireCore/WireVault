//! `wirevault inject [-i <template>] [-o <file>] [--force]`: the template
//! (or stdin) with each `{{ wv://… }}` replaced by its value; other `{{ … }}`
//! stay as they are. Every reference is resolved before anything is
//! written: an error leaves no output.
//!
//! With `-o` the file is created with mode 0600 (Unix): an existing file is
//! refused without `--force`, and the content goes to a temp file beside it
//! that is then renamed over it, so a failure never leaves part of it.
//! Without `-o` it goes to stdout.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};

use zeroize::Zeroizing;

use crate::api::Error;
use crate::config::Config;
use crate::mode::Mode;
use crate::read;
use crate::reference::{Reference, SCHEME};

pub fn inject(
    config: &Config,
    input: Option<&Path>,
    output: Option<&Path>,
    force: bool,
    reveal_private: bool,
    insecure_http: bool,
    forced: Option<Mode>,
) -> Result<(), Error> {
    let template = Zeroizing::new(match input {
        Some(path) => fs::read_to_string(path)
            .map_err(|e| Error::Config(format!("cannot read {}: {}", path.display(), e.kind())))?,
        None => {
            let mut text = String::new();
            io::stdin()
                .read_to_string(&mut text)
                .map_err(|e| Error::Config(format!("cannot read stdin: {}", e.kind())))?;
            text
        }
    });
    let found = placeholders(&template)?;
    let mut references = Vec::new();
    for (range, text) in &found {
        let label = format!("line {}", line_of(&template, range.start));
        references.push((
            label.clone(),
            Reference::parse(text).map_err(|e| Error::from(e).about(&label))?,
        ));
    }
    // Before any approval or request: an existing file without --force.
    let reserved = match output {
        Some(path) if !force => Some(reserve(path)?),
        _ => None,
    };
    let result = fill(
        config,
        &template,
        &found,
        &references,
        reveal_private,
        insecure_http,
        forced,
    )
    .and_then(|text| match output {
        Some(path) => write_atomic(path, text.as_bytes()),
        None => {
            let mut out = io::stdout().lock();
            out.write_all(text.as_bytes())
                .and_then(|()| out.flush())
                .map_err(|e| Error::Other(format!("cannot write the output: {}", e.kind())))
        }
    });
    if result.is_err()
        && let Some(path) = reserved
    {
        let _ = fs::remove_file(path);
    }
    result
}

fn fill(
    config: &Config,
    template: &str,
    found: &[(Range<usize>, &str)],
    references: &[(String, Reference)],
    reveal_private: bool,
    insecure_http: bool,
    forced: Option<Mode>,
) -> Result<Zeroizing<String>, Error> {
    let values = if references.is_empty() {
        Vec::new()
    } else {
        read::read_all(
            read::source(config, insecure_http, forced)?,
            references,
            reveal_private,
        )?
    };
    let mut out = Zeroizing::new(String::with_capacity(template.len()));
    let mut at = 0;
    for ((range, _), value) in found.iter().zip(&values) {
        out.push_str(&template[at..range.start]);
        out.push_str(value);
        at = range.end;
    }
    out.push_str(&template[at..]);
    Ok(out)
}

fn line_of(text: &str, at: usize) -> usize {
    text[..at].matches('\n').count() + 1
}

/// Each `{{ wv://… }}` (blanks inside the braces allowed): its range in
/// `text` and the reference. A `{{ wv://` without a closing `}}` is a usage
/// error naming its line: never a reference left in the output.
pub fn placeholders(text: &str) -> Result<Vec<(Range<usize>, &str)>, Error> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(open) = text[at..].find("{{").map(|i| at + i) {
        let Some(close) = text[open + 2..].find("}}").map(|i| open + 2 + i) else {
            if text[open + 2..].trim_start().starts_with(SCHEME) {
                return Err(Error::Config(format!(
                    "line {}: `{{{{ wv://` without a closing `}}}}`",
                    line_of(text, open)
                )));
            }
            at = open + 2;
            continue;
        };
        let inner = text[open + 2..close].trim();
        if inner.starts_with(SCHEME) {
            found.push((open..close + 2, inner));
            at = close + 2;
        } else {
            at = open + 2;
        }
    }
    Ok(found)
}

pub(crate) fn options() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
}

pub(crate) fn failed(path: &Path, e: io::Error) -> Error {
    Error::Other(format!("cannot write {}: {}", path.display(), e.kind()))
}

/// Creates `path` empty, so nobody else takes it meanwhile; an existing
/// file is a usage error.
pub(crate) fn reserve(path: &Path) -> Result<PathBuf, Error> {
    match options().open(path) {
        Ok(_) => Ok(path.to_owned()),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Err(Error::Config(format!(
            "{} exists; --force replaces it",
            path.display()
        ))),
        Err(e) => Err(failed(path, e)),
    }
}

/// A temp file (0600) beside `path`, renamed over it.
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), Error> {
    let temp = temp_path(path)?;
    // A file already at the temp path is not ours: left alone.
    let mut file = options().open(&temp).map_err(|e| failed(path, e))?;
    let written = file
        .write_all(bytes)
        .and_then(|()| file.sync_all())
        .and_then(|()| fs::rename(&temp, path));
    if let Err(e) = written {
        let _ = fs::remove_file(&temp);
        return Err(failed(path, e));
    }
    Ok(())
}

pub(crate) fn temp_path(path: &Path) -> Result<PathBuf, Error> {
    let name = path
        .file_name()
        .ok_or_else(|| Error::Config(format!("{} is not a file name", path.display())))?;
    let mut temp_name = std::ffi::OsString::from(".");
    temp_name.push(name);
    temp_name.push(format!(".{}.tmp", std::process::id()));
    Ok(path.with_file_name(temp_name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refs(text: &str) -> Vec<&str> {
        placeholders(text)
            .unwrap()
            .into_iter()
            .map(|(_, r)| r)
            .collect()
    }

    #[test]
    fn finds_references_in_braces_with_or_without_blanks() {
        let text = "a={{ wv://V/I/password }}\nb={{wv://V/I/user}}\nc={{ .Values.x }}\nd={{ x";
        assert_eq!(refs(text), ["wv://V/I/password", "wv://V/I/user"]);
        let (range, _) = &placeholders(text).unwrap()[0];
        assert_eq!(&text[range.clone()], "{{ wv://V/I/password }}");
        assert_eq!(refs("{{ wv://V/My Item/f }}"), ["wv://V/My Item/f"]);
        assert_eq!(refs("{{{{ wv://V/I/f }}"), ["wv://V/I/f"]);
    }

    #[test]
    fn an_unclosed_reference_is_a_usage_error_with_its_line() {
        for text in ["a=1\nb={{ wv://V/I/f\n", "{{ x\n\n{{wv://V/I/f"] {
            let error = placeholders(text).unwrap_err();
            assert_eq!(crate::api::cli_exit_code(&error), 2, "{text:?}");
            let line = if text.starts_with('a') { 2 } else { 3 };
            assert!(
                error.to_string().starts_with(&format!("line {line}:")),
                "{error}"
            );
        }
    }

    #[test]
    fn a_file_at_the_temp_path_that_is_not_ours_is_left_alone() {
        let dir = std::env::temp_dir().join(format!("wv-inject-temp-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("out.env");
        let planted = temp_path(&path).unwrap();
        fs::write(&planted, "not ours").unwrap();
        assert!(write_atomic(&path, b"secret").is_err());
        assert_eq!(fs::read_to_string(&planted).unwrap(), "not ours");
        assert!(!path.exists());
    }

    #[test]
    fn an_existing_file_is_refused_and_a_new_one_is_0600() {
        let dir = std::env::temp_dir().join(format!("wv-inject-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("out.env");
        fs::write(&path, "old").unwrap();
        let error = reserve(&path).unwrap_err();
        assert_eq!(crate::api::cli_exit_code(&error), 2);
        assert_eq!(fs::read_to_string(&path).unwrap(), "old");
        write_atomic(&path, b"new").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        // Only the file: no temp file left beside it.
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    }
}
