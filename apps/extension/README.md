# WireVault browser extension

Fills logins, saves new ones, generates passwords and stores passkeys. Chrome,
Edge and Firefox (Manifest V3).

## Connect to your own server

The extension works with a WireVault server you run yourself (see
`docs/self-hosting.md`) or with WireCloud, which WireCore operates. Either way
the vault leaves your device only end-to-end encrypted, to that server. Open the popup, enter your server's address (for
example `https://vault.example.com`) and allow access to it when the browser
asks. Your browser then opens the server's connect page; sign in there and
confirm. The token is handed to the extension directly and never appears in a
URL. Nothing is sent anywhere else.

Filling logins, saving new ones and using passkeys on pages needs access to
all sites. Once connected, the popup offers "Allow on all sites"; the browser
then asks you. Without it the popup still works, and the action stays until
you allow it.

## The popup

A fixed 380×580 frame. Locked, it shows the server and the unlock form (with
"Mit Desktop-App entsperren" when the desktop app is paired). Unlocked, it
searches the vault; matches for the open tab come first, under the tab's host.
The gear in the header opens the settings: pairing with the desktop app, "Allow
on all sites", auto-lock, the list of sites that never save logins, and
passkeys. The lock button in the header locks the vault. The overlay on pages
(field menu, "Login speichern?", passkey dialogs) follows the popup's look and
the system's light or dark mode.

## Development

```bash
npm run build -w @wirevault/extension          # Chrome
npm run build:firefox -w @wirevault/extension  # Firefox
npm test -w @wirevault/extension
```

Store packages and release steps: `docs/releasing.md`.
