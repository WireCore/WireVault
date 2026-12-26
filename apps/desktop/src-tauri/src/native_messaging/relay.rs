//! The host's relay: native messaging frames from the browser (a 4-byte
//! length in native byte order, then UTF-8 JSON) become lines on the app's
//! socket, and its answer lines become frames back. Only `hello` and the
//! `extension.*` ops pass; anything else is answered `unsupported` here.
//! A frame longer than a request line ([`MAX_LINE`]) ends the relay.

use std::io::{self, BufRead, Read, Write};
use std::sync::{Arc, Condvar, Mutex};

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

/// Browser → app → browser, one message at a time, until the browser
/// closes the port or the app its connection. Strictly in turn on the app's
/// side: the app answers each request in order, every extension flow waits
/// for one answer before its next request, and on Windows the pipe is
/// synchronous, where a read still waiting holds up any write on the same
/// handle. The browser's side is read on a thread of its own, so its end is
/// seen also while an answer is awaited (`extension.lock` waits until the
/// vault locks): then `on_end` runs (the host exits), but only once every
/// frame read before the end has gone out.
pub fn relay(
    mut input: impl Read + Send + 'static,
    mut output: impl Write,
    mut answers: impl BufRead,
    mut requests: impl Write,
    on_end: impl FnOnce() + Send + 'static,
) -> io::Result<()> {
    let (frames, incoming) = std::sync::mpsc::channel();
    // Frames read but not yet passed on: a request sent right before the
    // browser closes the port still reaches the app.
    let pending = Arc::new((Mutex::new(0usize), Condvar::new()));
    let reader = Arc::clone(&pending);
    std::thread::spawn(move || {
        loop {
            match read_frame(&mut input) {
                Ok(Some(frame)) => {
                    *reader.0.lock().unwrap() += 1;
                    if frames.send(Ok(frame)).is_err() {
                        return;
                    }
                }
                Ok(None) => {
                    let (count, passed) = &*reader;
                    drop(passed.wait_while(count.lock().unwrap(), |n| *n > 0));
                    return on_end();
                }
                Err(error) => return drop(frames.send(Err(error))),
            }
        }
    });
    let passed_on = || {
        let (count, passed) = &*pending;
        *count.lock().unwrap() -= 1;
        passed.notify_one();
    };
    let mut line = Vec::new();
    while let Ok(frame) = incoming.recv() {
        let frame = frame?;
        match forward(&frame) {
            Ok(request) => {
                requests.write_all(&request)?;
                requests.flush()?;
                passed_on();
                line.clear();
                if answers.read_until(b'\n', &mut line)? == 0 {
                    // The app went away: the browser sees the port close.
                    return Ok(());
                }
                write_frame(&mut output, line.trim_ascii_end())?;
            }
            Err(refusal) => {
                write_frame(&mut output, &refusal)?;
                passed_on();
            }
        }
    }
    Ok(())
}

/// Host mode: connects to the app's socket and relays; 1 when the app is
/// not there (not running, or its socket switched off).
pub fn run() -> i32 {
    let Some(socket) = connect() else {
        return 1;
    };
    let _ = relay(
        io::stdin(),
        io::stdout().lock(),
        io::BufReader::new(&socket),
        &socket,
        || std::process::exit(0),
    );
    0
}

#[cfg(unix)]
fn connect() -> Option<std::os::unix::net::UnixStream> {
    std::os::unix::net::UnixStream::connect(crate::ipc::listener::address()?).ok()
}

/// The named pipe opens as a file (as the example client does).
#[cfg(windows)]
fn connect() -> Option<std::fs::File> {
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(crate::ipc::listener::address()?)
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::cell::RefCell;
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

    /// The app on a pipe that serves one operation at a time, as Windows
    /// does for a synchronous handle: a read before its request would wait
    /// forever (and hold up the write that request needs), a write while an
    /// answer is unread would run beside a read. Both fail here instead.
    #[derive(Default)]
    struct App(RefCell<(Vec<Value>, Vec<u8>)>);

    impl Read for &App {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let answer = &mut self.0.borrow_mut().1;
            assert!(!answer.is_empty(), "read before the request: deadlock");
            let n = buf.len().min(answer.len());
            buf[..n].copy_from_slice(&answer[..n]);
            answer.drain(..n);
            Ok(n)
        }
    }

    impl Write for &App {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let (requests, answer) = &mut *self.0.borrow_mut();
            assert!(answer.is_empty(), "write while an answer waits");
            let request: Value = serde_json::from_slice(buf).unwrap();
            *answer =
                format!("{}\n", json!({ "v": 1, "id": request["id"], "ok": true })).into_bytes();
            requests.push(request);
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn run_app(input: Vec<u8>) -> (Vec<Value>, Vec<Value>) {
        let app = App::default();
        let mut output = Vec::new();
        relay(
            Cursor::new(input),
            &mut output,
            io::BufReader::new(&app),
            &app,
            || {},
        )
        .unwrap();
        (app.0.into_inner().0, frames(&output))
    }

    #[test]
    fn each_request_is_answered_before_the_next_goes_out() {
        let mut input = Vec::new();
        for value in [
            json!({ "v": 1, "id": 1, "op": "extension.pair", "publicKey": "k" }),
            json!({ "v": 1, "id": 2, "op": "list" }),
            json!({ "v": 1, "id": 3, "op": "extension.reveal", "nonce": "n" }),
            json!({ "v": 1, "id": 4, "op": "extension.paired" }),
        ] {
            input.extend(frame(&value));
        }
        let (requests, answers) = run_app(input);
        assert_eq!(
            requests.iter().map(|r| r["id"].clone()).collect::<Vec<_>>(),
            [json!(1), json!(3), json!(4)]
        );
        assert_eq!(
            answers,
            [
                json!({ "v": 1, "id": 1, "ok": true }),
                json!({ "v": 1, "id": 2, "ok": false, "error": "unsupported" }),
                json!({ "v": 1, "id": 3, "ok": true }),
                json!({ "v": 1, "id": 4, "ok": true }),
            ]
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
        let (requests, answers) = run_app(input);
        assert_eq!(
            requests.iter().map(|r| r["id"].clone()).collect::<Vec<_>>(),
            [json!(1), json!(4), json!(6)]
        );
        // The value with a line break inside still is one line.
        assert_eq!(requests[2]["publicKey"], "a\nb");
        assert_eq!(
            answers,
            [
                json!({ "v": 1, "id": 1, "ok": true }),
                json!({ "v": 1, "id": 2, "ok": false, "error": "unsupported" }),
                json!({ "v": 1, "id": 3, "ok": false, "error": "unsupported" }),
                json!({ "v": 1, "id": 4, "ok": true }),
                json!({ "v": 1, "id": 5, "ok": false, "error": "unsupported" }),
                json!({ "v": 1, "id": null, "ok": false, "error": "bad_request" }),
                json!({ "v": 1, "id": 6, "ok": true }),
                json!({ "v": 1, "id": null, "ok": false, "error": "bad_request" }),
            ]
        );
    }

    #[test]
    fn a_frame_too_long_ends_the_relay() {
        let mut input = (MAX_LINE as u32 + 1).to_ne_bytes().to_vec();
        input.extend(vec![b' '; MAX_LINE + 1]);
        let mut output = Vec::new();
        let mut socket = Vec::new();
        assert!(
            relay(
                Cursor::new(input),
                &mut output,
                &b""[..],
                &mut socket,
                || {}
            )
            .is_err()
        );
        assert!(socket.is_empty());
        assert!(output.is_empty());
    }

    #[test]
    fn the_apps_answer_line_becomes_a_frame_and_its_end_ends_the_relay() {
        let mut input = frame(&json!({ "v": 1, "id": 1, "op": "extension.lock" }));
        input.extend(frame(&json!({ "v": 1, "id": 2, "op": "hello" })));
        input.extend(frame(&json!({ "v": 1, "id": 3, "op": "hello" })));
        let answers = "{\"v\":1,\"id\":1,\"ok\":true,\"locked\":true}\r\n{\"v\":1,\"id\":2,\"ok\":false,\"error\":\"denied\"}\n";
        let (mut output, mut socket) = (Vec::new(), Vec::new());
        relay(
            Cursor::new(input),
            &mut output,
            answers.as_bytes(),
            &mut socket,
            || {},
        )
        .unwrap();
        assert_eq!(
            frames(&output),
            [
                json!({ "v": 1, "id": 1, "ok": true, "locked": true }),
                json!({ "v": 1, "id": 2, "ok": false, "error": "denied" }),
            ]
        );
        // The third went out, found the app gone, and the relay ended.
        assert_eq!(String::from_utf8(socket).unwrap().lines().count(), 3);
    }

    /// Bytes as they arrive on a pipe: blocks until the next chunk; the
    /// sender gone is the end.
    struct Pipe(std::sync::mpsc::Receiver<Vec<u8>>, Vec<u8>);

    impl Read for Pipe {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.1.is_empty() {
                match self.0.recv() {
                    Ok(chunk) => self.1 = chunk,
                    Err(_) => return Ok(0),
                }
            }
            let n = buf.len().min(self.1.len());
            buf[..n].copy_from_slice(&self.1[..n]);
            self.1.drain(..n);
            Ok(n)
        }
    }

    #[test]
    fn the_browser_closing_during_a_long_wait_ends_the_relay() {
        use std::sync::mpsc::channel;
        use std::time::Duration;
        let (browser, input) = channel();
        // The app never answers `extension.lock` (the vault stays open).
        let (_app, answers) = channel::<Vec<u8>>();
        let (ended, end) = channel();
        let (sent, requests) = channel();
        struct Requests(std::sync::mpsc::Sender<Vec<u8>>);
        impl Write for Requests {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                let _ = self.0.send(buf.to_vec());
                Ok(buf.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        std::thread::spawn(move || {
            relay(
                Pipe(input, Vec::new()),
                io::sink(),
                io::BufReader::new(Pipe(answers, Vec::new())),
                Requests(sent),
                move || ended.send(()).unwrap(),
            )
        });
        browser
            .send(frame(&json!({ "v": 1, "id": 1, "op": "extension.lock" })))
            .unwrap();
        // The lock is out and waits for its answer.
        requests.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(end.recv_timeout(Duration::from_millis(200)).is_err());
        // The browser closes the port (the extension locked or went away).
        drop(browser);
        end.recv_timeout(Duration::from_secs(5))
            .expect("the end is seen while waiting");
    }

    #[test]
    fn a_request_read_right_before_the_end_reaches_the_app_first() {
        use std::sync::mpsc::channel;
        use std::time::Duration;
        let socket = Arc::new(Mutex::new(Vec::new()));
        /// A slow app socket: the end would overtake the write.
        struct Slow(Arc<Mutex<Vec<u8>>>);
        impl Write for Slow {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                std::thread::sleep(Duration::from_millis(300));
                self.0.lock().unwrap().extend_from_slice(buf);
                Ok(buf.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let (ended, end) = channel();
        let written = Arc::clone(&socket);
        // The app never answers, as for `extension.lock`.
        let (_app, answers) = channel::<Vec<u8>>();
        let input = frame(&json!({ "v": 1, "id": 1, "op": "extension.lock" }));
        let slow = Slow(Arc::clone(&socket));
        std::thread::spawn(move || {
            relay(
                Cursor::new(input),
                io::sink(),
                io::BufReader::new(Pipe(answers, Vec::new())),
                slow,
                move || ended.send(written.lock().unwrap().len()).unwrap(),
            )
        });
        let at_end = end.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(at_end > 0, "the host ended before the request went out");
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
