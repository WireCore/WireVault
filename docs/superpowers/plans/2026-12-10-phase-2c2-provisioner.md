# WireVault Phase 2c2 (Provisioner) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eine Org kann einen Provisioner betreiben (D28, D37). Er gibt neuen Teammitgliedern den Team Key sofort, rund um die Uhr, ohne dass ein Admin-Client offen sein muss. Der Provisioner ist ein eigenes Service-Konto der Org mit eigenem Schlüsselpaar und läuft als `wirevault provision` aus `crates/cli`, als Image `wirecore/wirevault-cli`.

**Architecture:**

- **Service-Konto:**
    - Ein Owner oder Admin legt den Provisioner in den Org-Einstellungen an.
    - Der Server erzeugt dafür einen `User` mit `serviceOrgId` (ohne Login-Daten, ohne Mail), eine Mitgliedschaft mit Rolle `member` und ein einmaliges **Setup-Token** (24 h gültig).
    - Pro Org gibt es höchstens einen Provisioner.
- **Einrichten:** `wirevault provision init` erzeugt das Kontoschlüsselpaar lokal und schickt den öffentlichen Schlüssel mit dem Setup-Token an den Server. Der Server legt `UserKeys` an und gibt ein **API-Token** zurück.
    - Die CLI schreibt Server-URL, IDs, API-Token und privaten Schlüssel in eine **Schlüsseldatei** (Modus 0600, als Docker-Secret gedacht).
    - Danach legt sie den eigenen Membership Key an und gibt dessen Fingerprint aus. Der Admin vergleicht ihn mit der Mitgliederliste (D38).
- **Anmelden:** Die CLI tauscht das API-Token gegen eine normale better-auth-Sitzung (`POST /api/v1/service/session`) und schickt deren Token als `Authorization: Bearer` (better-auth-Plugin `bearer`).
    - Danach läuft alles über die bestehenden Wege: Schlüsselbeweis, Sync, Key-Requests.
    - Eine Sitzung eines Service-Kontos darf nur eine feste Liste von Routen aufrufen. `/api/auth/*` ist ganz gesperrt, und 2FA gilt für sie nicht.
- **Arbeit:**
    - Der Admin nimmt den Provisioner wie jedes Mitglied in Teams auf. Seinen eigenen Team Key bekommt er wie jedes neue Teammitglied von einem geöffneten Client.
    - Danach pollt er `GET /api/v1/key-requests` und erfüllt jede `team_key`-Anfrage: Er öffnet seinen Team Key über die Kette Kontoschlüssel → Membership Key → Team Key und wrappt ihn an den Membership Key des neuen Mitglieds.
    - Alles andere bleibt bei den geöffneten Clients: Org-Key-Anfragen, das Anlegen von Team-Schlüsseln und Rotationen.
- **Entfernen:** Der Admin entfernt den Provisioner wie jedes Mitglied. Die bestehenden Hooks markieren Team Keys als veraltet (2b). Zusätzlich wird das Service-Konto gelöscht, samt Sitzungen und Tokens.

**Tech Stack:**

- **Server:** wie 2c, dazu das better-auth-Plugin `bearer` aus `better-auth/plugins`.
- **CLI:** Rust (Workspace, edition 2024) mit `clap` (derive), `ureq` 3 (rustls, json), `serde`/`serde_json` und `ctrlc` (Feature `termination`). Krypto nur über `crates/core`.

**Spec:**

- [BAUPLAN.md](../../../BAUPLAN.md) v0.16, vor allem:
    - 2: D28, D37, D38, D16
    - 5 (CLI `crates/cli`)
    - 6.4 (Provisioner, Vertrauensgrenze)
    - 11.2 (Image `wirecore/wirevault-cli`)
    - 12 Phase 2
- [2b-Plan](2026-12-10-phase-2b-teams-rotation.md) (Team Keys, KeyRequests `team_key`) und [2c-Plan](2026-12-10-phase-2c-account-recovery.md) mit ihren Global Constraints. Das Protokoll steht in [docs/CLIENT.md](../../CLIENT.md): „Proof of possession“, „Organisations (2a)“, „Teams and rotation (2b)“, „KeyRequests (team)“.
- Deine Antworten vom 2026-12-10:
    - Eigenes Service-Konto mit Setup-Token, Schlüsseldatei und API-Token, ohne Mail, Passwort und 2FA.
    - Der Provisioner arbeitet nur Team-Key-Anfragen ab, ohne Admin-Rolle.

**Nicht in 2c2:**

- Rotationen, Org-Key-Anfragen und Team-Schlüssel für neue Teams durch den Provisioner: Sie bleiben bei den geöffneten Clients (Antwort oben).
- Allgemeine Service-Konten mit begrenztem Zugriff, die volle CLI (`read`, `run`, `inject`) und MCP: Phase 5.
- Mehrere Provisioner pro Org, ein neues Setup-Token für einen bestehenden Provisioner und das Rotieren des API-Tokens.
    - Wer die Schlüsseldatei verliert, entfernt den Provisioner und legt ihn neu an.
- Push statt Polling: Der Server hat keinen Push-Kanal.
- Veröffentlichen des Images oder der Binaries und Änderungen an `.github/workflows`.
    - Das Repo ist privat und hat keine CI-Jobs. Die Release-Schritte stehen nur in `docs/releasing.md`.
- Die offenen Kleinigkeiten aus 2c: Sie stehen am Ende dieses Plans als Merkliste, sind aber keine Tasks.

## Global Constraints

Alle Global Constraints aus Phase 0 bis 2c gelten weiter: [Phase 0](2026-12-09-phase-0.md), [1a](2026-12-09-phase-1a-fundament.md), [1b](2026-12-09-phase-1b-vault-eintraege.md), [1c](2026-12-09-phase-1c-sicherheit-datenaustausch.md), [1d](2026-12-09-phase-1d-release-selfhosting.md), [2a](2026-12-09-phase-2a-organisationen.md), [2b](2026-12-10-phase-2b-teams-rotation.md) und [2c](2026-12-10-phase-2c-account-recovery.md), jeweils der Abschnitt „Global Constraints“.

Dazu gehören:

- Docker-only, Node 26, Prettier, LF, englische Kommentare und englische Doku im Repo (Ausnahme: `BAUPLAN.md` ist deutsch)
- Zero-Knowledge, Fehlercodes, `git commit -s`, wenig RAM (Agents nacheinander, `CARGO_BUILD_JOBS=4`, vitest `--maxWorkers=2`, Playwright `workers: 1`)
- **nie `vitest … -w`**
- Playwright und `prisma migrate reset` nie gegen die Dev-Datenbank
- Nichts veröffentlichen
- `crates/core` bleibt plattformneutral. 2c2 ändert den Kern nicht. Falls doch, braucht die Änderung Testvektoren.
- **Automatische Wraps nur nach Öffnungsweg:** Der Provisioner wrappt nur einen Team Key, den er selbst über seine Kette geöffnet hat. Das Ziel ist der `member.key.publicKey` aus `GET /api/v1/key-requests`, also vom Server (D38, wie bei den Web-Clients).

Neu:

- **Datenmodell:**
    - `User.serviceOrgId String?`, Relation zu `Organization` mit `onDelete: Cascade`, `@unique`: höchstens ein Provisioner pro Org, und eine gelöschte Org löscht ihn mit. `null` bedeutet ein normales Konto.
    - `ServiceToken { id String @id @default(uuid()), userId String, kind String @db.VarChar(8) ('setup' | 'api'), tokenHash Bytes @db.Binary(32) @unique, expiresAt DateTime?, createdAt DateTime @default(now()) }`, Relation zu `User` mit `onDelete: Cascade`, `@@index([userId])`.
    - Migration `provisioner`.
- **Service-Nutzer:**
    - `name` „Provisioner“, `email` `provisioner-<userId>@service.invalid`, `emailVerified true`.
    - Kein `Account`-Datensatz, also keine Anmeldung per Passwort, Passkey oder Mail.
    - Der Mailversand überspringt Empfänger mit `serviceOrgId`.
- **Tokens:**
    - Setup-Token `wvsetup_` + 32 Zufallsbytes base64url, API-Token `wvapi_` + 32 Zufallsbytes base64url.
    - Gespeichert wird nur `SHA-256(token)`, verglichen über den eindeutigen Hash.
    - Das Setup-Token gilt 24 h und nur einmal: Die Einrichtung löscht es in derselben Transaktion, in der `UserKeys` entsteht. Das API-Token hat kein Ablaufdatum.
- **Fehlercodes:**

    | Code      | Status | Bedeutung                                                            |
    | --------- | ------ | -------------------------------------------------------------------- |
    | `PV-EX`   | 409    | Die Org hat schon einen Provisioner.                                 |
    | `PV-NF`   | 404    | Die Org hat keinen Provisioner.                                      |
    | `PV-TOK`  | 401    | Das Setup- oder API-Token ist unbekannt, abgelaufen oder verbraucht. |
    | `PV-SVC`  | 403    | Die Route ist für Service-Konten gesperrt.                           |
    | `PV-ROLE` | 409    | Die Rolle eines Provisioners lässt sich nicht ändern.                |

- **Routen für Sitzungen eines Service-Kontos** (Methode und Fastify-`routeOptions.url`), alles andere `403 PV-SVC`:
    - `GET /api/v1/keys/me`
    - `POST /api/v1/keys/me/proof/challenge`, `POST /api/v1/keys/me/proof`
    - `GET /api/v1/sync`
    - `PUT /api/v1/orgs/:orgId/membership-key`
    - `GET /api/v1/key-requests`, `POST /api/v1/key-requests/:id`

    Dazu kommen die beiden Routen `/api/v1/service/*`, die ohne Sitzung laufen. `/api/auth/*` gibt für eine Sitzung eines Service-Kontos immer `403 PV-SVC`. `assertSecondFactor` gilt für Service-Konten nicht.

- **Schlüsseldatei** (JSON, Modus 0600, `init` überschreibt keine bestehende Datei):

    ```json
    {
    	"version": 1,
    	"server": "https://vault.example",
    	"userId": "…",
    	"orgId": "…",
    	"memberId": "…",
    	"apiToken": "wvapi_…",
    	"privateKey": "<base64, 32 bytes>"
    }
    ```

- **CLI:**
    - Crate `crates/cli`, Paketname `wirevault-cli`, Binary `wirevault`, Version wie die übrigen Crates (D16).
    - `wirevault provision init --server <url> --token <setup-token> [--key-file <path>]`.
    - `wirevault provision [--key-file <path>] [--interval <s>]`.
    - Umgebungsvariablen `WIREVAULT_KEY_FILE` (Standard `/run/secrets/wirevault-provisioner`) und `WIREVAULT_INTERVAL` (Standard 10, mindestens 2).
    - **Exit-Codes:** 0 nach SIGTERM oder SIGINT, 2 bei Konfigurationsfehlern (Datei fehlt, falsches Format, falsche Rechte), 3 bei `PV-TOK` beim Sitzungstausch (Konto entfernt). Er beendet sich dann, statt in einer Schleife zu laufen.
    - **Logs:** eine Zeile pro Ereignis auf stdout, z. B. `confirmed team_key team=<id> member=<id>`. Nie Schlüssel, Tokens oder Envelopes.
- **Image:**
    - `wirecore/wirevault-cli` aus `.docker/cli/Dockerfile`: mehrstufig, Rust-Build auf `rust:1.96-slim-bookworm` wie `.docker/prod`, Laufzeit `debian:bookworm-slim` mit `ca-certificates`.
    - Läuft als Nutzer ohne Root. `ENTRYPOINT ["wirevault"]`, `CMD ["provision"]`.
    - Nur bauen, nicht pushen.

## Review Focus

1. **Gestohlenes API-Token:** Die damit getauschte Sitzung bekommt auf jeder Route außerhalb der Liste `403 PV-SVC`, auch auf `/api/auth/organization/*` (Org verlassen, Rolle ändern) und `/api/v1/vaults`. → T2-Test „service session is confined to the allowlist“.
2. **Setup-Token doppelt, zu spät oder parallel:** Ein zweites `init` mit demselben Token, ein Token nach 24 h und zwei gleichzeitige Einrichtungen ergeben `401 PV-TOK`. Genau ein `UserKeys` entsteht. → T1-Tests.
3. **Provisioner entfernt, während er läuft:** Seine Sitzungen sind weg. Der nächste Aufruf gibt 401, der Sitzungstausch `PV-TOK`, und die CLI endet mit Exit-Code 3, ohne Schleife. → T3-Test über den Sitzungstausch, E2E-Schritt in T5.
4. **Team Key rotiert, eigener Wrap fehlt noch:** Eine Anfrage nennt eine `keyId`, für die der Provisioner noch keinen eigenen Wrap hat (seine eigene `team_key`-Anfrage ist offen). Er überspringt sie ohne Absturz und versucht es in der nächsten Runde wieder. → T3-Test „skips a request whose team key it cannot open“.
5. **Instanz verlangt 2FA:** `require2fa` an blockiert normale Konten ohne zweiten Faktor (`A-2FA`), den Provisioner nicht. → T2-Test.

---

## Dateiübersicht

| Datei                                                                                                                                                                              | Task   | Inhalt                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------- |
| `apps/server/prisma/schema.prisma`, Migration `provisioner`                                                                                                                        | T1     | `User.serviceOrgId`, `ServiceToken`                                 |
| `apps/server/src/services/ProvisionerService.ts` (neu)                                                                                                                             | T1, T2 | Anlegen, Status, Einrichten, Sitzungstausch                         |
| `apps/server/src/routes/provisioner.route.ts` (neu), `src/config/routes.ts`                                                                                                        | T1, T2 | Routen                                                              |
| `apps/server/src/lib/auth.ts`                                                                                                                                                      | T1, T2 | Rollen-Sperre, Löschen nach Entfernen, `bearer`, `/api/auth`-Sperre |
| `apps/server/src/services/AuthService.ts`                                                                                                                                          | T2     | Service-Zweig in `session()`                                        |
| `apps/server/src/lib/mails.ts` oder `mailer.ts`, `routes/admin.route.ts`, `routes/orgs.route.ts` (`members`)                                                                       | T1     | Mail überspringen, Admin-Liste ohne Service-Konten, `service`-Flag  |
| `apps/server/src/utils/ErrorCodes.ts`, `services/AuditService.ts`                                                                                                                  | T1, T2 | Codes, Audit-Aktionen                                               |
| `apps/server/test/integration/provisioner.int.test.ts` (neu)                                                                                                                       | T1, T2 | Integrationstests                                                   |
| `crates/cli/**` (neu), `Cargo.toml` (Workspace), `Cargo.lock`                                                                                                                      | T3     | CLI                                                                 |
| `apps/web/src/components/org/ProvisionerSettings.vue` (neu), `OrgSettings.vue`, `MemberList.vue`, `lib/orgApi.ts`, `locales/{en,de}.json`                                          | T4     | Oberfläche                                                          |
| `.docker/cli/Dockerfile` (neu), `apps/web/e2e/provisioner.spec.ts` (neu), `docs/CLIENT.md`, `docs/self-hosting.md`, `docs/releasing.md`, `BAUPLAN.md`, `README.md`, `CHANGELOG.md` | T5     | Image, E2E, Doku                                                    |

---

### Task 1: Service-Konto anlegen und einrichten (Server)

**Files:**

- Modify: `apps/server/prisma/schema.prisma`, neue Migration `provisioner`
- Create: `apps/server/src/services/ProvisionerService.ts`, `apps/server/src/routes/provisioner.route.ts`
- Modify: `apps/server/src/config/routes.ts`, `src/lib/auth.ts`, `src/utils/ErrorCodes.ts`, `src/services/AuditService.ts`, Mailversand, `src/routes/admin.route.ts`, `src/routes/orgs.route.ts`
- Test: `apps/server/test/integration/provisioner.int.test.ts`

**Interfaces:**

- **Produziert:**
    - `POST /api/v1/orgs/:orgId/provisioner`:
        - Owner oder Admin, frische Sitzung (`A-RA`), Schlüsselbeweis (`K-PR`).
        - Antwort `201 { memberId, setupToken }`. Das Token steht nur in dieser Antwort.
        - `409 PV-EX`, wenn schon einer existiert.
        - Audit `provisioner.create`.
    - `GET /api/v1/orgs/:orgId/provisioner`:
        - Owner oder Admin.
        - Antwort `{ memberId, setUp, membershipPublicKey, lastSeenAt }`:
            - `setUp`: `UserKeys` existiert.
            - `membershipPublicKey`: base64 oder `null`.
            - `lastSeenAt`: das späteste `Session.updatedAt` oder `null`.
        - `404 PV-NF`, wenn keiner existiert.
    - `POST /api/v1/service/setup`:
        - Ohne Sitzung. Body `{ token, publicKey }`, `publicKey` als base64 mit 32 Byte.
        - Rate-Limit 5 pro Minute pro IP.
        - In einer Transaktion: Setup-Token prüfen und löschen, `UserKeys` mit `keyId 1` ohne Wraps anlegen, API-Token anlegen.
        - Antwort `201 { userId, orgId, memberId, apiToken }`. Sonst `401 PV-TOK`.
        - Audit `provisioner.setup`.
    - In `GET /api/v1/orgs/:orgId/members` hat jeder Eintrag zusätzlich `service: boolean`.
- **Verbraucht:**
    - Die Mitgliederanlage des `organization`-Plugins (z. B. `auth.api.addMember` oder die interne Adapter-Funktion, die das Plugin selbst nutzt), damit Hooks und Audit wie bei einem normalen Beitritt laufen.
    - Der bestehende Hook nach dem Entfernen eines Mitglieds (Stale-Markierung aus 2b und 2c).

- [ ] **Step 1: Tests schreiben (RED)** in `provisioner.int.test.ts`:
    - `manager creates a provisioner once`:
        - Erster Aufruf `201`, `setupToken` beginnt mit `wvsetup_`.
        - Der `User` hat `serviceOrgId = orgId`, kein `Account`, das `Member` hat Rolle `member`.
        - Zweiter Aufruf `409 PV-EX`.
        - Ein Mitglied ohne Manager-Rolle bekommt `403`.
    - `setup consumes the token once`:
        - `POST /service/setup` gibt `201` mit `apiToken` `wvapi_…`.
        - `UserKeys.publicKey` entspricht dem gesendeten Schlüssel.
        - Derselbe Token ein zweites Mal gibt `401 PV-TOK`.
        - Zwei parallele Aufrufe mit einem frischen Token ergeben genau ein `201` und ein `401`.
    - `expired setup token is refused`: `expiresAt` in der Vergangenheit ergibt `401 PV-TOK`, und kein `UserKeys` entsteht.
    - `status reports setup and membership key`:
        - Vor dem Setup: `setUp: false`, `membershipPublicKey: null`.
        - Nach dem Setup und einem per Prisma angelegten `MembershipKey`: `setUp: true` und dessen öffentlicher Schlüssel.
        - Ohne Provisioner: `404 PV-NF`.
    - `provisioner role cannot change`: `update-member-role` über better-auth auf den Provisioner gibt `409 PV-ROLE`.
    - `removing the provisioner deletes the service account`:
        - Entfernen über better-auth `remove-member` löscht `User`, `ServiceToken` und Sitzungen.
        - Ein Team Key eines Teams, in dem er war, ist danach `stale`, wie bei einem normalen Mitglied.
    - `deleting the org deletes its provisioner`.
    - `service accounts are not listed for the instance admin and get no mail`:
        - `GET /api/v1/admin/users` enthält den Service-Nutzer nicht.
        - Eine Mail an ihn wird nicht verschickt, geprüft mit dem Mail-Mock der bestehenden Tests.
    - `member list flags the provisioner`: `service: true` nur bei ihm.
- [ ] **Step 2: Laufen lassen, Fehlschlag sehen** (gezielter Int-Lauf aus `rules.md` des Workspaces).
- [ ] **Step 3: Umsetzen:**
    - Schema und Migration (`npx prisma migrate dev --name provisioner` im Container).
    - Fehlercodes `PV-*` und Audit-Aktionen.
    - `ProvisionerService.create(callerUserId, provenKeyId, orgId)`, `status(callerUserId, orgId)`, `setup(token, publicKey)`.
    - Routen, Rollen-Sperre im better-auth-Hook vor `update-member-role`.
    - Im Hook nach `remove-member` den Service-Nutzer löschen.
    - Mail überspringen, Admin-Liste filtern (`serviceOrgId: null`), `service`-Flag in `members`.
- [ ] **Step 4: Tests grün**, dazu Server-Unit- und Int-Suite, `npm run format:check`, `npm run lint`.
- [ ] **Step 5: Commit** `add provisioner service accounts with a one-time setup token`

### Task 2: Sitzungen für Service-Konten (Server)

**Files:**

- Modify: `apps/server/src/lib/auth.ts`, `src/services/AuthService.ts`, `src/services/ProvisionerService.ts`, `src/routes/provisioner.route.ts`
- Test: `apps/server/test/integration/provisioner.int.test.ts`

**Interfaces:**

- **Produziert:**
    - `POST /api/v1/service/session`:
        - Ohne Sitzung. Body `{ token }` (API-Token). Rate-Limit 10 pro Minute pro IP.
        - Legt über better-auth (`auth.$context` → `internalAdapter.createSession`) eine Sitzung für den Service-Nutzer an.
        - Antwort `201 { sessionToken, userId, orgId, memberId, keyId }`. Sonst `401 PV-TOK`.
        - `sessionToken` ist der Wert, den das `bearer`-Plugin im Header `Authorization: Bearer` annimmt.
    - In `session()` (AuthService):
        - Bei `serviceOrgId` prüft sie Methode und `request.routeOptions.url` gegen die Liste in den Global Constraints und wirft sonst `403 PV-SVC`.
        - `assertSecondFactor` entfällt für Service-Konten.
    - `/api/auth/*` mit der Sitzung eines Service-Kontos ergibt `403 PV-SVC` (better-auth-Hook vorher).
- **Verbraucht:** `POST /service/setup` aus T1.

- [ ] **Step 1: Tests schreiben (RED):**
    - `api token yields a bearer session`:
        - Nach dem Setup gibt `POST /service/session` ein `sessionToken`.
        - Damit liefert `GET /api/v1/keys/me` mit `Authorization: Bearer …` den Schlüssel.
        - Challenge und Proof mit dem privaten Schlüssel des Tests gelingen. Den Tag dafür berechnet der Test wie die bestehenden Proof-Tests.
        - Danach gibt `PUT /orgs/:orgId/membership-key` `201`.
    - `service session is confined to the allowlist`:
        - Mit der Bearer-Sitzung des Provisioners geben `GET /api/v1/vaults`, `POST /api/v1/orgs/:orgId/provisioner` und `POST /api/auth/organization/leave` jeweils `403 PV-SVC`.
        - `POST /api/auth/organization/update-member-role` gibt `403 PV-SVC` (nicht `PV-ROLE`, die Sperre greift vorher).
    - `provisioner fulfils a team_key request`:
        - Aufbau: Manager mit Team, Provisioner im Team mit eigenem Team-Key-Wrap (per Test-Krypto aus den bestehenden Team-Tests) und neues Mitglied mit Membership Key.
        - `GET /key-requests` mit der Provisioner-Sitzung listet die `team_key`-Anfrage.
        - `POST /key-requests/:id` mit einem gültigen Envelope gibt `204`, und das Mitglied hat danach einen `TeamKeyGrant`.
    - `require2fa does not block the provisioner`: Mit `require2fa` an gibt ein normales Konto ohne zweiten Faktor `A-2FA`, die Provisioner-Sitzung dagegen `GET /api/v1/sync` → `200`.
    - `unknown or removed api token is refused`: Ein falsches Token und das Token eines entfernten Provisioners geben `401 PV-TOK`.
    - `human sessions are unaffected`: Ein normales Konto mit Cookie-Sitzung erreicht `GET /api/v1/vaults` wie vorher.
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen:**
    - `bearer`-Plugin in `auth.ts` einhängen.
    - `ProvisionerService.openSession(token)`.
    - Den Service-Zweig in `session()` und die `/api/auth`-Sperre ergänzen.
    - Die Liste der Routen als eine Konstante in `AuthService.ts`.
- [ ] **Step 4: Tests grün**, Server-Unit- und Int-Suite, Format, Lint.
- [ ] **Step 5: Commit** `let a provisioner sign in with its api token on a fixed set of routes`

### Task 3: CLI `wirevault provision`

**Files:**

- Create: `crates/cli/Cargo.toml`, `crates/cli/src/main.rs`, `crates/cli/src/keyfile.rs`, `crates/cli/src/api.rs`, `crates/cli/src/provision.rs`
- Modify: `Cargo.lock`
- Test: Unit-Tests in den Modulen, `crates/cli/tests/provision.rs`

**Interfaces:**

- **Verbraucht:**
    - Routen aus T1 und T2 sowie die bestehenden Routen der Liste.
    - Aus `crates/core`: `generate_key_pair`, `public_key_of`, `wrap_membership_key`, `unwrap_membership_key`, `unwrap_team_key`, `wrap_team_key`, `possession_tag`, `fingerprint`.
    - Die AADs bauen diese Funktionen selbst aus den Feldern, wie die WASM-Bindings.
- **Produziert:**
    - `keyfile::KeyFile { version, server, user_id, org_id, member_id, api_token, private_key }` mit `read(path) -> Result<KeyFile, ConfigError>` (prüft Version, Länge 32 und unter Unix den Modus 0600) und `write_new(path, &KeyFile)` (`create_new`, Modus 0600).
    - `api::Client` (ureq, Bearer-Sitzung, Neuaufbau bei 401 `A-NA` und bei 403 `K-PR`) mit:
        - `setup(server, token, public_key)`
        - `open_session()`
        - `prove()`
        - `sync()`
        - `put_membership_key(...)`
        - `key_requests()`
        - `fulfil(id, envelope)`
    - `provision::confirm(requests, own: &OwnKeys) -> Vec<(request_id, envelope)>`:
        - Rein, ohne Netz. Nimmt nur `kind == "team_key"`.
        - Öffnet den Team Key über `own` (Cache je `(team_id, key_id)`) und wrappt ihn an `member.key.publicKey` mit `team_key(team_id, key_id, "member", member_id)`.
        - Überspringt Anfragen, deren Team Key es nicht öffnen kann.
    - `provision::ensure_membership_key(...)` legt den Membership Key mit `keyId 1` an, wenn der Sync für die Org keinen meldet.

- [ ] **Step 1: Tests schreiben (RED):**
    - `keyfile`:
        - Ein `write_new` und ein `read` ergeben dieselben Werte.
        - `write_new` auf eine bestehende Datei schlägt fehl.
        - `read` lehnt Modus 0644 ab, ebenso `version: 2` und einen Schlüssel ≠ 32 Byte.
    - `provision::confirm`:
        - **Roundtrip:** Der Envelope für ein Mitglied lässt sich mit dessen privatem Membership Key über `unwrap_team_key` öffnen und ergibt den Team Key.
        - `org_key`- und `team_org`-Anfragen werden übersprungen.
        - Eine Anfrage mit `keyId 2`, während `own` nur Key 1 kennt, wird übersprungen, ohne Panic.
        - Zwei Anfragen für dasselbe Team öffnen den Team Key nur einmal.
    - `main`:
        - `wirevault provision` ohne Schlüsseldatei endet mit Exit-Code 2 und einer Meldung ohne Geheimnisse (`assert_cmd`-artig über `std::process::Command` auf das gebaute Binary).
        - `--interval 1` wird mit Exit-Code 2 abgelehnt.
    - `api`: Bei `401 PV-TOK` aus `open_session` liefert die Schleife den Exit-Code 3. Das testet eine Funktion, die Fehler auf Exit-Codes abbildet; ein HTTP-Mock ist nicht nötig.
- [ ] **Step 2: Fehlschlag sehen** (`cargo test -p wirevault-cli` im Container).
- [ ] **Step 3: Umsetzen:**
    - Crate anlegen, `clap`-Befehle.
    - `init`: Schlüsselpaar erzeugen, `setup`, `write_new`, Sitzung, Beweis, `ensure_membership_key`, Fingerprint des Membership Keys ausgeben.
    - `provision`:
        - Schlüsseldatei lesen, Sitzung, Beweis, `ensure_membership_key`.
        - Schleife: `key_requests`, bei Bedarf `sync` (eigener Membership-Key-Wrap und eigene Team-Key-Grants), `confirm`, `fulfil`. `409` und `404` einer einzelnen Anfrage nur loggen.
        - Dann `interval` warten; SIGTERM und SIGINT beenden die Schleife mit 0.
- [ ] **Step 4: Tests grün:** `cargo test -p wirevault-cli`, `cargo clippy -p wirevault-cli -- -D warnings`, `cargo fmt --check`.
- [ ] **Step 5: Commit** `add the wirevault provision command`

### Task 4: Provisioner in der Oberfläche (Web)

**Files:**

- Create: `apps/web/src/components/org/ProvisionerSettings.vue`
- Modify: `apps/web/src/components/org/OrgSettings.vue`, `MemberList.vue`, `apps/web/src/lib/orgApi.ts`, `apps/web/src/locales/{en,de}.json`
- Test: `apps/web/src/components/org/org.test.ts`

**Interfaces:**

- **Verbraucht:** `POST` und `GET /orgs/:orgId/provisioner` aus T1, `service` in der Mitgliederliste, Entfernen über das bestehende „Mitglied entfernen“.
- **Produziert:** `orgApi.createProvisioner(orgId)` und `orgApi.getProvisioner(orgId)`, wobei `404 PV-NF` als `null` zurückkommt.

- [ ] **Step 1: Tests schreiben (RED):**
    - `ProvisionerSettings`:
        - **Ohne Provisioner:** Der Text steht da: „Wer den Provisioner betreibt, kann technisch auf die Vaults der Teams zugreifen, in die du ihn aufnimmst.“ (de, en sinngleich). Daneben der Knopf „Provisioner anlegen“.
        - **Nach dem Anlegen:** Das Setup-Token und der Befehl `wirevault provision init --server <PUBLIC_URL> --token <token>` stehen einmal da, mit Kopieren-Knopf und dem Hinweis, dass das Token 24 h gilt und nur jetzt sichtbar ist.
        - **Mit Provisioner:** Status „wartet auf Einrichtung“ oder „eingerichtet“, Fingerprint des Membership Keys (bestehende Fingerprint-Funktion) und „zuletzt gesehen“.
        - `A-RA` beim Anlegen löst die bestehende Neuanmeldung aus und wiederholt den Aufruf.
        - Nur Owner und Admins sehen den Abschnitt.
    - `MemberList`: Der Provisioner trägt das Abzeichen „Service“ und hat keine Rollenauswahl. „Entfernen“ bleibt.
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen** mit WireLayer-Komponenten wie der übrige Org-Bereich. Die Texte stehen in den Locales.
- [ ] **Step 4: Tests grün**, Web-Suite, `vue-tsc`, Format, Lint.
- [ ] **Step 5: Commit** `set up and show the provisioner in the org settings`

### Task 5: Image, E2E, Doku, Gesamtlauf

**Files:**

- Create: `.docker/cli/Dockerfile`, `apps/web/e2e/provisioner.spec.ts`
- Modify: `docs/CLIENT.md`, `docs/self-hosting.md`, `docs/releasing.md`, `BAUPLAN.md` (v0.17), `README.md`, `CHANGELOG.md`

**Interfaces:**

- **Verbraucht:** alles aus T1 bis T4.
- **E2E:** Das Binary `target/release/wirevault` wird im Dev-Container gebaut (beide Images sind bookworm, das Binary läuft im E2E-Container) und im Test per `child_process` gestartet.

- [ ] **Step 1: E2E schreiben** (`provisioner.spec.ts`, Server auf Port 8080 ohne Mail):
    1. Ein Admin legt die Org und das Team „Ops“ an und dann den Provisioner in den Org-Einstellungen. Er liest das Setup-Token ab.
    2. Der Test ruft `wirevault provision init --server http://localhost:8080 --token … --key-file <tmp>` auf. Die Ausgabe enthält den Fingerprint, und die Mitgliederliste zeigt denselben.
    3. Der Admin nimmt den Provisioner in „Ops“ auf. Sein offener Client bestätigt dessen `team_key`-Anfrage wie bisher.
    4. Ein neues Mitglied tritt bei, **ohne je einen Web-Client zu öffnen**. Registrierung und Annahme der Einladung laufen über HTTP aus dem Test. Es hat deshalb noch keinen Membership Key, und niemand kann seine `team_key`-Anfrage erfüllen.
    5. Der Admin nimmt es in „Ops“ auf und **meldet sich ab**: Kein Web-Client ist mehr offen.
    6. Der Test startet `wirevault provision --key-file <tmp> --interval 2` im Hintergrund. Das Mitglied meldet sich im Browser an (erste Einrichtung, Membership Key). Innerhalb von 30 s sieht es das Team-Vault von „Ops“ und kann es öffnen.
        - Die Provisioner-Ausgabe enthält `confirmed team_key`.
        - Der Audit-Eintrag der Bestätigung nennt den Provisioner als Handelnden.
        - Der Provisioner ist der einzige, der in Frage kommt, weil das Mitglied selbst den Team Key nicht hat.
    7. Der Admin meldet sich wieder an und entfernt den Provisioner. Der laufende Prozess endet innerhalb von 30 s mit Exit-Code 3.
- [ ] **Step 2: Image:** `.docker/cli/Dockerfile` bauen (`docker build -f .docker/cli/Dockerfile -t wirecore/wirevault-cli:dev .`). Danach muss `docker run --rm wirecore/wirevault-cli:dev --version` die Version ausgeben, und `id -u` im Image ist nicht 0. Nicht pushen.
- [ ] **Step 3: Doku:**
    - `docs/CLIENT.md`: neuer Abschnitt „Provisioner (2c2)“ mit Service-Konto, Tokens, Sitzungstausch, Routenliste, Ablauf von `init` und der Schleife, Vertrauensgrenze (D38: Wer den Host hat, hat die Team Keys) und den Fehlercodes `PV-*`.
    - `docs/self-hosting.md`: Provisioner betreiben, mit einem Compose-Beispiel samt Secret-Datei, Einrichtung, Entfernen und verlorener Schlüsseldatei.
    - `docs/releasing.md`: Das Image `wirecore/wirevault-cli` und das CLI-Binary gehören zum Release.
    - `BAUPLAN.md` v0.17 (Status, 12 Phase 2: 2c2 umgesetzt), `README.md`, `CHANGELOG.md`.
- [ ] **Step 4: Gesamtlauf**, nacheinander, vorher jeweils `free -h`: `cargo test` (Workspace), WASM-Tests, Server-Unit und Int, Web, Web-Build und Server-Build, E2E Web (ganze Suite), Image-Smoke wie bisher (`scripts/smoke-image.sh`), Format, Lint.
- [ ] **Step 5: Commit** `check the provisioner end to end and document it`

---

## Merkliste: offene Kleinigkeiten aus 2c (keine Tasks)

Aus dem 2c-Protokoll übernommen, damit es gelöscht werden kann. Sie werden erledigt, wenn ein späterer Plan die Stelle ohnehin anfasst:

- **Tests:**
    - Ketten-Test in `recoveryWrap.test.ts` ohne `publicKeyOf(again) == membership.publicKey`.
    - Parallele Race-Tests für Recovery fehlen.
    - Kein E2E für die Mail „account recovered“, die Rotation privater Vaults und das Aufgeben des alten Schlüssels.
    - Der Zwillings-Server der E2E startet bei jedem Lauf.
- **Server:**
    - `setPolicy` erkennt Änderungen ungenau.
    - `RC-GONE` und `RC-NF` verraten, ob eine Anfrage-ID existiert (kosmetisch).
    - Beim Bestätigen wird die Sitzung dreimal aufgelöst.
    - `provenKeyId` liest zweimal.
    - Merge überschreibt Ordner und Metadaten ohne Revisionsprüfung.
    - Den Rekey-Grants fehlt die `keyId`-Prüfung pro Grant (heute unerreichbar).
    - Über 5000 Vault-Grants pro Mitglied blockieren die Rotation (shortcut).
    - `getEnvelopes` ist kein Snapshot (K-SET fängt das ab).
    - `requireUnlocked` liefert eine ungenutzte `sessionId`.
    - Ein verwaister Manager ohne Membership Key bekommt beim Rekey `RO-ORD` statt `M-NK`.
- **Web:**
    - Der Hinweis bleibt auf „wird eingerichtet“, solange der Org Key stale ist.
    - Die Warte-Ansicht vergisst den eigenen Schlüssel bei einem vorübergehenden `getMyKeys()`-Fehler.
    - Wirft `localStorage.setItem` nach `PUT pending`, bleiben die Codes ungezeigt.
    - Der Text `ROTATE_UNKNOWN` widerspricht nach einem gescheiterten Neu-Beweis den gerade gezeigten Codes.
    - Veralteter Kommentar `vault.ts:759-760`.
    - Redundanter `toB64`-Import in `vault.ts`.
    - `restoreSealed` hat keine Größenbegrenzung.
- **Doku:** Der 2c-Plan beschreibt den Datenschlüssel noch als X25519-Wrap. `docs/CLIENT.md` ist richtig.
