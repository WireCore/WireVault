# WireVault Phase 1d (Release und Selbst-Hosting) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** WireVault 0.1.0 ist fertig zum Veröffentlichen. Es gibt ein Docker-Image für amd64 und arm64, das sich selbst migriert und seinen Zustand meldet, eine `docker-compose.prod.yml` mit optionalem Caddy für HTTPS, einen Release-Workflow für Docker Hub und ghcr und eine Anleitung zum Selbst-Hosten: Installation, HTTPS, Variablen, Update, Backup und Wiederherstellung. Alles ist lokal im Docker getestet. Veröffentlicht wird erst, wenn du das Repo öffentlich machst und die Secrets setzt.

**Architecture:**

- **Eine Versionsnummer für alle Teile** (D16), gepflegt durch `scripts/version.mjs`. CI und Release prüfen sie.
- **Das Image migriert beim Start selbst:** Ein Entrypoint ruft `prisma migrate deploy` auf. Abschaltbar mit `MIGRATE_ON_START=false`. Scheitert die Migration, startet der Server nicht.
- **`docker-compose.prod.yml`** startet WireVault und MariaDB mit Secrets aus Dateien. Das Profil `caddy` stellt HTTPS mit automatischem Zertifikat bereit.
- **Release-Workflow:** Bei einem Tag `X.Y.Z` laufen die Tests. Dann wird das Image für amd64 und arm64 gebaut, mit SBOM und Provenance signiert und nach Docker Hub und ghcr geschoben. Danach folgen ein Smoke-Test des gepushten Images und ein GitHub-Release.
- **Ein- und Ausschalter:** Solange das Repo privat ist, läuft kein Job; diesen Wächter gibt es schon in `ci.yml`.

**Tech Stack:** wie 1c. Neu: Caddy 2 (offizielles Image), `docker buildx` mit QEMU für arm64, GitHub Actions `docker/setup-buildx-action`, `docker/login-action`, `docker/metadata-action` und `docker/build-push-action`, actionlint zur Prüfung der Workflows (im Container).

**Spec:**

- [BAUPLAN.md](../../../BAUPLAN.md) v0.12, vor allem:
    - 11.1 (Docker, Tags, TLS, Backup)
    - 11.2 (CI und Release, Dependabot, `SECURITY.md`)
    - D13, D14, D16, D24, D25
    - Phase 1 in 12
- Deine Antworten vom 2026-12-09:
    - nur vorbereiten, nichts veröffentlichen
    - Caddy als Option in der Compose-Datei
    - erste Version 0.1.0
- Kleine offene Punkte aus 1c: Task 7 und Anhang A.

**Nicht in 1d:**

- Das Veröffentlichen selbst:
    - Tag-Push, Docker-Hub-Login, Push von Images
    - Repo öffentlich machen
    - Secrets setzen

    Das machst du, wenn du so weit bist; die Anleitung steht in `docs/releasing.md`.

- OpenAPI-Doku und `api-docs.yml`: später, wenn die API stabil ist (Phase 2 oder 5).
- Desktop-, CLI- und Extension-Builds im Release: Phase 3 bis 5.
- Code-Signing: später (D24).
- S3-Speicher und Anhänge: später.

## Global Constraints

Alle Global Constraints aus Phase 0 bis 1c gelten weiter: [Phase 0](2026-12-09-phase-0.md), [1a](2026-12-09-phase-1a-fundament.md), [1b](2026-12-09-phase-1b-vault-eintraege.md) und [1c](2026-12-09-phase-1c-sicherheit-datenaustausch.md), jeweils der Abschnitt „Global Constraints“.

Dazu gehören:

- Docker-only, Node 26, Prettier, LF, englische Kommentare und englische Doku im Repo (Ausnahme: `BAUPLAN.md` ist deutsch)
- Zero-Knowledge, Fehlercodes, `git commit -s`, wenig RAM
- **nie `vitest … -w`**
- Playwright und `prisma migrate reset` nie gegen die Dev-Datenbank

Neu oder präzisiert:

- **Nichts veröffentlichen.**
    - Kein `git push`, kein Tag-Push, kein `docker login`, kein `docker push`.
    - Keine Änderung an GitHub- oder Docker-Hub-Einstellungen.
    - Alle Workflows tragen den Wächter `if: ${{ !github.event.repository.private }}`.
- **Version:** `0.1.0` in allen `package.json` des Workspaces, der Workspace-`Cargo.toml` und den Crate-`Cargo.toml`; dazu `Cargo.lock` und `package-lock.json`. Einziges Werkzeug dafür ist `scripts/version.mjs`.
- **Images:** `wirecore/wirevault` (Docker Hub) und `ghcr.io/wirecore/wirevault`.
    - Plattformen `linux/amd64` und `linux/arm64`.
    - Tags `X.Y.Z`, `X.Y`, `X`, ohne „v“ und ohne `latest`.
    - Vorabversionen (`X.Y.Z-rc.N`) bekommen nur ihren vollen Tag.
- **Release-Auslöser:** nur Tags, die auf `^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$` passen.
    - Der Tag muss gleich der Version aus `scripts/version.mjs check` sein, sonst bricht der Release ab.
    - Er braucht das GitHub-Environment `release` und die Secrets `DOCKERHUB_USERNAME` und `DOCKERHUB_TOKEN`; für ghcr reicht `GITHUB_TOKEN` mit `packages: write`.
- **Image-Verhalten:**
    - Der Entrypoint `/app/docker-entrypoint.sh` führt bei `MIGRATE_ON_START` ≠ `false` zuerst `prisma migrate deploy` aus (in `/app/apps/server`), dann `exec node apps/server/dist/server.js`.
    - Scheitert die Migration, endet der Container mit Exit-Code ≠ 0, ohne dass der Server startet.
    - `HEALTHCHECK` ruft `/health` mit Node-Bordmitteln auf (kein curl im Image): Intervall 30 s, Timeout 5 s, Startphase 60 s, 3 Versuche.
    - OCI-Labels: `org.opencontainers.image.{title,description,version,revision,source,licenses=AGPL-3.0-only,url}`. Version und Revision kommen als Build-Argumente.
    - Läuft weiter als `node`, Port 80.
- **Compose (`docker-compose.prod.yml`):**
    - Dienste `wirevault` und `mariadb` (11.4); `caddy` (2.x) nur im Profil `caddy`.
    - Secrets nur über Dateien in `./secrets/` (`db_password`, `db_root_password`, `database_url`, `auth_secret`, optional `smtp_password`).
    - WireVault bindet ohne Caddy an `127.0.0.1:8080`, mit Caddy gar nicht nach außen; Caddy hört auf 80 und 443.
    - Volumes `mariadb-data`, `caddy-data`, `caddy-config` und optional `hibp-data`.
    - `restart: unless-stopped`, Healthchecks für beide Dienste, `depends_on` mit `service_healthy`.
    - `TRUST_PROXY` ist bei Caddy auf das Compose-Netz gesetzt, sonst leer.
    - Konfiguration über `.env` (Vorlage `.env.example`): `PUBLIC_URL`, `WIREVAULT_VERSION` (Standard `0.1`), `REGISTRATION`, `HIBP_MODE`, SMTP-Felder ohne Passwort.
- **Backup:**
    - Ein Datenbank-Dump (`mariadb-dump --single-transaction --routines --triggers`) plus die Secret-Dateien. Mehr Zustand hat die Instanz heute nicht; `/data` gibt es nur für HIBP-Offline-Daten.
    - Ohne das alte `auth_secret` sind Sitzungen und TOTP-Secrets ungültig: Nutzer müssen sich neu anmelden, und die TOTP-2FA muss neu eingerichtet werden. Die Tresordaten selbst bleiben lesbar.
- **Doku:** `docs/self-hosting.md` (Anleitung), `docs/releasing.md` (für dich, Schritt für Schritt), `README.md` (Überblick und Schnellstart), `SECURITY.md`, `CHANGELOG.md` (Keep-a-Changelog-Stil).

## Review Focus

1. **Neuinstallation genau nach der Anleitung:**
    - `.env` und Secrets anlegen, `docker compose -f docker-compose.prod.yml --profile caddy up -d`.
    - Erwartet: Die Einrichtungsseite kommt über HTTPS, ohne Handarbeit an der Datenbank.
    - → `scripts/smoke-compose.sh` in Task 4, ausgeführt in Task 8.
2. **Update mit vorhandenen Daten:**
    - Altes Image mit Daten, dann ein neueres Image mit zusätzlicher Migration.
    - Erwartet: Die Migration läuft automatisch, die Daten bleiben, der Login klappt.
    - Scheitert die Migration: Der Container startet nicht und meldet es klar im Log, statt halb migriert zu laufen.
    - → Tests in Task 2 und 4.
3. **Backup und Wiederherstellung** genau nach der Anleitung ergeben eine funktionierende Instanz. → Ablauf in `smoke-compose.sh`: anmelden, Dump, Volumes löschen, Restore, Anmeldung wieder möglich.
4. **Keine Secrets im Image oder in Logs:**
    - Kein Secret in Image-Layern.
    - Beim Start loggt der Server keine Werte aus `_FILE`-Dateien.
    - Der Datenbank-Port ist nicht nach außen offen.
    - → Prüfungen in Task 2 und 4.
5. **Der Release-Workflow kann nicht versehentlich veröffentlichen:**
    - nicht aus einem privaten Repo
    - nicht bei einem Tag mit „v“
    - nicht bei einem Tag, der nicht zur Version passt
    - nicht bei roten Tests
    - → actionlint und gezielte Prüfungen in Task 5.

---

## Dateistruktur nach Phase 1d (neu oder geändert)

```
scripts/{version.mjs, version.test.mjs, smoke-image.sh, smoke-compose.sh, release-notes.mjs}
.docker/prod/{Dockerfile, docker-entrypoint.sh, healthcheck.mjs}
docker-compose.prod.yml, .env.example, deploy/caddy/Caddyfile, secrets/.gitignore
.github/workflows/{ci.yml, release.yml}, .github/dependabot.yml, .github/ISSUE_TEMPLATE/{bug_report.yml, feature_request.yml, config.yml}, .github/pull_request_template.md
docs/{self-hosting.md, releasing.md}, README.md, SECURITY.md, CHANGELOG.md, BAUPLAN.md
package.json (+ Workspaces), Cargo.toml, crates/*/Cargo.toml, package-lock.json, Cargo.lock
apps/server/src/… (Task 7), apps/web/src/… (Task 7), eslint.config.* (Task 7)
```

---

### Task 1: Version 0.1.0 und `scripts/version.mjs`

**Files:**

- Create: `scripts/version.mjs`, `scripts/version.test.mjs`, `CHANGELOG.md`
- Modify: alle `package.json` im Workspace, `Cargo.toml` (Workspace), `crates/*/Cargo.toml`, `package-lock.json`, `Cargo.lock`, Root-`package.json` (Skripte `version:check`, `version:set`)

**Interfaces:**

- Produces:
    - `node scripts/version.mjs check [--tag <tag>]`:
        - Liest alle Versionsstellen und meldet Abweichungen. Exit 0, wenn alle gleich sind und, falls `--tag` angegeben ist, gleich dem Tag.
        - Gibt die Version auf stdout aus.
    - `node scripts/version.mjs set <X.Y.Z[-rc.N]>`:
        - Setzt alle Stellen; die Lockfiles werden über `npm install --package-lock-only` und `cargo update -w` aktualisiert.
        - Lehnt Werte ab, die nicht dem Tag-Muster aus den Global Constraints entsprechen (ohne „v“).
    - `CHANGELOG.md` mit dem Abschnitt `## [0.1.0] - <Datum>`: Inhalt von Phase 0 bis 1d in wenigen Zeilen je Bereich (Konten und Schlüssel, Tresor, 2FA, Health, Import und Export, Selbst-Hosting).
- Festlegungen:
    - Die Versionsstellen sind fest im Skript aufgelistet, nicht per Suche gefunden; ein Test prüft die Liste gegen die tatsächlichen Workspaces und Crates.
    - Die Extension-Version kommt aus ihrer `package.json`; WXT übernimmt sie ins Manifest.

- [ ] **Step 1: Failing Tests** (`node --test scripts/version.test.mjs`):

```js
test('check reports every file that differs', () => {});
test('check --tag fails for v0.1.0 and for a different version', () => {});
test('set rejects 0.1, v0.1.0 and 0.1.0-beta', () => {});
test('the list of version files covers every workspace package.json and every crate Cargo.toml', () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && node --test scripts/version.test.mjs'`
- [ ] **Step 3: Umsetzen**, dann `node scripts/version.mjs set 0.1.0`.
- [ ] **Step 4: Prüfen.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && node --test scripts/version.test.mjs && node scripts/version.mjs check && cargo build --workspace && npm test && npm run lint && npm run format:check'`
      Expected: alle PASS, `check` gibt `0.1.0` aus.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "set version 0.1.0 everywhere and add the version script"
```

---

### Task 2: Image – Migration beim Start, Healthcheck, Labels, Multi-Arch

**Files:**

- Create: `.docker/prod/docker-entrypoint.sh`, `.docker/prod/healthcheck.mjs`
- Modify: `.docker/prod/Dockerfile`, `scripts/smoke-image.sh`, `apps/server/src/…` (nur falls Logs Secret-Werte zeigen)

**Interfaces:**

- Consumes: Version aus Task 1.
- Produces:
    - Dockerfile:
        - `ARG VERSION=0.0.0-dev`, `ARG REVISION=unknown`, `LABEL`s wie in den Global Constraints.
        - `ENTRYPOINT ["/app/docker-entrypoint.sh"]`, `CMD` entfällt bzw. wird vom Entrypoint übernommen.
        - `HEALTHCHECK` über `node /app/healthcheck.mjs`. Das Skript fragt `http://127.0.0.1:${SERVER_PORT:-80}/health` und endet mit 0 bei Status 200 und `{"status":"ok"}`, sonst mit 1. Timeout 4 s.
    - `docker-entrypoint.sh` (POSIX sh, `set -eu`):
        - Bei `MIGRATE_ON_START` ≠ `false` läuft `cd /app/apps/server && npx prisma migrate deploy`.
        - Bei einem Fehler meldet das Skript eine Zeile auf stderr mit „migration failed“ und endet mit Exit-Code 1.
        - Danach folgt `cd /app && exec node apps/server/dist/server.js "$@"`.
        - Andere Befehle (z. B. `node apps/server/dist/scripts/reset-2fa.js`) werden direkt ausgeführt, wenn das erste Argument nicht leer ist und nicht mit `-` beginnt. So funktioniert `docker compose exec`/`run … <befehl>` weiter.
    - `smoke-image.sh` erweitert:
        - Ohne separaten Migrationsschritt muss der Start allein migrieren.
        - Der Healthcheck-Status wird über `docker inspect` innerhalb von 90 s `healthy`.
        - `MIGRATE_ON_START=false` gegen eine leere Datenbank führt zu einem sauberen Fehler beim ersten Zugriff, nicht zu einem Absturz beim Start. Das prüft die Erwartung „Server startet, `/health` ok, `/api/v1/instance` meldet einen Datenbankfehler-Code“. Weicht das heutige Verhalten ab, wird es im Report beschrieben.
        - Ein absichtlich kaputter `DATABASE_URL` lässt den Container mit „migration failed“ enden.
        - Die Labels stehen im Image.
        - `docker history --no-trunc` enthält keine der Test-Secret-Werte.
        - Das reset-2fa-Skript läuft über den Entrypoint.
    - Multi-Arch:
        - `docker buildx build --platform linux/amd64,linux/arm64 -f .docker/prod/Dockerfile .` muss lokal bauen, wenn der Builder arm64 kann. Prüfung mit `docker buildx inspect`; falls nötig wird `tonistiigi/binfmt` nur nach Rückfrage installiert, weil es eine systemweite Änderung ist.
        - Kann der lokale Builder kein arm64, wird das im Report vermerkt, und der Release-Workflow (Task 5) ist der erste arm64-Build.
        - Nur ein Build gleichzeitig, `free -h` vorher prüfen.
- Festlegungen:
    - Die Prisma-Engines (openssl) müssen auf arm64 laufen. `node:26-alpine` gibt es für arm64; ob Prisma für `linux-musl-arm64-openssl-3.0.x` ein Engine-Binary hat, wird geprüft. Gibt es keins, folgt ein `binaryTargets`-Eintrag in `schema.prisma`.
    - Image-Größe vor und nach im Report (zuletzt 786 MB). Eine Verkleinerung ist kein Ziel dieser Aufgabe, nur Messung.

- [ ] **Step 1: Smoke-Erwartungen zuerst schreiben** (smoke-image.sh erweitern) und gegen das alte Image laufen lassen. Erwartet ist, dass die neuen Prüfungen scheitern.
- [ ] **Step 2: Umsetzen.**
- [ ] **Step 3: Prüfen.**
      Run (vom Host, wie bisher; vorher `free -h`, keine anderen schweren Schritte):
      `docker build -f .docker/prod/Dockerfile --build-arg VERSION=0.1.0 --build-arg REVISION=$(git rev-parse --short HEAD) -t wirevault:smoke . && scripts/smoke-image.sh wirevault:smoke`
      Expected: alle Prüfungen `ok`.
- [ ] **Step 4: Multi-Arch-Build** (siehe Interfaces), Ergebnis in den Report.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "migrate on start, add a healthcheck and labels to the image and build it for arm64"
```

---

### Task 3: Server – saubere Startmeldungen für Selbst-Hoster

**Files:**

- Modify: `apps/server/src/globals.ts`, `apps/server/src/lib/env.ts` (bzw. `secret()`), `apps/server/src/server.ts`, `apps/server/test/config.test.ts`

**Interfaces:**

- Produces:
    - Beim Start meldet der Server fehlende oder ungültige Pflichtwerte mit einer klaren Zeile pro Problem und Exit-Code 1, nicht als Stacktrace. Pflichtwerte: `DATABASE_URL`, `PUBLIC_URL`, `BETTER_AUTH_SECRET` (≥ 32 Zeichen), `SMTP_FROM` bei `SMTP_HOST`, gültiges `REGISTRATION` und `HIBP_MODE`.
    - `PUBLIC_URL` muss `https://` sein. Ausnahme ist `http://localhost` bzw. `http://127.0.0.1` für Tests, denn die Web-Krypto braucht einen sicheren Kontext.
    - `_FILE`-Varianten:
        - Eine fehlende oder leere Datei ergibt eine klare Meldung mit Dateipfad, nie mit Inhalt.
        - Ein Zeilenumbruch am Dateiende wird entfernt.
        - Sind beide Varianten gesetzt, gilt `_FILE`, mit Warnung.
    - Eine Startzeile mit Version, Modus (`REGISTRATION`, `HIBP_MODE`, SMTP an/aus, `TRUST_PROXY`) und ohne Secrets.
- Festlegungen: Bestehende Prüfungen (z. B. `assertConfig`) werden erweitert, nicht verdoppelt.

- [ ] **Step 1: Failing Tests** (`config.test.ts`):

```ts
test('missing DATABASE_URL, PUBLIC_URL or BETTER_AUTH_SECRET → one clear line each, exit 1, no stack', () => {});
test('PUBLIC_URL http://example.com is rejected; https://… and http://localhost pass', () => {});
test('BETTER_AUTH_SECRET_FILE with trailing newline works; missing file names the path, never the content', () => {});
test('both X and X_FILE set → X_FILE wins with a warning', () => {});
test('startup line contains the version and modes and no secret value', () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server'`
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, `test:int`, typecheck, lint, format.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "report configuration problems clearly at startup"
```

---

### Task 4: `docker-compose.prod.yml`, Caddy, Backup-Ablauf, Compose-Smoke-Test

**Files:**

- Create: `docker-compose.prod.yml`, `.env.example`, `deploy/caddy/Caddyfile`, `secrets/.gitignore`, `scripts/smoke-compose.sh`
- Modify: `.gitignore` (`.env`, `secrets/*` außer `.gitignore`)

**Interfaces:**

- Consumes: Image aus Task 2 (lokal als `wirevault:smoke` gebaut; die Compose-Datei nutzt `wirecore/wirevault:${WIREVAULT_VERSION:-0.1}`, der Smoke-Test überschreibt das über eine Variable `WIREVAULT_IMAGE`).
- Produces:
    - Compose-Datei nach den Global Constraints.
    - `Caddyfile`:
        - `{$WIREVAULT_DOMAIN}` mit `reverse_proxy wirevault:80` und Sicherheitsheadern, die die CSP des Servers nicht überschreiben.
        - Für den Test: `tls internal`, wenn `CADDY_TLS=internal` gesetzt ist.
    - `smoke-compose.sh`, mit eigenem Projektnamen, räumt mit `trap` auf. Abläufe:
        - **Neuinstallation:** Secrets erzeugen (`openssl rand`), `.env` aus `.env.example` mit `PUBLIC_URL=https://localhost:18443` (Caddy-Port im Test gemappt), `up -d --wait`. Dann über `curl -k`:
            - `/health` ist ok.
            - Die Einrichtungsseite liefert HTML mit CSP-Header.
            - `GET /api/v1/instance` meldet `registration: setup`.
        - **Ohne Caddy:** WireVault antwortet auf `127.0.0.1:8080`; MariaDB ist von außen nicht erreichbar (Port nicht gemappt).
        - **Erstes Konto über die API:** better-auth-Sign-up mit Login-Passwort, danach ist `registration` `invite`.
        - **Backup und Restore:**
            - Dump nach Anleitung (`docker compose exec mariadb mariadb-dump … > backup.sql`).
            - `down -v` löscht die Volumes. Neu starten, Restore nach Anleitung.
            - Sign-in mit dem ersten Konto klappt wieder, das Konto ist Admin.
        - **Update:**
            - Ein zweites Image (`wirevault:smoke-next`) mit einer Test-Migration (nur im Test-Build-Kontext, z. B. eine leere Migration über ein Build-Argument oder eine temporäre Kopie) ersetzt das alte.
            - Die Migration läuft beim Start, die Daten bleiben.
            - Erlaubt ist auch eine einfachere Prüfung, falls eine Test-Migration ohne Repo-Änderung nicht sauber machbar ist: ein zweiter Start mit demselben Image meldet „no pending migrations“ und behält die Daten. Der Report sagt, welche Variante es wurde.
- Festlegungen:
    - Die Anleitung in Task 6 verwendet exakt die Befehle aus diesem Skript. Was hier nicht getestet ist, steht nicht in der Anleitung.
    - Der Test darf Ports nur auf `127.0.0.1` binden (18080, 18443).

- [ ] **Step 1: `smoke-compose.sh` schreiben**, ausführen. Erwartet ist, dass er scheitert, weil es die Compose-Datei noch nicht gibt.
- [ ] **Step 2: Compose, Caddyfile und `.env.example` schreiben.**
- [ ] **Step 3: Prüfen** (vom Host; vorher `free -h`, keine Dev-Builds parallel; das Dev-Compose läuft weiter):
      Run: `WIREVAULT_IMAGE=wirevault:smoke scripts/smoke-compose.sh`
      Expected: alle Abläufe `ok`, danach keine Reste (`docker compose -p <name> ls` leer).
- [ ] **Step 4: Commit.**

```bash
git add -A && git commit -s -m "add the production compose file with optional caddy and a compose smoke test"
```

---

### Task 5: Release-Workflow, CI-Ergänzungen, Dependabot, Vorlagen

**Files:**

- Create: `.github/workflows/release.yml`, `.github/dependabot.yml`, `.github/ISSUE_TEMPLATE/{bug_report.yml, feature_request.yml, config.yml}`, `.github/pull_request_template.md`, `scripts/release-notes.mjs`
- Modify: `.github/workflows/ci.yml`

**Interfaces:**

- Consumes: `scripts/version.mjs` (Task 1), `smoke-image.sh` (Task 2), `CHANGELOG.md`.
- Produces:
    - `ci.yml`:
        - Wird per `workflow_call` aufrufbar (für den Release).
        - Neuer Job `version` (`node scripts/version.mjs check`).
        - Neuer Job `image`: Image-Build ohne Push für amd64 und Smoke-Test mit `smoke-image.sh`.
        - `npm audit --omit=dev --audit-level=high` und `cargo audit`, falls noch nicht vorhanden. Der Wächter für private Repos bleibt an jedem Job.
    - `release.yml`:
        - Auslöser `push: tags` mit Muster `[0-9]+.[0-9]+.[0-9]+*`, im ersten Schritt zusätzlich hart gegen die Regex aus den Global Constraints geprüft.
        - Wächter für private Repos; `concurrency: release`; `permissions: contents: write, packages: write, id-token: write, attestations: write`.
        - Jobs:
            1. `checks`: Aufruf von `ci.yml`.
            2. `verify`: `version.mjs check --tag ${{ github.ref_name }}`.
            3. `image`, mit `needs` auf beide:
                - `environment: release`
                - buildx und QEMU, Login bei Docker Hub (Secrets) und ghcr
                - Tags über `metadata-action` (semver `{{version}}`, `{{major}}.{{minor}}`, `{{major}}`, bei `-rc` nur `{{version}}`)
                - `build-push-action` mit `platforms: linux/amd64,linux/arm64`, `provenance: mode=max`, `sbom: true`, Build-Argumente `VERSION` und `REVISION`
                - `smoke-image.sh` gegen den gepushten Digest (amd64)
            4. `release`: GitHub-Release mit Notizen aus `scripts/release-notes.mjs`, bei `-rc` als Vorabversion.
    - `release-notes.mjs <version>`: liest den passenden Abschnitt aus `CHANGELOG.md` und hängt eine Zeile mit `docker pull`-Befehlen und dem Link zu `docs/self-hosting.md` an. Exit 1, wenn der Abschnitt fehlt.
    - `dependabot.yml`: wöchentlich für npm (Root), cargo (Root), docker (`.docker/prod`), github-actions; Gruppen für Minor/Patch.
    - Issue-Vorlagen:
        - Bug mit Version, Installationsart und Logs ohne Secrets.
        - Feature.
        - `config.yml` mit dem Link auf `SECURITY.md` für Sicherheitslücken; leere Issues sind abgeschaltet.
    - PR-Vorlage mit Checkliste (Tests, Format, Lint, `git commit -s`, Doku).
- Festlegungen:
    - Actions sind auf Commit-SHA gepinnt, mit Versionskommentar. Dependabot hält sie aktuell.
    - Alle Workflows werden lokal mit actionlint geprüft (Docker-Image `rhysd/actionlint`, nur lesend).
    - Keine Ausführung auf GitHub. Der Report beschreibt, wie ein Probelauf später geht: Repo öffentlich, Tag `0.1.0-rc.1`.

- [ ] **Step 1: Tests für `release-notes.mjs`** (`node --test`): Abschnitt gefunden, rc-Version, fehlender Abschnitt ergibt Exit 1.
- [ ] **Step 2: Umsetzen.**
- [ ] **Step 3: Prüfen.**
      Run: `docker run --rm -v "$PWD":/repo -w /repo rhysd/actionlint:latest -color` (nur lesend), `docker compose exec wirevault_dev sh -c 'cd /workspace && node --test scripts/*.test.mjs && npm run format:check'`
      Expected: actionlint ohne Befund, Tests grün.
- [ ] **Step 4: Commit.**

```bash
git add -A && git commit -s -m "add the release workflow, dependabot and issue templates"
```

---

### Task 6: Doku für Selbst-Hoster und für das Veröffentlichen

**Files:**

- Create: `docs/self-hosting.md`, `docs/releasing.md`, `SECURITY.md`
- Modify: `README.md`, `BAUPLAN.md` (Status v0.13, Phase 1 erledigt), `docs/CLIENT.md` (nur Verweise, falls nötig)

**Interfaces:**

- Consumes: alles aus Task 1 bis 5. Befehle nur aus `smoke-compose.sh` und `smoke-image.sh`.
- Produces:
    - **`docs/self-hosting.md`** (englisch):
        1. Voraussetzungen: Docker mit Compose v2, Domain, 1 GB RAM, Ports 80 und 443 für Caddy.
        2. Installation in Schritten: Verzeichnis anlegen, Compose-Datei und `.env.example` holen, Secrets erzeugen (Befehle), `.env` füllen, Start mit Caddy oder hinter eigenem Proxy.
        3. Erste Schritte:
            - erstes Konto = Admin
            - Einladungen
            - SMTP optional
            - Pflicht-2FA
            - die zwei Passwörter und die Recovery-Codes, mit klarer Warnung, dass niemand das Master-Passwort zurücksetzen kann
        4. HTTPS: Caddy-Profil; Beispiele für Traefik (Labels) und nginx (Serverblock) mit `TRUST_PROXY`.
        5. Konfiguration: vollständige Variablentabelle, abgeglichen mit `globals.ts` und `secret()`, inklusive `MIGRATE_ON_START`.
        6. Update: Backup zuerst, `WIREVAULT_VERSION` setzen, `pull`, `up -d`, Migration läuft automatisch, Log prüfen.
        7. Backup und Wiederherstellung: Befehle, was in ein Backup gehört (Dump und Secret-Dateien), Folgen eines verlorenen `auth_secret`, Restore testen.
        8. Leak-Check: `online`, `offline` mit HIBP-Downloader und Volume, `off`.
        9. Sicherheit: was der Server sieht, bekannte Grenzen (Link auf `CLIENT.md`), Notfall-Skript `reset-2fa`, keine Telemetrie.
        10. Fehlersuche: Container startet nicht (Migration, Konfiguration), 502 hinter Proxy, Passkeys gehen nicht (`PUBLIC_URL`), keine Mails.
    - **`docs/releasing.md`**: für dich, deutsch oder englisch nach Projektregel (englisch):
        - Repo öffentlich schalten.
        - Docker-Hub-Organisation `wirecore` und Repository `wirevault` anlegen, Access-Token erzeugen.
        - Environment `release` mit Schutzregel und den Secrets anlegen.
        - Erst einen Probelauf mit `0.1.0-rc.1`, dann `0.1.0`.
        - Was danach zu prüfen ist: Images, beide Architekturen, Tags, Release-Seite.
        - Wie man eine Vorabversion löscht.
    - **`SECURITY.md`**:
        - Meldeweg über GitHub Private Vulnerability Reporting, alternativ eine Adresse, die du einträgst (Platzhalter klar markiert).
        - Geltungsbereich, Reaktionszeit als Absicht, keine Bug-Bounty.
    - **`README.md`**: kurzer Überblick, Funktionsliste, Schnellstart (5 Befehle, Verweis auf `self-hosting.md`), Entwicklung (die bisherigen Abschnitte), Lizenz AGPL-3.0-only, Status „0.1, kein externes Audit“.
- Festlegungen: Keine Behauptung ohne Beleg im Code oder in einem Smoke-Test. Jeder Befehl in `self-hosting.md` stammt aus einem Smoke-Skript oder ist im Report als „nicht getestet“ markiert.

- [ ] **Step 1: Doku schreiben.**
- [ ] **Step 2: Gegenprüfung.**
    - Variablentabelle gegen `apps/server/src/globals.ts` (jede Variable einmal; nichts erfunden).
    - Befehle gegen die Smoke-Skripte.
    - Links prüfen (relative Pfade).
- [ ] **Step 3: Format und Lint grün.**
- [ ] **Step 4: Commit.**

```bash
git add -A && git commit -s -m "document self-hosting, releasing and security reporting"
```

---

### Task 7: Nacharbeiten aus 1c

**Files:**

- Modify:
    - `eslint.config.*`
    - `apps/server/src/{services/VaultService.ts, lib/auth.ts}`
    - `apps/web/src/{components/auth/ReauthPrompt.vue, lib/reauth.ts, stores/session.ts, lib/health.ts, components/transfer/CsvMapping.vue, crypto/csvPreview.ts}`
    - `apps/web/e2e/{transfer,twoFactor}.spec.ts`
    - dazu die passenden Tests

**Interfaces:**

- Produces (Punkte aus Anhang A, markiert mit „→ 1d T7“):
    1. **Lint-Warnungen aus 1c:** Die neun Warnungen (`detect-object-injection`, `detect-non-literal-regexp`, `detect-non-literal-fs-filename`, `detect-possible-timing-attacks`) werden mit einer kurzen Begründung je Stelle (`// eslint-disable-next-line <rule> -- <why>`) oder besser durch sichere Formen behoben, etwa Map statt Objekt-Index oder Escaping der Regex. Ziel: so viele Warnungen wie vor 1c (die alten aus `apps/extension` bleiben).
    2. **Fremder Passkey bei der erneuten Anmeldung:** Bei einer Bestätigung mit dem Passkey eines anderen Kontos meldet die App immer lokal ab (`session.signOut()`) und leitet nach `/login?signedOut=1` weiter. Das hängt nicht mehr davon ab, ob `authClient.signOut()` gelingt. Test.
    3. **Alte Sitzung nach erneuter Anmeldung:** Gelingt die erneute Anmeldung, beendet der Server die vorherige Sitzung desselben Browsers. Sie bleibt also nicht bis zum Ablauf gültig.
        - Umsetzung: Die Web-App schickt das alte Session-Token nicht. Stattdessen widerruft der Server in einem after-Hook auf `/sign-in/email`, `/two-factor/verify-*` und `/sign-in/passkey` die Sitzung, deren Cookie in der Anfrage stand, wenn sie zum selben Nutzer gehört und nicht die neue ist.
        - Int-Test.
    4. **`/two-factor/enable`:** verlangt eine frische Sitzung (≤ 10 min, `A-RA`) wie `disable`. Web: `ReauthPrompt` und Wiederholung. Tests.
    5. **`passkeysUnknown`:** wird bei `signOut` zurückgesetzt. Test.
    6. **Sicherheitsbericht:** Der Backoff-Sleep wird beim Sperren sofort beendet (abbrechbares Warten). Test mit Fake-Timern.
- Festlegungen: keine weiteren Punkte aus Anhang A; der Rest bleibt bewusst für später.

- [ ] **Step 1: Failing Tests** je Punkt (Lint: `npm run lint` zählt).
- [ ] **Step 2: Umsetzen.**
- [ ] **Step 3: Prüfen:**
    - Server: `npm test`, `test:int`, typecheck
    - Web: `npm test`, typecheck
    - Lint und Format
    - danach die E2E-Suite einmal im Container `wirevault_e2e`
- [ ] **Step 4: Commit.**

```bash
git add -A && git commit -s -m "clean up lint warnings and finish the 1c session and reauth follow-ups"
```

---

### Task 8: Gesamtlauf und Abschluss

**Files:**

- Modify: `CHANGELOG.md` (Datum), `BAUPLAN.md` (Status), ggf. Doku-Korrekturen aus dem Lauf

**Interfaces:**

- Consumes: alles.
- Produces: ein vollständiger, nacheinander ausgeführter Lauf mit Ergebnis im Report:
    1. `cargo test --workspace` und `cargo test -p wirevault-core --test import -- --ignored`
    2. WASM-Build, `npm test`, `test:int`, Lint, `format:check`, `node --test scripts/*.test.mjs`, `version.mjs check`
    3. E2E-Suite im Container `wirevault_e2e`, danach `wirevault_e2e_db` stoppen
    4. Image-Build mit `VERSION=0.1.0`, `scripts/smoke-image.sh`
    5. `scripts/smoke-compose.sh` (zuletzt, allein)
    6. actionlint
- Festlegungen:
    - Schlägt etwas fehl, wird es behoben und der betroffene Schritt wiederholt; jeder Fix steht im Report.
    - Kein Tag wird gesetzt, weder lokal noch remote. Der Tag `0.1.0` entsteht erst beim Veröffentlichen nach `docs/releasing.md`.

- [ ] **Step 1: Lauf in der Reihenfolge oben**, mit `free -h` vor den Schritten 3 bis 5.
- [ ] **Step 2: Fehler beheben**, betroffene Schritte wiederholen.
- [ ] **Step 3: Commit.**

```bash
git add -A && git commit -s -m "verify the 0.1.0 release candidate end to end"
```

---

## Rulings in diesem Plan (zur Prüfung)

| #   | Entscheidung                                                                             | Warum                                                                                                                 | Kosten, falls falsch                                           |
| --- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| D1  | **Migration beim Start im Entrypoint**, abschaltbar mit `MIGRATE_ON_START=false`         | Einsteiger brauchen keinen eigenen Migrationsschritt; wer es getrennt will, schaltet es ab                            | Ein Init-Container in der Compose-Datei                        |
| D2  | **Kein `latest`-Tag**                                                                    | Bauplan 11.1 nennt nur `X.Y.Z`, `X.Y`, `X`. `latest` verleitet zu ungewollten Major-Updates                           | Ein Tag mehr im Workflow                                       |
| D3  | **Compose nutzt `0.1` als Standard-Version**                                             | Patch-Updates kommen mit `pull` automatisch, Minor-Updates bewusst                                                    | Anderer Standard in `.env.example`                             |
| D4  | **Backup = Datenbank-Dump plus Secret-Dateien**, kein Backup-Dienst in der Compose-Datei | Mehr Zustand gibt es heute nicht; ein eigener Dienst wäre schnell veraltet                                            | Ein Backup-Dienst als Profil                                   |
| D5  | **SBOM und Provenance** beim Build                                                       | Für einen Passwort-Manager ist eine prüfbare Lieferkette wichtig, und es kostet nur zwei Optionen                     | Keine                                                          |
| D6  | **actionlint statt Probelauf auf GitHub**                                                | Das Repo bleibt privat, es sollen keine Jobs laufen                                                                   | Der erste echte Lauf ist `0.1.0-rc.1` nach dem Veröffentlichen |
| D7  | **`PUBLIC_URL` muss HTTPS sein** (außer localhost)                                       | Ohne sicheren Kontext funktionieren Web-Krypto und Passkeys nicht; besser ein klarer Startfehler als eine kaputte App | Eine Prüfung lockern                                           |
| D8  | **Nur sechs Punkte aus Anhang A in 1d**                                                  | 1d ist Release-Vorbereitung; die übrigen Punkte sind geprüft „kann warten“                                            | Einzelne Punkte nachziehen                                     |

---

## Anhang A: Offene kleine Punkte aus 1c

Aus dem Protokoll von 1c. Die Abschlussprüfung von 1c hat keinen davon als nötig vor dem Merge eingestuft. „→ 1d T7“ heißt: in diesem Plan erledigt. Die offenen Punkte aus 1b stehen weiter in Anhang A des [1c-Plans](2026-12-09-phase-1c-sicherheit-datenaustausch.md), soweit dort nicht als erledigt markiert.

**2FA und Anmeldung (Server)**

- Der Issuer ist fest `WireVault`. Ein Client kann beim Einschalten einen eigenen Issuer setzen; das wirkt sich nur kosmetisch aus.
- Ein Int-Test prüft `>= 400`, wo `401` gemeint ist. In `auth.ts` steht ein `ctx as never`-Cast.
- Das Verify-Limit zählt auch erfolgreiche Versuche und liegt nur im Speicher eines Prozesses.
- Die IP-`customRules` sind ungetestet.
- Wird OTP per E-Mail eingeführt, muss `/two-factor/verify-otp` in die `trustDevice`-Sperre.
- `keepLastFactor` prüft erst und löscht dann. Gleichzeitige Löschungen können alle Faktoren entfernen; das führt nur zu `A-2FA`, nicht zur Aussperrung.
- Die Pflicht-2FA kostet zusätzliche Datenbank-Lesezugriffe pro Anfrage (Cache später).
- Kein Int-Test für `401` ohne Anmeldung auf den Passkey-Registrierungspfaden; die `createSession`-Meldung hat keinen eigenen Fehlercode.
- Alte Sitzungen bleiben nach `A-PK` oder TOTP-Umleitung bei der erneuten Anmeldung gültig → 1d T7.
- `/two-factor/enable` ist ohne frische Sitzung möglich → 1d T7.

**2FA und Anmeldung (Web)**

- Kopieren der Backup-Codes ohne Fehlerbehandlung und ohne Rückmeldung.
- Fehlende Tests:
    - Zweitschritt und Abbrechen in `RecoverView`, „Codes nach Fertig weg“, abgebrochene Einrichtung
    - die A-2FA-Verdrahtung in `main.ts`
    - den TOTP-Pfad von „nach der Einrichtung lädt das Ziel“
    - `A-RA` beim Admin-Schalter
    - die Abbildung der Statuswerte in `reauth.ts`
- `passkeysUnknown` wird beim Abmelden nicht zurückgesetzt → 1d T7. `AdminView` wirft erneut, wenn `refreshPasskeys` nach erfolgreichem Umschalten scheitert.
- Fremder Passkey bei der erneuten Anmeldung zusammen mit einem gescheiterten Abmelden → 1d T7.

**Sicherheitsbericht**

- Sich überlagernde Speichervorgänge können einen neueren Leak-Hinweis überschreiben, und der Hinweis veraltet nach einem Sync.
- Der angezeigte Hinweis und die zxcvbn-Eingabe des Benutzernamens sind ungetestet.
- Die Zählweise ist uneinheitlich (geleakt pro Feld, sonst pro Eintrag), und die mehrfach genutzten Passwörter sind nicht gruppiert.
- Das Warten beim Backoff lässt sich nicht abbrechen → 1d T7.

**Import und Export (Kern)**

- Ordnernamen mit „/“ sind beim Re-Import aus Bitwarden mehrdeutig. Objektwerte stehen als kompaktes JSON in CSV-Feldern (dokumentiert).
- Fehlende Export-Tests:
    - `alg` ungleich argon2id
    - falscher Salt
    - Payload ist kein Envelope
    - Quoting bei CR
    - Hex-Test für `aad::export`
- Org-CSV von Bitwarden (Spalte `collections`) landet beim generischen Import.
- Zeroize-Lücken: Wertbaum, CSV-Zeilen und `ImportOptions.password` mit `Debug`-Derive.
- Die Probe erkennt Fehler am Meldungstext. Es gibt ein dreifaches Parsen, Leerzeilen zählen zur Zeilengrenze mit, und der Komma-Split zerlegt URLs mit Komma (dokumentiert).
- Der Zellbudget-Test trennt nicht von der Zeilengrenze. Doppelte Ordner-IDs: der letzte gewinnt. Ein Zyklus ergibt `ImportTooLarge`. Ein Export kann tiefer als 100 Ebenen sein und ist dann nicht importierbar.
- Ein unnötiges `collect` und ein doppeltes `FOLDER_TRUNCATED`.
- Das Knotenbudget kann sehr große echte Bitwarden-Exporte ablehnen, und Pfade × Einträge können bis etwa 200 MB Ausgabe ergeben.
- Der Slash-Test hält rund 200 MB im Speicher.
- Für EncString gibt es nur einen Randfall-Test. Unverschlüsselte Bitwarden-Dateien werden doppelt geprüft. Die Argon2id-Fixture belegt nur die Übereinstimmung von Rust und Node.
- `Box<RawValue>` kopiert den Teilbaum (bis 64 MiB vorübergehend).

**SSH**

- Der RSA-Interop-Key ist zufällig, nicht fest.
- P-384 und P-521 sind nicht gegen die echten Programme geprüft.
- `BoxedUint`-Zwischenwerte beim Primzahltausch werden nicht genullt.
- Dem Test mit leerer Passphrase fehlt PKCS#1.

**Server: Import und Verlauf**

- Der Race-Test ist probabilistisch.
- `bodyLimit` von 8 MiB ist ungetestet.
- Der Verlauf hat keinen 404-Test ohne Grant.
- `items: []` ist erlaubt.
- Der Typ `ImportEntry` ist doppelt definiert.
- Das Blättern im Verlauf ist kein Snapshot (dokumentiert).
- Die Stapelgröße ignoriert die Länge von `itemKey`.

**Web: Import, Export, Editor**

- Die Nummerierung der Warnungen mischt 0- und 1-basierte Werte. Der Text von `HISTORY_TRUNCATED` passt nicht für mehr als 100 Versionen.
- Tags über den Grenzen werden still verworfen.
- Versionen mit älterer `itemKeyVersion` werden still verworfen (ohne Rotation ohne Folgen).
- Alles wird vor dem ersten Stapel versiegelt.
- Die Datei wird je Worker kopiert, und ein Abort-Listener wird nicht entfernt.
- Keine Busy-Anzeige während zxcvbn.
- Der Kommentar gilt nicht für den Public-Key-Export.
- Randfälle bei Dateinamen.
- Fehlende Tests:
    - `beforeunload` und die Verlassen-Pfade bei 401 und A-2FA
    - Ein Bestätigungsdialog bleibt nach dem Sperren offen
    - Purge mit veralteter Revision
    - `emptyTrash` nach dem Sperren
    - Inhalt des geschützten Imports, falsches TOTP und „TOTP nach Reset weg“ im E2E
- Der TOTP-Countdown hängt an Ticks. `maxlength` des Trenners zählt UTF-16-Einheiten.
- Lint-Warnungen aus 1c → 1d T7.
