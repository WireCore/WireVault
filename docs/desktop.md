# WireVault desktop app

The desktop app (`apps/desktop`, Tauri 2) shows the same pages as the web
app and adds what a browser cannot: offline editing, an SSH agent, a local
socket for other programs, unlocking the browser extension, and Windows
Hello. It never signs in by itself: it connects through the web app of your
WireVault server and gets a session of its own. The protocol behind each
part is in [CLIENT.md](CLIENT.md#desktop-app-4).

## Install

Every GitHub release has the installers (`X.Y.Z` is the version):

| System                 | File                                                             |
| ---------------------- | ---------------------------------------------------------------- |
| Windows 10 and 11, x64 | `WireVault_X.Y.Z_x64-setup.exe` (NSIS, installs for your user)   |
| Debian, Ubuntu         | `WireVault_X.Y.Z_amd64.deb`                                      |
| Fedora, openSUSE       | `WireVault-X.Y.Z-1.x86_64.rpm`                                   |
| Other Linux, x86_64    | `WireVault_X.Y.Z_amd64.AppImage` (`chmod +x`, then start it)     |
| macOS                  | `WireVault_X.Y.Z_universal.dmg` (Apple silicon and Intel in one) |

Linux builds come from Ubuntu 22.04: they need glibc 2.35 or newer and
WebKitGTK 4.1 (the `.deb` and `.rpm` pull it in). There is no `.msi`: the
WiX installer refuses versions like `0.2.0-rc.1`.

### Unsigned builds (D24)

The installers are not code-signed yet. Your system warns once:

- **Windows:** SmartScreen says "Windows protected your PC". Click "More
  info", check that the publisher line says "Unknown publisher" and the file
  name is the one you downloaded, then "Run anyway".
- **macOS:** the app is signed ad hoc only, so Gatekeeper refuses to open it.
  Open it once, then go to System Settings, Privacy & Security, and click
  "Open Anyway" next to WireVault. Alternatively, after copying it to
  Applications: `xattr -dr com.apple.quarantine /Applications/WireVault.app`.
- **Linux:** nothing is checked for `.deb`, `.rpm` or AppImage files.

Download only from the GitHub release page of `WireCore/WireVault`. Once
installed, updates are verified (see below); the first download is not.

### Updates

The app checks the release's `latest.json` at start and under Einstellungen,
"Updates", "Nach Updates suchen". It installs only after you click
"Installieren und neu starten", and only a file signed with WireCore's update
key for exactly the announced version. Release candidates are never offered.

- Windows: the installer runs in passive mode (a progress bar, no questions)
  and restarts the app.
- AppImage: the file is replaced in place.
- `.deb` and `.rpm`: the update is the new package, installed with `dpkg -i`
  or `rpm -U`; the system asks for your password (`pkexec`, else `sudo`).
  Installing the package from your package manager works too.
- macOS: the app bundle is replaced.

A build without the update key (your own build, development) has the updater
off and says so in the settings.

## Connect

1. Start the app and enter your server's address (`https://vault.example.com`;
   `http` only for this machine, or with a warning for a private network
   address or a `.local` name).
2. "Im Browser verbinden" opens the web app's page `/connect-desktop` in your
   browser. Sign in there if needed (also through WireCloud), then click
   "Desktop-App verbinden". The page sends your browser back to the app on
   `127.0.0.1`; the app waits at most 5 minutes. The app exchanges what the
   browser brings for its own session and only then tells the browser
   (in German or English, after the browser's language) whether it worked;
   only then may the app's window talk to that server.
3. Unlock with your master password.

The app keeps its session token in the system's keyring (Windows Credential
Manager, macOS Keychain, Secret Service on Linux: service
`com.wirecore.wirevault`, account `session:<server>`). Without a keyring
nothing is stored and you connect again at every start.

The unlock screen shows the account's name (or email) and the server's host.
Name and email are those of the last connect (kept beside the account record,
not in the keyring); a rename on the server shows after the next connect.

Changing the master password, the account key, recovery codes, two-factor
sign-in, passkeys and sessions happens in the web app (Einstellungen, "Konto
in der Web-App verwalten"). "Trennen" ends the app's session and deletes what
the app stored for that account on this device; edits that have not reached
the server yet are lost after a question. A server that does not answer holds
"Trennen" up for at most 5 seconds; the session then ends when it expires.
The server stays reachable for the app's window until the app quits (Tauri
cannot take a granted address back).

Offline, the app opens and edits the last copy of your vault; edits wait,
encrypted, and are sent in order once the server answers again. Conflicting
edits are merged field by field; the note naming the fields that collided
stays, also across a restart, until you click "Verstanden". An edit the
server refuses for good offers "Verwerfen"; one it did not take just now (it
was busy or failing) offers "Erneut versuchen". An edit of an item whose
creation the server refused goes out as a new item.

### Settings

Einstellungen is one card per area, in this order: "SSH-Agent", "Server und
Konto" (server, the account you are connected as, "Trennen"), "Automatisch
sperren", "Windows Hello" (Windows only), "Programme auf diesem Rechner",
"Browser-Extension", "Schließen ins Tray" and "Updates". Offline, a pending
update and edits waiting for the server show as banners and a card above the
vault; the dialogs for SSH keys, programs and extension pairing share one
layout (what asks, for what, then the grant buttons). The look follows the
system's light or dark mode.

### Lock and tray

- Auto-lock after 15 minutes without use (1 to 240, or "Erst beim Beenden der
  App"). On Windows the system's idle time counts, elsewhere use of the app.
- Locks at once when the system locks or sleeps (Windows; Linux with logind),
  except with "Erst beim Beenden der App": then neither locks it, only quitting
  the app or "Sperren" does. On Linux the app delays the sleep (a logind
  delay inhibitor) until the vault is locked, at most 4 seconds.
- Unlocking starts the idle time anew: a lock that was still on its way when
  you unlocked does not lock again.
- Copied secrets leave the clipboard after 30 seconds.
- While the SSH agent, the desktop integration or the extension switch is on,
  closing the window keeps the app in the tray ("Öffnen", "Sperren",
  "Beenden"; the texts follow the app's language, sent by the frontend with
  `tray_texts`). Otherwise closing quits it.

## SSH agent

Off until you switch on "SSH-Agent einschalten" (Einstellungen, "SSH-Agent").
It runs while the app runs and offers only keys you marked "Im SSH-Agent
anbieten" on this device: items with an SSH key field holding a private key
without a passphrase. DSA and FIDO (`sk-`) keys are not offered.

A key with an OpenSSH certificate (the field "OpenSSH-Zertifikat" of the SSH
key) is offered twice: the key and, after it, the certificate. The
certificate signs with the key, after the same dialog. It is offered only
while it is a user certificate of that very key and valid (its start may be
up to 5 minutes ahead of the device's clock, its end counts exactly); else
the settings and the item say why it is not offered. The CA's signature is
the server's to check.

Its address:

| System  | Address                                                                                              |
| ------- | ---------------------------------------------------------------------------------------------------- |
| Linux   | `$XDG_RUNTIME_DIR/wirevault/ssh-agent.sock`, without `XDG_RUNTIME_DIR` `~/.wirevault/ssh-agent.sock` |
| macOS   | `~/.wirevault/ssh-agent.sock`                                                                        |
| Windows | named pipe `\\.\pipe\wirevault-ssh-agent`                                                            |

The settings show the exact address. Point `ssh` and `git` at it, either per
shell:

```bash
export SSH_AUTH_SOCK="$XDG_RUNTIME_DIR/wirevault/ssh-agent.sock"   # Linux
export SSH_AUTH_SOCK=~/.wirevault/ssh-agent.sock                  # macOS
```

```powershell
$env:SSH_AUTH_SOCK = "\\.\pipe\wirevault-ssh-agent"               # Windows
```

or for every host in `~/.ssh/config` (Windows:
`%USERPROFILE%\.ssh\config`):

```
Host *
    IdentityAgent ~/.wirevault/ssh-agent.sock
```

with the address of your system (on Linux the full runtime path, e.g.
`/run/user/1000/wirevault/ssh-agent.sock`; on Windows
`IdentityAgent \\.\pipe\wirevault-ssh-agent`). On Windows use the OpenSSH
that ships with Windows (`C:\Windows\System32\OpenSSH\ssh.exe`); Git for
Windows' own `ssh` cannot open named pipes, so set
`git config --global core.sshCommand C:/Windows/System32/OpenSSH/ssh.exe`.
The Windows service "OpenSSH Authentication Agent" uses another pipe and can
stay as it is.

Check: `ssh-add -L` lists the offered public keys.

Every signature asks first. The dialog shows the key, its fingerprint, the
program (name, process id, path) and, for an `ssh` login, the server's host
key fingerprint (with the name you gave it under "Host-Namen"; for a server
with a host certificate, the fingerprint of the key it certifies). A request
through a forwarded agent (`ssh -A`) says so ("Weiterleitung"): it comes from
the machine you forwarded the agent to. A connection names its host once; a
second `session-bind` on it is refused. Answers:

- "Einmal": this signature.
- "Bis zum Sperren": this key, for any host, until the vault locks; it never
  answers a request through a forwarded agent, which always shows the dialog
  with "Weiterleitung".
- "Immer für diesen Host": logins with this key to this host key, stored on
  this device (listed and deletable in the settings). Any local program that
  logs in to that host then signs without a question, and so does a host you
  connect to with agent forwarding (`ssh -A`) when it logs in to that host in
  turn.
- "Ablehnen", or no answer within 60 seconds: refused.

Requests wait for one dialog at a time, together with the desktop
integration's and the extension's: the app never shows two approval dialogs
at once. At most 16 requests wait, SSH agent and socket requests together,
so a burst of SSH signatures (an Ansible run on many hosts, say) can make a
socket request get `denied` at once. While the vault is locked, a list or
signature request brings the window forward to unlock and waits at most 60
seconds; then the list is empty and the signature refused.

## Desktop integration (local socket)

"Desktop-Integration einschalten" (Einstellungen, "Programme auf diesem Rechner") lets
programs such as the WireVault CLI or WireTerm read items: the list of items
without values, and single fields after your approval. Off by default.

| System  | Address                                                                                          |
| ------- | ------------------------------------------------------------------------------------------------ |
| Linux   | `$XDG_RUNTIME_DIR/wirevault/desktop.sock`, without `XDG_RUNTIME_DIR` `~/.wirevault/desktop.sock` |
| macOS   | `~/.wirevault/desktop.sock`                                                                      |
| Windows | named pipe `\\.\pipe\wirevault-desktop`                                                          |

On Linux and macOS the folder is `0700` and the socket `0600`; the Windows
pipes admit only your own user. A file at that place that is not WireVault's
is left alone and reported.

Each `list` and `read` asks: "Einmal", "Bis zum Sperren" (that program and
request type until the vault locks; for `read` only fields of the same item)
or "Ablehnen". A `read` from the CLI's MCP server (`wirevault mcp`, for an
AI assistant) asks every time: it offers no "Bis zum Sperren", and no earlier
grant answers it. A passkey's private key is never handed out; an SSH key field
gives its public key only, a TOTP field its current code (with as many digits
as the item sets, 6 to 8), never its secret. A field type this version does
not know is never handed out. The protocol (JSON lines, at most 64 KiB per request) is in
[CLIENT.md](CLIENT.md#desktop-socket); the crate `crates/desktop-ipc` has the
types and a test client (embedding the client in WireTerm:
[wireterm.md](wireterm.md)):

```bash
cargo run -p desktop-ipc --example client -- "$XDG_RUNTIME_DIR/wirevault/desktop.sock" list
```

**AI access (MCP)** in the settings shows which AI programs used `wirevault mcp`
on this computer and their last 100 calls, read from the CLI's log
([cli.md](cli.md#mcp-ai-assistants)). Each program states its name itself, and
the log is not tamper-proof.

## Unlocking the browser extension

With "Mit der Browser-Extension zusammenarbeiten" (Einstellungen,
"Browser-Extension") the unlocked app unlocks the WireVault extension in
Chrome, Edge and Firefox, without the master password. The app registers
itself as the native messaging host `com.wirecore.wirevault` for the browsers
it finds; it needs the system's keyring.

1. Connect the extension and the app to the same server and account.
2. Unlock the extension once with the master password. In its popup, under
   "Desktop-App", choose "Mit der Desktop-App koppeln" and allow the extra
   permission the browser asks for.
3. App and extension show the same six-digit code. Compare it and click
   "Koppeln" in the app.

One pairing runs at a time, at most five start per minute, and one ends
after 3 minutes at the latest. Another start meanwhile says the app is
already pairing ("Die Desktop-App koppelt gerade schon").

When the extension is locked it asks the app. "Jedes Mal fragen" (the
default) shows a dialog each time; "Gekoppelter Extension vertrauen" unlocks
a paired extension without asking while the app is unlocked (then a program
that can read your browser profile can unlock too). When the app locks, a
connected extension locks with it. Without the app the extension unlocks with
its password as before. "Entkoppeln" in the app or "Kopplung aufheben" in the
extension ends a pairing.

Only the extension ids the app knows may start the host: the Firefox add-on
`wirevault@wirecore.net`, and for Chrome and Edge the ids listed in the
release (until the store ids are known, only the development build's id).

## Windows Hello

Windows only; on Linux and macOS the option is not shown. Under Einstellungen,
"Windows Hello", "Mit Windows Hello entsperren" asks for your master password
once and then for Windows Hello. The app then keeps your account key
encrypted with a key that only Windows Hello can use, in its local app data
folder. The unlock page then offers "Mit Windows Hello entsperren".

Switching it on checks the master password without unlocking the vault
again. It switches itself off (and you unlock with the master password) after
a change of the master password or account key, after three failed attempts,
when the Windows Hello key is gone, when its stored file is damaged (the
unlock page says so; set it up again in the settings), and when you
disconnect the account. Canceling the Windows Hello prompt does not count as
a failure. The file is written to disk before it replaces the old one.

## Where the app keeps data

- Session token and pairing key: the system's keyring.
- Offline copy, waiting edits and their merge notes, agent and socket
  settings, pairings: the
  WebView's storage in the app's data folder, per server and account (the
  on/off switches per device).
- Windows Hello wrap: `%LOCALAPPDATA%\com.wirecore.wirevault\biometric\`.
- Native messaging manifests: see [CLIENT.md](CLIENT.md#native-messaging).

Nothing is stored in plain text: the offline copy and the waiting edits are
the server's ciphertext.
