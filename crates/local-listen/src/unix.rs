//! Unix sockets for the own user only: the folder `0700`, the socket `0600`.

use std::fs::{self, DirBuilder, Metadata, Permissions};
use std::io;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

use std::time::Duration;

use tokio::net::{UnixListener, UnixStream};
use tokio::task::JoinSet;

use super::{MAX_CONNECTIONS, Peer, Running};

pub type Stream = UnixStream;

/// The wait after a failed accept (out of file handles and the like).
const ACCEPT_PAUSE: Duration = Duration::from_millis(100);

#[derive(Debug)]
pub enum BindError {
    /// Another process listens there (a running WireVault).
    InUse,
    /// Something that is not ours is there (not a socket, or another user's);
    /// it is left alone.
    Foreign(PathBuf),
    Io(io::Error),
}

impl From<io::Error> for BindError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// The bound socket's file, removed when dropped (the listener stopped).
#[derive(Debug)]
pub struct SocketFile(PathBuf);

impl Drop for SocketFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Binds `path`, creating its folder `0700` (and making an existing one of
/// ours `0700`). A socket of ours that nobody listens on (a crash) is
/// replaced; one somebody listens on is `InUse`.
pub fn bind(path: &Path) -> Result<(UnixListener, SocketFile), BindError> {
    // SAFETY: geteuid has no preconditions and cannot fail.
    let own = unsafe { libc::geteuid() };
    let dir = path
        .parent()
        .ok_or_else(|| BindError::Foreign(path.into()))?;
    DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
    let meta = fs::symlink_metadata(dir)?;
    if !meta.is_dir() || meta.uid() != own {
        return Err(BindError::Foreign(dir.into()));
    }
    if meta.mode() & 0o777 != 0o700 {
        fs::set_permissions(dir, Permissions::from_mode(0o700))?;
    }
    match fs::symlink_metadata(path) {
        Ok(meta) => replace_stale(path, &meta, own)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let listener = UnixListener::bind(path)?;
    let file = SocketFile(path.into());
    // Nobody else gets in before this: the folder is ours alone.
    fs::set_permissions(path, Permissions::from_mode(0o600))?;
    Ok((listener, file))
}

/// Binds `path` and serves each client with `serve` until the returned
/// [`Running`] is dropped; at most [`MAX_CONNECTIONS`] at once, one more is
/// closed at once. Errors: `in_use` (another process listens there),
/// `foreign` (a file that is not ours is in the way, left alone), `failed`.
pub fn start<S, F>(path: &Path, serve: S) -> Result<Running, &'static str>
where
    S: Fn(Stream, Peer) -> F + Send + 'static,
    F: Future<Output = ()> + Send + 'static,
{
    let (listener, file) = bind(path).map_err(|error| match error {
        BindError::InUse => "in_use",
        BindError::Foreign(path) => {
            eprintln!("listener: {} is not ours, left alone", path.display());
            "foreign"
        }
        BindError::Io(error) => {
            eprintln!("listener: {}: {error}", path.display());
            "failed"
        }
    })?;
    let task = tokio::spawn(async move {
        serve_loop(
            || async { listener.accept().await.map(|(stream, _)| stream) },
            serve,
        )
        .await
    });
    Ok(Running { task, _file: file })
}

/// Serves what `accept` hands out, never more than [`MAX_CONNECTIONS`] at
/// once.
async fn serve_loop<A, AF, S, F>(mut accept: A, serve: S)
where
    A: FnMut() -> AF,
    AF: Future<Output = io::Result<UnixStream>>,
    S: Fn(Stream, Peer) -> F,
    F: Future<Output = ()> + Send + 'static,
{
    let mut connections = JoinSet::new();
    loop {
        let accepted = accept().await;
        while connections.try_join_next().is_some() {}
        match accepted {
            Ok(stream) if connections.len() < MAX_CONNECTIONS => {
                let peer = peer(&stream);
                connections.spawn(serve(stream, peer));
            }
            // Over the bound: dropped, so closed.
            Ok(_) => {}
            // Out of file handles and the like: again a little later.
            Err(_) => tokio::time::sleep(ACCEPT_PAUSE).await,
        }
    }
}

fn ours(meta: &Metadata, own: u32) -> bool {
    meta.file_type().is_socket() && meta.uid() == own
}

fn replace_stale(path: &Path, meta: &Metadata, own: u32) -> Result<(), BindError> {
    if !ours(meta, own) {
        return Err(BindError::Foreign(path.into()));
    }
    match std::os::unix::net::UnixStream::connect(path) {
        Ok(_) => Err(BindError::InUse),
        Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => {
            Ok(fs::remove_file(path)?)
        }
        Err(error) => Err(error.into()),
    }
}

/// The connected process: its pid from the socket (`SO_PEERCRED`, macOS
/// `LOCAL_PEERPID`), on Linux also its name and executable from `/proc`.
pub fn peer(stream: &UnixStream) -> Peer {
    let pid = stream
        .peer_cred()
        .ok()
        .and_then(|cred| cred.pid())
        .and_then(|pid| u32::try_from(pid).ok());
    match pid {
        #[cfg(target_os = "linux")]
        Some(pid) => from_proc(pid, Path::new("/proc")),
        #[cfg(not(target_os = "linux"))]
        Some(pid) => Peer {
            pid: Some(pid),
            ..Peer::default()
        },
        None => Peer::default(),
    }
}

#[cfg(target_os = "linux")]
fn from_proc(pid: u32, proc: &Path) -> Peer {
    let dir = proc.join(pid.to_string());
    Peer {
        pid: Some(pid),
        name: fs::read_to_string(dir.join("comm"))
            .ok()
            .map(|name| name.trim_end().to_string()),
        path: fs::read_link(dir.join("exe"))
            .ok()
            .map(|path| path.to_string_lossy().into_owned()),
    }
}

#[cfg(any(test, feature = "test-util"))]
/// Opens [`MAX_CONNECTIONS`] clients that each get an answer to
/// `request`, then checks that one more is closed without one, and that
/// a place freed is taken again. The clients stay open. For listener tests
/// (feature `test-util`).
pub async fn fill(path: &Path, request: &[u8]) -> Vec<UnixStream> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    async fn answered(path: &Path, request: &[u8]) -> Option<UnixStream> {
        let mut client = UnixStream::connect(path).await.unwrap();
        client.write_all(request).await.ok()?;
        let mut first = [0];
        let read = tokio::time::timeout(Duration::from_secs(5), client.read(&mut first));
        matches!(read.await.expect("answered or closed"), Ok(1)).then_some(client)
    }
    let mut clients = Vec::new();
    for i in 0..MAX_CONNECTIONS {
        clients.push(
            answered(path, request)
                .await
                .unwrap_or_else(|| panic!("{i}")),
        );
    }
    assert!(
        answered(path, request).await.is_none(),
        "one more is closed"
    );
    // Its connection ends; the listener counts it gone on the next accept.
    drop(clients.pop());
    tokio::time::sleep(Duration::from_millis(50)).await;
    clients.push(answered(path, request).await.expect("a freed place"));
    clients
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener as StdListener;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wv-listen-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn mode(path: &Path) -> u32 {
        fs::symlink_metadata(path).unwrap().mode() & 0o777
    }

    #[tokio::test]
    async fn the_folder_is_0700_and_the_socket_0600() {
        let dir = temp("modes");
        let path = dir.join("sub").join("agent.sock");
        let (_listener, file) = bind(&path).unwrap();
        assert_eq!(mode(&dir.join("sub")), 0o700);
        assert_eq!(mode(&path), 0o600);
        drop(file);
        assert!(!path.exists(), "removed when the listener stops");

        // An existing folder of ours with looser rights gets 0700.
        fs::set_permissions(dir.join("sub"), Permissions::from_mode(0o755)).unwrap();
        let (_listener, _file) = bind(&path).unwrap();
        assert_eq!(mode(&dir.join("sub")), 0o700);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_stale_socket_is_replaced_a_live_one_is_in_use() {
        let dir = temp("stale");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("agent.sock");
        // A crashed run: the file stays, nobody listens.
        drop(StdListener::bind(&path).unwrap());
        assert!(path.exists());
        let (listener, file) = bind(&path).unwrap();
        // A second start finds it listening and keeps its hands off.
        assert!(matches!(bind(&path), Err(BindError::InUse)));
        assert!(UnixStream::connect(&path).await.is_ok());
        drop((listener, file));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn a_foreign_file_is_reported_and_left_alone() {
        let dir = temp("foreign");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("agent.sock");
        fs::write(&path, "not a socket").unwrap();
        assert!(matches!(bind(&path), Err(BindError::Foreign(p)) if p == path));
        assert_eq!(fs::read_to_string(&path).unwrap(), "not a socket");

        // A link to a socket is no socket of ours either.
        fs::remove_file(&path).unwrap();
        let target = dir.join("other.sock");
        let _other = StdListener::bind(&target).unwrap();
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(matches!(bind(&path), Err(BindError::Foreign(_))));
        assert!(
            fs::symlink_metadata(&path)
                .unwrap()
                .file_type()
                .is_symlink()
        );

        // A folder in the way of the socket's folder.
        let blocked = dir.join("file").join("agent.sock");
        fs::write(dir.join("file"), "").unwrap();
        assert!(bind(&blocked).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn another_users_socket_is_foreign() {
        let dir = temp("uid");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("agent.sock");
        drop(StdListener::bind(&path).unwrap());
        let meta = fs::symlink_metadata(&path).unwrap();
        assert!(ours(&meta, meta.uid()));
        assert!(!ours(&meta, meta.uid() + 1));
        assert!(matches!(
            replace_stale(&path, &meta, meta.uid() + 1),
            Err(BindError::Foreign(_))
        ));
        assert!(path.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn at_most_max_connections_are_served_at_once() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let dir = temp("bound");
        let path = dir.join("x.sock");
        // Answers one byte to anything, then holds the connection.
        let running = start(&path, |mut stream, _| async move {
            let mut buf = [0; 16];
            while matches!(stream.read(&mut buf).await, Ok(1..)) {
                let _ = stream.write_all(b"!").await;
            }
        })
        .unwrap();
        let clients = fill(&path, b"?").await;
        assert_eq!(clients.len(), MAX_CONNECTIONS);
        drop(running);
        assert!(!path.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_failed_accept_pauses_the_loop_and_then_goes_on() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicUsize, Ordering};

        let calls = Arc::new(AtomicUsize::new(0));
        let served = Arc::new(AtomicUsize::new(0));
        let (counted, done) = (calls.clone(), served.clone());
        // Two failures, then one client, then nobody (waits for ever).
        let accept = move || {
            let call = counted.fetch_add(1, Ordering::SeqCst);
            async move {
                match call {
                    0 | 1 => Err(io::Error::from_raw_os_error(24)),
                    2 => Ok(UnixStream::pair().unwrap().0),
                    _ => std::future::pending().await,
                }
            }
        };
        let task = tokio::spawn(serve_loop(accept, move |_, _| {
            let done = done.clone();
            async move {
                done.fetch_add(1, Ordering::SeqCst);
            }
        }));
        let step = |ms| tokio::time::sleep(Duration::from_millis(ms));
        step(1).await;
        assert_eq!(calls.load(Ordering::SeqCst), 1, "the first accept failed");
        step(98).await;
        assert_eq!(calls.load(Ordering::SeqCst), 1, "no retry within the pause");
        step(2).await;
        assert_eq!(calls.load(Ordering::SeqCst), 2, "one retry after it");
        step(100).await;
        assert_eq!(calls.load(Ordering::SeqCst), 4, "then served, accepting on");
        assert_eq!(served.load(Ordering::SeqCst), 1);
        task.abort();
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn the_peer_is_the_connecting_process() {
        let dir = temp("peer");
        let path = dir.join("agent.sock");
        let (listener, _file) = bind(&path).unwrap();
        let _client = UnixStream::connect(&path).await.unwrap();
        let (server, _) = listener.accept().await.unwrap();
        let peer = peer(&server);
        assert_eq!(peer.pid, Some(std::process::id()));
        assert_eq!(
            peer.path.as_deref(),
            Some(std::env::current_exe().unwrap().to_str().unwrap())
        );
        let comm = fs::read_to_string("/proc/self/comm").unwrap();
        assert_eq!(peer.name.as_deref(), Some(comm.trim_end()));
        fs::remove_dir_all(&dir).unwrap();
    }
}
