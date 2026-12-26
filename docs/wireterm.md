# WireTerm and WireVault

How WireTerm reads secrets from the WireVault desktop app instead of storing
them: the client crate, references to vault entries, SSH through the app's
agent, and what to show when something fails. WireVault is the third secret
source next to 1Password (Go sidecar) and Bitwarden (HTTP). Nothing here needs
a sidecar: the client is a Rust crate that talks to a local socket.

This is the WireVault side. The app's settings and addresses are in
[desktop.md](desktop.md), the wire protocol in
[CLIENT.md](CLIENT.md#desktop-socket).

## Add the client

`crates/desktop-ipc` is not published to crates.io. Take it as a git
dependency, pinned to a commit (later to a release tag):

```toml
# WireTerm: src-tauri/Cargo.toml
[dependencies]
desktop-ipc = { git = "https://github.com/WireCore/WireVault", rev = "3c55ee6fc8f1b5d76abbce9f294b4bed379be69c" }
```

The `rev` is the newest commit that changed the code of `crates/desktop-ipc`
or of its listeners (`crates/local-listen`). There are no release tags yet;
once WireVault tags its releases, pin a tag instead (`tag = "v…"`).

Pin it. The socket protocol is versioned (version 1, only additive changes),
but the Rust API is not: types and functions may change between commits. A
floating `branch = "main"` would change under WireTerm's lockfile discipline
and could break a build without a code change on your side. Move the pin
deliberately, read the release notes, and keep `Cargo.lock` committed.

The WireVault repository is private for now. Cargo needs credentials to fetch
the dependency, on developer machines and in WireTerm's CI: SSH
(`git@github.com:WireCore/WireVault.git` as the `git` URL, with an agent or
deploy key) or a token, and `net.git-fetch-with-cli = true` in
`.cargo/config.toml` so cargo uses the system git and its credentials. The URL
changes if the repository moves.

The crate needs tokio (features `io-util`, `net`, `time`; your app has it).
It pulls `local-listen` and `wirevault-reference` (the `wv://` rules,
re-exported as `desktop_ipc::reference`) from the same repository by path,
which cargo resolves inside the git checkout. It does not depend on Tauri.

## Connect and check `hello`

```rust
use std::time::Duration;
use desktop_ipc::client::{Client, Error, Hello, address};

async fn connect_and_hello() -> Result<(Client, Hello), Error> {
    let address = address().expect("a home folder");
    let mut client = Client::connect(&address, Duration::from_secs(2)).await?;
    client.set_timeout(Duration::from_secs(5)); // hello needs no approval
    let hello = client.hello("wireterm").await?;
    Ok((client, hello))
}
```

The snippets in this guide are illustrative and are not compiled. The
compiled copies are the crate's rustdoc test (`cargo test -p desktop-ipc
--doc`) and the example `crates/desktop-ipc/examples/read_profile_password.rs`.

`address()` is `$XDG_RUNTIME_DIR/wirevault/desktop.sock` (else
`~/.wirevault/desktop.sock`) on Linux, `~/.wirevault/desktop.sock` on macOS and
`\\.\pipe\wirevault-desktop` on Windows. `hello` needs no approval and works
while the vault is locked. Check, in this order:

1. `integration`: false means the user has not switched on "Desktop-Integration
   einschalten" in the app (or the app is too old to say). Show: "Switch on the
   desktop integration in WireVault (Einstellungen)."
2. `unlocked`: false while locked or still loading. Show: "Unlock WireVault."
   Do not poll aggressively; once per user action is enough.
3. `server` and `user_id`: the connected origin and account (both `None`
   without one). Show them in your UI ("WireVault: user@server") so the user
   sees which account answers. Remember them, see
   [the account switch](#the-account-switch).

The string passed to `hello` is your own claim and is not shown to the user.
The approval dialog names the program from the socket's peer data (name,
process id, path).

## Approvals

Every `list` and every `read` asks the user in the desktop app. WireTerm only
waits. The app offers:

- "Einmal": this request only.
- "Bis zum Sperren": the same program (the path of its executable) and request
  type, without a dialog, until the vault locks or another account is
  connected. `list` and `read` are approved separately, and for `read` the
  grant covers fields of the same item only: another item asks again.
- "Ablehnen", or no answer within 60 seconds: `denied`.

Grants belong to the program's executable, not to a connection:
reconnecting does not ask again while the grant stands. WireTerm gets its own
grant because it is its own executable, and so does every other program. A
lock ends all grants. Dialogs come one at a time; at most 16 requests wait
besides the one shown, and one more is `denied` at once. The app closes a
connection that sends nothing for 60 s: on an end-of-file or broken-pipe error
at the start of a request, connect again instead of reporting a failure.

Because the user may take up to 60 s per dialog (and requests wait for their
turn), `list` and `read` need a long time limit: `client::REQUEST_TIMEOUT`
(125 s), which is the default. Set a short one only for `hello`. Tell the user
what is going on while you wait ("Waiting for approval in WireVault...") and
do it off the UI thread.

`read` carries an optional `purpose`. Leave it unset (the default). The only
value in use is `mcp`, which makes the app ask for every single read and
offer no "Bis zum Sperren"; it is for the CLI's MCP server, where an AI
assistant triggers reads. A terminal that connects with a profile needs the
normal grants: asking again for every host login would make the feature
unusable. If WireTerm itself later lets an AI agent trigger reads, set
`client.set_purpose(Some("mcp"))` on that connection.

## References to server entries

Do not store a password or key in a WireTerm profile. Store a reference, as
`op://` does for 1Password:

```
wv://<vault>/<item>/<field>
wv://<org>/<vault>/<item>/<field>
```

Each part is an id or a name (vault name, item title, and for the field its id
or the label `list` shows: for a built-in field the app sends the template's
label, e.g. `Password` for the field `password`; `label` may be null). Ids are stable;
names can be renamed. Prefer ids in a stored reference, names for something a
user types. A `/`, `?` or `%` in a name is written `%2F`, `%3F`, `%25`. An id
wins over a name; names are compared byte for byte; more than one match is an
error, never a guess. `?attribute=totp` (the only query) is allowed after a
`totp` field and means its current code; the app gives that code for a `totp`
field anyway. The full rules are in [CLIENT.md](CLIENT.md) (the `wv://`
references of the CLI); the example follows them.

To resolve a reference:

1. `list()` returns `Vec<Ref>`: `vault_id`, `vault_name`, `org_id`,
   `org_name`, `item_id`, `title` and `fields` (`id`, `label`, `kind`), never a
   value. (`list` asks for approval too.)
2. Pick the item and field by the rules above:
   `desktop_ipc::resolve(&items, &Reference::parse(text)?)` (with
   `desktop_ipc::reference::Reference`) gives the `Ref` and its `FieldRef`, or
   an error to show (`Usage` for a malformed reference, `NotFound` for none or
   several matches). The CLI resolves by the same code
   (`crates/reference`); the example
   `crates/desktop-ipc/examples/read_profile_password.rs` uses it.
3. `read(&item_id, &field_id)` returns the value as `Zeroizing<String>`. Hold
   it only as long as needed and hand it to the connection (the SSH or login
   attempt) directly; do not log it or write it to the profile store.

Cache the `list` result in memory for the session if you resolve many
references, and drop it when the vault locks or the account changes. Do not
persist it: item titles are not secret values but are private.

A field of type `totp` gives its current code (as many digits as the item sets, 6 to 8), an `sshKey` field its
public key only, a `passkey` is never handed out (`unsupported`). For an SSH
login use the agent below, not the private key.

The item type "Server/Host" (BAUPLAN 8.1) can name a WireTerm profile, and a
WireTerm profile can hold the `wv://` reference of its credentials. Importing
hosts is a later step; start with the reference in the profile.

## SSH through the app's agent

For SSH keys do not read the private key at all. The desktop app can run an
SSH agent ("SSH-Agent einschalten" in its settings) that asks the user before
it signs. Point the SSH connection at it:

| System  | Agent address                                                                    |
| ------- | -------------------------------------------------------------------------------- |
| Linux   | `$XDG_RUNTIME_DIR/wirevault/ssh-agent.sock` (else `~/.wirevault/ssh-agent.sock`) |
| macOS   | `~/.wirevault/ssh-agent.sock`                                                    |
| Windows | named pipe `\\.\pipe\wirevault-ssh-agent`                                        |

- For a child process (an `ssh` command in a terminal), set `SSH_AUTH_SOCK` in
  its environment to that path (Unix) or `\\.\pipe\wirevault-ssh-agent`
  (Windows, with the OpenSSH that ships with Windows,
  `C:\Windows\System32\OpenSSH\ssh.exe`; Git for Windows' `ssh` cannot open
  pipes). Set it for that child only, not for WireTerm's own process.
- For WireTerm's built-in SSH library, speak the agent protocol to the same
  address: request identities, then sign. No key leaves WireVault.
- Only keys the user marked "Im SSH-Agent anbieten" on that device are listed
  (private keys without a passphrase). A profile with a key that is not offered
  should say so ("Offer this key in WireVault's SSH agent").

Every signature asks first, but the user chooses how long the answer holds
([desktop.md](desktop.md#ssh-agent)):

- "Einmal": this signature. WireTerm may show "confirm in WireVault" and wait.
- "Bis zum Sperren": this key, for any host, until the vault locks. Later
  logins from WireTerm then sign without a dialog.
- "Immer für diesen Host": logins with this key to this host key, stored on
  disk on that device. Any local program then signs for that host without a
  question, and so does a host reached with agent forwarding (`ssh -A`).
- "Ablehnen", or no answer within 60 s: refused.

So WireTerm must not promise "every login is confirmed in WireVault" and must
not rely on a dialog appearing. A program whose path the app cannot learn
(macOS gives only the process id) gets no "Bis zum Sperren". A signature may
fail because the user refused; show that as a refusal, not as a broken key.

Because the agent and the socket are separate switches, check the agent
address exists before pointing at it, and fall back to a normal prompt if it
does not.

## Errors and what to show

| What happens                                    | In the client                                                                                             | Show the user                                                                                                                 |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| App not running, integration off, no socket     | `Error::Io` with `NotFound` or `ConnectionRefused`; or `hello` with `integration: false`                  | "WireVault is not reachable. Start the desktop app and switch on the desktop integration."                                    |
| Locked                                          | `hello.unlocked == false`, or `Error::App(Locked)` (at once, no dialog)                                   | "WireVault is locked. Unlock it, then try again." Offer a retry button.                                                       |
| Refused, or no answer within 60 s               | `Error::App(Denied)`                                                                                      | "WireVault refused (or did not answer in time)." Do not retry silently: each retry opens a dialog.                            |
| Account changed while waiting                   | `Error::App(AccountChanged)` (on the wire `denied` with `reason: "account_changed"`)                      | "WireVault switched to another account (or locked) meanwhile. Nothing was read." Not the user's refusal: offer a fresh start. |
| Pipe owned by another user (Windows)            | `Error::Io` with `PermissionDenied`                                                                       | "The WireVault socket is owned by another user. Not used." Nothing was sent. Treat as not reachable; do not retry.            |
| SSH: agent not running or its socket missing    | Connecting to the agent address fails (`NotFound`, `ConnectionRefused`), or the agent lists no keys       | "The WireVault SSH agent is not running (Einstellungen, SSH-Agent) or offers no key." Fall back to the normal prompt.         |
| SSH: vault locked                               | The agent brings the app forward and waits at most 60 s, then lists no keys or refuses the signature      | "Unlock WireVault, then try again."                                                                                           |
| SSH: signature refused                          | The agent answers `FAILURE` to the signature request                                                      | "WireVault refused the signature (or did not answer in time)." Do not retry silently.                                         |
| SSH: agent pipe owned by another user (Windows) | Check the agent pipe's owner before sending (as the client does for the socket); the SSH library does not | "The WireVault SSH pipe belongs to another user. Not used."                                                                   |
| Time limit                                      | `Error::Io` with `TimedOut`                                                                               | For `hello`: "WireVault does not answer." For `read`: "No answer in WireVault in time."                                       |
| Item or field gone                              | `Error::App(NotFound)`                                                                                    | "The entry or field no longer exists in WireVault." Offer to edit the reference.                                              |
| Not a valid answer, broken connection           | `Error::Io` with `InvalidData` or `UnexpectedEof`                                                         | "WireVault answered unexpectedly." Reconnect once.                                                                            |
| Passkey field, unknown op                       | `Error::App(Unsupported)`                                                                                 | "This field cannot be handed out."                                                                                            |
| Request refused as malformed                    | `Error::App(BadRequest)`                                                                                  | A WireTerm bug; log it without the values.                                                                                    |

Rules for all of them:

- After any error that is not `Error::App(..)` (a broken connection, a time
  limit, a bad answer) the connection is in an unknown state: drop the client
  and connect again for the next try.
- `Error::App(AccountChanged)` is `denied` with a reason on the wire (older
  clients read it as plain `denied`): never show it as the user's refusal.
- Match `Error` and `ErrorCode` with a wildcard arm (see below).
- Messages never contain a value; the client's `Display` does not either.

On Windows the client checks, before sending anything, that the pipe's server
runs as the same user as WireTerm. Pipe names are global, so another user could
otherwise serve `wirevault-desktop` and collect what you send. A failure is the
`PermissionDenied` row above.

## The account switch

The app can switch accounts or lock and unlock while a request waits for the
user. A profile written for account A must not be filled with a value of
account B. So:

1. Call `hello` before the first `list` and keep the result.
2. Call `list` and `read`.
3. Call `hello` again and compare the whole `Hello` with the first: the
   identity (`server`, the origin, and `user_id`, the account) and also
   `unlocked` and `integration`. Use the value only if they are equal.
   Otherwise drop the value (it is wiped when dropped) and show the
   account-switch message.

The app also answers `AccountChanged` itself when it notices during a request;
the second `hello` catches a switch that happened between requests on a long
connection. Do the comparison per operation (one login attempt), not once per
session. The CLI does the same around each `read`.

## Compatibility

- The protocol is version 1. Every change inside version 1 is additive:
  new fields in answers, new optional request fields (`purpose` was one), new
  error reasons. The app ignores unknown request fields; apps older than the
  client send fewer fields (`integration`, `vault_name`, `org_name` and
  `org_id` may be missing and read as false or `None`).
- `Hello`, `Error`, `ErrorCode`, `Ref` and `FieldRef` are `#[non_exhaustive]`.
  Match with a wildcard arm and read fields by name; do not build them
  yourself, and do not compare against a full struct literal. `Hello`'s
  equality (used for the account switch) stays valid.
- Treat an unknown error as "failed" with a generic message, never as
  success.
- A request with another `v` is answered `unsupported` (also an unknown `op`,
  or a field type a later version brings). Show "WireVault does not support
  this request" and point to the update.
- Upgrade path: bump the tag in `Cargo.toml`, run the example against the new
  app, and read the changelog for changes to the client API.

## Versions

Ship WireTerm against a desktop app at least as new as the Phase 5 release, and
tell the user to update the app if it is older. An older app still speaks
protocol 1 but lacks later additions:

- no `integration` in `hello`: it reads as `false`, as if the user had
  switched the integration off;
- no `vault_name`, `org_name`, `org_id` in `list`: all are `None`, so name
  references fail (they look like not-found) and only ids resolve;
- it ignores `purpose`: `client.set_purpose(Some("mcp"))` is a hint to a
  recent app, not a guarantee, and an old app lets "Bis zum Sperren" grants
  apply to such reads.

`hello` carries no app version. Detect an old app from what is missing: if
`integration` is false, say "Switch on the desktop integration in WireVault, and
update WireVault if you cannot find it" (both cases look alike); if `list`
returns items and every `vault_name` is `None`, the app is old: show "Update
the WireVault desktop app to use names in references" and offer to resolve ids
only. A WireTerm that relies on `purpose` must therefore not treat it as a
protection of its own.

## Try it

With the desktop app unlocked and the integration on:

```bash
cargo run -p desktop-ipc --example read_profile_password -- 'wv://Private/GitHub/password'
```

It prints the value to stdout and nothing else. Its exit codes mirror the
CLI's desktop mode ([CLIENT.md](CLIENT.md), `wirevault read`): 3 (not
reachable, integration off or account switched), 4 (locked), 5 (not found or
ambiguous), 6 (refused or timed out). The code is
[`crates/desktop-ipc/examples/read_profile_password.rs`](../crates/desktop-ipc/examples/read_profile_password.rs);
the crate's [README](../crates/desktop-ipc/README.md) has a shorter snippet.
