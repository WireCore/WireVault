# WireVault

WireVault is a zero-knowledge password manager: the server only ever stores
ciphertext. It consists of a Fastify server, a Rust core (also compiled to
WebAssembly), a Vue web app, a browser extension, a desktop app (Tauri) and a
mobile app (React Native).

The design is in [BAUPLAN.md](BAUPLAN.md).

## Features

- Accounts with a master password and recovery codes; the first account is the instance admin, further people join by invitation.
- Vault with items (login, note, card, identity, SSH key, API credential), folders, tags, search, trash and version history.
- Custom item types (personal or for an organisation) with required fields and defaults, and collections that group items across vaults.
- Organisations: invite people (also by registration link), vaults shared per member with read, write or manage rights, organisation key with fingerprints, admins see all vaults (switchable), audit log.
- Teams and key rotation: teams of an organisation (managed by owners and admins), vaults shared with a team, new keys for vaults, teams and the organisation after someone leaves (done automatically by an open client), and a list of passwords to change after an exit.
- Account recovery by organisation admins (switchable, needs "admins see all vaults"): a member who lost the master password and every recovery code asks the organisation, another owner or admin approves by hand after comparing a fingerprint; private vaults and other organisations come back with an old master password or recovery code. The account key can also be renewed in the settings.
- Provisioner: an organisation can run `wirevault provision` (image `wirecore/wirevault-cli`) on its own infrastructure, which hands team keys to new team members while nobody has the web app open.
- Two-factor sign-in (TOTP, backup codes, passkeys), optionally required for everyone.
- Security report: leaked (online or offline leak check), weak and reused passwords.
- Import (Bitwarden, Chrome, Edge, Firefox, generic CSV), encrypted and CSV export of chosen vaults (an organisation can keep members from exporting its vaults), SSH key export.
- Sessions: see where you are signed in and sign out other sessions.
- Browser extension for Chrome, Edge and Firefox: connects through the web app, fills logins after a click or shortcut, saves new and changed logins, generates passwords and stores passkeys in the vault. See [apps/extension/README.md](apps/extension/README.md).
- Desktop app for Windows, Linux and macOS: connects through the web app, works offline with merged edits, and adds an SSH agent, a local socket for other programs, unlocking of the browser extension and Windows Hello. See [docs/desktop.md](docs/desktop.md).
- Mobile app for Android (iOS written, not yet built or tested): connects through the web app (a QR code in its settings gives the server address), unlocks with the fingerprint, works offline with merged edits, fills logins as an Android autofill service and stores passkeys on Android 14+. No store release yet. See [docs/mobile.md](docs/mobile.md).
- WireCloud mode (`AUTH_MODE=wirecloud`): sign-in through WireCloud, companies as managed organisations with their roles and teams, revocations and suspensions from WireCloud's events (access is taken, data stays), and the plan's limits on vaults, items and members. Set-up in [docs/wirecloud.md](docs/wirecloud.md).
- Files and sharing: attachments on items (own key per file, file store on disk or S3), Send and Reverse Send (text or file through a link whose key stays in the URL fragment, with expiry, view limit and password), sharing a single item with a person or team, and emergency access (view or takeover after a waiting period).
- More types and import: server, database, Wi-Fi, license, certificate and kubeconfig items; import of 1Password `.1pux` and KeePass KDBX 4; SSH certificates in the desktop and CLI agent.
- Housekeeping: duplicate finder and bulk actions, reminders for expiring and long unedited items, 2FA hints, autofill of cards and addresses in the extension, security mails (new device, export, failed key proofs) and signed SIEM webhooks.
- Self-hosting with Docker Compose, MariaDB and optional Caddy for HTTPS.

The protocol for clients (formats, KDF bounds, flows, endpoints) is in [docs/CLIENT.md](docs/CLIENT.md).

## Quick start

This is an overview; the exact steps (download the files, create the secrets, set `.env`) are in [docs/self-hosting.md](docs/self-hosting.md).

```bash
mkdir wirevault && cd wirevault
# 1. download docker-compose.prod.yml, docker-compose.direct.yml, .env.example (as .env) and deploy/caddy/Caddyfile
# 2. create ./secrets/ (db_password, db_root_password, database_url, auth_secret)
# 3. edit .env: PUBLIC_URL and WIREVAULT_DOMAIN
docker compose up -d --wait
docker compose logs wirevault
```

Open `PUBLIC_URL` and create the first account (the admin).

Full guide with secrets, backup, updates and reverse proxies: [docs/self-hosting.md](docs/self-hosting.md). Releasing: [docs/releasing.md](docs/releasing.md). Security reports: [SECURITY.md](SECURITY.md).

## Status

Version 0.1, no external security audit.

## License

AGPL-3.0-only, see [LICENSE](LICENSE).

## Development

Everything runs in the dev container; the host only needs Docker.

```bash
# starts the server's database (wirevault_db), phpMyAdmin on :8081 and maildev on :8082
docker compose up -d
docker compose exec wirevault_dev sh -c 'cd /workspace && npm install'
# the core-wasm tests import packages/core-wasm/pkg, so build it first
docker compose exec wirevault_dev sh -c 'cd /workspace && ./scripts/build-wasm.sh'
docker compose exec wirevault_dev sh -c 'cd /workspace/apps/server && npx prisma migrate deploy'
docker compose exec wirevault_dev sh -c 'cd /workspace && npm test && npm run test:int -w @wirevault/server && npm run typecheck && npm run lint && npm run format:check'
docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test -p wirevault-core'
```

The S3 half of the file store tests (`apps/server/test/integration/blobStore.int.test.ts`) needs the S3 server of the profile `s3` (Versity Gateway); without it those tests skip with a message. With `S3_TEST_REQUIRED=1` they fail instead of skipping (for CI jobs that start the profile). Stop the container afterwards:

```bash
docker compose --profile s3 up -d wirevault_s3
docker compose exec -e S3_TEST_REQUIRED=1 wirevault_dev sh -c 'cd /workspace && npm run test:int -w @wirevault/server'
docker compose --profile s3 stop wirevault_s3
```

The desktop app (`apps/desktop`, Tauri) needs WebKitGTK, which only the desktop container has. Its crate is not in Cargo's `default-members`: in `wirevault_dev`, run `cargo test` and `cargo clippy` without `--workspace`. Build and test it in the desktop container (never beside another heavy step):

The service depends on the E2E database (`wirevault_e2e_db`, for the desktop E2E), and `run` starts it and leaves it running. Steps without the database take `--no-deps`; stop it after an E2E run with `docker stop wirevault_e2e_db`.

```bash
docker compose --profile desktop run --rm --no-deps wirevault_desktop sh -c 'cd /workspace && npm run test:rust -w @wirevault/desktop'
docker compose --profile desktop run --rm --no-deps wirevault_desktop sh -c 'cd /workspace/apps/desktop && npx tauri build --debug --no-bundle'
# second start: exits, brings the first window back (Xvfb, tauri-driver, session bus)
docker compose --profile desktop run --rm --no-deps wirevault_desktop sh -c 'cd /workspace && npm run e2e:smoke -w @wirevault/desktop'
# all desktop E2E (debug build, smoke, suite): needs the server and web builds below; takes the e2e database's suite lock.
# A plain `cargo build`/`cargo test` of the crate overwrites the debug binary with one that loads the dev server: build with tauri first.
docker compose --profile desktop run --rm wirevault_desktop sh -c 'cd /workspace && npm run e2e -w @wirevault/desktop'
docker stop wirevault_e2e_db
```

The server needs `DATABASE_URL`, `PUBLIC_URL` and `BETTER_AUTH_SECRET` (the dev container already sets `DATABASE_URL`); `npm run dev -w @wirevault/server` reads them from `apps/server/.env`.

Browser tests (build the web app, server, extension and the CLI in the dev container first; the provisioner test runs the CLI from the `cargo_target` volume). The web tests run against their own throwaway database, `wirevault_e2e_db`, which Compose starts with the `e2e` profile. The run resets its database, so it refuses to start unless the name in `DATABASE_URL` ends in `_e2e` (never run it in the dev container). The recovery test reads its mails from maildev (`wirevault_maildev`), which the `wirevault_e2e` run starts as well:

```bash
docker compose exec wirevault_dev sh -c 'cd /workspace && npm run build -w @wirevault/web && npm run build -w @wirevault/server && npm run build:e2e -w @wirevault/extension'
docker compose exec wirevault_dev sh -c 'cd /workspace && cargo build --release -p wirevault-cli'
docker compose --profile e2e run --rm wirevault_e2e sh -c 'cd /workspace && npx -w @wirevault/web playwright test'
docker compose --profile e2e run --rm wirevault_e2e sh -c 'cd /workspace && npx -w @wirevault/extension playwright test'
```

The Send and attachment specs also run over the S3 file store: start `wirevault_s3` (profile `s3`), then pass `-e E2E_STORAGE=s3` to the e2e container and name the specs, for example `docker compose --profile e2e run --rm -e E2E_STORAGE=s3 wirevault_e2e sh -c 'cd /workspace && npx -w @wirevault/web playwright test send attachments'`, and stop the S3 container afterwards.

The WireCloud mode has its own browser tests against a fake WireCloud (Chromium only), for the web app and for the extension. They reset and use the same database as the main suites, and nothing stops them from running together: run them after those, one at a time:

```bash
docker compose --profile e2e run --rm wirevault_e2e sh -c 'cd /workspace && npx -w @wirevault/web playwright test -c playwright.wirecloud.config.ts'
docker compose --profile e2e run --rm wirevault_e2e sh -c 'cd /workspace && npx -w @wirevault/extension playwright test -c playwright.wirecloud.config.ts'
```

The extension's browser tests need its e2e build (`build:e2e`: test hosts and page access granted up front, as headless Chromium cannot answer permission prompts; never a store build). Firefox and Edge cannot load the extension under Playwright; their manual checklist is in [docs/spikes/extension.md](docs/spikes/extension.md).

## Production image

The image contains the Prisma CLI and its entrypoint migrates the database before it starts the server (`MIGRATE_ON_START=false` skips that). To migrate by hand, the entrypoint runs any other command from `/app`:

```bash
docker run --rm -e DATABASE_URL=... <image> sh -c 'cd apps/server && npx prisma migrate deploy'
```

`scripts/smoke-image.sh <image>` starts the image against a throwaway MariaDB (the entrypoint migrates) and checks the running server.

The provisioner's image `wirecore/wirevault-cli` (the `wirevault` CLI, non-root, `provision` by default) is built from `.docker/cli/Dockerfile`:

```bash
docker build -f .docker/cli/Dockerfile -t wirecore/wirevault-cli:dev .
```

## Server environment

| Variable                                                                                     | Default      | Meaning                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HIBP_MODE`                                                                                  | `online`     | Leak check: `online` (api.pwnedpasswords.com, cached), `offline` (range files) or `off`. Other values abort startup.                                                                                                                                                                    |
| `HIBP_DATA_DIR`                                                                              | `/data/hibp` | Directory of the `<PREFIX>.txt` range files for `offline`.                                                                                                                                                                                                                              |
| `WEB_ROOT`                                                                                   | empty        | Directory of the built web app (`apps/web/dist`); empty means the server serves no web app.                                                                                                                                                                                             |
| `TRUST_PROXY`                                                                                | empty        | Who may set `X-Forwarded-For`: empty (nobody), `true`, a hop count or a list of addresses.                                                                                                                                                                                              |
| `SERVER_PORT`                                                                                | `80`         | Listen port.                                                                                                                                                                                                                                                                            |
| `RATE_LIMIT_MAX`                                                                             | `600`        | API requests (`/api/`) per minute and address before 429.                                                                                                                                                                                                                               |
| `DATABASE_URL` (`_FILE`)                                                                     | required     | MariaDB connection, `mysql://user:password@host:3306/database`.                                                                                                                                                                                                                         |
| `DATABASE_SSL`                                                                               | `false`      | `true` makes the database connection TLS-only and checks the certificate.                                                                                                                                                                                                               |
| `DATABASE_SSL_CA`                                                                            | empty        | Path to the CA file to trust for `DATABASE_SSL`.                                                                                                                                                                                                                                        |
| `DATABASE_CONNECTION_LIMIT`                                                                  | `5`          | Size of the database connection pool.                                                                                                                                                                                                                                                   |
| `HIBP_CACHE_MAX_BYTES`                                                                       | `52428800`   | Upper bound (50 MiB) of the online leak-check cache, as the sum of the cached body lengths.                                                                                                                                                                                             |
| `LOG_LEVEL`                                                                                  | `info`       | Log level: `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`.                                                                                                                                                                                                              |
| `PUBLIC_URL`                                                                                 | required     | Public address of the instance; base of invite links and cookies.                                                                                                                                                                                                                       |
| `BETTER_AUTH_SECRET` (`_FILE`)                                                               | required     | Signs sessions, at least 32 characters.                                                                                                                                                                                                                                                 |
| `REGISTRATION`                                                                               | `invite`     | After the first account (the instance admin): `invite` needs an invitation, `open` lets anyone in. Other values abort startup.                                                                                                                                                          |
| `INVITE_TTL_HOURS`                                                                           | `168`        | How long an invitation stays valid.                                                                                                                                                                                                                                                     |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` (`_FILE`), `SMTP_FROM` | empty        | Optional mail. `SMTP_FROM` is required when `SMTP_HOST` is set. Without mail there is no address confirmation and no password reset by the user; invitations come back as a link.                                                                                                       |
| `AUTH_MODE`                                                                                  | `local`      | `wirecloud`: people sign in with WireCloud, which manages companies, roles and teams. Its settings (`WIRECLOUD_URL`, `WIRECLOUD_OIDC_CLIENT_ID`, `WIRECLOUD_OIDC_CLIENT_SECRET` (`_FILE`) and optional ones) are in [docs/wirecloud.md](docs/wirecloud.md). Other values abort startup. |

## Locked out?

If an account has lost its authenticator app, backup codes and passkeys, the instance admin resets its two-factor sign-in under Users (a fresh sign-in is required). The user is signed out everywhere and gets a mail when SMTP is set; the master password is not affected.

If the only admin is locked out (for example with "require two-factor" on), reset the account from the command line inside the server container. Production image (working directory `/app`):

```bash
docker compose exec <server-service> node apps/server/dist/scripts/reset-2fa.js admin@example.com
```

Dev container (build first, the script runs from `dist/`):

```bash
docker compose exec wirevault_dev sh -c 'cd /workspace && npm run build -w @wirevault/server && npm run reset-2fa -w @wirevault/server -- admin@example.com'
```

The script removes TOTP, backup codes and passkeys of that account, ends its sessions and prints one line. It exits with code 1 for an unknown email. It reads the database from `DATABASE_URL`, like the server.
