//! Reads one value through the desktop app, the way WireTerm resolves a
//! profile's `wv://` reference:
//!
//! ```text
//! read_profile_password wv://<vault>/<item>/<field>
//! read_profile_password wv://<org>/<vault>/<item>/<field>
//! ```
//!
//! Each part is an id or a name (an id wins; a name must be unique); a `/`
//! in a name is written `%2F`. The value goes to stdout and nowhere else;
//! messages go to stderr. Exit status: 0 value printed, 2 wrong arguments,
//! 3 app not reachable or integration off, 4 locked, 5 no such or an
//! ambiguous reference, 6 refused or timed out, 1 anything else.
//!
//! Needs the unlocked desktop app with "Desktop-Integration einschalten".
//! Each `list` and `read` asks the user in the app first.

use std::io::{self, ErrorKind, Write};
use std::process::ExitCode;
use std::time::Duration;

use desktop_ipc::client::{self, Client, Error};
use desktop_ipc::{ErrorCode, Ref};
use zeroize::Zeroizing;

struct Reference {
    org: Option<String>,
    vault: String,
    item: String,
    field: String,
}

/// `%XX` back to the byte; `None` for a broken escape or non-UTF-8.
fn decode(part: &str) -> Option<String> {
    let bytes = part.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok().filter(|p| !p.is_empty())
}

fn parse(text: &str) -> Option<Reference> {
    let rest = text.strip_prefix("wv://")?;
    let mut parts = rest.split('/').map(decode).collect::<Option<Vec<_>>>()?;
    let org = match parts.len() {
        3 => None,
        4 => Some(parts.remove(0)),
        _ => return None,
    };
    let [vault, item, field] = <[String; 3]>::try_from(parts).ok()?;
    Some(Reference {
        org,
        vault,
        item,
        field,
    })
}

/// The one candidate whose id, else name, is `part`.
fn pick<'a, T>(
    what: &str,
    part: &str,
    mut candidates: Vec<(&'a str, Option<&'a str>, T)>,
) -> Result<T, String> {
    if let Some(i) = candidates.iter().position(|c| c.0 == part) {
        return Ok(candidates.swap_remove(i).2);
    }
    candidates.retain(|c| c.1 == Some(part));
    match candidates.len() {
        0 => Err(format!("no {what} {part:?}")),
        1 => Ok(candidates.pop().expect("one").2),
        n => Err(format!("{n} {what}s named {part:?}: use an id")),
    }
}

/// The item and field ids a reference names, by the same rules in this order:
/// organisation, vault, item, field.
fn resolve(items: &[Ref], r: &Reference) -> Result<(String, String), String> {
    let mut items: Vec<&Ref> = items.iter().collect();
    if let Some(org) = &r.org {
        let mut orgs: Vec<(&str, Option<&str>, ())> = Vec::new();
        for i in &items {
            if let Some(id) = i
                .org_id
                .as_deref()
                .filter(|id| !orgs.iter().any(|o| o.0 == *id))
            {
                orgs.push((id, i.org_name.as_deref(), ()));
            }
        }
        pick("organisation", org, orgs)?;
        items.retain(|i| {
            i.org_id.as_deref() == Some(org.as_str()) || i.org_name.as_deref() == Some(org.as_str())
        });
    }
    let mut vaults: Vec<(&str, Option<&str>, ())> = Vec::new();
    for i in &items {
        if !vaults.iter().any(|v| v.0 == i.vault_id) {
            vaults.push((&i.vault_id, i.vault_name.as_deref(), ()));
        }
    }
    pick("vault", &r.vault, vaults)?;
    items.retain(|i| i.vault_id == r.vault || i.vault_name.as_deref() == Some(r.vault.as_str()));
    let item = pick(
        "item",
        &r.item,
        items
            .iter()
            .map(|i| (i.item_id.as_str(), Some(i.title.as_str()), *i))
            .collect(),
    )?;
    let field = pick(
        "field",
        &r.field,
        item.fields
            .iter()
            .map(|f| (f.id.as_str(), f.label.as_deref(), f))
            .collect(),
    )?;
    Ok((item.item_id.clone(), field.id.clone()))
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
    let (item_id, field_id) = resolve(&items, reference).map_err(|e| Failure(5, e))?;
    let value = client
        .read(&item_id, &field_id)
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
        .and_then(|a| parse(a))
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

    fn refs() -> Vec<Ref> {
        serde_json::from_str(
            r#"[
            {"vaultId":"v1","vaultName":"Private","itemId":"i1","title":"prod","fields":[{"id":"password","label":null,"type":"concealed"}]},
            {"vaultId":"v2","vaultName":"Ops","orgId":"o1","orgName":"Acme","itemId":"i2","title":"prod","fields":[{"id":"f9","label":"Root","type":"concealed"}]}
        ]"#,
        )
        .unwrap()
    }

    #[test]
    fn a_reference_resolves_by_name_or_id() {
        let ok = |t: &str| resolve(&refs(), &parse(t).unwrap());
        assert_eq!(
            ok("wv://Private/prod/password").unwrap(),
            ("i1".into(), "password".into())
        );
        assert_eq!(
            ok("wv://Acme/Ops/prod/Root").unwrap(),
            ("i2".into(), "f9".into())
        );
        assert_eq!(ok("wv://v2/i2/f9").unwrap().0, "i2");
        assert!(ok("wv://Private/nope/password").is_err());
        // Two items named `prod` in different vaults are not mixed up.
        assert!(ok("wv://Ops/prod/password").is_err());
    }

    #[test]
    fn a_malformed_reference_is_refused() {
        for bad in [
            "x://a/b/c",
            "wv://a/b",
            "wv://a//c",
            "wv://a/b/%zz",
            "wv://a/b/c/d/e",
        ] {
            assert!(parse(bad).is_none(), "{bad}");
        }
        assert_eq!(parse("wv://a%2Fb/i/f").unwrap().vault, "a/b");
    }
}
