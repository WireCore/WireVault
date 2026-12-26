# WireVault CLI (`wirevault`)

`wirevault` reads secrets from WireVault for shells, scripts, CI and servers:
one value (`read`), a command's environment (`run`), a config file
(`inject`), SSH keys (`ssh-agent`) and an AI assistant (`mcp`). It also
lists, creates and edits items. Values are decrypted on your machine; the
server only ever sees ciphertext.

This guide covers use. The protocol, every rule and limit in detail, is in
[CLIENT.md](CLIENT.md#cli-sessions-5) (CLI sessions, references, commands,
MCP) and [CLIENT.md](CLIENT.md#service-accounts-5) (service accounts).
Running the organisation's provisioner (`wirevault provision`) is described
in [self-hosting.md](self-hosting.md#11-provisioner).

## Install

Each release has a binary per platform: `wirevault-<version>-linux-x86_64`,
`-linux-arm64`, `-windows-x86_64.exe`, `-macos-arm64` and `-macos-x86_64`.
Check the download against the release's `SHA256SUMS`
(`sha256sum -c --ignore-missing SHA256SUMS`). Rename it to `wirevault`
(`wirevault.exe`), on Linux and macOS make it executable
(`chmod +x wirevault`), and put it on your `PATH`. The binaries are not
code-signed yet (D24): on macOS remove the quarantine flag
(`xattr -d com.apple.quarantine wirevault`), on Windows SmartScreen may warn.
The Linux binaries need glibc 2.35 or newer (Ubuntu 22.04). The image
`wirecore/wirevault-cli` has the same CLI, built from source on Debian.

Update the CLI and the desktop app together: the desktop mode needs the
desktop app of the same release (an older app is not recognised and does
not name its vaults).

From source: `cargo build --release --locked -p wirevault-cli`
(`target/release/wirevault`).

## Modes

| Mode           | For                                | Needs                                                                 |
| -------------- | ---------------------------------- | --------------------------------------------------------------------- |
| **desktop**    | your own computer                  | the desktop app, unlocked, with "Desktop-Integration" on              |
| **standalone** | a computer without the desktop app | `wirevault login` and `wirevault unlock` with your master password    |
| **token**      | CI and servers                     | a service account's token in `WIREVAULT_TOKEN` and `WIREVAULT_SERVER` |

Without `--mode` the CLI takes the first that works: a token in
`WIREVAULT_TOKEN`, then the desktop app, then standalone. `--mode
desktop|standalone|token` forces one. `wirevault status` shows the mode and
whether it is ready (exit code 0 ready, 3 not signed in, no app or a token
the server does not accept, 4 locked).

The desktop and token modes only read. Writing (`item create|edit|delete`)
needs the standalone mode.

## Desktop mode

In the desktop app: Einstellungen, "Desktop-Integration einschalten". The
app then asks for every request: once for the list of items, once for each
value ("Einmal", "Bis zum Sperren" or "Ablehnen"). A TOTP field gives its
current code, an SSH key field its public key only, a passkey never. Locked,
the CLI gets "locked" (exit code 4). More in
[desktop.md](desktop.md#desktop-integration-local-socket).

## Standalone: sign in and unlock

```bash
wirevault login --server https://vault.example.com
eval "$(wirevault unlock)"
```

- `login` opens the web app's page "Connect the CLI" in your browser. Sign
  in there if needed (also through WireCloud) and click "Connect CLI". Over
  SSH, or without a browser, use `wirevault login --no-browser`: it prints
  the page's address, and you paste the code the page shows (valid for 60
  seconds). The CLI gets a session of its own, listed in the web app's
  sessions, where you can end it.
- The session token goes to the OS keyring. Without one (most servers) it
  goes to a file readable only by you, with a warning.
- `unlock` asks for the master password (or reads it from stdin with
  `--password-stdin`) and prints `export WIREVAULT_SESSION=…`. Only a shell
  with that variable can read; `eval` keeps the key out of your shell
  history. On Windows (PowerShell):
  `$env:WIREVAULT_SESSION = wirevault unlock --raw`.
- `wirevault lock` makes every `WIREVAULT_SESSION` worthless. `wirevault
logout` also ends the session on the server.

Server addresses: `https`, or `http` only to this machine and private
network addresses (with a warning). `--insecure-http` (or
`WIREVAULT_INSECURE_HTTP=1`) allows `http` to any host, e.g. a compose
service name; secrets then travel unencrypted.

## References

`wv://<vault>/<item>/<field>`, for an org vault
`wv://<org>/<vault>/<item>/<field>`. Each part is a name or an id; an id
wins. A built-in field goes by its id (`password`, `username`, `notes`), a
custom field by its label. Encode `/`, `?` and `%` in a name as `%2F`, `%3F`
and `%25`. `?attribute=totp` gives a TOTP field's current code.

Names are compared exactly. No match is exit code 5, and so is a name that
matches more than one item or vault: the error lists the candidates' ids,
and the CLI never guesses. Use the id then (`wirevault item list` shows
them).

Items others shared with you are in the vault `shared`:
`wv://shared/<item>/<field>`. A vault of yours named `shared` wins over it.
They are read only in the CLI.

## Commands

```bash
# One value, without a line break when piped.
wirevault read "wv://Private/Mail/password"
PGPASSWORD="$(wirevault read wv://Ops/Prod/DB/password)" psql …

# References in a command's environment: from the environment or an env file.
# Its output shows <concealed by WireVault> for each value; its exit code is kept.
DB_PASSWORD=wv://Ops/Prod/DB/password wirevault run -- ./migrate
wirevault run --env-file .env.tpl -- npm start

# A template: each {{ wv://… }} is replaced; the file gets mode 0600.
wirevault inject -i config.yml.tpl -o config.yml

wirevault item list [--json]
wirevault item get "wv://Private/Mail" [--json] [--raw]   # --raw: control characters unescaped
wirevault item attachment get "wv://Private/Mail" cert.pem -o cert.pem
wirevault item create --vault Private --type login --title Mail \
    --field username=me@example.com --field password=-
wirevault item edit "wv://Private/Mail" --field password=-
wirevault item delete "wv://Private/Mail"

wirevault generate [--length 32] [--passphrase --words 6]
wirevault breach check          # reads the password from stdin or a prompt
```

- `read`, `run` and `inject` never give a passkey. An SSH key gives its
  public key; `--reveal-private` gives the private key (standalone and token
  mode).
- `run` masks only values of 4 bytes and more, and only as they are: a
  value the command transforms (base64, upper case, split) shows. Masking
  guards against accidents, not against a command written to leak.
  `--no-masking` hands the command the terminal.
- `run` passes a SIGINT or SIGTERM sent to it on to the command (a Ctrl-C
  in the terminal reaches the command directly). One sent to the whole
  process group (`kill -INT -<pgid>`) reaches the command twice: send it to
  `wirevault`'s process id instead.
- A value `run` (or the MCP tool `run_with_secrets`) puts in a command's
  environment is in the environment of everything the command starts, also
  of a process that keeps running after the command ended (a daemon,
  `nohup`, `cmd &`). `run` cannot take it back: start such a process
  without the variable (`env -u DB_PASSWORD …`) or outside `run`.
- On Windows an env file's key replaces a variable of the environment that
  differs only in case (`Db_Password` and `DB_PASSWORD`), as Windows treats
  them as one.
- `--field <name>=-` reads the value from a hidden prompt or stdin: never
  put a secret on the command line. A multi-line value (an SSH key) must be
  piped in (`--field key=- < id_ed25519`).
- `inject -o` refuses an existing output file (exit code 2); add `--force`
  to replace it, e.g. when a script runs it again.
- `item delete` moves the item to the trash. It asks first on a terminal;
  without one (a script, CI) it needs `--yes`, else exit code 2.
- `breach check` sends only 5 characters of the password's SHA-1 hash to
  the server.

## Service accounts (token mode)

A service account reads the vaults you share with it, for CI or a server.
It only reads, and joins no team.

1. In the web app, as owner or admin: organisation, **Settings**, **Service
   accounts**, **Create service account**. Pick the token's expiry (at most
   a year). The token `wvs_…` is shown once: copy it into your CI's secrets.
2. Share the vaults it needs: open the vault, **Share**, "Service accounts",
   **Add**. It always gets "Read".
3. Use it:

    ```yaml
    # GitHub Actions
    - run: wirevault run -- ./deploy.sh
      env:
          WIREVAULT_TOKEN: ${{ secrets.WIREVAULT_TOKEN }}
          WIREVAULT_SERVER: https://vault.example.com
          DB_PASSWORD: wv://Ops/Prod/DB/password
    ```

`WIREVAULT_SERVER` is required: the server that issued the token, never the
one of `login`. The CLI signs in, reads and ends its session for each call.
The server allows 60 sign-ins per minute and token from one address (120
per address in all); a rate-limited sign-in is tried once more after a few
seconds, then exit code 1. When a job needs many values, read them with one
`wirevault run` or `inject` per CI step (one sign-in) instead of a
`wirevault read` per value. An old server without service tokens is exit
code 1 ("update the server").
An expired or revoked token is exit code 3. **New token** makes another one
(an account can have several), **Revoke** ends one at once. Whoever holds a
token reads those vaults: give each pipeline its own and revoke it when it
leaks. When an owner or admin leaves the organisation, the tokens they made
are revoked; the web app marks the accounts they could open, recreate those.
A known gap: a manager who was already dormant (for example suspended in
WireCloud) and is then dropped by a WireCloud snapshot or contract keeps the
tokens they made until an owner or admin revokes them. After removing
someone in WireCloud, review the service accounts' tokens and revoke theirs.
For operators: [self-hosting.md](self-hosting.md#12-service-accounts).

## SSH agent

```bash
wirevault ssh-agent --key "wv://Ops/Deploy key" [--key …] [--confirm]
```

An SSH agent without a window, for the named keys only, in the standalone
and the token mode (the desktop app has its own agent). It runs in the
foreground: start it in a terminal or service of its own, and point
`SSH_AUTH_SOCK` at the path it prints (Windows: the pipe
`\\.\pipe\wirevault-cli-ssh-agent`). `--confirm` asks on the terminal before
each signature. It ends with Ctrl-C (exit code 0), `wirevault lock` (4) or
the end of the token's session (3). A key's OpenSSH certificate is listed
after the key and signs with it while it is a valid user certificate of that
key, as in the desktop app; at the start a note on stderr says why a stored
certificate is not offered.

## MCP (AI assistants)

`wirevault mcp` is a local MCP server over stdio. Configure it in the MCP
client:

```json
{ "command": "wirevault", "args": ["mcp"] }
```

The assistant finds items and gets `wv://` references, never values: it
runs commands with them (`run_with_secrets`, output masked) and fills files
(`inject_file`). It can create items and passwords (standalone mode only;
the server's audit log records them). Every tool call is logged to
`mcp-audit.log` in the config folder, without values; the server sees no
read, so reads are logged only there. `reveal_secret`, the one tool that
returns a value, is off unless you set `"mcp": {"revealSecret": true}` in
`config.json`, and works only in the desktop mode, with an approval in the
app for every value.

The limits, honestly:

- `run_with_secrets` runs whatever command the model asks for, as you, with
  the values it names: a command can send them anywhere. `inject_file`
  writes them where it is told, and the assistant can then read that file.
  **Keep the MCP client's confirmation of every tool call on** and read each
  command and path before you approve it.
- Item titles, labels, URLs and command output can carry instructions from
  whoever wrote them (prompt injection).
- Masking catches only values printed as they are.
- `create_item` copies a `{"reference": "wv://…"}` value as it is, into
  any vault you can write, including one other people read (an org vault).
- `mcp-audit.log` is not tamper-proof against the assistant: a
  `run_with_secrets` or `inject_file` call with `force` can delete or
  overwrite it.
- An assistant with a shell tool of its own, started from an unlocked shell
  (`WIREVAULT_SESSION` set), can run `wirevault read` directly, without the
  MCP server's masking and audit.
- Prefer the desktop mode: every value goes through a dialog there. Answer
  with "Einmal" while an assistant works; a "Bis zum Sperren" grant for
  `wirevault` also answers a `wirevault read` that a command starts. Never
  put `WIREVAULT_SESSION` or a token into the MCP client's config file.

Details: [CLIENT.md](CLIENT.md#cli-sessions-5), `wirevault mcp`.

## Exit codes

| Code | Meaning                               |
| ---- | ------------------------------------- |
| 0    | ok                                    |
| 1    | general error                         |
| 2    | wrong usage                           |
| 3    | not signed in, session or token ended |
| 4    | locked                                |
| 5    | not found or ambiguous                |
| 6    | refused (approval or permission)      |

`run` passes the command's exit code through. The provisioner keeps its own
codes ([self-hosting.md](self-hosting.md#11-provisioner)).

## Files

The config folder: `~/.config/wirevault` (Linux, `$XDG_CONFIG_HOME`),
`~/Library/Application Support/wirevault` (macOS), `%APPDATA%\wirevault`
(Windows); folder `0700`, files `0600`. It holds `config.json` (the server,
the MCP switch), the token file if there is no keyring, the sealed session
file of `unlock` (worthless without `WIREVAULT_SESSION`) and
`mcp-audit.log`.
