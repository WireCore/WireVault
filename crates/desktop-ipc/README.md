# desktop-ipc

Messages, framing and a client of the local socket of the WireVault desktop
app. The CLI uses the client; WireTerm embeds it to read values from the
unlocked app after the user's approval there. No Tauri; async on tokio (a
Unix socket, on Windows a named pipe).

```toml
# Pin a commit (once releases are tagged, a tag); the protocol is versioned,
# the Rust API is not yet. The repository is private for now: cargo needs SSH
# or token access to it.
desktop-ipc = { git = "https://github.com/WireCore/WireVault", rev = "3c55ee6fc8f1b5d76abbce9f294b4bed379be69c" }
```

```rust
use std::time::Duration;
use desktop_ipc::client::{Client, Error, address};

async fn example() -> Result<(), Error> {
    let address = address().expect("a home folder");
    let mut client = Client::connect(&address, Duration::from_secs(2)).await?;
    let before = client.hello("my-tool").await?;
    if before.unlocked && before.integration {
        client.set_timeout(Duration::from_secs(125)); // the user answers in the app
        let items = client.list().await?;
        let value = client.read(&items[0].item_id, &items[0].fields[0].id).await?;
        client.set_timeout(Duration::from_secs(5));
        if client.hello("my-tool").await? == before {
            // use `value`; it is wiped when dropped
        }
    }
    Ok(())
}
```

The snippet is illustrative; the compiled copy is the crate's rustdoc test.

- `Client::connect`, `hello`, `list`, `read`, `set_timeout`, `set_purpose`:
  see the rustdoc (`cargo doc -p desktop-ipc --open`).
- `Hello`, `Error`, `ErrorCode`, `Ref` and `FieldRef` are
  `#[non_exhaustive]`: match with a wildcard arm.
- `resolve` finds the item and field of a `wv://` reference
  (`reference::Reference`) in a `list`, by the CLI's rules.
- `examples/read_profile_password.rs` reads the value of a `wv://` reference:
  `cargo run -p desktop-ipc --example read_profile_password -- wv://Vault/Item/password`
- Integration guide for WireTerm: [docs/wireterm.md](../../docs/wireterm.md).
- Protocol: [docs/CLIENT.md](../../docs/CLIENT.md#desktop-socket).
