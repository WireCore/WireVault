# WireVault

WireVault is a zero-knowledge password manager: the server only ever stores
ciphertext. It consists of a Fastify server, a Rust core (also compiled to
WebAssembly), a Vue web app and a browser extension.

The design is in [BAUPLAN.md](BAUPLAN.md).

## Phase 0 status

Phase 0 is a spike. Do not operate the image publicly: the leak-check proxy has no authentication yet.

## Development

Everything runs in the dev container; the host only needs Docker.

```bash
docker compose up -d
docker compose exec wirevault_dev sh -c 'cd /workspace && npm install'
# the core-wasm tests import packages/core-wasm/pkg, so build it first
docker compose exec wirevault_dev sh -c 'cd /workspace && ./scripts/build-wasm.sh'
docker compose exec wirevault_dev sh -c 'cd /workspace && npm test && npm run lint && npm run format:check'
docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test -p wirevault-core'
```

Browser tests (build the web app, server and extension in the dev container first):

```bash
docker compose exec wirevault_dev sh -c 'cd /workspace && npm run build -w @wirevault/web && npm run build -w @wirevault/server && npm run build -w @wirevault/extension'
docker compose --profile e2e run --rm wirevault_e2e sh -c 'cd /workspace && npx -w @wirevault/web playwright test'
docker compose --profile e2e run --rm wirevault_e2e sh -c 'cd /workspace && npx -w @wirevault/extension playwright test'
```

## Server environment

| Variable                                                                                     | Default      | Meaning                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HIBP_MODE`                                                                                  | `online`     | Leak check: `online` (api.pwnedpasswords.com, cached), `offline` (range files) or `off`. Other values abort startup.                                                              |
| `HIBP_DATA_DIR`                                                                              | `/data/hibp` | Directory of the `<PREFIX>.txt` range files for `offline`.                                                                                                                        |
| `WEB_ROOT`                                                                                   | empty        | Directory of the built web app (`apps/web/dist`); empty means the server serves no web app.                                                                                       |
| `TRUST_PROXY`                                                                                | empty        | Who may set `X-Forwarded-For`: empty (nobody), `true`, a hop count or a list of addresses.                                                                                        |
| `SERVER_PORT`                                                                                | `80`         | Listen port.                                                                                                                                                                      |
| `RATE_LIMIT_MAX`                                                                             | `600`        | Requests per minute and address before 429.                                                                                                                                       |
| `DATABASE_URL` (`_FILE`)                                                                     | required     | MariaDB connection, `mysql://user:password@host:3306/database`.                                                                                                                   |
| `PUBLIC_URL`                                                                                 | required     | Public address of the instance; base of invite links and cookies.                                                                                                                 |
| `BETTER_AUTH_SECRET` (`_FILE`)                                                               | required     | Signs sessions, at least 32 characters.                                                                                                                                           |
| `REGISTRATION`                                                                               | `invite`     | After the first account (the instance admin): `invite` needs an invitation, `open` lets anyone in. Other values abort startup.                                                    |
| `INVITE_TTL_HOURS`                                                                           | `168`        | How long an invitation stays valid.                                                                                                                                               |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` (`_FILE`), `SMTP_FROM` | empty        | Optional mail. `SMTP_FROM` is required when `SMTP_HOST` is set. Without mail there is no address confirmation and no password reset by the user; invitations come back as a link. |
