//! The desktop mode (a): values from the unlocked desktop app over its local
//! socket (`desktop_ipc::client`), each `list` and `read` only after the
//! user's approval in the app. Read only; the app decides what goes out: a
//! `totp` only as its current code, an `sshKey` only as its public key,
//! never a passkey.
//!
//! An account switch in the app during a call never gives a value of the
//! new account for a reference of the old one: `hello` before and again
//! after the `read` must name the same unlocked account, else no value goes
//! out (Review Focus 4). The app binds each waiting request to the account
//! it came in under as well.

use std::path::Path;
use std::time::Duration;

use desktop_ipc::ErrorCode;
use desktop_ipc::client::{self, Client, Hello};
use tokio::runtime::Runtime;
use zeroize::Zeroizing;

use crate::api::Error;
use crate::read;
use crate::reference::{self, Reference};

/// How the CLI names itself in `hello` (its own claim, not shown).
const CLIENT: &str = "wirevault-cli";
const CONNECT: Duration = Duration::from_secs(2);
/// `hello` needs no approval: the app answers at once.
const HELLO: Duration = Duration::from_secs(5);

/// A connection to an unlocked desktop app with the integration on.
pub struct Attached {
    runtime: Runtime,
    client: Client,
    hello: Hello,
}

fn unreachable() -> Error {
    Error::SignedOut(
        "the WireVault desktop app is not reachable: start the desktop app and enable the CLI socket"
            .into(),
    )
}

/// The app's account changed during the call: exit code 3, as the session
/// it began with ended.
fn switched() -> Error {
    Error::SignedOut(
        "the desktop app switched to another account (or locked and unlocked) during this call; \
         nothing was read"
            .into(),
    )
}

fn locked() -> Error {
    Error::Locked("the WireVault desktop app is locked: unlock the WireVault desktop app".into())
}

/// Attaches to the app at its usual address. Not reachable or the
/// integration off: exit code 3; locked: exit code 4; each with its hint.
pub fn attach() -> Result<Attached, Error> {
    attach_at(&client::address().ok_or_else(unreachable)?)
}

fn attach_at(address: &Path) -> Result<Attached, Error> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| Error::Other(format!("cannot start the socket client: {e}")))?;
    let (client, hello) = runtime
        .block_on(async {
            let mut client = Client::connect(address, CONNECT).await?;
            client.set_timeout(HELLO);
            let hello = client.hello(CLIENT).await?;
            Ok::<_, client::Error>((client, hello))
        })
        .map_err(|e| match e {
            // Windows: a pipe served by another user; nothing was sent.
            client::Error::Io(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                Error::SignedOut(format!(
                    "{e}: start the desktop app and enable the CLI socket"
                ))
            }
            _ => unreachable(),
        })?;
    if !hello.integration {
        return Err(unreachable());
    }
    if !hello.unlocked || hello.server.is_none() || hello.user_id.is_none() {
        return Err(locked());
    }
    Ok(Attached {
        runtime,
        client,
        hello,
    })
}

/// What a refusal of the app means for the CLI.
fn refused(error: client::Error) -> Error {
    match error {
        client::Error::App(ErrorCode::Locked) => locked(),
        // Not the user's refusal: the request outlived the account.
        client::Error::App(ErrorCode::AccountChanged) => switched(),
        client::Error::App(ErrorCode::Denied) => Error::Denied(
            "refused in the WireVault desktop app (or not answered within 60 s)".into(),
        ),
        client::Error::App(ErrorCode::NotFound) => {
            Error::NotFound("not_found: the desktop app has no such item or field".into())
        }
        client::Error::App(ErrorCode::Unsupported) => {
            Error::Denied("the desktop app does not hand out this field".into())
        }
        client::Error::App(_) => {
            Error::Other("the desktop app did not understand the request".into())
        }
        client::Error::Io(e) if e.kind() == std::io::ErrorKind::TimedOut => {
            Error::Other("the desktop app did not answer in time".into())
        }
        client::Error::Io(e) => Error::Other(format!(
            "lost the connection to the desktop app: {}",
            e.kind()
        )),
        _ => Error::Other("the desktop app's socket failed".into()),
    }
}

impl Attached {
    /// The connected account: `user <id> at <server>`.
    pub fn account(&self) -> String {
        format!(
            "user {} at {}",
            self.hello.user_id.as_deref().unwrap_or_default(),
            self.hello.server.as_deref().unwrap_or_default()
        )
    }

    /// The value `reference` names, by the field rules of the desktop mode.
    pub fn read(
        mut self,
        reference: &Reference,
        reveal_private: bool,
    ) -> Result<Zeroizing<String>, Error> {
        let Attached {
            runtime,
            client,
            hello: before,
        } = &mut self;
        runtime.block_on(async {
            client.set_timeout(client::REQUEST_TIMEOUT);
            let refs = client.list().await.map_err(refused)?;
            let (item, field) = reference::resolve_refs(&refs, reference)?;
            read::check_field(&field.id, &field.kind, reference.totp)?;
            if field.kind == "sshKey" && reveal_private {
                return Err(Error::Denied(
                    "the desktop app hands out only the public key of an SSH key; \
                     --reveal-private needs the standalone or the token mode"
                        .into(),
                ));
            }
            let value = client
                .read(&item.item_id, &field.id)
                .await
                .map_err(refused)?;
            client.set_timeout(HELLO);
            let after = client.hello(CLIENT).await.map_err(refused)?;
            if !after.unlocked {
                return Err(locked());
            }
            if (&after.server, &after.user_id) != (&before.server, &before.user_id) {
                return Err(switched());
            }
            Ok(value)
        })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::api::cli_exit_code;
    use desktop_ipc::{Op, Ref, Reply, Request, Response};
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixListener;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};

    /// The fake app: who is connected (changed by `then` after each
    /// request it answers) and what it holds per account.
    struct App {
        account: Option<(&'static str, bool)>,
        integration: bool,
        /// `read` answers that the account changed while it waited.
        reset: bool,
        /// Ops seen, in order.
        seen: Vec<String>,
    }

    fn refs(user: &str) -> Vec<Ref> {
        let field =
            |id: &str, kind: &str| serde_json::json!({ "id": id, "label": null, "type": kind });
        // The same item id under both accounts: only the account tells.
        vec![
            serde_json::from_value(serde_json::json!({
                "vaultId": format!("v-{user}"), "vaultName": "Private", "orgName": null, "orgId": null,
                "itemId": "i1", "title": "Mail",
                "fields": [
                    field("password", "concealed"),
                    field("otp", "totp"),
                    field("key", "sshKey"),
                    field("pk", "passkey"),
                ],
            }))
            .unwrap(),
        ]
    }

    /// Serves one client at a fresh socket; `then(app, op)` runs after each
    /// answer (an account switch, a lock).
    fn serve(
        name: &str,
        app: App,
        then: impl Fn(&mut App, &str) + Send + 'static,
    ) -> (PathBuf, Arc<Mutex<App>>) {
        let dir =
            std::env::temp_dir().join(format!("wv-cli-desktop-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("desktop.sock");
        let listener = UnixListener::bind(&path).unwrap();
        let app = Arc::new(Mutex::new(app));
        let shared = app.clone();
        std::thread::spawn(move || {
            let Ok((stream, _)) = listener.accept() else {
                return;
            };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut out = stream;
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                let request = Request::decode(line.trim_end().as_bytes()).unwrap();
                line.clear();
                let mut app = shared.lock().unwrap();
                let (op, result) = match (request.op, app.account) {
                    (Op::Hello { .. }, account) => (
                        "hello",
                        Ok(Reply::Hello {
                            server: account.map(|_| "https://vault.example".into()),
                            user_id: account.map(|(u, _)| u.into()),
                            unlocked: account.is_some_and(|(_, u)| u),
                            integration: app.integration,
                        }),
                    ),
                    (_, None | Some((_, false))) => ("locked", Err(ErrorCode::Locked)),
                    (Op::List, Some((user, true))) => {
                        ("list", Ok(Reply::List { items: refs(user) }))
                    }
                    (Op::Read { .. }, _) if app.reset => ("read", Err(ErrorCode::AccountChanged)),
                    (Op::Read { field_id, .. }, Some((user, true))) => (
                        "read",
                        Ok(Reply::Read {
                            value: format!("{field_id} of {user}").into(),
                        }),
                    ),
                    _ => ("other", Err(ErrorCode::Unsupported)),
                };
                app.seen.push(op.into());
                let response = Response {
                    id: Some(request.id),
                    result,
                };
                if out.write_all(&response.encode()).is_err() {
                    return;
                }
                then(&mut app, op);
            }
        });
        (path, app)
    }

    fn fake(account: Option<(&'static str, bool)>) -> App {
        App {
            account,
            integration: true,
            reset: false,
            seen: vec![],
        }
    }

    fn read(path: &Path, text: &str, reveal: bool) -> Result<String, Error> {
        let reference = Reference::parse(text).unwrap();
        attach_at(path)?
            .read(&reference, reveal)
            .map(|v| v.to_string())
    }

    fn failed(result: Result<String, Error>) -> (u8, String) {
        let error = result.unwrap_err();
        (cli_exit_code(&error), error.to_string())
    }

    #[test]
    fn reads_the_value_after_list_and_read() {
        let (path, app) = serve("ok", fake(Some(("u1", true))), |_, _| {});
        assert_eq!(
            read(&path, "wv://Private/Mail/password", false).unwrap(),
            "password of u1"
        );
        assert_eq!(app.lock().unwrap().seen, ["hello", "list", "read", "hello"]);
    }

    #[test]
    fn a_locked_app_is_exit_code_4_with_the_hint() {
        for account in [Some(("u1", false)), None] {
            let (path, _) = serve("locked", fake(account), |_, _| {});
            let (code, message) = failed(read(&path, "wv://Private/Mail/password", false));
            assert_eq!(code, 4, "{message}");
            assert!(
                message.contains("unlock the WireVault desktop app"),
                "{message}"
            );
        }
    }

    #[test]
    fn no_app_or_the_integration_off_is_exit_code_3_with_the_hint() {
        let nobody = std::env::temp_dir().join("wv-cli-desktop-nobody.sock");
        let (code_none, message) = failed(read(&nobody, "wv://Private/Mail/password", false));
        assert_eq!(code_none, 3);
        assert!(message.contains("start the desktop app and enable the CLI socket"));
        let mut off = fake(Some(("u1", true)));
        off.integration = false;
        let (path, app) = serve("off", off, |_, _| {});
        let (code_off, _) = failed(read(&path, "wv://Private/Mail/password", false));
        assert_eq!(code_off, 3);
        assert_eq!(app.lock().unwrap().seen, ["hello"], "nothing asked");
    }

    #[test]
    fn an_account_switch_during_the_call_gives_no_value_of_the_new_account() {
        // Switched after `list`: the `read` answers for u2, the second
        // `hello` names u2, nothing goes out.
        let (path, app) = serve("switch", fake(Some(("u1", true))), |app, op| {
            if op == "list" {
                app.account = Some(("u2", true));
            }
        });
        let result = read(&path, "wv://Private/Mail/password", false);
        let (code, message) = failed(result);
        assert_eq!(code, 3, "{message}");
        assert!(message.contains("switched to another account"), "{message}");
        assert!(!message.contains("of u2"));
        assert_eq!(app.lock().unwrap().seen, ["hello", "list", "read", "hello"]);

        // The app refused the `read` because the account changed while it
        // waited: the same exit code, not a refusal by the user (6).
        let mut reset = fake(Some(("u1", true)));
        reset.reset = true;
        let (path, _) = serve("reset", reset, |_, _| {});
        let (code, message) = failed(read(&path, "wv://Private/Mail/password", false));
        assert_eq!(code, 3, "{message}");
        assert!(message.contains("switched to another account"), "{message}");

        // Locked after the `read`: no value either.
        let (path, _) = serve("lock-after", fake(Some(("u1", true))), |app, op| {
            if op == "read" {
                app.account = Some(("u1", false));
            }
        });
        assert_eq!(
            failed(read(&path, "wv://Private/Mail/password", false)).0,
            4
        );
    }

    #[test]
    fn the_field_rules_of_the_desktop_mode() {
        let (path, _) = serve("totp", fake(Some(("u1", true))), |_, _| {});
        // A totp field gives what the app gives: its current code.
        assert_eq!(
            read(&path, "wv://Private/Mail/otp?attribute=totp", false).unwrap(),
            "otp of u1"
        );
        for (text, reveal, want) in [
            // Passkeys never, and not even asked.
            ("wv://Private/Mail/pk", false, 6),
            // The private SSH key only in the standalone or token mode.
            ("wv://Private/Mail/key", true, 6),
            ("wv://Private/Mail/password?attribute=totp", false, 2),
            ("wv://Private/Mail/nope", false, 5),
            ("wv://Other/Mail/password", false, 5),
        ] {
            let (path, app) = serve("rules", fake(Some(("u1", true))), |_, _| {});
            let (code, message) = failed(read(&path, text, reveal));
            assert_eq!(code, want, "{text}: {message}");
            assert_eq!(app.lock().unwrap().seen, ["hello", "list"], "{text}");
        }
        let (path, _) = serve("public", fake(Some(("u1", true))), |_, _| {});
        assert_eq!(
            read(&path, "wv://Private/Mail/key", false).unwrap(),
            "key of u1"
        );
    }
}
