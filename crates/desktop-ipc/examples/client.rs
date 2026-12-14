//! A test client for the desktop socket:
//!
//! ```text
//! client <address> hello | list | read <itemId> <fieldId>
//! ```
//!
//! `<address>`: the socket file (Linux `$XDG_RUNTIME_DIR/wirevault/desktop.sock`,
//! else `~/.wirevault/desktop.sock`) or, on Windows, `\\.\pipe\wirevault-desktop`.
//! It sends `hello`, then the op, and prints each answer line as it came.
//! Exit status 1 if the last answer is an error, 2 for wrong arguments or
//! when the app cannot be reached.

use std::io::{self, BufReader, Write};
use std::process::ExitCode;

use desktop_ipc::{Op, Request, Response, read_line};

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (address, op) = match args[..] {
        [address, "hello"] => (address, None),
        [address, "list"] => (address, Some(Op::List)),
        [address, "read", item, field] => (
            address,
            Some(Op::Read {
                item_id: item.into(),
                field_id: field.into(),
                purpose: None,
            }),
        ),
        _ => {
            eprintln!("usage: client <address> hello | list | read <itemId> <fieldId>");
            return ExitCode::from(2);
        }
    };
    let hello = Op::Hello {
        client: "desktop-ipc example".into(),
    };
    match talk(address, [Some(hello), op].into_iter().flatten()) {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(error) => {
            eprintln!("{address}: {error}");
            ExitCode::from(2)
        }
    }
}

/// Sends each op in turn; `true` if the last answer was not an error.
fn talk(address: &str, ops: impl Iterator<Item = Op>) -> io::Result<bool> {
    let mut stream = connect(address)?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut ok = false;
    for (id, op) in (1..).zip(ops) {
        stream.write_all(&Request { id, op }.encode())?;
        // Answers have no limit of 64 KiB (a long list).
        let line = read_line(&mut reader, usize::MAX)?
            .ok_or_else(|| io::Error::new(io::ErrorKind::UnexpectedEof, "closed"))?;
        println!("{}", String::from_utf8_lossy(&line));
        ok = Response::decode(&line).is_ok_and(|r| r.result.is_ok());
    }
    Ok(ok)
}

#[cfg(unix)]
fn connect(address: &str) -> io::Result<std::os::unix::net::UnixStream> {
    std::os::unix::net::UnixStream::connect(address)
}

/// A named pipe opens as a file.
#[cfg(windows)]
fn connect(address: &str) -> io::Result<std::fs::File> {
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(address)
}
