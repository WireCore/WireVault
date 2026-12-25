//! A client of the desktop socket, for the CLI and for WireTerm: where the
//! app listens, and `hello`, `list` and `read` with time limits. No Tauri;
//! async on tokio (a Unix socket, on Windows a named pipe).
//!
//! ```no_run
//! # async fn example() -> Result<(), desktop_ipc::client::Error> {
//! use std::time::Duration;
//! use desktop_ipc::client::{Client, address};
//!
//! let address = address().expect("a home folder");
//! let mut client = Client::connect(&address, Duration::from_secs(2)).await?;
//! let before = client.hello("my-tool").await?;
//! if before.unlocked && before.integration {
//!     // Each asks the user in the app first; allow for the dialog.
//!     client.set_timeout(Duration::from_secs(125));
//!     let items = client.list().await?;
//!     let value = client.read(&items[0].item_id, &items[0].fields[0].id).await?;
//!     // Use the value only if the same account is still connected.
//!     client.set_timeout(Duration::from_secs(5));
//!     if client.hello("my-tool").await? == before {
//!         // ... use `value` (wiped when dropped)
//!     }
//! }
//! # Ok(())
//! # }
//! ```
//!
//! A complete program: `examples/read_profile_password.rs`; a guide for
//! embedding the client: `docs/wireterm.md` in the repository.
//!
//! `read` names no `purpose` unless [`Client::set_purpose`] says so. With
//! none, the user may answer "Bis zum Sperren" in the app; with `mcp` the app
//! asks for each read. A program that is not an AI tool's bridge leaves it
//! unset.
//!
//! One request at a time per client, answered in order. After an error
//! other than [`Error::App`] (a broken connection, a time limit, an answer
//! that is none) the connection is in an unknown state: drop the client and
//! connect again.

use std::fmt;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::time::timeout;
use zeroize::Zeroizing;

use crate::{ErrorCode, MAX_LINE, Op, Ref, Reply, Request, Response, finish_line};

/// The socket's file name in the runtime folder (Linux, macOS); the app
/// listens on it too.
pub const SOCKET_FILE: &str = "desktop.sock";
/// The pipe's name (Windows): `\\.\pipe\wirevault-desktop`.
pub const PIPE_NAME: &str = "desktop";

/// The longest answer line a client accepts. Answers are not bound by
/// [`MAX_LINE`] (a `list` of a large vault is longer), but by this.
pub const MAX_ANSWER: usize = 256 * MAX_LINE;

/// How long a request may take unless [`Client::set_timeout`] says else:
/// `list` and `read` wait for their turn and the user's answer in the app,
/// up to 60 s each.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(125);

/// Where the app listens: Linux `$XDG_RUNTIME_DIR/wirevault/desktop.sock`
/// (else `~/.wirevault/desktop.sock`), macOS `~/.wirevault/desktop.sock`;
/// `None` without a home folder.
#[cfg(unix)]
pub fn address() -> Option<PathBuf> {
    local_listen::socket_path(SOCKET_FILE)
}

/// Where the app listens: `\\.\pipe\wirevault-desktop`.
#[cfg(windows)]
pub fn address() -> Option<PathBuf> {
    Some(local_listen::pipe_name(PIPE_NAME).into())
}

#[cfg(unix)]
type Stream = tokio::net::UnixStream;
#[cfg(windows)]
type Stream = tokio::net::windows::named_pipe::NamedPipeClient;

/// What can go wrong. Non-exhaustive: later versions may tell more.
#[derive(Debug)]
#[non_exhaustive]
pub enum Error {
    /// No app there (`NotFound`, `ConnectionRefused`), on Windows a pipe
    /// served by another user (`PermissionDenied`), the connection broke, a
    /// time limit ran out (`TimedOut`), or an answer that is none
    /// (`InvalidData`).
    Io(io::Error),
    /// The app's error answer.
    App(ErrorCode),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Io(error) => write!(f, "desktop socket: {error}"),
            Error::App(code) => write!(f, "the desktop app answered {code:?}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Error::Io(error)
    }
}

fn invalid(why: &'static str) -> Error {
    Error::Io(io::Error::new(io::ErrorKind::InvalidData, why))
}

fn timed_out() -> Error {
    Error::Io(io::ErrorKind::TimedOut.into())
}

/// `hello`'s answer: who is connected in the app. It needs no approval and
/// works while locked. Non-exhaustive: later versions may add fields.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct Hello {
    /// The connected server's origin; `None` without an account.
    pub server: Option<String>,
    /// The connected account; `None` without one.
    pub user_id: Option<String>,
    /// False while locked or still loading.
    pub unlocked: bool,
    /// `list` and `read` are switched on ("Desktop-Integration"); false
    /// while the socket runs for the browser extension only, and from apps
    /// that do not say.
    pub integration: bool,
}

/// A connection to the app's socket.
pub struct Client {
    stream: BufReader<Stream>,
    next: u64,
    timeout: Duration,
    purpose: Option<String>,
}

impl Client {
    /// Connects to `address` (see [`address`]) within `limit`. Requests
    /// then have [`REQUEST_TIMEOUT`] each.
    pub async fn connect(address: &Path, limit: Duration) -> Result<Self, Error> {
        let stream = timeout(limit, open(address))
            .await
            .map_err(|_| timed_out())??;
        Ok(Self {
            stream: BufReader::new(stream),
            next: 1,
            timeout: REQUEST_TIMEOUT,
            purpose: None,
        })
    }

    /// The time limit for each following request, from sending it to its
    /// whole answer.
    pub fn set_timeout(&mut self, limit: Duration) {
        self.timeout = limit;
    }

    /// The `purpose` every following `read` names (`mcp`: the app asks for
    /// each one). An empty one is none: the app refuses `purpose: ""`.
    pub fn set_purpose(&mut self, purpose: Option<&str>) {
        self.purpose = purpose.filter(|p| !p.is_empty()).map(str::to_owned);
    }

    /// Who is connected in the app; `client` names the caller (its own
    /// claim, not shown to the user).
    pub async fn hello(&mut self, client: &str) -> Result<Hello, Error> {
        let op = Op::Hello {
            client: client.into(),
        };
        match self.call(op).await? {
            Reply::Hello {
                server,
                user_id,
                unlocked,
                integration,
            } => Ok(Hello {
                server,
                user_id,
                unlocked,
                integration,
            }),
            _ => Err(invalid("not an answer to hello")),
        }
    }

    /// The items of the connected account, without values, after the
    /// user's approval in the app.
    pub async fn list(&mut self) -> Result<Vec<Ref>, Error> {
        match self.call(Op::List).await? {
            Reply::List { items } => Ok(items),
            _ => Err(invalid("not an answer to list")),
        }
    }

    /// One field's value, after the user's approval in the app; wiped when
    /// dropped.
    pub async fn read(
        &mut self,
        item_id: &str,
        field_id: &str,
    ) -> Result<Zeroizing<String>, Error> {
        let op = Op::Read {
            item_id: item_id.into(),
            field_id: field_id.into(),
            purpose: self.purpose.clone(),
        };
        match self.call(op).await? {
            Reply::Read { value } => Ok(value),
            _ => Err(invalid("not an answer to read")),
        }
    }

    async fn call(&mut self, op: Op) -> Result<Reply, Error> {
        let id = self.next;
        self.next += 1;
        let request = Request { id, op }.encode();
        // Room for a usual answer from the start: a value is not copied
        // around by growing the buffer.
        let mut line = Zeroizing::new(Vec::with_capacity(4096));
        let exchange = async {
            self.stream.get_mut().write_all(&request).await?;
            (&mut self.stream)
                .take(MAX_ANSWER as u64 + 1)
                .read_until(b'\n', &mut line)
                .await
        };
        timeout(self.timeout, exchange)
            .await
            .map_err(|_| timed_out())??;
        let line = Zeroizing::new(
            finish_line(std::mem::take(&mut *line), MAX_ANSWER)?
                .ok_or_else(|| Error::Io(io::ErrorKind::UnexpectedEof.into()))?,
        );
        let response = Response::decode(&line).map_err(|_| invalid("not an answer"))?;
        if response.id != Some(id) {
            return Err(invalid("an answer to another request"));
        }
        response.result.map_err(Error::App)
    }
}

#[cfg(unix)]
async fn open(address: &Path) -> io::Result<Stream> {
    Stream::connect(address).await
}

/// A busy pipe (every instance taken) is tried again until the time limit.
/// Pipe names are global: a pipe served by a process of another user (one
/// who took the name while the app was not running) is refused before
/// anything is sent.
#[cfg(windows)]
async fn open(address: &Path) -> io::Result<Stream> {
    use tokio::net::windows::named_pipe::ClientOptions;
    const ERROR_PIPE_BUSY: i32 = 231;
    let pipe = loop {
        match ClientOptions::new().open(address) {
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            other => break other?,
        }
    };
    if !local_listen::pipe_server_is_own_user(&pipe) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "the desktop app socket is owned by another user",
        ));
    }
    Ok(pipe)
}

/// The client against the listener the app runs, on each platform (a
/// named pipe on Windows).
#[cfg(test)]
mod platform {
    use super::*;
    use tokio::io::AsyncWriteExt;

    #[test]
    fn hello_over_the_apps_listener() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        #[cfg(unix)]
        let path = {
            let dir = std::env::temp_dir().join(format!("wv-client-listen-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            dir.join(SOCKET_FILE)
        };
        #[cfg(windows)]
        let path = PathBuf::from(local_listen::pipe_name(&format!(
            "desktop-test-{}",
            std::process::id()
        )));
        runtime.block_on(async {
            let _running = local_listen::start(&path, |stream, _peer| async move {
                let mut stream = BufReader::new(stream);
                let mut line = Vec::new();
                while stream.read_until(b'\n', &mut line).await.unwrap_or(0) > 0 {
                    let request = Request::decode(line.trim_ascii_end()).unwrap();
                    line.clear();
                    let response = Response {
                        id: Some(request.id),
                        result: Ok(Reply::Hello {
                            server: None,
                            user_id: None,
                            unlocked: false,
                            integration: true,
                        }),
                    };
                    if stream.write_all(&response.encode()).await.is_err() {
                        break;
                    }
                }
            })
            .unwrap();
            let mut client = Client::connect(&path, Duration::from_secs(2))
                .await
                .unwrap();
            // Two requests on one connection, each with its own id.
            for _ in 0..2 {
                assert!(client.hello("test").await.unwrap().integration);
            }
        });
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::{BufRead, Write};
    use std::os::unix::net::UnixListener;
    use std::thread;

    /// A socket at a fresh path whose one client gets `answer` for each
    /// request line (its id filled in where it says `ID`).
    fn serve(name: &str, answers: Vec<String>) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wv-client-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(SOCKET_FILE);
        let listener = UnixListener::bind(&path).unwrap();
        thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
            let mut out = stream;
            for answer in answers {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 {
                    return;
                }
                let request = Request::decode(line.trim_end().as_bytes()).unwrap();
                let answer = answer.replace("ID", &request.id.to_string());
                if out.write_all(answer.as_bytes()).is_err() {
                    return;
                }
            }
            // Then answers nothing until the client hangs up.
            while reader.read_line(&mut String::new()).unwrap_or(0) > 0 {}
        });
        path
    }

    fn rt() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
    }

    const SECOND: Duration = Duration::from_secs(1);

    #[test]
    fn hello_list_and_read() {
        let path = serve(
            "ok",
            vec![
                r#"{"v":1,"id":ID,"ok":true,"server":"https://vault.example","userId":"u1","unlocked":true,"integration":true}
"#.into(),
                r#"{"v":1,"id":ID,"ok":true,"items":[{"vaultId":"v1","vaultName":"Private","orgName":null,"itemId":"i1","title":"Mail","fields":[{"id":"password","label":null,"type":"concealed"}]}]}
"#.into(),
                r#"{"v":1,"id":ID,"ok":true,"value":"hunter2"}
"#.into(),
                r#"{"v":1,"id":ID,"ok":false,"error":"denied"}
"#.into(),
            ],
        );
        rt().block_on(async {
            let mut client = Client::connect(&path, SECOND).await.unwrap();
            assert_eq!(
                client.hello("test").await.unwrap(),
                Hello {
                    server: Some("https://vault.example".into()),
                    user_id: Some("u1".into()),
                    unlocked: true,
                    integration: true,
                }
            );
            let items = client.list().await.unwrap();
            assert_eq!(items[0].vault_name.as_deref(), Some("Private"));
            assert_eq!(items[0].org_name, None);
            assert_eq!(&*client.read("i1", "password").await.unwrap(), "hunter2");
            assert!(matches!(
                client.read("i1", "password").await,
                Err(Error::App(ErrorCode::Denied))
            ));
        });
    }

    #[test]
    fn an_older_app_says_nothing_of_the_integration_or_the_names() {
        let path = serve(
            "old",
            vec![
                r#"{"v":1,"id":ID,"ok":true,"server":null,"userId":null,"unlocked":false}
"#.into(),
                r#"{"v":1,"id":ID,"ok":true,"items":[{"vaultId":"v1","itemId":"i1","title":"Mail","fields":[]}]}
"#.into(),
            ],
        );
        rt().block_on(async {
            let mut client = Client::connect(&path, SECOND).await.unwrap();
            let hello = client.hello("test").await.unwrap();
            assert!(!hello.integration && !hello.unlocked);
            let items = client.list().await.unwrap();
            assert_eq!(
                (items[0].vault_name.as_ref(), items[0].org_name.as_ref()),
                (None, None)
            );
        });
    }

    #[test]
    fn no_app_a_silent_app_a_wrong_id_and_an_overlong_answer_are_errors() {
        rt().block_on(async {
            let gone = std::env::temp_dir().join("wv-client-nobody-here.sock");
            let Err(Error::Io(e)) = Client::connect(&gone, SECOND).await else {
                panic!("connected to nothing");
            };
            assert_eq!(e.kind(), io::ErrorKind::NotFound);

            // Answers nothing: the time limit.
            let path = serve("silent", vec![]);
            let mut client = Client::connect(&path, SECOND).await.unwrap();
            client.set_timeout(Duration::from_millis(200));
            let Err(Error::Io(e)) = client.list().await else {
                panic!("an answer from nowhere");
            };
            assert_eq!(e.kind(), io::ErrorKind::TimedOut);

            let path = serve(
                "wrong-id",
                vec![
                    r#"{"v":1,"id":999,"ok":true,"value":"x"}
"#
                    .into(),
                ],
            );
            let mut client = Client::connect(&path, SECOND).await.unwrap();
            let Err(Error::Io(e)) = client.read("i", "f").await else {
                panic!("took another request's answer");
            };
            assert_eq!(e.kind(), io::ErrorKind::InvalidData);

            // An answer to another op is none.
            let path = serve(
                "wrong-op",
                vec![
                    r#"{"v":1,"id":ID,"ok":true,"items":[]}
"#
                    .into(),
                ],
            );
            let mut client = Client::connect(&path, SECOND).await.unwrap();
            assert!(matches!(client.read("i", "f").await, Err(Error::Io(_))));

            let long = format!(
                "{{\"v\":1,\"id\":ID,\"ok\":true,\"value\":\"{}\"}}\n",
                "x".repeat(MAX_ANSWER)
            );
            let path = serve("long", vec![long]);
            let mut client = Client::connect(&path, SECOND).await.unwrap();
            let Err(Error::Io(e)) = client.read("i", "f").await else {
                panic!("read past the limit");
            };
            assert_eq!(e.kind(), io::ErrorKind::InvalidData);
        });
    }

    #[test]
    fn the_address_is_the_apps() {
        if let Some(path) = address() {
            assert!(
                path.ends_with("wirevault/desktop.sock")
                    || path.ends_with(".wirevault/desktop.sock")
            );
        }
        assert_eq!(
            local_listen::pipe_name(PIPE_NAME),
            r"\\.\pipe\wirevault-desktop"
        );
    }
}
