//! The host's relay: native messaging frames from the browser (a 4-byte
//! length in native byte order, then UTF-8 JSON) become lines on the app's
//! socket, and its answer lines become frames back. Only `hello` and the
//! `extension.*` ops pass; anything else is answered `unsupported` here.
//! A frame longer than a request line ([`MAX_LINE`]) ends the relay.

use std::io::{self, BufRead, Read, Write};
use std::sync::Mutex;

use desktop_ipc::{ErrorCode, MAX_LINE, Rejected, Response};

/// One message from the browser; `None` when it closed the port.
pub fn read_frame(input: &mut impl Read) -> io::Result<Option<Vec<u8>>> {
    let mut length = [0u8; 4];
    // Nothing at all is the end; a cut-off length is not.
    if input.read(&mut length[..1])? == 0 {
        return Ok(None);
    }
    input.read_exact(&mut length[1..])?;
    let length = u32::from_ne_bytes(length) as usize;
    if length > MAX_LINE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "message too long",
        ));
    }
    let mut message = vec![0u8; length];
    input.read_exact(&mut message)?;
    Ok(Some(message))
}

pub fn write_frame(output: &mut impl Write, message: &[u8]) -> io::Result<()> {
    let length = u32::try_from(message.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "message too long"))?;
    output.write_all(&length.to_ne_bytes())?;
    output.write_all(message)?;
    output.flush()
}

/// The line for the app (`Ok`), or the answer for the browser (`Err`).
pub fn forward(frame: &[u8]) -> Result<Vec<u8>, Vec<u8>> {
    let refuse = |id, error| {
        let response: Response = Rejected { id, error }.into();
        response.encode().trim_ascii_end().to_vec()
    };
    let Ok(serde_json::Value::Object(message)) = serde_json::from_slice(frame) else {
        return Err(refuse(None, ErrorCode::BadRequest));
    };
    let op = message.get("op").and_then(|op| op.as_str()).unwrap_or("");
    if op != "hello" && !op.starts_with("extension.") {
        let id = message.get("id").and_then(|id| id.as_u64());
        return Err(refuse(id, ErrorCode::Unsupported));
    }
    // Compact JSON: a line break inside a value is escaped, never raw.
    let mut line = serde_json::to_vec(&message).expect("serializable");
    line.push(b'\n');
    Ok(line)
}

/// Browser → app until the browser closes the port.
pub fn requests(
    mut input: impl Read,
    mut socket: impl Write,
    output: &Mutex<impl Write>,
) -> io::Result<()> {
    while let Some(frame) = read_frame(&mut input)? {
        match forward(&frame) {
            Ok(line) => {
                socket.write_all(&line)?;
                socket.flush()?;
            }
            Err(answer) => {
                let mut output = output.lock().unwrap_or_else(|e| e.into_inner());
                write_frame(&mut *output, &answer)?;
            }
        }
    }
    Ok(())
}

/// App → browser until the app closes the connection.
pub fn answers(mut socket: impl BufRead, output: &Mutex<impl Write>) -> io::Result<()> {
    let mut line = Vec::new();
    while socket.read_until(b'\n', &mut line)? > 0 {
        let answer = line.trim_ascii_end();
        if !answer.is_empty() {
            let mut output = output.lock().unwrap_or_else(|e| e.into_inner());
            write_frame(&mut *output, answer)?;
        }
        line.clear();
    }
    Ok(())
}

/// Host mode: connects to the app's socket and relays; 1 when the app is
/// not there (not running, or its socket switched off).
pub fn run() -> i32 {
    let Some((reader, writer)) = connect() else {
        return 1;
    };
    let output = std::sync::Arc::new(Mutex::new(io::stdout()));
    let to_browser = output.clone();
    std::thread::spawn(move || {
        let _ = answers(io::BufReader::new(reader), &to_browser);
        // The app went away: the browser sees the port close.
        std::process::exit(0);
    });
    let _ = requests(io::stdin().lock(), writer, &output);
    0
}

#[cfg(unix)]
fn connect() -> Option<(impl Read + Send + 'static, impl Write)> {
    let path = crate::ipc::listener::address()?;
    let stream = std::os::unix::net::UnixStream::connect(path).ok()?;
    Some((stream.try_clone().ok()?, stream))
}

/// The named pipe opens as a file (as the example client does).
#[cfg(windows)]
fn connect() -> Option<(impl Read + Send + 'static, impl Write)> {
    let path = crate::ipc::listener::address()?;
    let pipe = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .ok()?;
    Some((pipe.try_clone().ok()?, pipe))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::io::Cursor;

    fn frame(value: &Value) -> Vec<u8> {
        let mut out = Vec::new();
        write_frame(&mut out, value.to_string().as_bytes()).unwrap();
        out
    }

    fn frames(mut bytes: &[u8]) -> Vec<Value> {
        let mut out = Vec::new();
        while let Some(message) = read_frame(&mut bytes).unwrap() {
            out.push(serde_json::from_slice(&message).unwrap());
        }
        out
    }

    #[test]
    fn frames_carry_a_native_endian_length() {
        let mut out = Vec::new();
        write_frame(&mut out, br#"{"a":1}"#).unwrap();
        assert_eq!(&out[..4], &7u32.to_ne_bytes());
        assert_eq!(&out[4..], br#"{"a":1}"#);
        assert_eq!(
            read_frame(&mut &out[..]).unwrap(),
            Some(br#"{"a":1}"#.to_vec())
        );
        assert_eq!(read_frame(&mut &b""[..]).unwrap(), None);
        // Cut off in the middle.
        assert!(read_frame(&mut &out[..6]).is_err());
        assert!(read_frame(&mut &out[..2]).is_err());
        // Longer than a request line: refused before reading it.
        let mut long = (MAX_LINE as u32 + 1).to_ne_bytes().to_vec();
        long.extend(vec![b' '; 16]);
        let error = read_frame(&mut &long[..]).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        let mut most = (MAX_LINE as u32).to_ne_bytes().to_vec();
        most.extend(vec![b' '; MAX_LINE]);
        assert_eq!(
            read_frame(&mut &most[..]).unwrap().map(|m| m.len()),
            Some(MAX_LINE)
        );
    }

    #[test]
    fn only_hello_and_the_extensions_ops_reach_the_app() {
        let mut input = Vec::new();
        for value in [
            json!({ "v": 1, "id": 1, "op": "hello", "client": "extension" }),
            json!({ "v": 1, "id": 2, "op": "list" }),
            json!({ "v": 1, "id": 3, "op": "read", "itemId": "i", "fieldId": "f" }),
            json!({ "v": 1, "id": 4, "op": "extension.lock", "server": "s", "userId": "u" }),
            json!({ "v": 1, "id": 5, "op": "delete" }),
            json!([1, 2]),
            json!({ "v": 1, "id": 6, "op": "extension.unlock", "publicKey": "a\nb", "nonce": "n", "server": "s", "userId": "u" }),
        ] {
            input.extend(frame(&value));
        }
        input.extend(7u32.to_ne_bytes());
        input.extend(b"no json");
        let mut socket = Vec::new();
        let output = Mutex::new(Vec::new());
        requests(Cursor::new(input), &mut socket, &output).unwrap();
        let lines: Vec<Value> = String::from_utf8(socket)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(
            lines.iter().map(|l| l["id"].clone()).collect::<Vec<_>>(),
            [json!(1), json!(4), json!(6)]
        );
        // The value with a line break inside still is one line.
        assert_eq!(lines[2]["publicKey"], "a\nb");
        assert_eq!(
            frames(&output.into_inner().unwrap()),
            [
                json!({ "v": 1, "id": 2, "ok": false, "error": "unsupported" }),
                json!({ "v": 1, "id": 3, "ok": false, "error": "unsupported" }),
                json!({ "v": 1, "id": 5, "ok": false, "error": "unsupported" }),
                json!({ "v": 1, "id": null, "ok": false, "error": "bad_request" }),
                json!({ "v": 1, "id": null, "ok": false, "error": "bad_request" }),
            ]
        );
    }

    #[test]
    fn a_frame_too_long_ends_the_relay() {
        let mut input = (MAX_LINE as u32 + 1).to_ne_bytes().to_vec();
        input.extend(vec![b' '; MAX_LINE + 1]);
        let output = Mutex::new(Vec::new());
        let mut socket = Vec::new();
        assert!(requests(Cursor::new(input), &mut socket, &output).is_err());
        assert!(socket.is_empty());
    }

    #[test]
    fn the_apps_answer_lines_become_frames() {
        let output = Mutex::new(Vec::new());
        let lines = "{\"v\":1,\"id\":1,\"ok\":true,\"locked\":true}\n{\"v\":1,\"id\":2,\"ok\":false,\"error\":\"denied\"}\n";
        answers(Cursor::new(lines), &output).unwrap();
        assert_eq!(
            frames(&output.into_inner().unwrap()),
            [
                json!({ "v": 1, "id": 1, "ok": true, "locked": true }),
                json!({ "v": 1, "id": 2, "ok": false, "error": "denied" }),
            ]
        );
    }

    #[test]
    fn local_refusals_use_the_protocols_errors() {
        let refused: Response = Rejected {
            id: Some(2),
            error: ErrorCode::Unsupported,
        }
        .into();
        assert_eq!(
            forward(br#"{"v":1,"id":2,"op":"list"}"#),
            Err(refused.encode().trim_ascii_end().to_vec())
        );
    }
}
