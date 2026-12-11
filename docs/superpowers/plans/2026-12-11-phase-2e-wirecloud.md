# WireVault Phase 2e (WireCloud-Modus) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mit `AUTH_MODE=wirecloud` läuft WireVault als gehostetes Tool von WireCloud (D6, BAUPLAN 10.1).

- Die Web-App meldet sich per OIDC bei WireCloud an.
- Firmen, Mitglieder, Rollen und Teams kommen aus dem Vertrag (Claim `wc`, Ereignisse, Soll-Zustand).
- Tarif-Grenzen (`vaults`, `items`, `members`) werden durchgesetzt.
- Eine gekündigte Firma bleibt lesbar.

**Architecture:**

- **Anmeldung per OIDC, nicht per Tool-Token:** Die Web-App kann kein Tool-Token holen, weil das Cookie von WireCloud nicht auf eine andere Domain mitreist (VERTRAG 10.4). Sie meldet sich deshalb wie das CAC an:
    - über `@better-auth/sso` mit WireCloud als OIDC-Anbieter;
    - der Claim `wc` im ID-Token trägt Firmen, Tool-Rolle, Teams und Tarif.
    - Das Ergebnis ist eine **normale better-auth-Sitzung**. Schlüsselbeweis, Frische, Sitzungsliste und Provisioner bleiben unverändert.
    - Bearer-Tool-Tokens (`Authorization: Bearer`) und die Clients `wirevault-desktop`, `wirevault-cli` und `wirevault-extension` kommen mit Phase 3 bzw. 4, wenn es diese Clients gibt.
- **Abgleich bei jeder Anmeldung** (`applyContract`):
    - Firma wird Organisation (mit `ExternalRef`), Tool-Rolle wird `Member.role`, WireCloud-Team wird Team.
    - Benutzerbezogen: Er gleicht nur die Mitgliedschaften und Teams der angemeldeten Person an (VERTRAG 8.2).
    - Schlüssel erzeugt der Server nie. Fehlt einer Org der Org Key, legt ihn der erste geöffnete Admin-Client an. Das ist der vorhandene Ablauf `createOrgKeys`, und die Web-App kann ihn schon.
- **Ereignisse** (`POST /wc/v1/events`, Verwaltungs-Token `typ: wc-admin`, Scope `events:write`):
    - Sie nehmen Zugriff, nie Daten.
    - Sie sind idempotent über die `id` und geordnet über `sequence` je Firma bzw. Konto.
    - Der tägliche Soll-Zustand (`membership.snapshot`) fängt verlorene Ereignisse auf.
- **Ruhende Mitgliedschaften** (deine Wahl):
    - Was WireCloud entzieht, wird nicht gelöscht, sondern **ruhend** (`Member.dormantAt`, `Team.dormantAt`).
    - Der Zugriff ist sofort weg, und betroffene Schlüssel werden `stale`.
    - Die Schlüsselkopien bleiben in der Datenbank, werden aber über keine Route mehr ausgeliefert, bis die nächste Rotation sie ersetzt.
    - Kommt die Person zurück, ist ihr Zugriff wieder da.
    - Die lokalen Sperren gegen den Austritt der letzten Schlüsselinhaberin gelten für WireCloud nicht: O-LM, T-LK und die Sperre, dass jemand nicht alleiniger Halter des Org Keys sein darf.
- **Verwaltete Orgs sind im Tool schreibgeschützt, was Mitglieder und Teams angeht.** Einladen, Entfernen, Rollen, Austreten, Löschen und Teams laufen nur über WireCloud. Vaults, Freigaben, Richtlinien und der Provisioner bleiben Sache des Tools.
- **Gekündigt heißt nur lesen** (deine Wahl):
    - Bei `org.suspended` für eine Firma oder ein Konto (privat) lehnt der Server Schreibzugriffe mit `409 WC-SUS` ab.
    - Lesen, Export, Schlüsselanfragen, Schlüsselbeweis und Rotationen gehen weiter.
- **Grenzen** (deine Wahl `vaults`, `items`, `members`): aus `plan.limits` je Firma bzw. `private_plan.limits`, durchgesetzt mit `409 WC-LIM`.

**Tech Stack:** wie 2d. Neu ist nur `@better-auth/sso` in derselben Version wie `better-auth`. `jose` ist schon da; falls nicht, kommt es dazu.

**Spec:**

- [BAUPLAN.md](../../../BAUPLAN.md) v0.18:
    - 2: D6, D22, D28, D36
    - 6.4 (Provisioner und Teams aus WireCloud)
    - 7: `ExternalRef`, `WcEvent`
    - 10.1, 12 Phase 2
- WireCloud-Vertrag `../WireCloud/backend/docs/VERTRAG.md`:
    - Abschnitte 6.2, 7, 8, 9, 11
    - Abschnitt 10.4 (OIDC für Web-Anwendungen, Stand 0.14)
- Vorbild für die OIDC-Anbindung: `../WireCloud/backend/docs/CAC-ANBINDUNG.md` 13.10 und der Code im CAC (`../CustomerAccountCenter/Backend/src/lib/providerContract.ts`, `contractEvents.ts`, `limits.ts`, `suspension.ts`, `prisma/scripts/sso-provider-sql.ts`, das `sso(...)`-Plugin in `src/lib/auth.ts`).
- Vorbild für Token-Prüfung und Ereignisse: `../WireTerm/WireTerm-Server/src/lib/wirecloud/` und `src/services/WireCloud*.ts`, `src/routes/wirecloud.route.ts`.
- Die Global Constraints der Pläne 2a bis 2d. Das Protokoll steht in [docs/CLIENT.md](../../CLIENT.md).
- Deine Antworten vom 2026-12-11:
    - Web per OIDC, Tool-Tokens und native Clients später.
    - Entzug lässt Schlüsselkopien ruhen.
    - Gekündigt heißt nur lesen und exportieren.
    - Durchgesetzte Grenzen: `vaults`, `items`, `members`.

**Nicht in 2e:**

- Bearer-Tool-Tokens, `GET /api/wirecloud/me`, die Verknüpfung `POST /api/wirecloud/link` und die neuen Clients im WireCloud-Repo (`wirevault-desktop`, `wirevault-cli`, `wirevault-extension`): erst mit Phase 3 bzw. 4. Laut BAUPLAN 10.1 muss `wirevault-extension` vor Phase 3 in WireCloud stehen. Das bleibt so.
- Code im WireCloud-Repo: 2e braucht dort nur **Konfiguration** (Tool-Instanz, OIDC-Client an der Instanz, Rollen `owner`, `admin`, `member`). T7 beschreibt die Schritte.
- Die nicht gebauten Teile der Verwaltungs-API (`PUT /orgs/{company}`, `suspend`, `resume`, `limits`, `usage`, `GET /accounts/{sub}/memberships`; VERTRAG 7 „Nicht gebaut“). Bei `teams_truncated` entfernt der Abgleich deshalb keine Teams.
- Lokale Orgs und lokale Teams im WireCloud-Modus. Alle Orgs kommen aus WireCloud; privat nutzt man private Vaults.
- Ein Instanz-Admin im WireCloud-Modus: Das Personal arbeitet in WireCloud.
- Löschen von Konto- oder Org-Daten durch Ereignisse (F7, VERTRAG 7 „Wirkung“).

## Global Constraints

Alle Global Constraints aus Phase 0 bis 2d gelten weiter: [Phase 0](2026-12-09-phase-0.md), [1a](2026-12-09-phase-1a-fundament.md), [1b](2026-12-09-phase-1b-vault-eintraege.md), [1c](2026-12-09-phase-1c-sicherheit-datenaustausch.md), [1d](2026-12-09-phase-1d-release-selfhosting.md), [2a](2026-12-09-phase-2a-organisationen.md), [2b](2026-12-10-phase-2b-teams-rotation.md), [2c](2026-12-10-phase-2c-account-recovery.md), [2c2](2026-12-10-phase-2c2-provisioner.md) und [2d](2026-12-11-phase-2d-typen-collections.md), jeweils der Abschnitt „Global Constraints“.

Dazu gehören:

- Docker-only, Node 26, Prettier, LF, englische Kommentare und englische Doku im Repo (Ausnahme: `BAUPLAN.md` ist deutsch)
- Zero-Knowledge, Fehlercodes, `git commit -s` ohne Attribution-Zeilen
- Wenig RAM: Agents nacheinander, `CARGO_BUILD_JOBS=4`, vitest über die npm-Skripte, Playwright `workers: 1`, schwere Schritte nie gleichzeitig, **nie `vitest … -w`**
- Playwright und `prisma migrate reset` nie gegen die Dev-Datenbank
- Nichts veröffentlichen, nichts an `.github/workflows` ändern
- `npm run format:check`, `npm run lint`, `npm run typecheck -w @wirevault/server` und `-w @wirevault/web` sind grün. Die Web-Suite endet mit Exit 0.

Neu:

- **`AUTH_MODE=local` ist der Standard und ändert nichts.**
    - Jede bisherige Suite (Unit, Int, E2E) läuft unverändert im Modus `local` und bleibt grün.
    - Jede Route aus 2e (`/wc/v1/*`, `/.well-known/wirecloud-tool.json`) gibt es nur im Modus `wirecloud`. Im Modus `local` ist sie nicht registriert (404).
- **Einstellungen** (über `lib/env.ts`, `*_FILE` für Geheimnisse wie gehabt):
    - Ein anderer Wert als `local` oder `wirecloud` für `AUTH_MODE` bricht den Start ab.
    - Im Modus `wirecloud` brechen fehlende Pflichtwerte den Start ab, mit einer Meldung in `envProblems`.

    | Name                           | Pflicht im WireCloud-Modus | Standard                                     |
    | ------------------------------ | -------------------------- | -------------------------------------------- |
    | `WIRECLOUD_URL`                | ja                         | –                                            |
    | `WIRECLOUD_ISSUER`             | nein                       | `WIRECLOUD_URL`                              |
    | `WIRECLOUD_JWKS_URL`           | nein                       | `<WIRECLOUD_ISSUER>/.well-known/jwks.json`   |
    | `WIRECLOUD_AUDIENCE`           | nein                       | `PUBLIC_URL` (dann ist `PUBLIC_URL` Pflicht) |
    | `WIRECLOUD_OIDC_ISSUER`        | nein                       | `<WIRECLOUD_URL>/api/auth`                   |
    | `WIRECLOUD_OIDC_CLIENT_ID`     | ja                         | –                                            |
    | `WIRECLOUD_OIDC_CLIENT_SECRET` | ja (auch `_FILE`)          | –                                            |

    Alle URLs sind ohne Schrägstrich am Ende.

- **Datenmodell** (Migration `wirecloud`):
    - `ExternalRef { id Int @id @default(autoincrement()), entityType String @db.VarChar(8) /* user | org | team */, localId String @db.VarChar(64), issuer String @db.VarChar(255), externalId String @db.VarChar(191), createdAt DateTime @default(now()), @@unique([entityType, issuer, externalId]), @@unique([entityType, localId]) }`. Kein Fremdschlüssel (polymorph). Ein Verweis auf eine gelöschte lokale Zeile gilt als nicht vorhanden und wird beim nächsten Treffer gelöscht.
    - `WcEvent { id String @id @db.VarChar(191), appliedAt DateTime @default(now()) }`
    - `WcSequence { scope String @id @db.VarChar(200) /* company:<id> | account:<sub> | snapshot */, sequence BigInt }`
    - `WcPlan { id Int @id @default(autoincrement()), orgId String? @unique (Relation Organization, onDelete: Cascade), userId String? @unique (Relation User, onDelete: Cascade), planKey String? @db.VarChar(64), limits Json?, suspendedAt DateTime?, updatedAt DateTime @updatedAt }`. Genau eins von `orgId` und `userId` ist gesetzt.
    - `WcSeatRefusal { userId String, orgId String, at DateTime @default(now()), @@id([userId, orgId]) }` (beide Relationen `onDelete: Cascade`): Die Grenze `members` hat jemanden nicht aufgenommen.
    - `Member.dormantAt DateTime?`, `Team.dormantAt DateTime?`
- **Vertrag:**
    - Rollenschlüssel `owner`, `admin`, `member`. Eine unbekannte `tool_role` lässt **diese Firma** aus (kein Zugriff dort, Log-Eintrag `WC-UR`). Die übrigen Firmen gelten weiter.
    - Grenzen: nur nicht-negative ganze Zahlen unter den Schlüsseln `vaults`, `items` und `members`. Alles andere wird ignoriert. Ohne Schlüssel gibt es keine Grenze.
- **Ruhend:**
    - Eine ruhende Mitgliedschaft (`dormantAt` gesetzt) zählt **überall als nicht vorhanden**, nur ihre Zeilen und Schlüsselkopien bleiben liegen. Das betrifft `requireMember` (404), Org- und Mitgliederlisten, Sync, Schlüsselanfragen (weder Empfängerin noch Erfüllerin), Empfänger einer Rotation, die Zählungen für O-LM, T-LK und O-SK, Recovery, Grenzen und Provisioner-Teams.
    - Ein ruhendes Team ist ebenso überall verborgen. Seine Freigaben an Vaults bleiben, und Owner und Admins lesen diese Vaults weiter über den Org Key (D36).
    - Ereignisse und Abgleich **löschen nie Schlüsselkopien**. Wo ein lokaler Ablauf Kopien löscht (Austritt, Team verlassen, `dropUnheldKeys` nach einer Herabstufung), markieren sie nur die betroffenen Schlüssel als `stale`.
    - Kopien, die eine Person nicht mehr nutzen darf, liefert keine Route aus: Team-Kopien nach dem Verlassen eines Teams, Kopien fremder Teams nach einer Herabstufung, alles einer ruhenden Mitgliedschaft.
- **Fehlercodes:**
    - `403 WC-MG`: Änderung verwalteter Mitglieder, Rollen oder Teams.
    - `409 WC-SUS` mit `details: { scope: 'org' | 'private' }`: Schreiben bei gesperrter Firma bzw. privat.
    - `409 WC-LIM` mit `details: { limit: 'vaults' | 'items' | 'members', max }`.
    - `403 A-OFF` (vorhanden): lokale Anmeldewege im WireCloud-Modus.
    - Ablehnungsgründe der Anmeldung als Query `wc_error` auf `/login`: die Schlüssel aus VERTRAG 6.3 (`no_grant`, `mfa_required`, `account_suspended`, `subscription_required`, `app_not_available`, `unknown_audience`), dazu `email_conflict`, `unknown_role` und `invalid_contract`.
- **Audit:** Jede Änderung durch Abgleich oder Ereignis schreibt einen Audit-Eintrag mit `actorUserId: null` und `data.source: 'wirecloud'`. Die Ereignisse tragen zusätzlich `data.eventId`.
- **Sitzungen im WireCloud-Modus:**
    - Höchstens 12 Stunden ab Anmeldung (`session.createdAt`), wie das CAC. Ältere Sitzungen gibt `session()` als `401` zurück und löscht sie.
    - `account.suspended` und `account.deleted` löschen alle Sitzungen des Kontos.

## Review Focus

1. **Firma gekündigt, danach Anmeldung mit `subscription_required`:**
    - Nach `org.suspended` fehlt die Firma im Token, oder das ID-Token trägt `wc.error = subscription_required`.
    - Die Mitglieder melden sich trotzdem an, lesen und exportieren. Schreiben gibt `409 WC-SUS`.
    - Weder Abgleich noch Soll-Zustand machen sie ruhend, solange die Org gesperrt ist.
    - Ohne gesperrte Org oder gesperrten privaten Bereich bleibt die Anmeldung abgelehnt.
    - → T2-Test `missing company of a suspended org keeps the membership`, T3-Test `subscription_required with a suspended org signs in read-only`, T4-Test `snapshot skips suspended orgs`.
2. **Entzug der letzten Inhaberin eines Team Keys per Ereignis:**
    - Die bestehende Sitzung verliert sofort den Zugriff auf Org und Team.
    - Kein Sync und keine Schlüsselanfrage liefert ihr noch eine Kopie. In der Datenbank sind die Kopien noch da.
    - Owner und Admins sehen „Team hat niemanden mit Schlüssel“.
    - Nach der Wiederaufnahme über eine neue Anmeldung kann sie das Team ohne neue Schlüssel wieder öffnen.
    - → T2-, T4- und T6-Tests.
3. **Ereignisse doppelt, in falscher Reihenfolge oder kaputt:**
    - Eine bekannte `id` und eine kleinere `sequence` werden übergangen (`ignored`). Kaputte Ereignisse werden gezählt und bestätigt (`rejected`, kein 4xx).
    - Ein unerwarteter Fehler mitten im Stapel antwortet `500`. Die Ereignisse davor bleiben angewendet und werden beim Wiederholen übergangen.
    - → T4-Tests.
4. **Verspätete Anmeldung nach einem Entzug:** Ein ID-Token, das vor `membership.revoked` ausgestellt wurde (`iat` < `dormantAt`), weckt die Mitgliedschaft nicht wieder auf. → T2-Test `older contract does not revive a dormant membership`.
5. **Grenzen bei Import, Verschieben und Wiederherstellen:**
    - Bei `items: 40` und 30 vorhandenen Einträgen lehnt der Server einen Import von 15 als Ganzes ab. Kein Eintrag wird angelegt.
    - Verschieben aus einem privaten Vault in ein Org-Vault zählt gegen die Org.
    - Wiederherstellen aus dem Papierkorb zählt.
    - Datenvaults und Papierkorb zählen nicht.
    - → T5-Tests.

---

## Dateiübersicht

| Datei                                                                                                                                                                             | Task   | Inhalt                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------- |
| `apps/server/src/globals.ts`, `lib/env.ts`, `src/server.ts`                                                                                                                       | T1     | Einstellungen, Startprüfung                 |
| `apps/server/src/lib/wirecloud/` (neu: `errors.ts`, `jwks.ts`, `admin.ts`, `contract.ts`, `index.ts`)                                                                             | T1     | JWKS, Verwaltungs-Token, Vertrag lesen      |
| `apps/server/prisma/schema.prisma`, Migration `wirecloud`                                                                                                                         | T1     | Datenmodell                                 |
| `apps/server/src/routes/wirecloud.route.ts` (neu), `src/config/routes.ts`, `services/InstanceService.ts`                                                                          | T1, T4 | Tool-Beschreibung, Ereignisse, `authMode`   |
| `apps/server/src/services/WireCloudSyncService.ts` (neu), `OrgService.ts`, `TeamService.ts`, `SyncService.ts`, `KeyRequestService.ts`, `RotationService.ts`, `RecoveryService.ts` | T2     | Abgleich, ruhende Mitgliedschaften          |
| `apps/server/src/lib/auth.ts`, `services/AuthService.ts`, `services/WireCloudAuthService.ts` (neu)                                                                                | T3     | OIDC-Anmeldung, lokale Wege aus, 12 Stunden |
| `apps/server/test/helpers/fakeWireCloud.ts` (neu)                                                                                                                                 | T3     | Nachbau von WireCloud für Tests             |
| `apps/server/src/services/WireCloudEventService.ts` (neu)                                                                                                                         | T4     | Ereignisse, Soll-Zustand                    |
| `apps/server/src/services/WireCloudPlanService.ts` (neu), `VaultService.ts`, `ItemService.ts`, `GrantService.ts`, `TeamService.ts`, Routen                                        | T5     | Schreibschutz, Sperre, Grenzen              |
| `apps/server/src/utils/ErrorCodes.ts`, `test/integration/wirecloud*.int.test.ts` (neu)                                                                                            | T1–T5  | Codes, Tests                                |
| `apps/web/src/lib/authClient.ts`, `views/LoginView.vue`, `router`, `views/SettingsView.vue`, `components/org/*`, `stores/orgs.ts`, `lib/reauthenticate`                           | T6     | Anmeldung, Modus, Hinweise                  |
| `apps/web/src/locales/{en,de}.json`                                                                                                                                               | T6     | Texte                                       |
| `apps/web/playwright.wirecloud.config.ts`, `apps/web/e2e-wirecloud/wirecloud.spec.ts` (neu)                                                                                       | T7     | E2E                                         |
| `docs/CLIENT.md`, `docs/wirecloud.md` (neu), `BAUPLAN.md`, `CHANGELOG.md`, `README.md`, `.env.example`                                                                            | T7     | Doku                                        |

Die Datei- und Komponentennamen sind Vorschläge. Bestehende Muster gehen vor.

---

### Task 1: Grundlagen (Server): Einstellungen, `lib/wirecloud`, Datenmodell, Tool-Beschreibung

**Files:**

- Create: `apps/server/src/lib/wirecloud/{errors,jwks,admin,contract,index}.ts`
    - `errors.ts`, `jwks.ts` und `admin.ts` kommen aus `../WireTerm/WireTerm-Server/src/lib/wirecloud/`, nur an Imports und Prettier angepasst.
    - `verify.ts` und `claims.ts` (Tool-Token) werden **nicht** übernommen, die kommen mit Phase 3/4.
- Create: `apps/server/src/routes/wirecloud.route.ts`
- Modify: `globals.ts`, `lib/env.ts`, `src/server.ts`, `src/config/routes.ts`, `services/InstanceService.ts`, `prisma/schema.prisma` und die neue Migration `wirecloud` (alle Schemaänderungen der Global Constraints), `utils/ErrorCodes.ts` (alle neuen Codes)
- Test: `test/lib/wirecloudContract.test.ts`, `test/lib/wirecloudAdmin.test.ts`, `test/integration/wirecloudTool.int.test.ts`

**Interfaces:**

- **Produziert:**
    - `AUTH_MODE: 'local' | 'wirecloud'` und die `WIRECLOUD_*`-Werte in `globals.ts`. `isWireCloud(): boolean`.
    - `createAdminVerifier({ issuer, audience, keys })` mit `verify(token): Promise<{ scopes: string[]; … }>`, wie in WireTerm. Er prüft `typ: 'wc-admin'`, EdDSA, `aud`, höchstens 5 Minuten Laufzeit und lehnt ein Benutzer-Token (`typ: JWT`) ab.
    - `JwksCache({ url })` wie in WireTerm.
    - `parseContract(value: unknown): Contract | null` in `contract.ts`. Ist der Claim `wc` nicht lesbar, ergibt das `null` (falsche `ver`, falsche Form, Grenzen wie in WireTerms `claims.ts`).

        ```ts
        type Limits = { vaults?: number; items?: number; members?: number };
        type Plan = { key: string; limits: Limits };
        type ContractMembership = {
        	company: string;
        	name: string;
        	toolRole: 'owner' | 'admin' | 'member';
        	teams: { id: string; name: string }[];
        	plan: Plan | null;
        };
        type Contract = {
        	memberships: ContractMembership[]; // without companies of an unknown role
        	unknownRoles: string[]; // companies skipped for their role
        	privateAccess: boolean;
        	privatePlan: Plan | null;
        	teamsTruncated: boolean;
        	error: string | null; // wc.error
        };
        ```

    - `parseLimits(value: unknown): Limits`, das auch T4 (Soll-Zustand) nutzt.
    - `GET /.well-known/wirecloud-tool.json`, nur im WireCloud-Modus:

        ```json
        {
        	"contract_version": 1,
        	"tool": "wirevault",
        	"audience": "<WIRECLOUD_AUDIENCE>",
        	"wirecloud_url": "<WIRECLOUD_URL>",
        	"role_keys": ["owner", "admin", "member"],
        	"capabilities": { "teams": true, "events": true, "limits": true },
        	"project_shares": "tool",
        	"admin_api": "/wc/v1",
        	"events": ["…EVENT_TYPES aus T4…"]
        }
        ```

        T1 legt `EVENT_TYPES` mit den elf Arten aus VERTRAG 7 an. T4 nutzt sie.

    - `GET /api/v1/instance` bekommt `authMode` und im WireCloud-Modus `wirecloudUrl`. In diesem Modus sind `registration: 'closed'` und `require2fa: false`.

- [ ] **Step 1: Tests schreiben (RED):**
    - `parseContract`:
        - Das Beispiel aus VERTRAG 6.2 mit `plan` wird gelesen.
        - Eine Firma mit `tool_role: 'guest'` landet in `unknownRoles`, die andere bleibt.
        - `limits: { vaults: 5, items: -1, members: 'x', foo: 3 }` ergibt `{ vaults: 5 }`.
        - Fehlt `ver` oder hat es den Wert 2, ergibt das `null`.
        - `error: 'no_grant'` wird übernommen.
        - Eine doppelte Firma ergibt `null`.
        - `teams_truncated` wird gelesen.
    - Admin-Verifier (Testschlüssel mit `jose`):
        - Ein gültiges Token geht durch.
        - `typ: JWT` wird abgelehnt, ebenso eine falsche `aud`, ein abgelaufenes Token, eine Laufzeit über 5 Minuten und `alg: HS256`.
    - Einstellungen:
        - `AUTH_MODE=foo`, sowie `wirecloud` ohne `WIRECLOUD_URL` oder ohne Client-ID, ergeben je einen Eintrag in `envProblems`.
        - `local` ohne `WIRECLOUD_*` ergibt keinen.
    - `wirecloudTool.int.test.ts`:
        - Im WireCloud-Modus liefert die Tool-Beschreibung genau das JSON oben.
        - Im Modus `local` antwortet `/.well-known/wirecloud-tool.json` mit 404.
        - `/api/v1/instance` hat das passende `authMode`.
- [ ] **Step 2: Fehlschlag sehen** (gezielte Läufe nach `rules.md`).
- [ ] **Step 3: Umsetzen:**
    - Die Migration läuft im Container: `npx prisma migrate dev --name wirecloud`.
    - Der WireCloud-Modus im Int-Test: Die Int-Suite startet den Server über die vorhandenen Helfer. Falls nötig, bekommen sie einen Weg, `AUTH_MODE` und `WIRECLOUD_*` pro Testdatei zu setzen. Muster und Begründung stehen im Bericht.
- [ ] **Step 4: Tests grün**, dazu Server-Unit, die ganze Int-Suite (Modus `local` unverändert), Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `add the wirecloud settings, contract parsing and data model`

### Task 2: Abgleich und ruhende Mitgliedschaften (Server)

**Files:**

- Create: `apps/server/src/services/WireCloudSyncService.ts`
- Modify: `OrgService.ts`, `TeamService.ts`, `SyncService.ts`, `KeyRequestService.ts`, `RotationService.ts`, `RecoveryService.ts`, `GrantService.ts` und weitere Stellen, an denen Mitglieder oder Teams gelesen werden (`grep -rn "member\.\|team\." src/services`)
- Test: `test/integration/wirecloudSync.int.test.ts`

**Interfaces:**

- **Verbraucht:** `parseContract`, `Contract` (T1); `joined`, `roleChanged`, `requestOrgKey`, `requestTeamKeysFor`, `addMember`, `leaveTeams`, `orgKeyLost`, `teamKeysLost`, `lockOrg`, `record` (vorhanden).
- **Produziert** (T3 und T4 bauen darauf):
    - `applyContract(input: { userId: string; issuer: string; issuedAt: number; contract: Contract }): Promise<void>`, benutzerbezogen, je Firma in einer Transaktion unter `lockOrg`:
        1. **Org:**
            - Die Org wird über `ExternalRef('org', issuer, company)` gefunden.
            - Gibt es keine, legt der Abgleich sie an: Name aus dem Token, eindeutiger Slug `wc-<company>` (bereinigt, bei Kollision mit Suffix), `metadata` `{"kind":"company"}`, Audit `org.create`.
            - Weicht der Name ab, wird er angeglichen.
            - `WcPlan` der Org wird auf `plan` gesetzt; fehlt `plan`, ist `planKey` und `limits` gleich `null`. Ist das Token neuer als `WcPlan.updatedAt`, wird der Plan aktualisiert.
        2. **Mitgliedschaft:**
            - Fehlt sie und ist `limits.members` erreicht (aktive Mitglieder ohne Service-Konten), entsteht ein `WcSeatRefusal`, und die Firma wird übersprungen.
            - Fehlt sie sonst, wird sie mit `role` angelegt, danach läuft derselbe Weg wie beim lokalen Beitritt (`joined`, Schlüsselanfragen).
            - Ruht sie, wird sie geweckt, sofern `issuedAt * 1000 > dormantAt` (Review Focus 4). Dann gilt derselbe Weg wie beim Beitritt, und ein Refusal-Eintrag wird gelöscht.
            - Eine abweichende Rolle wird angeglichen. Was ein lokaler Rollenwechsel löscht, wird hier nur `stale` (Global Constraints „Ruhend“).
        3. **Teams:**
            - Je Team des Tokens: Team über `ExternalRef('team', …)` finden oder anlegen (`kind: 'custom'`), ein ruhendes wecken, den Namen angleichen, `TeamMember` ergänzen (mit Schlüsselanfrage).
            - Ohne `teamsTruncated` verlässt die Person die verwalteten Teams dieser Org, die nicht im Token stehen. Dabei wird nichts gelöscht, nur `stale` gesetzt.
            - Teams ohne `ExternalRef` (das Team `kind: 'all'`) fasst der Abgleich nicht an.
        4. **Fehlende Firmen:** Aktive Mitgliedschaften in Orgs mit `ExternalRef`, deren Firma im Token fehlt, werden ruhend (`revokeMembership`). **Ausnahme:** Ist die Org gesperrt (`WcPlan.suspendedAt`), bleibt die Mitgliedschaft (Review Focus 1).
        5. **Privat:** `WcPlan` des Kontos bekommt `privatePlan`. Die Sperre ändern nur Ereignisse.
    - `revokeMembership(tx, member, source: { eventId?: string }): Promise<void>`:
        - Setzt `dormantAt`.
        - Entfernt die Person aus allen Teams der Org (ohne die Kopien zu löschen).
        - Markiert die Schlüssel `stale`, die sie halten konnte (Org Key, falls sie ihn hatte, ihre Teams), mit dem vorhandenen `orgKeyLost` bzw. `teamKeysLost`, falls das ohne Löschen geht. Sonst kommt eine neue Hilfsfunktion dazu.
        - Schreibt ein Audit `member.dormant`.
    - `removeFromTeam(tx, team, member, source)`, `alignRole(tx, member, role, source)`, `addToTeam(tx, team, member, source)`: Bausteine für T4.
    - **Ruhend überall:** alle Regeln aus den Global Constraints („Ruhend“).
    - DTO-Feld `keyHeldByActive: boolean` an Team (Liste) und Org (Sync), nur für Owner und Admins: `false`, wenn der Schlüssel existiert, aber kein aktives Mitglied eine Kopie hält.

- [ ] **Step 1: Tests schreiben (RED)** in `wirecloudSync.int.test.ts`. Sie rufen `applyContract` direkt auf, die Schlüssel kommen über die Helfer der 2b-Tests.
    - `creates org, membership, teams and refs on first contract`
    - `second contract aligns name, role and teams`
    - `removed company makes the membership dormant`:
        - `requireMember` gibt 404.
        - Sync ohne die Org und ohne Kopien.
        - Keine Schlüsselanfrage an oder von ihr.
        - Die Kopien sind in der Datenbank noch vorhanden, die Schlüssel `stale`.
    - `dormant sole team key holder: team shows keyHeldByActive false to admins`
    - `returning company revives the membership and its old wraps work` (Sync liefert die alten Kopien wieder)
    - `older contract does not revive a dormant membership`
    - `missing company of a suspended org keeps the membership`
    - `team left via contract keeps the wrap but sync no longer delivers it`
    - `demotion via contract keeps foreign team wraps but stops delivering them`
    - `teams_truncated never removes teams`
    - `members limit refuses a new member and records a refusal; a seat freed later admits them`
    - `unknown role skips only that company`
    - `rotation after revocation excludes the dormant member`: Die Engine-Route liefert sie nicht als Empfängerin. Nach der Rotation sind ihre Kopien der alten Version weg.
    - `service account is never made dormant by a contract`
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen.** Jede Stelle, die Mitglieder oder Teams liest, bekommt den Filter `dormantAt: null`. Im Bericht steht die Liste der angefassten Stellen.
- [ ] **Step 4: Tests grün**, dazu die ganze Int-Suite (Modus `local` unverändert), Unit, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `apply the wirecloud contract and keep revoked memberships dormant`

### Task 3: Anmeldung per OIDC (Server)

**Files:**

- Create: `apps/server/src/services/WireCloudAuthService.ts`, `apps/server/test/helpers/fakeWireCloud.ts`
- Modify: `apps/server/package.json` (`@better-auth/sso` in der Version von `better-auth`, festgepinnt wie `@better-auth/core`), `lib/auth.ts`, `services/AuthService.ts`, `services/TwoFactorPolicyService.ts`, `routes/admin.route.ts`
- Test: `test/integration/wirecloudLogin.int.test.ts`

**Interfaces:**

- **Verbraucht:** `applyContract` (T2), `parseContract` (T1).
- **Produziert:**
    - **Plugin:** Nur im WireCloud-Modus ist `sso({ organizationProvisioning: { disabled: true }, providersLimit: 0, provisionUserOnEveryLogin: true, provisionUser })` aktiv.
    - **Anbieter:** Der Anbieter `providerId: 'wirecloud'` wird beim Start idempotent aus den Einstellungen eingetragen, mit OIDC-Issuer, Discovery, Client-ID und Geheimnis, Scopes `openid email profile` und PKCE. Das Format der Zeile steht im CAC unter `sso-provider-sql.ts`.
    - **E-Mail:** Konten werden **nie** über die E-Mail verknüpft (`trustEmailVerified` bleibt aus).
    - **`provisionUser`:**
        1. `wc` aus dem ID-Token lesen (wie `jwtPayload` im CAC) und `parseContract`. Liefert das `null`, wird mit `invalid_contract` abgelehnt.
        2. `ExternalRef('user', issuer, sub)` anlegen bzw. prüfen. Gehört der Verweis zu einem anderen Konto, wird abgelehnt, und der Fall wird geloggt.
        3. `wc.error`:
            - `subscription_required` ist erlaubt, wenn die Person eine aktive Mitgliedschaft in einer gesperrten Org hat oder ihr privater Bereich gesperrt ist. Die Anmeldung ist dann nur lesend.
            - Jeder andere Fehler, und eine Firmen- und Privatliste, die nur aus `unknownRoles` besteht, führt zur Ablehnung.
        4. `applyContract` mit `issuedAt = iat`.
    - **Ablehnung:**
        - Es entsteht keine Sitzung.
        - Ein in dieser Anmeldung neu entstandenes Konto ohne `UserKeys` und ohne Mitgliedschaft wird gelöscht.
        - Weiterleitung auf `<PUBLIC_URL>/login?wc_error=<grund>`.
        - Scheitert die Anmeldung an einer vergebenen E-Mail, ist der Grund `email_conflict`.
    - **Lokale Wege aus:** Im WireCloud-Modus antworten diese Wege mit `403 A-OFF`:
        - `/api/auth/sign-up/*`, `/sign-in/email`, `/sign-in/passkey`, `/request-password-reset`, `/reset-password`, `/change-password`, `/change-email`, `/two-factor/*`, `/passkey/*`, `/organization/*`, `/sso/register`
        - die eigenen Routen für Instanz-Einladungen und Registrierung sowie `routes/admin.route.ts`

        Erlaubt bleiben `/sign-in/sso`, `/sso/callback/*`, `/get-session` und `/sign-out`.

    - **Sitzungen:**
        - Die 12-Stunden-Grenze und das Überspringen von `assertSecondFactor` sitzen in `AuthService.session()`.
        - Service-Konten (Provisioner) sind von der 12-Stunden-Grenze ausgenommen.
    - **`fakeWireCloud.ts`:**
        - `start(): Promise<{ url; oidcIssuer; setNext(account: { sub; email; name; wc: unknown; iat?: number }): void; adminToken(scopes: string[], opts?): Promise<string>; stop() }>`
        - Er bildet die Discovery, `authorize` (ohne Oberfläche, mit Code für das nächste Konto, prüft PKCE S256 und `state`), `token`, JWKS und `userinfo` so nach, wie WireClouds `oauthProvider` sie veröffentlicht. Die Pfade stehen im WireCloud-Code (`src/lib/auth.ts`).
        - Dazu kommt das Tool-JWKS unter `/.well-known/jwks.json` mit einem eigenen Schlüssel für Verwaltungs-Tokens.
        - Er wird auch in T7 als eigener Prozess gestartet. Dafür bekommt er einen kleinen Einstieg mit Port aus der Umgebung und Steuerung über einen Test-Endpunkt (`POST /test/next`).

- [ ] **Step 1: Tests schreiben (RED).** Der ganze Ablauf läuft mit `fetch`, manuellen Weiterleitungen und Cookie-Speicher gegen den Fake.
    - `first sign-in creates the account, ref, org and membership`
    - `next sign-in reconciles again`
    - `no_grant refuses: no session, redirect with wc_error, new empty account deleted`
    - `subscription_required with a suspended org signs in read-only`
    - `subscription_required without anything suspended is refused`
    - `existing email is not linked: wc_error=email_conflict`
    - `local sign-in, sign-up, password reset, 2fa and organization routes answer 403 A-OFF`
    - `session older than 12 hours is refused and deleted`
    - `2fa policy is not enforced in wirecloud mode`
    - `provisioner session works in wirecloud mode`: Die Service-Sitzung aus 2c2 erreicht ihre sieben Routen.
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen.**
    - Stimmt das Verhalten des Plugins nicht mit dem Plan überein, gilt das Verhalten aus den Tests. Das betrifft vor allem, wo `provisionUser` aufgerufen wird, wie eine Ablehnung zur Weiterleitung wird und was bei einer vergebenen E-Mail passiert. Die Abweichung steht im Bericht.
    - Gibt es `@better-auth/sso` nicht genau in der Version von `better-auth`, wird die nächste 1.7.x genommen und im Bericht genannt.
- [ ] **Step 4: Tests grün**, dazu die ganze Int-Suite, Unit, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `sign in through wirecloud with oidc and reconcile on every login`

### Task 4: Ereignisse und Soll-Zustand (Server)

**Files:**

- Create: `apps/server/src/services/WireCloudEventService.ts`
- Modify: `routes/wirecloud.route.ts`
- Test: `test/integration/wirecloudEvents.int.test.ts`

**Interfaces:**

- **Verbraucht:** Verwaltungs-Verifier und JWKS (T1), `revokeMembership`, `removeFromTeam`, `alignRole`, `addToTeam` (T2), `parseLimits` (T1).
- **Produziert:**
    - `POST /wc/v1/events`, nur im WireCloud-Modus:
        - Authentifizierung über ein Verwaltungs-Token mit Scope `events:write`: ohne oder mit ungültigem Token `401`, ohne Scope `403`.
        - Rumpf `{ events: [...] }` mit 1 bis 100 Einträgen. Die Felder je Art stehen in VERTRAG 7 „Umsetzung der Ereignisse“, die Schema-Grenzen wie in WireTerms Route.
        - Für `membership.snapshot` kommen dazu: `memberships: [{ company, account, role }]` (bis 200 000), `companies: [{ company, plan }]` und `private_accounts: [sub]`, mit `bodyLimit` 16 MiB auf dieser Route.
        - Antwort `{ applied, ignored, rejected }`.
    - Je Ereignis eine eigene Transaktion:
        - Ist die `id` in `WcEvent`, wird es übergangen (`ignored`).
        - Ist seine `sequence` nicht größer als die gespeicherte des Scopes, wird es ebenfalls übergangen. Der Scope ist `company:<id>`, bei Konto-Ereignissen und `org.suspended`/`org.resumed` mit `account` ist er `account:<sub>`, beim Soll-Zustand `snapshot`.
        - Kaputte Ereignisse (unbekannte Art, fehlendes Feld, unbekannte Rolle) zählen als `rejected` und werden mit ihrer `id` gespeichert.
        - Ist das Ziel unbekannt (kein `ExternalRef`), zählt das Ereignis als `ignored`, aber `id` und `sequence` werden gespeichert.
        - Ein unerwarteter Fehler gibt `500`. Die vorherigen Ereignisse sind dann schon gespeichert.
    - **Wirkung:**

        | Art                                                          | Wirkung                                                                                                                                                                                                                                                                                                   |
        | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
        | `membership.revoked`                                         | `revokeMembership`                                                                                                                                                                                                                                                                                        |
        | `membership.role_changed`                                    | `alignRole` (auch die letzte Inhaberin)                                                                                                                                                                                                                                                                   |
        | `team.deleted`                                               | Team ruhend: alle verlassen es, Freigaben bleiben, Audit `team.dormant`                                                                                                                                                                                                                                   |
        | `team.member_added`                                          | nur bei aktiver Mitgliedschaft: Team finden oder anlegen (`team_name`), `addToTeam`                                                                                                                                                                                                                       |
        | `team.member_removed`                                        | `removeFromTeam`                                                                                                                                                                                                                                                                                          |
        | `org.deleted`                                                | alle Mitgliedschaften der Org ruhend, Org und Daten bleiben                                                                                                                                                                                                                                               |
        | `account.suspended`, `account.deleted`                       | alle Mitgliedschaften in verwalteten Orgs ruhend, alle Sitzungen gelöscht, das Konto bleibt                                                                                                                                                                                                               |
        | `org.suspended` / `org.resumed` mit `company` bzw. `account` | `WcPlan.suspendedAt` der Org bzw. des Kontos setzen bzw. löschen, Audit `org.suspend` / `org.resume` bzw. `account.suspend` / `account.resume`                                                                                                                                                            |
        | `membership.snapshot`                                        | Aktive Mitgliedschaften verwalteter, **nicht gesperrter** Orgs, die nicht in `memberships` stehen, werden ruhend (nie Service-Konten). Gelistete vorhandene Mitglieder bekommen ihre Rolle. Fehlende werden nicht angelegt. `companies[].plan` setzt `WcPlan` der Orgs. `private_accounts` ändert nichts. |

- [ ] **Step 1: Tests schreiben (RED)** mit Verwaltungs-Tokens vom Fake (T3):
    - je Art ein Test mit der Wirkung aus der Tabelle
    - `same id twice is ignored`, `lower sequence is ignored`, `unknown type and missing field are rejected and acknowledged`
    - `user token or wrong typ is 401, missing scope is 403`, `route is 404 in local mode`
    - `revoked sole key holder: existing session loses access at once, wraps stay`
    - `account.suspended deletes sessions`
    - `snapshot skips suspended orgs and service accounts`
    - `snapshot with 5000 memberships finishes` (Zeitbudget im Bericht)
    - `failure mid-batch answers 500 and a retry applies the rest once` (Fehler über einen Test-Hook)
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests grün**, dazu die ganze Int-Suite, Unit, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `apply wirecloud events and the daily membership snapshot`

### Task 5: Schreibschutz, Sperre und Grenzen (Server)

**Files:**

- Create: `apps/server/src/services/WireCloudPlanService.ts`
- Modify: `VaultService.ts`, `ItemService.ts`, `GrantService.ts`, `ItemOrgMetaService.ts`, `TeamService.ts`, `SyncService.ts` und die zugehörigen Routen, dazu der Import-Weg
- Test: `test/integration/wirecloudPlan.int.test.ts`

**Interfaces:**

- **Verbraucht:** `WcPlan`, `ExternalRef` (T1), `isWireCloud`.
- **Produziert:**
    - `assertWritable(tx, scope: { orgId } | { userId }): Promise<void>` → `409 WC-SUS`
        - Gilt für: Vault anlegen, Eintrag anlegen, ändern, löschen, verschieben, wiederherstellen, Papierkorb leeren, Import, Freigaben ändern, `ItemOrgMeta` schreiben, Datensätze im Datenvault.
        - Gilt **nicht** für: Rotations-Routen, Schlüssel-Routen, Schlüsselanfragen, Sitzungen, `ItemUserMeta`, Ordner, Lesen, Sync.
    - `assertLimit(tx, scope, limit: 'vaults' | 'items', adding: number): Promise<void>` → `409 WC-LIM`
        - `vaults` zählt Vaults ohne Datenvaults, `items` Einträge ohne Papierkorb und ohne Datenvaults.
        - Der Scope ist die Org des Ziel-Vaults bzw. bei einem privaten Vault das Konto des Eigentümers.
        - Geprüft wird beim Anlegen, Wiederherstellen, Verschieben in einen anderen Scope und beim Import (ganzer Stapel).
    - `members` setzt T2 durch.
    - Verwaltete Orgs: Team anlegen, umbenennen, löschen und Teammitglieder ändern gibt `403 WC-MG`. Ausnahme: Service-Konto hinzufügen und entfernen. Org-Richtlinien, Freigaben, Provisioner und Recovery bleiben erlaubt.
    - Sync:
        - `orgs[].wirecloud = { managed: true, suspended: boolean, limits }` für verwaltete Orgs.
        - Oben `wirecloud: { privateSuspended: boolean, privateLimits, refusedOrgs: [{ orgId, name }] }`, nur im WireCloud-Modus.
        - Teams haben `managed: boolean`.
    - Im Modus `local` ändert sich nichts. Die Prüfungen sind dort No-ops ohne Datenbankzugriff.

- [ ] **Step 1: Tests schreiben (RED):**
    - `suspended org: read and export work, every listed write is 409 WC-SUS, rotation still works`
    - `suspended private: private writes 409, org writes fine`
    - `vaults limit counts no data vaults`
    - `items limit: import of 15 at 30 of 40 is refused as a whole`
    - `move from private into an org counts against the org`, `restore from trash counts`, `trash does not count`
    - `limits lowered below usage delete nothing and refuse further growth`
    - `managed team changes are 403 WC-MG, provisioner may join and leave`
    - `sync reports wirecloud state`
    - `local mode is unaffected` (eine Stichprobe der Routen mit `WcPlan`-Zeilen in der DB)
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests grün**, dazu die ganze Int-Suite, Unit, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `enforce read-only suspension and plan limits from wirecloud`

### Task 6: Web im WireCloud-Modus

**Files:**

- Modify: `apps/web/src/lib/authClient.ts` (`ssoClient`), `views/LoginView.vue`, Router (Schutz der lokalen Seiten), `views/SettingsView.vue`, `components/org/*`, `stores/orgs.ts`, `lib/reauthenticate`, die Vault-Komponenten mit Schreibaktionen, `locales/{en,de}.json`
- Test: neue bzw. erweiterte Unit-Tests neben den Komponenten (`views.test.ts`, `org.test.ts`, `vaultViews.test.ts`, …)

**Interfaces:**

- **Verbraucht:** `GET /api/v1/instance` (`authMode`, `wirecloudUrl`); Sync (`orgs[].wirecloud`, `wirecloud`, `teams[].managed`, `keyHeldByActive`); `WC-SUS`, `WC-LIM`, `A-OFF`; `wc_error`.
- **Produziert:**
    - **Login im WireCloud-Modus:**
        - Nur der Knopf „Mit WireCloud anmelden“. Er ruft `authClient.signIn.sso({ providerId: 'wirecloud', callbackURL, errorCallbackURL: '/login' })` auf.
        - Ein `wc_error` erscheint als verständliche Meldung, für jeden Grund aus den Global Constraints eine eigene, für einen unbekannten Grund eine allgemeine.
    - **Lokale Seiten:**
        - Registrierung, Einrichtung, Passwort-Reset, 2FA-Einrichtung, Org-Einladung und Admin führen im WireCloud-Modus auf `/login` bzw. `/`.
        - In den Einstellungen sind Passwort, 2FA und Login-Passkeys ausgeblendet.
    - **Orgs:**
        - Keine Knöpfe für „Org anlegen“, Einladen, Rolle ändern, Entfernen, Austreten, Org löschen, Team anlegen, umbenennen, löschen und Teammitglieder (außer Provisioner).
        - Dafür der Hinweis „Mitglieder und Teams verwaltest du in WireCloud“ mit Link auf `wirecloudUrl`.
        - Owner und Admins sehen bei `keyHeldByActive: false` den Hinweis „Niemand in diesem Team hat den Schlüssel“ (bzw. „… in dieser Organisation“).
    - **Sperre:** Ein Banner je gesperrter Org bzw. für den privaten Bereich. Schreibaktionen in betroffenen Vaults sind deaktiviert. Kommt trotzdem `WC-SUS`, erscheint eine klare Meldung.
    - **Grenzen:** `WC-LIM` nennt die Grenze und die Zahl. `refusedOrgs` erscheint als Hinweis „Kein Platz in Organisation X“.
    - **`reauthenticate`:**
        - Im WireCloud-Modus führt es über `signIn.sso` mit Rücksprung auf die aktuelle Seite.
        - Danach entsperrt die Person wie nach jeder Anmeldung.
        - Der Text vorher sagt, dass sie zu WireCloud weitergeleitet wird.
    - Im Modus `local` ändert sich nichts.

- [ ] **Step 1: Tests schreiben (RED):**
    - Login zeigt im WireCloud-Modus nur den WireCloud-Knopf und ruft `signIn.sso` richtig auf.
    - `wc_error=no_grant` zeigt den Text.
    - Lokale Routen leiten um.
    - Org-Ansicht einer verwalteten Org ohne Verwaltungsknöpfe, Provisioner-Abschnitt vorhanden.
    - Banner und deaktivierte Aktionen bei Sperre.
    - `WC-LIM`-Text.
    - Hinweis `keyHeldByActive`.
    - `reauthenticate` im WireCloud-Modus.
    - Modus `local`: die bestehenden Tests bleiben unverändert grün.
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests grün:** Die Web-Suite endet mit Exit 0, dazu Typecheck, Format, Lint und Build.
- [ ] **Step 5: Commit** `show the wirecloud sign-in and managed organisations in the web app`

### Task 7: E2E, Doku, Gesamtlauf

**Files:**

- Create: `apps/web/playwright.wirecloud.config.ts`, `apps/web/e2e-wirecloud/wirecloud.spec.ts`, `docs/wirecloud.md`
- Modify: `docs/CLIENT.md`, `BAUPLAN.md`, `CHANGELOG.md`, `README.md`, `.env.example` (auskommentierter Block für den WireCloud-Modus)

**Schritte:**

- [ ] **Step 1: E2E schreiben**, nur Chromium, eigene Konfiguration:
    - Die Web-Server laufen nacheinander gestartet: der Fake (T3, eigener Port), der Server mit `AUTH_MODE=wirecloud` gegen die E2E-Datenbank und die Web-App dazu.
    - Die Konfiguration läuft nie gleichzeitig mit der Haupt-Suite.
    - `wirecloud.spec.ts`:
        - Anmeldung über den Fake legt das Konto an, danach Master-Passwort setzen.
        - Die Firma aus dem Token erscheint als Org, und der Admin-Client legt die Org Keys an.
        - Ein Mitglied meldet sich an und bekommt den Key von „Alle Mitglieder“, während der Admin-Client offen ist.
        - `membership.revoked` (Verwaltungs-Token vom Fake): Nach dem Neuladen ist die Org beim Mitglied weg.
        - `org.suspended`: Das Banner erscheint, Speichern ist nicht möglich, Lesen und Export gehen.
        - `vaults: 1`: Das zweite Vault wird mit Meldung abgelehnt.
        - `wc_error=no_grant` erscheint auf der Login-Seite.
- [ ] **Step 2: Doku schreiben** (nur, was der Code tut):
    - **`docs/wirecloud.md`:**
        - Einstellungen.
        - Einrichtung in WireCloud: Tool-Instanz mit Audience und `adminApiUrl`, OIDC-Client per Personal-Befehl an der Instanz, Rollen. Die genauen Befehle stehen in `../WireCloud/backend/docs/BETRIEB.md` und im WireCloud-Code.
        - Ablauf der Anmeldung, Ereignisse, Soll-Zustand, ruhende Mitgliedschaften, Sperre, Grenzen.
        - Grenzen des Entzugs: Was jemand gesehen hat, bleibt ihm bekannt, deshalb „Rotation empfohlen“.
    - **`docs/CLIENT.md`:** Abschnitt „WireCloud mode (2e)“ mit `authMode`, Sync-Feldern, Fehlercodes und `wc_error`-Gründen.
    - **`BAUPLAN.md` v0.19:**
        - 10.1 korrigiert: Web per OIDC nach VERTRAG 10.4, Tool-Tokens und native Clients mit Phase 3/4.
        - Abschnitt 7: `WcPlan`, `WcSeatRefusal`, `dormantAt`.
        - Status Phase 2.
    - **`CHANGELOG.md`, `README.md`:** entsprechend ergänzt.
- [ ] **Step 3: Gesamtlauf, strikt nacheinander** (vor schweren Schritten `free -h`):
    - `cargo test --workspace`, `cargo clippy --workspace -- -D warnings`, WASM-Build und -Tests
    - Server Unit und Int, Web und Extension
    - Builds von Server, Web und CLI
    - Ganze Web-E2E (beide Browser), danach die WireCloud-E2E, jeweils über `docker compose --profile e2e run --rm wirevault_e2e …`
    - `scripts/smoke-image.sh` mit dem Prod-Image, Format, Lint, Typecheck
- [ ] **Step 4: Commit** `check the wirecloud mode end to end and document it`

---

## Merkliste: offene Kleinigkeiten (keine Tasks)

Erledigt werden sie, wenn ein Task die Stelle ohnehin anfasst. Die Listen aus 2c und 2c2 stehen im [2d-Plan](2026-12-11-phase-2d-typen-collections.md) unter „Merkliste“. Keine davon verliert im normalen Gebrauch still Daten.

Aus 2d:

- **Kern:**
    - Die wasm-Funktion `template()` und das Ziel von „Typ ändern“ prüfen JS-Vorlagen nicht. Das macht vorher der Editor.
    - String-Standardwerte sind nur durch die 192 KiB begrenzt. Ab 65 536 Zeichen wird jeder neue Eintrag `ItemTooLarge`.
    - Hat ein Vorlagenfeld dieselbe ID wie ein Feld des Eintrags, wird es still übergangen. `missing_required` kann dann ein Feld nennen, das man nicht ausfüllen kann.
    - Der Test `template_limits` prüft nur `is_err`. Über 192 KiB und `other-2` sind ungetestet.
    - `change_type` mit einem unbekannten eingebauten Typ gibt den Eintrag still zurück und verliert unbekannte Schlüssel zugeordneter Felder.
    - Labels und feste Felder passen nur über die ID, nicht über den Typ.
- **Server:**
    - Fehlercodes:
        - Beim Anlegen kommt `A-NATR`, bei der Rotation `DV-ROLE`.
        - Ein eigenes Team ohne Key gibt `T-NK` bzw. `RO-ORD` statt `DV-OP`.
        - Ein veralteter Org Key beim Erfüllen gibt `RO-ORD` statt `DV-OP`.
    - Testlücken:
        - Der Test für paralleles Anlegen trifft `P2002` nicht zuverlässig.
        - `assertNoVaults` löscht inzwischen, der Name passt nicht mehr.
        - Kein Sync-Test für Org-Metas über den Team- bzw. Org-Key-Weg.
        - Kein Test, dass das Löschen eines Vaults die Org-Metas entfernt.
        - Den `IOM-ORG`-Fall für Datenvaults setzt der Test über Prisma.
    - Sitzungen:
        - Die Sitzung wird pro Anfrage zweimal geladen.
        - Das Audit von „alle abmelden“ zählt abgelaufene Sitzungen mit und meldet 0.
        - Den Tests fehlen `orgId` und `targetId` im Audit.
    - Ein Dev-Datenvault von vor dem Fix ohne Team-Grant ist über die API nicht reparierbar.
- **Web:**
    - Datenvault:
        - Der Papierkorb des Datenvaults wird nie geleert.
        - `deleteTemplate` und `deleteCollection` prüfen die Art des Datensatzes nicht.
        - Speichern in einen gelöschten Datensatz ist erlaubt.
    - Vorlagen-Editor:
        - Das Optionen-Feld normalisiert bei jedem Tastendruck.
        - „Zu groß“ erscheint auch bei anderen Ursachen.
        - Der Fokus springt nicht zum fehlerhaften Feld.
        - Feldnamen wiederholen sich.
    - Nach dem Umbau in F1 prüfen: `granted` und die Caches werden beim Sperren und Abmelden nicht geleert.
    - Pflichtfelder:
        - Die Markierung „Pflicht“ ist nicht mit dem Eingabefeld verbunden (`aria-invalid` / `aria-describedby`).
        - Fehlt ein Pflichtfeld der Vorlage, nennt die Meldung die rohe UUID.
    - Die Labels im Verlauf folgen dem aktuellen Typ. Gleichnamige persönliche und Org-Vorlagen bzw. Collections sehen gleich aus.
    - Org-Metas:
        - Eine Org-Meta, die sich nicht öffnen lässt, wird beim nächsten Umschalten überschrieben.
        - Eine kaputte Org-Meta blockiert den Abschluss einer Rotation.
    - Nach einer Account-Recovery erscheint bei eigenen Typen eine irreführende `DV-EX`-Meldung.
    - Export:
        - `buildPayload` prüft die Richtlinie nicht selbst.
        - Ein Ordner mit fehlendem Eltern-Ordner wird mit hängender `parentId` exportiert.
        - Eine leere Auswahl verhindert nur der deaktivierte Knopf.
    - Sitzungen: kein Ladezustand, und „zuletzt aktiv“ zeigt eine Uhrzeit, obwohl der Wert nur auf den Tag genau ist.
    - Teilen-Dialog: Das Entfernen einer Freigabe löst keinen Sync aus. Die Rotation wartet auf den nächsten Sync eines Managers.
    - Die Typauswahl beim Anlegen hat keine Icons (`NativeSelect`, WireLayer hat kein `optgroup`).
    - Testlücken:
        - `customTypes`: „Ausgefüllt“, `missingRequired` nach dem Typwechsel, Rückfall beim Abgleich, Anlegen einer Org-Vorlage.
        - Export: gesperrter CSV-Fall, Richtlinie ändert sich bei offenem Dialog.
        - Fehlerpfad der Sitzungen.
        - Health und Suche mit Datenvaults.
- **Doku und Tests:**
    - Die BAUPLAN-Statuszeile wächst immer weiter. „Geräte-Übersicht“ in Phase 2 ist nur die Sitzungsliste.
    - `collections.spec.ts:426` wartet schwach.
    - Die Org-Helfer sind über mehrere Specs dupliziert.
- **Vor der Veröffentlichung des Repos:** Der CI-E2E-Job braucht `cargo build --release --locked -p wirevault-cli` (siehe `docs/releasing.md`).
