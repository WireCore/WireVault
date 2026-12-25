//! Reads one value through the desktop app, the way WireTerm resolves a
//! profile's `wv://` reference:
//!
//! ```text
//! read_profile_password wv://<vault>/<item>/<field>
//! read_profile_password wv://<org>/<vault>/<item>/<field>
//! read_profile_password 'wv://<vault>/<item>/<totp field>?attribute=totp'
//! ```
//!
//! Each part is an id or a name (an id wins; a name must be unique); a `/`
//! in a name is written `%2F`. The value goes to stdout and nowhere else;
//! messages go to stderr. The exit status mirrors the CLI's desktop mode
//! (`wirevault read`, docs/CLIENT.md): 0 value printed, 2 wrong arguments,
//! 3 app not reachable or integration off, 4 locked, 5 no such or an
//! ambiguous reference, 6 refused or timed out, 1 anything else.
//!
//! Needs the unlocked desktop app with "Desktop-Integration einschalten".
//! Each `list` and `read` asks the user in the app first.

use std::io::{self, ErrorKind, Write};
use std::process::ExitCode;
use std::time::Duration;

use desktop_ipc::client::{self, Client, Error};
use desktop_ipc::reference::Reference;
use desktop_ipc::{ErrorCode, FieldRef, Ref};
use zeroize::Zeroizing;

/// The item and field a reference names, by the CLI's rules
/// ([`desktop_ipc::resolve`]); `?attribute=totp` only on a `totp` field.
fn resolve<'a>(items: &'a [Ref], r: &Reference) -> Result<(&'a Ref, &'a FieldRef), String> {
    let (item, field) = desktop_ipc::resolve(items, r).map_err(|e| e.to_string())?;
    if r.totp && field.kind != "totp" {
        return Err(format!("{:?} is not a totp field", r.field));
    }
    Ok((item, field))
}

/// What went wrong, and the exit status for it.
struct Failure(u8, String);

fn fail(code: u8, text: &str) -> Failure {
    Failure(code, text.into())
}

fn from_client(error: Error) -> Failure {
    match error {
        Error::App(ErrorCode::Locked) => fail(4, "the WireVault desktop app is locked: unlock it"),
        Error::App(ErrorCode::AccountChanged) => fail(
            3,
            "the app switched to another account (or locked and unlocked) while waiting",
        ),
        Error::App(ErrorCode::Denied) => fail(6, "refused in the desktop app, or not answered"),
        Error::App(ErrorCode::NotFound) => fail(5, "the app has no such item or field"),
        Error::App(code) => Failure(1, format!("the app answered {code:?}")),
        Error::Io(e) => match e.kind() {
            ErrorKind::NotFound | ErrorKind::ConnectionRefused => fail(
                3,
                "the desktop app is not reachable: start it and enable the desktop integration",
            ),
            ErrorKind::PermissionDenied => {
                fail(3, "the socket belongs to another user: nothing was sent")
            }
            ErrorKind::TimedOut => fail(6, "no answer in time"),
            _ => Failure(1, format!("desktop socket: {e}")),
        },
        _ => Failure(1, "unknown error".into()),
    }
}

async fn run(reference: &Reference) -> Result<Zeroizing<String>, Failure> {
    let address = client::address().ok_or_else(|| fail(3, "no home folder: no socket address"))?;
    let mut client = Client::connect(&address, Duration::from_secs(2))
        .await
        .map_err(from_client)?;
    // `hello` needs no approval; keep it short.
    client.set_timeout(Duration::from_secs(5));
    let before = client
        .hello("read_profile_password")
        .await
        .map_err(from_client)?;
    if !before.integration {
        return Err(fail(
            3,
            "the desktop integration is switched off in the app",
        ));
    }
    if !before.unlocked || before.user_id.is_none() {
        return Err(fail(4, "the WireVault desktop app is locked: unlock it"));
    }
    // `list` and `read` wait for the user's answer in the app.
    client.set_timeout(client::REQUEST_TIMEOUT);
    let items = client.list().await.map_err(from_client)?;
    let (item, field) = resolve(&items, reference).map_err(|e| Failure(5, e))?;
    let value = client
        .read(&item.item_id, &field.id)
        .await
        .map_err(from_client)?;
    // The account must be the one that was unlocked when we began.
    client.set_timeout(Duration::from_secs(5));
    let after = client
        .hello("read_profile_password")
        .await
        .map_err(from_client)?;
    if after != before {
        return Err(fail(
            3,
            "the app switched accounts during the call: value dropped",
        ));
    }
    Ok(value)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(reference) = args
        .first()
        .filter(|_| args.len() == 1)
        .and_then(|a| Reference::parse(a).ok())
    else {
        eprintln!("usage: read_profile_password wv://<vault>/<item>/<field>");
        return ExitCode::from(2);
    };
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a runtime");
    match runtime.block_on(run(&reference)) {
        Ok(value) => match io::stdout().write_all(value.as_bytes()) {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => ExitCode::from(1),
        },
        Err(Failure(code, text)) => {
            eprintln!("{text}");
            ExitCode::from(code)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_totp_attribute_needs_a_totp_field() {
        let items: Vec<Ref> = serde_json::from_str(
            r#"[{"vaultId":"v1","vaultName":"P","itemId":"i1","title":"a","fields":[{"id":"otp","label":null,"type":"totp"},{"id":"pw","label":null,"type":"concealed"}]}]"#,
        )
        .unwrap();
        let parse = |t: &str| Reference::parse(t).unwrap();
        assert!(resolve(&items, &parse("wv://P/a/otp?attribute=totp")).is_ok());
        assert!(resolve(&items, &parse("wv://P/a/pw?attribute=totp")).is_err());
        assert!(resolve(&items, &parse("wv://P/a/pw")).is_ok());
    }
}
