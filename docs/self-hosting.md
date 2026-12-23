# Self-hosting WireVault

WireVault is a zero-knowledge password manager: the server stores ciphertext
only. This guide sets up one instance with Docker Compose: WireVault, MariaDB
and, optionally, Caddy for HTTPS. Status: version 0.1, no external audit yet
(see [SECURITY.md](../SECURITY.md)).

Every command below is a plain `docker compose ...` run in the install
directory. The operating mode is chosen in `.env` (`COMPOSE_FILE`,
`COMPOSE_PROFILES`), so never pass `-f` or `--profile`: `-f` overrides
`COMPOSE_FILE` and silently drops the direct-mode override.

Commands marked "(not tested)" are not part of the repository's smoke tests
(`scripts/smoke-compose.sh`, `scripts/smoke-image.sh`).

## 1. Requirements

- Docker with Compose v2.
- A domain name pointing at the server (for HTTPS).
- About 1 GB of RAM.
- With Caddy: ports 80 and 443 free and reachable from the internet (Let's
  Encrypt).

## 2. Installation

1. Create a directory and get the deployment files from the repository at the
   release tag you want to run (not tested):

    ```bash
    mkdir wirevault && cd wirevault
    mkdir -p deploy/caddy secrets
    base=https://raw.githubusercontent.com/WireCore/WireVault/0.1.0
    curl -fsSLO $base/docker-compose.prod.yml
    curl -fsSLO $base/docker-compose.direct.yml
    curl -fsSL $base/.env.example -o .env
    curl -fsSL $base/deploy/caddy/Caddyfile -o deploy/caddy/Caddyfile
    ```

2. Create the secrets. The password inside `database_url` must equal
   `db_password` and be URL-safe, so generate hex:

    ```bash
    chmod 700 secrets
    db_password=$(openssl rand -hex 16)
    printf '%s' "$db_password" >secrets/db_password
    openssl rand -hex 16 >secrets/db_root_password
    printf 'mysql://wirevault:%s@mariadb:3306/wirevault' "$db_password" >secrets/database_url
    openssl rand -hex 32 >secrets/auth_secret
    chmod 644 secrets/*
    ```

    The files must be readable for the container users (`mariadb`, `node`);
    the directory stays private.

3. Edit `.env`. Set `PUBLIC_URL` (must be `https://...`; `http://` is accepted
   only for exactly `localhost` and `127.0.0.1`) and keep exactly one mode
   block active (see below).

4. Start and check:

    ```bash
    docker compose up -d --wait
    docker compose logs wirevault
    ```

    The server migrates the database on start. The log shows the start line
    (`WireVault <version> starting: REGISTRATION=... TRUST_PROXY=...`).

### Mode A: with Caddy (default in `.env.example`)

```
COMPOSE_FILE=docker-compose.prod.yml
COMPOSE_PROFILES=caddy
WIREVAULT_DOMAIN=vault.example.com
```

`PUBLIC_URL` and `WIREVAULT_DOMAIN` must match (`https://vault.example.com`
and `vault.example.com`). Caddy gets a Let's Encrypt certificate and is the
only service with published ports (80, 443). WireVault publishes no port and
`TRUST_PROXY` is fixed to `1` (Caddy is the only peer and replaces any
`X-Forwarded-For` a client sends). `CADDY_TLS=internal` makes Caddy use its own
CA (tests, local use).

### Mode B: behind your own reverse proxy

```
COMPOSE_FILE=docker-compose.prod.yml:docker-compose.direct.yml
WIREVAULT_PORT=8080
```

Comment out the Caddy block. WireVault listens on `127.0.0.1:8080` only; your
proxy terminates HTTPS. See [section 4](#4-https-and-reverse-proxies) for
`TRUST_PROXY`.

## 3. First steps

- **The first account is the instance admin.** Until it exists the instance
  reports registration `setup`; afterwards registration follows
  `REGISTRATION` (`invite` by default).
- **Invitations**: the admin invites people in the admin area. With SMTP the
  invitation is mailed; without SMTP the API returns it as a link that you
  pass on yourself.
- **Organisation invitations also let people register**: under
  `REGISTRATION=invite` every signed-in user can create an organisation and
  invite any address to it, and a pending organisation invitation counts as
  an invitation to the instance. So not only the admin decides who gets an
  account.
- **SMTP (optional)**: set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`,
  `SMTP_USER`, `SMTP_FROM` in `.env` (`SMTP_FROM` is required when `SMTP_HOST`
  is set). Put the password into `secrets/smtp_password` and add one line to
  `.env`: `SMTP_PASSWORD_PATH=./secrets/smtp_password`. Without mail there is
  no address confirmation and no password reset by e-mail.
- **Required two-factor sign-in**: the admin can require TOTP or a passkey for
  everyone in the admin area. An account without a second factor then has to
  set one up first.
- **Two passwords and recovery codes**: every account has a login password and
  a separate master password that encrypts the vault. Eight recovery codes are
  shown once when the master password is set.

    **Nobody can reset the master password, not the admin and not you as
    operator: the server never sees it. If a user loses the master password
    and all recovery codes, the vault is gone.** Tell users to store the
    recovery codes offline.

- **Locked out of 2FA**: the admin resets another account's second factor in
  the admin area. If the only admin is locked out, run in the install
  directory (not tested):

    ```bash
    docker compose exec wirevault node apps/server/dist/scripts/reset-2fa.js admin@example.com
    ```

    It removes TOTP, backup codes and passkeys of that account and ends its
    sessions; the master password is not affected.

## 4. HTTPS and reverse proxies

**Caddy** is mode A above. `scripts/smoke-compose.sh` tests the setup with
`CADDY_TLS=internal` and checks that the Caddyfile parses in the default ACME
setting; issuing a real Let's Encrypt certificate is not tested.

**Your own proxy** (mode B). WireVault speaks plain HTTP on
`127.0.0.1:${WIREVAULT_PORT:-8080}`. The proxy must forward `Host` and set
`X-Forwarded-For`.

`TRUST_PROXY` decides which address the rate limit sees. A proxy on the host
reaches the published port through the Docker bridge gateway (for example
`172.18.0.1`), not `127.0.0.1`. Use a hop count or the bridge subnet:

- `TRUST_PROXY=1`: trust one hop (your proxy).
- `TRUST_PROXY=172.16.0.0/12`: trust the Docker bridge networks.
- Empty (the default in mode B): trust nobody. This is safe, but every client
  then shares the gateway address, so the per-address rate limit
  (`RATE_LIMIT_MAX`, default 600 per minute) applies to all clients together.

Do not use `TRUST_PROXY=true` unless nothing but your proxy can reach the port.

The examples below are minimal and **not tested**.

nginx (mode B, `TRUST_PROXY=1`):

```nginx
server {
    listen 443 ssl;
    server_name vault.example.com;
    # ssl_certificate / ssl_certificate_key ...
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Traefik: the direct override publishes the port on `127.0.0.1` only, which a
Traefik container cannot reach. Instead use your own override file that puts
`wirevault` on Traefik's network, and set `COMPOSE_FILE` to
`docker-compose.prod.yml:docker-compose.traefik.yml` without the Caddy profile.
`docker-compose.prod.yml` already sets `TRUST_PROXY=1`, which fits Traefik as
the only peer. Any other container on that shared network can reach
`wirevault:80` directly and forge `X-Forwarded-For`: use a dedicated network
for Traefik and WireVault, or set `TRUST_PROXY` to Traefik's address.

```yaml
# docker-compose.traefik.yml (yours, not part of the repository)
services:
    wirevault:
        networks: [default, traefik]
        labels:
            - traefik.enable=true
            - traefik.docker.network=traefik
            - traefik.http.routers.wirevault.rule=Host(`vault.example.com`)
            - traefik.http.routers.wirevault.tls.certresolver=letsencrypt
            - traefik.http.services.wirevault.loadbalancer.server.port=80
networks:
    traefik:
        external: true
```

## 5. Configuration

Compose reads `.env` and passes these variables on (all optional unless
noted):

| Variable                              | Default                        | Meaning                                                                                                                     |
| ------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `COMPOSE_FILE`                        | none                           | Mode: `docker-compose.prod.yml` (Caddy) or `docker-compose.prod.yml:docker-compose.direct.yml` (own proxy).                 |
| `COMPOSE_PROFILES`                    | none                           | `caddy` in mode A, empty in mode B.                                                                                         |
| `WIREVAULT_VERSION`                   | `0.1`                          | Image tag of `wirecore/wirevault`.                                                                                          |
| `WIREVAULT_IMAGE`                     | `wirecore/wirevault:<version>` | Full image name; overrides the version. Set it in `.env`, not as a shell variable.                                          |
| `WIREVAULT_DOMAIN`                    | empty                          | Mode A: the domain Caddy serves; must match `PUBLIC_URL`.                                                                   |
| `CADDY_TLS`                           | `acme`                         | `acme`: Let's Encrypt. `internal`: Caddy's own CA.                                                                          |
| `CADDY_BIND`                          | `0.0.0.0`                      | Mode A: address Caddy binds.                                                                                                |
| `CADDY_HTTP_PORT`, `CADDY_HTTPS_PORT` | `80`, `443`                    | Mode A: host ports of Caddy.                                                                                                |
| `WIREVAULT_PORT`                      | `8080`                         | Mode B: port on `127.0.0.1`.                                                                                                |
| `SMTP_PASSWORD_PATH`                  | none                           | Path of the file holding the SMTP password, e.g. `./secrets/smtp_password`.                                                 |
| `WIRECLOUD_OIDC_CLIENT_SECRET_PATH`   | none                           | WireCloud mode: path of the file holding the OIDC client secret, e.g. `./secrets/wirecloud_client_secret`.                  |
| `S3_SECRET_ACCESS_KEY_PATH`           | none                           | `STORAGE_DRIVER=s3`: path of the file holding the S3 secret key, e.g. `./secrets/s3_secret_access_key`.                     |
| `MIGRATE_ON_START`                    | `true`                         | Image entrypoint: `false` skips the migration at start (see below). Not passed by compose; add it to the service to use it. |

The server itself reads these variables (`apps/server/src/globals.ts`). The
compose files pass through only those marked "compose"; for the others add an
`environment:` entry in your own override file.

| Variable                         | Default       | Meaning                                                                                                                                                                                                                                                                                         |
| -------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SERVER_HOST`                    | `0.0.0.0`     | Listen address.                                                                                                                                                                                                                                                                                 |
| `SERVER_PORT`                    | `80`          | Listen port.                                                                                                                                                                                                                                                                                    |
| `LOG_LEVEL`                      | `info`        | `fatal`, `error`, `warn`, `info` (logs every request), `debug`, `trace`, `silent`.                                                                                                                                                                                                              |
| `TRUST_PROXY`                    | empty         | Who may set `X-Forwarded-For`: empty (nobody), `true`, a hop count or addresses/networks. Compose: fixed `1` in mode A, `.env` in mode B.                                                                                                                                                       |
| `RATE_LIMIT_MAX`                 | `600`         | API requests (`/api/`) per minute and address before 429. Compose passes it on.                                                                                                                                                                                                                 |
| `HIBP_MODE`                      | `online`      | Leak check: `online`, `offline` or `off`. Other values abort the start. Compose passes it on.                                                                                                                                                                                                   |
| `HIBP_CACHE_MAX_BYTES`           | `52428800`    | Upper bound (50 MiB) of the online cache.                                                                                                                                                                                                                                                       |
| `HIBP_DATA_DIR`                  | `/data/hibp`  | Directory of the range files for `offline` (the `hibp-data` volume).                                                                                                                                                                                                                            |
| `TWOFACTOR_DIRECTORY`            | `online`      | 2FA hints: `online` loads the public list of api.2fa.directory (v3 `totp.json`, 10 s timeout, 5 MiB cap) once a day and serves it to clients at `GET /api/v1/twofactor-directory`; `off` never connects (air-gapped), the list stays empty. Other values abort the start. Compose passes it on. |
| `WEBHOOK_ALLOW_PRIVATE`          | empty         | `1` lets SIEM webhooks post to private and loopback addresses (a SIEM in your own network); link-local and `0.0.0.0/8` stay refused. Empty: public `https` targets only, checked after the DNS lookup on every delivery (see [SIEM webhooks](#13-siem-webhooks)). Compose passes it on.         |
| `WEB_ROOT`                       | `/app/web`    | Built web app. Set to that value in the image; empty means the server serves no web app.                                                                                                                                                                                                        |
| `DATABASE_URL` (`_FILE`)         | required      | `mysql://user:password@host:3306/database`. Compose: `DATABASE_URL_FILE` from `secrets/database_url`.                                                                                                                                                                                           |
| `DATABASE_SSL`                   | `false`       | `true`: TLS-only database connection with certificate check.                                                                                                                                                                                                                                    |
| `DATABASE_SSL_CA`                | empty         | Path of the CA file to trust for `DATABASE_SSL`.                                                                                                                                                                                                                                                |
| `DATABASE_CONNECTION_LIMIT`      | `5`           | Size of the connection pool.                                                                                                                                                                                                                                                                    |
| `PUBLIC_URL`                     | required      | Public address; base of invite links and the cookie. `https://`, or `http://` for exactly `localhost`/`127.0.0.1`. Compose passes it on.                                                                                                                                                        |
| `BETTER_AUTH_SECRET` (`_FILE`)   | required      | Signs sessions, at least 32 characters. Compose: from `secrets/auth_secret`.                                                                                                                                                                                                                    |
| `REGISTRATION`                   | `invite`      | After the first account: `invite` or `open`. Other values abort the start. Compose passes it on.                                                                                                                                                                                                |
| `INVITE_TTL_HOURS`               | `168`         | How long an invitation stays valid.                                                                                                                                                                                                                                                             |
| `SMTP_HOST`                      | empty         | Optional mail server. Compose passes it on.                                                                                                                                                                                                                                                     |
| `SMTP_PORT`                      | `587`         | Compose passes it on.                                                                                                                                                                                                                                                                           |
| `SMTP_SECURE`                    | `false`       | `true` for implicit TLS. Compose passes it on.                                                                                                                                                                                                                                                  |
| `SMTP_USER`                      | empty         | Compose passes it on.                                                                                                                                                                                                                                                                           |
| `SMTP_PASSWORD` (`_FILE`)        | empty         | Compose: `SMTP_PASSWORD_FILE` is set when `SMTP_PASSWORD_PATH` is.                                                                                                                                                                                                                              |
| `SMTP_FROM`                      | empty         | Sender; required when `SMTP_HOST` is set. Compose passes it on.                                                                                                                                                                                                                                 |
| `AUTH_MODE`, `WIRECLOUD_*`       | `local`       | `wirecloud`: sign-in through WireCloud, see [wirecloud.md](wirecloud.md). Compose passes them on (the secret by `_PATH`).                                                                                                                                                                       |
| `STORAGE_DRIVER`                 | `fs`          | File store for Send and attachments: `fs` or `s3`, see below. Other values abort the start. Compose passes it on.                                                                                                                                                                               |
| `STORAGE_PATH`                   | `/data/files` | `fs`: directory of the files (the `files` volume). Must be writable, or the server does not start.                                                                                                                                                                                              |
| `S3_ENDPOINT`                    | empty         | `s3`: endpoint URL; empty means AWS. Compose passes it on.                                                                                                                                                                                                                                      |
| `S3_REGION`                      | `us-east-1`   | `s3`: region. Compose passes it on.                                                                                                                                                                                                                                                             |
| `S3_BUCKET`                      | required      | `s3`: bucket, must exist. Compose passes it on.                                                                                                                                                                                                                                                 |
| `S3_FORCE_PATH_STYLE`            | `false`       | `s3`: `true` for MinIO and most S3 services other than AWS. Compose passes it on.                                                                                                                                                                                                               |
| `S3_ACCESS_KEY_ID` (`_FILE`)     | empty         | `s3`: set together with the secret key; without both the AWS SDK's own credentials (IAM role) apply. Compose passes it on.                                                                                                                                                                      |
| `S3_SECRET_ACCESS_KEY` (`_FILE`) | empty         | `s3`: Compose: `S3_SECRET_ACCESS_KEY_FILE` is set when `S3_SECRET_ACCESS_KEY_PATH` is.                                                                                                                                                                                                          |

For secrets, `<NAME>_FILE` names a file whose trimmed content is the value; if
both are set the file wins. An unreadable or empty file aborts the start, and
the log names the file, never its content.

**Rotating `BETTER_AUTH_SECRET`.** It signs sessions and also encrypts what the
server must read back: two-factor (TOTP) secrets and SIEM webhook secrets.
Changing it signs everyone out, makes the stored TOTP secrets unreadable (users
set up their second factor again, an admin can reset it, see section 3) and
makes webhook secrets unreadable (delete and add the webhooks again). Vault
data is not affected: it never depends on this secret.

**File store.** Send files and attachments are stored as ciphertext under
random names (UUIDs), never under their file names. With `fs` (the default)
they lie in the `files` volume, which the image prepares for its `node` user;
a `STORAGE_PATH` of your own must be writable by uid 1000. With `s3` they go
into `S3_BUCKET` instead: create the bucket first, the server does not. At
start the server checks the bucket (`HeadBucket`): an error answer (no such
bucket, wrong key, no access) aborts the start, an S3 that does not answer
only logs a warning. Give the bucket a lifecycle rule that aborts incomplete
multipart uploads after one day (`AbortIncompleteMultipartUpload`,
`DaysAfterInitiation: 1`): an upload that fails is aborted by the server, but
if that abort request itself fails, the parts stay in the bucket and use (and
on AWS bill) space. Any S3 service works; the repository's tests use Versity
Gateway (compose profile `s3`). A `STORAGE_PATH` or `S3_BUCKET` belongs to
one WireVault instance (one database): never share it. Once a day the server
deletes every file in it older than an hour that its own database does not
know, so a second instance on the same store would delete the first one's
files.

The instance admin sets the limits in the admin area under "File storage"
(defaults in brackets): largest Send file (25 MiB, at most 100 MiB), Send
storage per account (500 MiB, at most 1 GiB), largest attachment (25 MiB, at
most 100 MiB) and attachment storage per account or organisation (1 GiB, at
most 1 TiB). Changes apply to new uploads.

**`MIGRATE_ON_START=false`**: the container then starts without migrating, even
on an empty database, and the API answers with 500 until the schema exists. You
must run the migrations yourself. The entrypoint runs any other command as
is, from `/app` (not tested):

```bash
docker compose run --rm wirevault sh -c 'cd apps/server && npx prisma migrate deploy'
```

## 6. Update

1. Back up first (section 7).
2. Set the new version in `.env`, for example `WIREVAULT_VERSION=0.2`. The
   default `0.1` follows the minor line: new `0.1.x` releases arrive with
   `pull`.
3. Pull and restart:

    ```bash
    docker compose pull
    docker compose up -d --wait
    ```

4. Migrations run automatically on start. Check them in the log:

    ```bash
    docker compose logs wirevault
    ```

Do not `export WIREVAULT_IMAGE`: a shell variable beats `.env` and pins the
old image. The smoke test exercises `pull` for MariaDB and Caddy and the
restart with a new migration; `pull` of the `wirecore/wirevault` image itself
is not covered (the test image is local).

## 7. Backup and restore

A backup is three things: a database dump, an archive of `secrets/` and
`.env`, and an archive of the file store (the `files` volume with Send files
and attachments). Back up the files together with the database: a dump
without them restores attachments that cannot be opened.

```bash
docker compose exec -T mariadb sh -c 'MYSQL_PWD="$(cat /run/secrets/db_root_password)" mariadb-dump --single-transaction --routines --triggers -uroot wirevault' >backup.sql
tar -czf backup-config.tgz secrets .env
docker compose exec -T wirevault tar -czf - -C /data/files . >backup-files.tgz
```

The files archive is taken after the dump, so it holds every file the dump
knows, except one deleted between the two steps: take the backup at a quiet
time. With `STORAGE_DRIVER=s3` the archive is empty: back up the bucket with
your S3 provider's means (versioning, replication), at the same time as the
dump.

Keep the files off the server. They contain secrets: protect them like the
secrets themselves. The vault content in the dump is ciphertext, but
`auth_secret` and the database password are in the archive.

**If `auth_secret` is lost**, sessions, TOTP secrets and the 2FA backup codes
can no longer be used (better-auth stores them encrypted with it). Users
with TOTP and no passkey are then locked out of the second factor; reset it
per account with `reset-2fa` (section 3) or let the admin do it in the admin
area. Keep `auth_secret` in the backup.

**Restore on a new machine** (the install directory holds the compose files
and `deploy/caddy`):

```bash
tar -xzf backup-config.tgz
docker compose up -d --wait mariadb
docker compose exec -T mariadb sh -c 'MYSQL_PWD="$(cat /run/secrets/db_root_password)" mariadb -uroot wirevault' <backup.sql
docker compose up -d --wait wirevault
docker compose exec -T wirevault tar -xzf - -C /data/files <backup-files.tgz
docker compose up -d --wait
```

The smoke test runs exactly this (backup, `down -v`, restore, sign-in).

**Restore on the same host**: do not use `docker compose down -v` in Caddy
mode, it also deletes `caddy-data` (the certificates, and Let's Encrypt rate
limits apply). Remove only the database volume (not tested):

```bash
docker compose down
docker volume rm <project>_mariadb-data <project>_files   # <project> is the directory name, see `docker volume ls`
```

then run the restore steps above. Test a restore on a spare machine before you
need it.

## 8. Leak check

`HIBP_MODE` controls the password leak check in the security report.

- `online` (default): the client sends the first 5 characters of the SHA-1
  hash to the server, which asks `api.pwnedpasswords.com` for that range (with
  a cache) and returns it. Passwords and full hashes never leave the client.
- `offline`: the server reads range files from `HIBP_DATA_DIR`
  (`/data/hibp`, the `hibp-data` volume), one `<PREFIX>.txt` per range
  (`00000.txt` to `FFFFF.txt`). Download them with
  [PwnedPasswordsDownloader](https://github.com/HaveIBeenPwned/PwnedPasswordsDownloader)
  (several tens of GB). Its default output is one `<PREFIX>.txt` per range in
  a directory (SHA-1; do not pass `--single` and do not use `-n`), e.g.
  `haveibeenpwned-downloader hashes` (per its README, not tested). Copy the
  directory into the volume (not tested):

    ```bash
    docker run --rm -v <project>_hibp-data:/data/hibp -v "$PWD/hibp":/src:ro alpine cp -r /src/. /data/hibp/
    ```

    A prefix without file is reported as not found.

- `off`: no leak check; weak and reused checks still work.

Set the mode in `.env` (`HIBP_MODE=offline`) and run `docker compose up -d`.

## 9. Security

- The server sees ciphertext, sizes, timestamps and ids; no titles, URLs or
  other item contents. It also holds account data: e-mail address and name,
  session IP address and user agent, the first 5 hash characters of leak
  checks in `online` mode, and the first 4 characters of each recovery code
  (a plaintext label, see [CLIENT.md](CLIENT.md#recovery-codes)). It never
  sees the master password or the full recovery codes. Known limits (rollback, timing metadata such as last use, TOTP secret
  on the server) are listed in
  [Known limitations](CLIENT.md#known-limitations).
- The server sets its own CSP and HSTS headers; do not override them in your
  proxy.
- No telemetry: the only outgoing connections are the optional leak-check
  request (`online` mode, hash prefix only), the daily 2FA list (see below), the SIEM webhooks you add and your SMTP server. The Prisma
  CLI that migrates at start has its update checkpoint and npm its update
  notifier disabled in the image (`CHECKPOINT_DISABLE=1`,
  `NPM_CONFIG_UPDATE_NOTIFIER=false`).
- **Security mails** (need SMTP, see section 3): to the account on a sign-in
  from a new device (a browser, app and system family and a network, /24 or
  /64, that the account has not used in 90 days; the first sign-in sends
  nothing), when a client reports an export (no content, `POST
/api/v1/audit/export`), and after five failed key proofs within 15
  minutes. The same mail goes out at most once an hour. Each account can switch
  off the first two in its settings, the third is always on. The server keeps
  only hashes of the device and network it compared, for 90 days. The mails
  carry no vault or item data.
- **Emergency access** needs SMTP: without it the owner could not hear of a
  request during the waiting period, so invitations are refused (`EM-MAIL`).
  The waiting period is enforced by the server, not by the cryptography, see
  [CLIENT.md](CLIENT.md#emergency-access).
- **2FA hints** load a public list from `api.2fa.directory` once a day (the
  second outgoing connection besides the leak check); `TWOFACTOR_DIRECTORY=off`
  stops it.
- Emergency 2FA reset: `reset-2fa.js`, see section 3.
- Report vulnerabilities as described in [SECURITY.md](../SECURITY.md).

## 10. Troubleshooting

- **A container does not start**: `docker compose logs wirevault`. A
  configuration problem aborts the start with one line per problem (for
  example `PUBLIC_URL must start with https://`, `BETTER_AUTH_SECRET is
missing`, `DATABASE_URL_FILE ... cannot be read`). A failed migration
  prints `wirevault: migration failed, not starting the server`; check that
  `database_url` has the same password as `db_password`. `up --wait` also
  fails while MariaDB is not healthy.
- **`docker compose` asks for `PUBLIC_URL`**: run it in the directory with
  `.env`.
- **502 behind a proxy**: the proxy cannot reach WireVault. Mode A: look at
  `docker compose ps` and the Caddy log, and check that `WIREVAULT_DOMAIN`
  and `PUBLIC_URL` match. Mode B: the proxy must target `127.0.0.1:8080` (or
  `WIREVAULT_PORT`), and `COMPOSE_FILE` must include
  `docker-compose.direct.yml`.
- **Caddy fails with `unrecognized global option: encode`**: `WIREVAULT_DOMAIN`
  is empty, so Caddy reads the site block as global options. Set it in `.env`.
- **Passkeys or sign-in do not work**: `PUBLIC_URL` must be exactly the
  address in the browser's address bar, with `https://`.
- **No mail**: without `SMTP_HOST` nothing is sent (invitations come back as
  a link). With it, check `SMTP_FROM`, port, `SMTP_SECURE` and the
  `smtp_password` file, and read the log.
- **Everyone is rate-limited together behind a host proxy**: see
  `TRUST_PROXY` in section 4.

## 11. Provisioner

New members of a team get the team key from an opened client of someone who
has it. Without such a client they wait. An organisation can run a
**provisioner** instead: a service account that confirms these requests around
the clock. It runs `wirevault provision` from the image
`wirecore/wirevault-cli` (same version as the server) and confirms team keys
only (no org key, no rotation, no recovery). Protocol details:
[CLIENT.md](CLIENT.md#provisioner-2c2).

**Trust:** whoever runs the provisioner, or holds its key file, can open the
vaults of every team it is in. Run it on infrastructure the organisation
trusts, also when WireVault itself is hosted elsewhere, and add it only to the
teams that need it. It is only in the teams you add it to, never in "All
members": new members still get the all-members key from an opened client of
a member who holds it, as without a provisioner.

A reverse proxy in front of WireVault must not inject an
`Authorization: Bearer` header on `/api/auth`: such requests are refused with
`403 PV-SVC` for every account, so nobody could sign in.

### Set up

1. In the web app, as owner or admin: organisation, **Settings**,
   **Provisioner**, **Create provisioner**. The page shows a command with a
   one-time setup token, valid for 24 hours and shown only once.
2. On the provisioner's host, create the key file with it (not tested). The
   image runs as uid 10001, which must own the directory:

    ```bash
    mkdir -p secrets && sudo chown 10001 secrets
    docker run --rm -v "$PWD/secrets:/secrets" wirecore/wirevault-cli:0.1 \
        provision init --server https://vault.example.com --token wvsetup_... \
        --key-file /secrets/wirevault-provisioner
    ```

    `init` writes `secrets/wirevault-provisioner` with mode 0600 (it never
    overwrites an existing file) and prints the fingerprint of its membership
    key. Compare it with the one in the member list (the provisioner is the
    member marked **Service**).

3. Add the provisioner to the teams it should serve (organisation, **Teams**).
   The first opened client of a team member hands it the team key.
4. Run it (not tested):

    ```yaml
    # docker-compose.yml on the provisioner's host
    services:
        provisioner:
            image: wirecore/wirevault-cli:0.1
            restart: unless-stopped
            secrets:
                - wirevault-provisioner
    secrets:
        wirevault-provisioner:
            file: ./secrets/wirevault-provisioner
    ```

    ```bash
    docker compose up -d
    docker compose logs -f provisioner
    ```

    The key file is read from `/run/secrets/wirevault-provisioner`
    (`WIREVAULT_KEY_FILE`); the interval is 10 seconds (`WIREVAULT_INTERVAL`,
    at least 2). Each confirmation logs
    `confirmed team_key team=<id> member=<id>`. The org settings show when the
    provisioner was last seen.

    The server address must be `https`, or `http` to this machine or a
    private network address. To reach WireVault by plain `http` under a
    compose service name (`http://wirevault`), set
    `WIREVAULT_INSECURE_HTTP=1` for `init` and for the running provisioner;
    it logs a warning on every start. The token and keys then travel
    unencrypted, so only do this inside a network you trust.

The key file holds the provisioner's private key and API token. It must be
readable by its owner only: mode 0600 or 0400, otherwise the provisioner
refuses to start. Compose file secrets keep the file's owner and mode. Docker
Swarm secrets are mounted with mode 0444 by default: set `uid: '10001'` and
`mode: 0400` in the long syntax of the service's `secrets` entry. The server's TLS certificate
is checked against the image's system certificates (`ca-certificates`); for a
private CA, build an image on top that adds it.

**Exit codes:** 0 after `docker stop` (SIGTERM), 2 for a configuration error
(key file missing, malformed, readable by group or others, or not the provisioner's
key), 3 when the server no longer knows the provisioner (removed). Other
errors are logged and retried in the next round.

### Remove

Remove the provisioner in the member list like any member. The server deletes
its service account, API token and sessions at once; the running process ends
with exit code 3. Stop the service and delete the key file, or `restart:
unless-stopped` starts it again only to end with 3 again. Removing it marks
the team keys it held as stale, and the next opened client rotates them, as
for any member who leaves.

While the provisioner holds the only wrap of a team's current key and the
team has other members, removal is refused (`409 T-LK`). An org wrap of that
key counts as another holder only while "admins see all vaults" is on. Another
member of that team must hold the key first, e.g. by opening their client
while the provisioner still runs.

### Lost key file

The key file cannot be recovered and the server has no copy. Remove the
provisioner, create a new one and set it up again with the new token (steps 1
to 4). If the file was stolen rather than lost, do the same at once: removal
ends every session of the old one, and the rotation that follows locks it out
of later team keys.

## 12. Service accounts

CI pipelines and servers read secrets as an organisation's **service
account** with the CLI in its token mode ([cli.md](cli.md#service-accounts-token-mode)).
Owners and admins create them in the organisation settings (**Service
accounts**) and share vaults with them; there is nothing to configure on the
server. Protocol details: [CLIENT.md](CLIENT.md#service-accounts-5).

- **Read only:** an account gets "Read" on the vaults shared with it and
  nothing else: no team, no other vault, no write (`403 SA-RO`). At most 50
  per organisation; they do not count toward the member limit (also not in
  WireCloud mode).
- **Tokens** `wvs_…` are shown once. Each has an expiry (required, at most a
  year) and can be revoked on its own; an account can have several. An
  expired or revoked token is refused (`401 SA-TOK`) and its sessions end at
  once. The server stores only a hash of the token's sign-in key and the
  account key sealed with the token: a database dump opens no vault.
- **Departing managers:** when an owner or admin leaves the organisation or
  loses the role, every token they made is revoked, and the accounts whose
  key they could open are marked in the settings. Recreate those accounts.
  A known gap: a manager who was already dormant (for example suspended in
  WireCloud) and is then dropped by a WireCloud snapshot or contract keeps
  the tokens they made until an owner or admin revokes them. After removing
  someone in WireCloud, review the service accounts' tokens.
- **Sign-in limit:** 60 token sign-ins per minute and token, and 120 per
  minute and address for unknown or malformed token ids (`429`). The CLI
  signs in for each call: a job that needs many values should read them with
  one `wirevault run` or `inject` per step, not a `wirevault read` each.
- **Audit:** creating and deleting an account, sharing with it, creating and
  revoking a token are in the organisation's audit log. Reads are not (the
  server cannot see what a token decrypts).

The CLI needs the server's address next to the token, in
`WIREVAULT_SERVER`, and never sends a token to another server. As for the
provisioner, the address must be `https`, or `http` to this machine or a
private network address. To reach WireVault by plain `http` under a compose
service name, set `WIREVAULT_INSECURE_HTTP=1` (or pass `--insecure-http`),
only inside a network you trust. A check from the install directory (not
tested; the network is the compose project's default one):

```bash
docker run --rm --network "$(basename "$PWD")_default" \
    -e WIREVAULT_TOKEN -e WIREVAULT_SERVER=http://wirevault \
    -e WIREVAULT_INSECURE_HTTP=1 \
    wirecore/wirevault-cli:0.1 read wv://Ops/Prod/DB/password
```

Keep the token out of compose files and images: pass it from the
environment or a secrets store, and revoke it in the web app when it
leaks.

## 13. SIEM webhooks

Owners and admins of an organisation (organisation settings) and the instance
admin (admin page) can have the audit events sent to an `https` endpoint, for
example a SIEM's HTTP collector. Up to five webhooks per organisation and five
for the instance.

- **Which events:** an organisation's webhook gets the events of that
  organisation (the ones in its audit log). The instance webhook gets the
  events without an organisation: account events such as `user.export`,
  `user.key.rotate`, `session.*`, `send.*`, `emergency.*`. No webhook gets
  another organisation's events. In `AUTH_MODE=wirecloud` there is no
  instance admin and so no instance webhook.
- **Payload:** one JSON object per event, `POST` with
  `Content-Type: application/json`:

    ```json
    {
    	"id": "6f1c…",
    	"kind": "vault.delete",
    	"time": "2026-12-23T10:00:00.000Z",
    	"orgId": "org id or null",
    	"actorId": "user id or null",
    	"target": { "type": "vault", "id": "…" },
    	"related": { "vaultId": "…" },
    	"ip": "203.0.113.7"
    }
    ```

    `related` holds only these ids from the event, when present: `itemId`,
    `attachmentId`, `vaultId`, `teamId`, `memberId`, `tokenId`, `contactId`,
    `submissionId`. Nothing else of the event goes out: no names, no free
    text, no user agent, never item data (the server has none in plaintext).
    `id` is the audit event's id: use it to drop duplicates. Events can
    arrive out of order and, after a retry, more than once. The button "Send
    test event" sends `kind: "webhook.test"`.

- **Signature:** the webhook's secret (`wvh_…`) is shown once when you add
  it. Every request carries `X-WireVault-Timestamp` (Unix seconds, set per
  attempt) and `X-WireVault-Signature: sha256=<hex>`, the HMAC-SHA256 of
  `<timestamp>.<raw body>` with the secret as key. Check it over the raw
  body, compare in constant time, and refuse old timestamps (say, older than
  five minutes) against replays. Node:

    ```js
    const { createHmac, timingSafeEqual } = require('node:crypto');
    function verify(secret, timestamp, rawBody, signature) {
    	const expected =
    		'sha256=' +
    		createHmac('sha256', secret)
    			.update(`${timestamp}.${rawBody}`)
    			.digest('hex');
    	const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) < 300;
    	const given = Buffer.from(signature);
    	const wanted = Buffer.from(expected);
    	return (
    		fresh &&
    		given.length === wanted.length &&
    		timingSafeEqual(given, wanted)
    	);
    }
    ```

    Python:

    ```python
    import hashlib, hmac, time

    def verify(secret: str, timestamp: str, raw_body: bytes, signature: str) -> bool:
        mac = hmac.new(secret.encode(), timestamp.encode() + b"." + raw_body, hashlib.sha256)
        fresh = abs(time.time() - int(timestamp)) < 300
        return fresh and hmac.compare_digest("sha256=" + mac.hexdigest(), signature)
    ```

- **Delivery:** the events are written to an outbox in the database in the
  same transaction as the audit event, so a request never waits for the
  endpoint and a rolled-back change sends nothing. The server posts every 10
  seconds what is due, at most 10 seconds per request (after the DNS lookup). Any `2xx` answer
  counts as delivered; anything else, a redirect too (never followed), a
  timeout, a TLS error or a secret that cannot be read (error `secret`, see
  below) is retried after 1, 5, 15, 60, 120 minutes and then
  every 4 hours, until 24 hours after the event; then it is given up.
- **Switched off:** a webhook fails from its first failed attempt until its
  next successful delivery. Once that is three days or more and an event has
  used up its 24 hours of retries, the webhook is switched off (so also a
  dead endpoint with an event only every few days; a single failure after a
  quiet time never switches it off), its pending events are given up and the
  owners and admins (or the instance admins) get a mail. Switch it on again
  in the settings; the three days start anew. The settings show the last 20
  deliveries with time, status or error and attempts; finished deliveries
  are deleted after a week.
- **Targets:** only `https`, without user name or password in the URL, on
  port 443 or 1024 to 65535. The host is resolved on every delivery (given
  up after 5 seconds), every address it has must be public (no private,
  loopback, link-local, CGNAT, multicast or reserved ranges, no IPv4 in IPv6
  forms), and the request goes to exactly the address checked. For a SIEM
  inside your own network set `WEBHOOK_ALLOW_PRIVATE=1`; link-local
  addresses (`169.254.0.0/16` with the cloud metadata service, `fe80::/10`)
  and `0.0.0.0/8` stay refused even then, also carried in IPv6 (NAT64
  `64:ff9b::/96`, 6to4 `2002::/16` and `::a.b.c.d` are refused as a whole
  or for these ranges). Webhook requests never use a proxy
  from `HTTPS_PROXY`/`NODE_USE_ENV_PROXY` (a proxy would resolve the host
  itself). The certificate must be valid for the host name
  (`NODE_EXTRA_CA_CERTS` adds an own CA).
- **Secret at rest:** stored encrypted with `BETTER_AUTH_SECRET` (like the 2FA
  secrets). Changing `BETTER_AUTH_SECRET` makes the stored secrets
  unreadable: deliveries then fail with the error `secret`; delete and add
  the webhooks again afterwards.
