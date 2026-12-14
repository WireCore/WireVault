//! `wirevault login`: signs the CLI in through the server's web app (RFC
//! 8252, PKCE after RFC 7636), as the desktop app connects (`connect.rs`):
//!
//! - Loopback (default): a listener on `127.0.0.1` with a free port, the
//!   browser on `<server>/connect-cli?mode=loopback&…`; after the click there,
//!   the page sends it to `http://127.0.0.1:<port>/callback?code=…&state=…`.
//! - Paste (`--no-browser`): the URL on stderr, the page shows a one-time code
//!   (60 s), the user pastes it here.
//!
//! The CLI exchanges the code with its verifier for its own session (`POST
//! /api/v1/desktop/sessions`; the kind `cli` comes from the code). The
//! listener takes only `GET /callback` with `Host: 127.0.0.1:<port>` and the
//! right `state`; anything else gets a rejection and changes nothing. It
//! closes after the first match or after 5 minutes; foreign requests never
//! end the wait. At most 8 connections are served at once, each must send
//! its request within 5 seconds.

use std::io::{BufRead, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::json;
use sha2::{Digest, Sha256};
use wirevault_core::crypto::random_key;

use crate::api::{self, Api, Error};
use crate::config::Config;
use crate::session::{Session, Stored};

const CALLBACK_PATH: &str = "/callback";
/// How long the listener waits: sign in, perhaps a second factor, click.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// A browser sends its request at once; a slower connection only holds up.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// Connections served at once; one more is dropped at once.
const MAX_CONNECTIONS: usize = 8;
const MAX_REQUEST: usize = 8 * 1024;

// ---- PKCE and state ---------------------------------------------------------

/// `base64url(SHA-256(verifier))` without padding (S256).
pub fn challenge_for(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// 32 random bytes, base64url without padding (43 characters).
fn random() -> Result<String, Error> {
    let bytes = random_key().map_err(|_| Error::Other("no random numbers".into()))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes.as_slice()))
}

/// Verifier and its challenge.
pub fn new_pkce() -> Result<(String, String), Error> {
    let verifier = random()?;
    let challenge = challenge_for(&verifier);
    Ok((verifier, challenge))
}

/// Same length and equal, without the timing showing how far they match.
fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// The web app's page that asks for the click: with a port the loopback
/// mode, without one the paste mode.
pub fn connect_url(server: &str, port: Option<u16>, state: &str, challenge: &str) -> String {
    match port {
        Some(port) => format!(
            "{server}/connect-cli?mode=loopback&port={port}&state={state}&challenge={challenge}"
        ),
        None => format!("{server}/connect-cli?mode=paste&state={state}&challenge={challenge}"),
    }
}

/// The server's code: 32 bytes base64url, nothing else gets through.
fn valid_code(code: &str) -> bool {
    code.len() == 43
        && code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

// ---- The callback -----------------------------------------------------------

/// Why a request to the listener is not taken.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Rejection {
    Method,
    Path,
    Host,
    State,
    Malformed,
}

/// The code from a request head (request line and headers), if it is
/// `GET /callback?code=…&state=…` to exactly `127.0.0.1:<port>` with the
/// expected `state` and a code of the server's form.
pub fn parse_callback(head: &str, port: u16, expected_state: &str) -> Result<String, Rejection> {
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split(' ');
    let (Some(method), Some(target), Some(version), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(Rejection::Malformed);
    };
    if !version.starts_with("HTTP/1.") {
        return Err(Rejection::Malformed);
    }
    if method != "GET" {
        return Err(Rejection::Method);
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if path != CALLBACK_PATH {
        return Err(Rejection::Path);
    }
    // A browser sends the host it reached the listener under; another one
    // means a page reached it through a rebound name (DNS rebinding).
    let host = lines.take_while(|line| !line.is_empty()).find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.trim()
            .eq_ignore_ascii_case("host")
            .then(|| value.trim())
    });
    if host != Some(format!("127.0.0.1:{port}").as_str()) {
        return Err(Rejection::Host);
    }
    let (mut code, mut state) = (None, None);
    for pair in query.split('&') {
        match pair.split_once('=') {
            Some(("code", value)) => code = Some(value),
            Some(("state", value)) => state = Some(value),
            _ => {}
        }
    }
    if !state.is_some_and(|state| same(state, expected_state)) {
        return Err(Rejection::State);
    }
    match code {
        Some(code) if valid_code(code) => Ok(code.to_string()),
        _ => Err(Rejection::Malformed),
    }
}

/// The listener the web app redirects to, on `127.0.0.1` only.
pub struct Listener {
    listener: TcpListener,
    port: u16,
}

impl Listener {
    pub fn bind() -> Result<Self, Error> {
        let failed = |_| Error::Other("cannot open a port on 127.0.0.1 for the browser".into());
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(failed)?;
        let port = listener.local_addr().map_err(failed)?.port();
        Ok(Self { listener, port })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// Waits for the callback and returns its code. Takes exactly one
    /// matching request; the listener closes when this returns.
    pub fn wait(self, state: &str, timeout: Duration) -> Result<String, Error> {
        let deadline = Instant::now() + timeout;
        self.listener
            .set_nonblocking(true)
            .map_err(|_| Error::Other("cannot wait for the browser".into()))?;
        let (tx, rx) = mpsc::channel();
        let busy = Arc::new(AtomicUsize::new(0));
        loop {
            // Anything but a code changes nothing.
            if let Ok(code) = rx.try_recv() {
                return Ok(code);
            }
            if Instant::now() >= deadline {
                return Err(Error::Other(
                    "no answer from the browser within 5 minutes; run `wirevault login` again"
                        .into(),
                ));
            }
            match self.listener.accept() {
                Ok((stream, _)) => {
                    // Over the limit: dropped at once.
                    if busy.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                        busy.fetch_sub(1, Ordering::SeqCst);
                        continue;
                    }
                    // Each connection on its own: one that sends nothing does
                    // not hold up the right one.
                    let (tx, busy, port, state) =
                        (tx.clone(), busy.clone(), self.port, state.to_string());
                    thread::spawn(move || {
                        if let Some(Ok(code)) = serve(stream, port, &state) {
                            let _ = tx.send(code);
                        }
                        busy.fetch_sub(1, Ordering::SeqCst);
                    });
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                }
                // Out of file handles and the like: no busy loop.
                Err(_) => thread::sleep(Duration::from_millis(100)),
            }
        }
    }
}

/// The page the browser shows; nothing in it comes from the request.
fn page(heading: &str, text: &str) -> String {
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <title>WireVault</title><style>body{{font-family:system-ui,sans-serif;\
         max-width:28rem;margin:4rem auto;padding:0 1rem;line-height:1.5}}</style>\
         </head><body><h1>{heading}</h1><p>{text}</p></body></html>"
    )
}

/// Reads one request, answers it and says what it was; `None` if no request
/// came within [`REQUEST_TIMEOUT`].
fn serve(mut stream: TcpStream, port: u16, state: &str) -> Option<Result<String, Rejection>> {
    // Accepted sockets inherit non-blocking on some systems.
    stream.set_nonblocking(false).ok()?;
    let head = read_head(&mut stream, Instant::now() + REQUEST_TIMEOUT)?;
    let outcome = parse_callback(&head, port, state);
    let (status, body) = match outcome {
        Ok(_) => (
            "200 OK",
            page(
                "WireVault CLI signed in",
                "You can close this window and return to the terminal.",
            ),
        ),
        Err(Rejection::Path) => ("404 Not Found", page("Not found", "")),
        Err(Rejection::Method) => ("405 Method Not Allowed", page("Not allowed", "")),
        Err(_) => (
            "400 Bad Request",
            page(
                "Invalid request",
                "This request belongs to no sign-in of the WireVault CLI.",
            ),
        ),
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\n\
         Content-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; \
         base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.shutdown(std::net::Shutdown::Both);
    Some(outcome)
}

/// Reads up to the end of the headers, at most [`MAX_REQUEST`] bytes, until
/// `deadline` (also for a connection that sends one byte at a time).
fn read_head(stream: &mut TcpStream, deadline: Instant) -> Option<String> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    loop {
        let left = deadline.checked_duration_since(Instant::now())?;
        stream
            .set_read_timeout(Some(left.max(Duration::from_millis(1))))
            .ok()?;
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(end) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            return String::from_utf8(buffer[..end].to_vec()).ok();
        }
        if buffer.len() > MAX_REQUEST {
            return None;
        }
    }
}

// ---- The command ------------------------------------------------------------

/// Opens `url` in the system browser; `false` if there is no opener.
fn open_browser(url: &str) -> bool {
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    // Not `cmd /c start`: cmd would split the URL at `&`.
    #[cfg(windows)]
    let mut command = {
        let mut c = Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let mut command = Command::new("xdg-open");
    command
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .is_ok()
}

/// The code the user pastes, from stdin.
fn read_code() -> Result<String, Error> {
    eprint!("Code: ");
    let mut line = String::new();
    std::io::stdin()
        .lock()
        .read_line(&mut line)
        .map_err(|_| Error::Other("cannot read the code".into()))?;
    let code = line.trim();
    if !valid_code(code) {
        return Err(Error::Config(
            "that is not a code from the sign-in page (43 characters)".into(),
        ));
    }
    Ok(code.to_owned())
}

/// `wirevault login [--server <url>] [--no-browser] [--insecure-http]`.
pub fn login(
    config: &mut Config,
    server: Option<&str>,
    no_browser: bool,
    insecure_http: bool,
) -> Result<(), Error> {
    let input = server
        .or(config.server.as_deref())
        .ok_or_else(|| Error::Config("no server known yet; use --server <url>".into()))?;
    let origin = api::check_server(input, insecure_http)?;
    let (verifier, challenge) = new_pkce()?;
    let state = random()?;
    let code = if no_browser {
        let url = connect_url(&origin, None, &state, &challenge);
        eprintln!("Open this page in a browser, sign in and confirm:\n\n    {url}\n");
        eprintln!("Then paste the code it shows (valid for 60 seconds).");
        read_code()?
    } else {
        let listener = Listener::bind()?;
        let url = connect_url(&origin, Some(listener.port()), &state, &challenge);
        if !open_browser(&url) {
            eprintln!("No browser to open here; use `wirevault login --no-browser` over SSH.");
        }
        eprintln!("Confirm the sign-in in your browser. If it did not open, visit:\n\n    {url}\n");
        listener.wait(&state, CONNECT_TIMEOUT)?
    };
    let session: Session = Api::new(&origin, None)
        .json(
            "POST",
            "/api/v1/desktop/sessions",
            Some(&json!({ "code": code, "verifier": verifier })),
        )
        .map_err(|e| match e {
            Error::Http {
                status: 400 | 404,
                code,
            } => Error::Other(format!(
                "the code is invalid or has expired ({code}); run `wirevault login` again"
            )),
            other => other,
        })?;
    config.server = Some(origin.clone());
    config.save()?;
    if let Stored::File(path) = session.store(config)? {
        eprintln!(
            "warning: no usable keyring on this machine; the session token is in {} (mode 0600)",
            path.display()
        );
    }
    eprintln!("Signed in to {origin}. Run `wirevault unlock` next.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // RFC 7636, appendix B.
    const VERIFIER: &str = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const CHALLENGE: &str = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
    const STATE: &str = "s3cret_state-0123456789ab";
    const CODE: &str = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123-_6";

    #[test]
    fn pkce_follows_rfc_7636_appendix_b() {
        assert_eq!(challenge_for(VERIFIER), CHALLENGE);
    }

    #[test]
    fn generated_pkce_and_state_have_the_server_s_shape() {
        let (a, challenge) = new_pkce().unwrap();
        let (b, _) = new_pkce().unwrap();
        assert_ne!(a, b);
        // The server: 43–128 of [A-Za-z0-9-._~]; challenge exactly 43.
        assert_eq!(a.len(), 43);
        assert!(
            a.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-._~".contains(c))
        );
        assert_eq!(challenge, challenge_for(&a));
        assert_eq!(challenge.len(), 43);
        // The web page: state ^[A-Za-z0-9_-]{22,64}$.
        let state = random().unwrap();
        assert_eq!(state.len(), 43);
        assert!(
            state
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_".contains(c))
        );
    }

    #[test]
    fn the_browser_opens_the_server_s_cli_page() {
        assert_eq!(
            connect_url("https://vault.example", Some(4321), STATE, CHALLENGE),
            format!(
                "https://vault.example/connect-cli?mode=loopback&port=4321&state={STATE}&challenge={CHALLENGE}"
            )
        );
        assert_eq!(
            connect_url("https://vault.example", None, STATE, CHALLENGE),
            format!(
                "https://vault.example/connect-cli?mode=paste&state={STATE}&challenge={CHALLENGE}"
            )
        );
    }

    fn request(target: &str, host: &str) -> String {
        format!("GET {target} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: test\r\nAccept: */*")
    }

    fn ok_target() -> String {
        format!("/callback?code={CODE}&state={STATE}")
    }

    #[test]
    fn takes_the_callback_with_the_right_host_and_state() {
        assert_eq!(
            parse_callback(&request(&ok_target(), "127.0.0.1:5000"), 5000, STATE),
            Ok(CODE.into())
        );
        assert_eq!(
            parse_callback(
                &format!(
                    "GET /callback?state={STATE}&x=1&code={CODE} HTTP/1.1\r\nhost: 127.0.0.1:5000"
                ),
                5000,
                STATE
            ),
            Ok(CODE.into())
        );
    }

    #[test]
    fn rejects_a_wrong_or_missing_state() {
        for target in [
            format!("/callback?code={CODE}&state=other"),
            format!("/callback?code={CODE}"),
            format!("/callback?code={CODE}&state="),
            format!("/callback?code={CODE}&state={}", &STATE[1..]),
            format!("/callback?code={CODE}&state={STATE}x"),
        ] {
            assert_eq!(
                parse_callback(&request(&target, "127.0.0.1:5000"), 5000, STATE),
                Err(Rejection::State),
                "{target}"
            );
        }
    }

    #[test]
    fn rejects_a_wrong_method_path_or_host() {
        let ok = ok_target();
        for target in [
            "/favicon.ico".to_string(),
            format!("/callback/x?code={CODE}&state={STATE}"),
            format!("/?code={CODE}&state={STATE}"),
            format!("/CALLBACK?code={CODE}&state={STATE}"),
        ] {
            assert_eq!(
                parse_callback(&request(&target, "127.0.0.1:5000"), 5000, STATE),
                Err(Rejection::Path),
                "{target}"
            );
        }
        for method in ["POST", "HEAD", "OPTIONS"] {
            assert_eq!(
                parse_callback(
                    &format!("{method} {ok} HTTP/1.1\r\nHost: 127.0.0.1:5000"),
                    5000,
                    STATE
                ),
                Err(Rejection::Method),
                "{method}"
            );
        }
        for host in [
            "127.0.0.1:5001",
            "localhost:5000",
            "[::1]:5000",
            "evil.example:5000",
            "127.0.0.1",
        ] {
            assert_eq!(
                parse_callback(&request(&ok, host), 5000, STATE),
                Err(Rejection::Host),
                "{host}"
            );
        }
        assert_eq!(
            parse_callback(&format!("GET {ok} HTTP/1.1"), 5000, STATE),
            Err(Rejection::Host)
        );
    }

    #[test]
    fn rejects_malformed_requests_and_codes() {
        for head in [
            "",
            "GET",
            "GET /callback",
            "GET /callback HTTP/1.1 extra",
            "GET /callback FTP/1.0",
        ] {
            assert_eq!(
                parse_callback(head, 5000, STATE),
                Err(Rejection::Malformed),
                "{head:?}"
            );
        }
        for code in [
            "",
            &CODE[1..],
            &format!("{CODE}x"),
            "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123%20",
            "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123+/=",
        ] {
            assert_eq!(
                parse_callback(
                    &request(
                        &format!("/callback?code={code}&state={STATE}"),
                        "127.0.0.1:5000"
                    ),
                    5000,
                    STATE
                ),
                Err(Rejection::Malformed),
                "{code}"
            );
        }
    }

    fn send(port: u16, text: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        // A dropped connection may refuse the write.
        let _ = stream.write_all(text.as_bytes());
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        answer
    }

    fn head(target: &str, host: &str) -> String {
        format!("{}\r\n\r\n", request(target, host))
    }

    /// Whether the port refuses connections within about a second.
    fn closed(port: u16) -> bool {
        for _ in 0..20 {
            if TcpStream::connect(("127.0.0.1", port)).is_err() {
                return true;
            }
            thread::sleep(Duration::from_millis(50));
        }
        false
    }

    fn waiting(listener: Listener) -> thread::JoinHandle<Result<String, Error>> {
        thread::spawn(move || listener.wait(STATE, Duration::from_secs(20)))
    }

    #[test]
    fn the_listener_is_on_127_0_0_1_only() {
        let listener = Listener::bind().unwrap();
        let address = listener.listener.local_addr().unwrap();
        assert_eq!(address.ip(), std::net::Ipv4Addr::LOCALHOST);
        assert_eq!(address.port(), listener.port());
        assert!(listener.port() >= 1024);
    }

    #[test]
    fn the_listener_takes_exactly_one_callback_and_then_closes() {
        let listener = Listener::bind().unwrap();
        let port = listener.port();
        let host = format!("127.0.0.1:{port}");
        let waiting = waiting(listener);

        // Foreign requests are answered with a rejection; the wait goes on.
        let a = send(port, &head("/favicon.ico", &host));
        assert!(a.starts_with("HTTP/1.1 404"), "{a}");
        let b = send(
            port,
            &head(&format!("/callback?code={CODE}&state=x"), &host),
        );
        assert!(b.starts_with("HTTP/1.1 400"), "{b}");
        let c = send(port, &head(&ok_target(), "evil.example"));
        assert!(c.starts_with("HTTP/1.1 400"), "{c}");
        let d = send(
            port,
            &format!("POST {} HTTP/1.1\r\nHost: {host}\r\n\r\n", ok_target()),
        );
        assert!(d.starts_with("HTTP/1.1 405"), "{d}");

        let ok = send(port, &head(&ok_target(), &host));
        assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
        assert!(ok.contains("Cache-Control: no-store"), "{ok}");
        assert!(ok.contains("Referrer-Policy: no-referrer"), "{ok}");
        assert!(
            ok.contains("Content-Security-Policy: default-src 'none'"),
            "{ok}"
        );
        assert!(!ok.contains("<script"), "{ok}");
        assert!(!ok.contains(CODE), "{ok}");
        assert_eq!(waiting.join().unwrap().ok().as_deref(), Some(CODE));

        // A second callback reaches nobody: the port is closed.
        assert!(closed(port));
    }

    #[test]
    fn the_listener_gives_up_after_its_time() {
        assert_eq!(CONNECT_TIMEOUT, Duration::from_secs(300));
        let listener = Listener::bind().unwrap();
        let port = listener.port();
        let started = Instant::now();
        assert!(listener.wait(STATE, Duration::from_millis(100)).is_err());
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(closed(port));
    }

    #[test]
    fn foreign_and_empty_connections_never_end_the_wait() {
        let listener = Listener::bind().unwrap();
        let port = listener.port();
        let host = format!("127.0.0.1:{port}");
        let waiting = waiting(listener);
        for i in 0..30 {
            if i % 2 == 0 {
                send(port, &head("/favicon.ico", &host));
            } else {
                // Connects and closes without a word.
                drop(TcpStream::connect(("127.0.0.1", port)).unwrap());
            }
        }
        let ok = send(port, &head(&ok_target(), &host));
        assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
        assert_eq!(waiting.join().unwrap().ok().as_deref(), Some(CODE));
    }

    #[test]
    fn silent_connections_do_not_block_the_callback() {
        let listener = Listener::bind().unwrap();
        let port = listener.port();
        let host = format!("127.0.0.1:{port}");
        let waiting = waiting(listener);
        // Fewer than the slots: they hold theirs until their request time ends.
        let _silent: Vec<_> = (0..MAX_CONNECTIONS - 1)
            .map(|_| TcpStream::connect(("127.0.0.1", port)).unwrap())
            .collect();
        thread::sleep(Duration::from_millis(100));
        let started = Instant::now();
        let ok = send(port, &head(&ok_target(), &host));
        assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
        assert!(started.elapsed() < REQUEST_TIMEOUT);
        assert_eq!(waiting.join().unwrap().ok().as_deref(), Some(CODE));
    }

    #[test]
    fn a_slot_frees_after_the_request_time() {
        let listener = Listener::bind().unwrap();
        let port = listener.port();
        let host = format!("127.0.0.1:{port}");
        let waiting = waiting(listener);
        // All slots held by connections that never send a request: the next
        // one is dropped, until the request time frees the slots.
        let _silent: Vec<_> = (0..MAX_CONNECTIONS)
            .map(|_| TcpStream::connect(("127.0.0.1", port)).unwrap())
            .collect();
        thread::sleep(Duration::from_millis(200));
        let dropped = send(port, &head(&ok_target(), &host));
        assert_eq!(dropped, "", "over the limit: closed without an answer");
        thread::sleep(REQUEST_TIMEOUT + Duration::from_millis(500));
        let ok = send(port, &head(&ok_target(), &host));
        assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
        assert_eq!(waiting.join().unwrap().ok().as_deref(), Some(CODE));
    }
}
