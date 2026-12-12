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

Access to other sites is asked for once, when you first fill a login or use a
passkey on a page.

## Development

```bash
npm run build -w @wirevault/extension          # Chrome
npm run build:firefox -w @wirevault/extension  # Firefox
npm test -w @wirevault/extension
```

Store packages and release steps: `docs/releasing.md`.
