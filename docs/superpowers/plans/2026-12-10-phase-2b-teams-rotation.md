# WireVault Phase 2b (Teams und Rotation) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Organisationen bekommen Teams mit eigenen Team Keys und dem festen Team „Alle Mitglieder“. Vaults lassen sich an Teams freigeben. Neue Teammitglieder bekommen den Team Key automatisch vom nächsten geöffneten berechtigten Client. Verliert jemand Zugriff (Vault, Team oder Admin-Rolle), rotiert der nächste entsperrte berechtigte Client die betroffenen Schlüssel im Hintergrund:

- neuer Org Key
- neue Team Keys
- neue Vault Keys
- für jeden Eintrag ein neuer Item Key, dazu Daten und Verlauf neu verschlüsselt

Die Rotation lässt sich unterbrechen und fortsetzen. Danach listet der Bericht die Passwörter, die seit dem Austritt nicht geändert wurden („Nach Austritt ändern“). Die offenen Punkte aus 2a sind erledigt.

**Architecture:**

- **Teams** liegen in den Tabellen des better-auth-Plugins (`team`, `teamMember`), wie bei WireTerm-Server:
    - Das Plugin bekommt `teams: { enabled: true, defaultTeam: { enabled: false } }`; `team` bekommt über `additionalFields` das Feld `kind`.
    - So kann 2e den WireCloud-Abgleich aus WireTerm übernehmen. Der schreibt Teams direkt in diese Tabellen (VERTRAG.md 8.3: im WireCloud-Modus kommen Teams nur von WireCloud und sind im Tool nur lesbar).
    - **Geändert wird nur über unsere Routen** in einer Transaktion. Die ändernden Team-Endpunkte des Plugins (`create-team`, `update-team`, `remove-team`, `add-team-member`, `remove-team-member`) sind gesperrt (`403 A-OFF`, wie in 1c). In 2a hat sich gezeigt, dass Plugin-Hooks ohne Transaktion und ohne Request arbeiten. Die lesenden Endpunkte bleiben.
    - Die Änderungen liegen in Dienstfunktionen, die einen `tx` nehmen, damit der WireCloud-Abgleich in 2e sie nutzen kann.
    - **Es gibt keine Team-Rollen** (WireCloud kennt nur `owner`, `admin` und `member` der Firma, VERTRAG F5). Teams verwalten Org-Owner und -Admins.
- **Team Key:**
    - X25519-Paar pro Team mit `keyId`.
    - Der private Teil liegt als `TeamKeyGrant` gewrappt an die Membership Keys der Teammitglieder. Ist D36 an, liegt er zusätzlich am Org Key. So können Owner und Admins immer bestätigen, und kein Team geht verloren.
    - Vault Keys werden an den öffentlichen Team Key gewrappt (`VaultGrant.granteeType = 'team'`).
- **Neuer Zugriffsweg `team`:** Mitglied des Teams, `TeamKeyGrant` (an den eigenen Membership Key) der aktuellen Team-`keyId`, Team-Grant am Vault.
- **Automatische Bestätigung:** neuer `KeyRequest`-Typ `team_key`. Erfüllen darf jedes Teammitglied, das den Team Key hat, und jeder Owner oder Admin, der ihn öffnen kann (über seinen eigenen `TeamKeyGrant` oder über den Org Key bei D36). So geht es schnell, und es funktioniert im WireCloud-Modus genauso (VERTRAG 8.4: „ein Berechtigter, der den Schlüssel hat“). Es gelten dieselben Regeln nach Öffnungsweg wie in 2a.
- **Rotation:**
    - Der Server markiert, was rotiert werden muss (`OrgKey.stale`, `TeamKey.stale`, `Vault.keyStale`).
    - Der Client rotiert in fester Reihenfolge: erst Org Key, dann Team Keys, dann Vaults.
    - Eine Vault-Rotation hebt die Version N auf N+1 an: Sie legt neue Grants für alle verbleibenden Empfänger an, verschlüsselt den Namen neu und rotiert die Einträge in Stapeln.
    - Jeder Eintrag bekommt einen neuen Item Key und eine neu verschlüsselte Version samt Verlauf. Der Klartext bleibt dabei im Worker.
    - Erst wenn kein Eintrag mehr auf N steht, löscht der Server die alten Grants.
- **Offenlegung:** `Vault.exposedAt` hält fest, wann jemand Zugriff verloren hat. `Item.editedAt` hält fest, wann der Inhalt zuletzt bearbeitet wurde; die Rotation zählt dabei nicht. Daraus berechnet der Client die Liste „Nach Austritt ändern“.

**Tech Stack:** wie 2a. Keine neue Bibliothek.

**Spec:**

- [BAUPLAN.md](../../../BAUPLAN.md) v0.14, vor allem:
    - 6.2 (Rotation, Org Key)
    - 6.4 (Team Keys, automatische Bestätigung, „Alle Mitglieder“, Entfernen aus dem Team)
    - 7 (`TeamKeys`, `KeyRequest`)
    - 8.6
    - 14 (Rotation großer Vaults)
    - Phase 2 in 12
- [2a-Plan](2026-12-09-phase-2a-organisationen.md) mit seinen Global Constraints. Die Org-Schicht aus 2a ist die Grundlage, das Protokoll steht in [docs/CLIENT.md](../../CLIENT.md), Abschnitt „Organisations (2a)“.
- Deine Antworten vom 2026-12-10:
    - Teams in den Tabellen des better-auth-Plugins, passend zu WireCloud
    - keine eigene Rolle „Team-Verwalter“ (zurückgenommen, weil WireCloud keine Team-Rollen kennt)
    - Bestätigen dürfen alle Teammitglieder mit Team Key und die Admins
    - Rotation automatisch im Hintergrund
    - Org-Export später (2d)
- [WireCloud/backend/docs/VERTRAG.md](../../../../WireCloud/backend/docs/VERTRAG.md) 7, 8.3 und 8.4 (Teams kommen im WireCloud-Modus nur von WireCloud).

**Nicht in 2b:**

- Account-Recovery durch Org-Admins (D21), Recovery-Wrap des Membership Keys, Rotation des User Keys, Provisioner: 2c.
- Org-Vorlagen, Collections, Export eines Org-Vaults, Geräte-Übersicht: 2d.
- WireCloud, Teams aus WireCloud-Events: 2e.
- Eine Rolle „Team-Verwalter“: entfällt, weil WireCloud keine Team-Rollen kennt.
- Der WireCloud-Abgleich für Teams (`team.member_added`, `team.member_removed`, `team.deleted`): 2e. Die Dienstfunktionen aus 2b sind dafür vorbereitet.
- Anhänge: Es gibt noch keine, also gibt es auch nichts zu rotieren.
- Rotation der Membership Keys: Sie gehören nur ihrem Mitglied. Ein Entfernter verliert seinen Membership Key sowieso.

## Global Constraints

Alle Global Constraints aus Phase 0 bis 2a gelten weiter: [Phase 0](2026-12-09-phase-0.md), [1a](2026-12-09-phase-1a-fundament.md), [1b](2026-12-09-phase-1b-vault-eintraege.md), [1c](2026-12-09-phase-1c-sicherheit-datenaustausch.md), [1d](2026-12-09-phase-1d-release-selfhosting.md) und [2a](2026-12-09-phase-2a-organisationen.md), jeweils der Abschnitt „Global Constraints“.

Dazu gehören:

- Docker-only, Node 26, Prettier, LF, englische Kommentare und englische Doku im Repo (Ausnahme: `BAUPLAN.md` ist deutsch)
- Zero-Knowledge, Fehlercodes, `git commit -s`, wenig RAM (Agents nacheinander, vitest `--maxWorkers=2`, Playwright `workers: 1`)
- **nie `vitest … -w`**
- Playwright und `prisma migrate reset` nie gegen die Dev-Datenbank
- Nichts veröffentlichen
- Änderungen am Kern brauchen Testvektoren
- Zustandsändernde Org-Aufrufe brauchen den Schlüsselbeweis (`K-PR`), wie in 2a
- **Automatische Wraps nur nach Öffnungsweg** (Lehre aus 2a, Task 5):
    - Ein Client wrappt einen Schlüssel nur, wenn er ihn selbst über die passende Kette geöffnet hat.
    - Ziel ist immer ein Public Key aus dem Sync bzw. der Mitgliederliste (D38), nie ein Wert aus dem Request.

Neu oder präzisiert:

- **Teams:**
    - Ein Team gehört zu einer Org. Es hat `name` (Klartext beim Server, wie der Org-Name; das kommt in die bekannten Grenzen) und `kind`: `custom` oder `all`.
    - Tabellen: `team` und `teamMember` des Plugins. `teamMember` verweist auf `userId`; die Zuordnung zum Mitglied (`Member.id`, Grundlage der Schlüssel) läuft über `organizationId` und `userId`.
    - Es gibt keine Team-Rollen.
    - Anlegen, Umbenennen, Löschen, Mitglieder hinzufügen und entfernen: nur Org-Owner und -Admins. Ein Mitglied kann ein Team selbst verlassen (nicht bei „Alle Mitglieder“).
    - Nur Mitglieder der Org können ins Team. Wer die Org verlässt, verlässt alle Teams.
    - Die ändernden Team-Endpunkte des Plugins sind gesperrt (`403 A-OFF`). Die lesenden (`list-teams`, `list-user-teams`, `list-team-members`) stehen auf der Allowlist aus 2a. `set-active-team` ändert nur die eigene Sitzung und bleibt erlaubt.
    - Ein Team lässt sich nur löschen, wenn es keine Vault-Grants mehr hat (`409 T-VG`).
- **„Alle Mitglieder“** (`kind = 'all'`):
    - Genau ein solches Team pro Org. Der Server legt es mit den Org Keys an, bei bestehenden Orgs per Migration bzw. beim ersten Sync.
    - Mitglieder sind immer alle Org-Mitglieder, gepflegt vom Server bei Beitritt, Austritt und Entfernen.
    - Es lässt sich nicht umbenennen, nicht löschen und nicht von Hand ändern (`409 T-ALL`).
- **Team Key:**
    - `keyId` beginnt bei 1.
    - AAD-Domain `wirevault/team-key/v1` mit den Feldern `team_id`, `key_id` (u32 BE), `grantee_type` (`member` oder `org`) und `grantee_id`. Das ist der private Team Key, gewrappt an einen Membership Key oder an den Org Key.
    - Den ersten Team Key legt der Client an, der das Team anlegt. Bei „Alle Mitglieder“ ist das der erste Org-Manager-Client, der das Team ohne Key sieht (wie die Org Keys in 2a).
    - Ist D36 an, gehört ein `TeamKeyGrant` mit `granteeType = 'org'` dazu (Pflicht, sonst `400 V-IP`).
- **Zugriffsweg `team`:**
    - Der Aufrufer ist Mitglied des Teams, hat einen `TeamKeyGrant` (`member`) der aktuellen Team-`keyId`, und das Vault hat einen Team-Grant.
    - Die Rolle ergibt sich aus dem Team-Grant.
    - In der Rangfolge der Wege liegt `team` zwischen `member` und `org`: höchster Rang, dann neueste Key-Version, dann `user`, `member`, `team`, `org`.
- **KeyRequest `team_key`:**
    - Felder: `teamId` (neue Spalte, `''` wo unbenutzt, in den Unique-Index aufgenommen), `memberId`, `keyId` = die `keyId` des Team Keys.
    - Der Server legt ihn an, wenn ein Mitglied mit Membership Key ins Team kommt oder als Teammitglied seinen Membership Key anlegt.
    - Erfüllen darf jedes Teammitglied mit `TeamKeyGrant` (`member`) der aktuellen `keyId` oder ein Org-Manager, der den Team Key öffnen kann.
    - Ungültig (`KR-GONE`) wird er, wenn das Mitglied nicht mehr im Team ist, der Membership Key wechselt oder die Team-`keyId` wechselt.
    - Bei D36 an kommt zusätzlich der Typ `team_org` dazu: Team Key an den Org Key, für Teams ohne Org-Wrap, etwa nach dem Wiedereinschalten von D36. Er funktioniert wie `vault_org`.
- **Letzter Halter:**
    - Wer als Einziger den `TeamKeyGrant` (`member`) der aktuellen `keyId` hat, kann das Team nicht verlassen und nicht entfernt werden, solange andere Teammitglieder bleiben und kein Org-Wrap existiert: `409 T-LK`.
    - Der Org-Austritt nutzt dieselbe Prüfung.
- **Was als veraltet gilt (Stale):**

    | Ereignis                                                             | markiert                                                                                                           |
    | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
    | Mitglied verliert einen Vault-Grant (entzogen, aus der Org entfernt) | Vault `keyStale`, `exposedAt`                                                                                      |
    | Mitglied verlässt ein Team oder wird entfernt                        | Team Key `stale`; Vaults mit Grant an dieses Team `keyStale`, `exposedAt`                                          |
    | Manager mit `OrgKeyGrant` wird herabgestuft oder entfernt            | Org Key `stale`; bei D36 an alle Vaults mit Org-Grant `keyStale`, `exposedAt`; alle Team Keys mit Org-Wrap `stale` |
    | Team-Grant am Vault entzogen                                         | Vault `keyStale`, `exposedAt`                                                                                      |

    `exposedAt` wird nur gesetzt, wenn er leer ist oder älter als die letzte abgeschlossene Rotation.

- **Rotation, Reihenfolge und Rechte:**
    1. **Org Key** (Org-Manager mit aktuellem Org Key):
        - Neues Paar mit `keyId + 1`.
        - Gewrappt an alle aktuellen Manager mit Membership Key, ein neuer `OrgKeyGrant` pro Manager. Wer keinen Membership Key hat, bekommt später einen `org_key`-Request.
        - Danach werden die alten `OrgKeyGrant`s gelöscht und `stale` zurückgesetzt.
        - Gibt es keinen Halter mehr (alle alten Grants weg, Parkposten aus 2a), darf jeder Org-Manager ein neues Paar anlegen. Dann werden alle Org-Vaults mit Org-Grant `keyStale`.
    2. **Team Key** (ein Teammitglied oder Org-Manager, der den aktuellen Team Key öffnen kann):
        - Neues Paar mit `keyId + 1`.
        - Gewrappt an alle aktuellen Teammitglieder mit Membership Key und bei D36 an den aktuellen Org Key.
        - Die alten Grants werden gelöscht. Die Vaults mit Team-Grant sind schon `keyStale`.
    3. **Vault** (wer `manage` über einen beliebigen Weg hat):
        - **Start** `POST /api/v1/vaults/:id/rotation`:
            - Body: `{ fromVersion, toVersion = fromVersion + 1, name, grants: [{ granteeType, granteeId, role, envelope }] }`.
            - Die Grants gehen an jeden aktuellen Empfänger mit seiner Rolle. Die Empfänger rechnet der Server vor; der Client muss genau diese Menge liefern, sonst `409 RO-SET`.
            - Den Empfänger-Satz holt der Client mit `GET /api/v1/vaults/:id/rotation`.
            - Der Server setzt `Vault.rotatingTo`, `rotationBy` und `rotationHeartbeatAt` und legt die neuen Grants an. Der Vault-Key-Stand des Vaults (`keyVersion`) steigt sofort auf `toVersion`, damit neue Einträge mit dem neuen Key entstehen.
            - Die alten Grants (`fromVersion`) bleiben, bis die Rotation fertig ist; nur damit lassen sich die alten Einträge lesen.
        - **Einträge** `POST /api/v1/vaults/:id/rotation/items`:
            - Body: `{ items: [{ id, revision, itemKey, itemKeyVersion, vaultKeyVersion: toVersion, data, history: [{ revision, data, itemKeyVersion }] }] }`, höchstens 50 Einträge und 4 MiB pro Stapel.
            - Pro Eintrag gilt eine Revisionsprüfung: Bei Abweichung landet er in `conflicts[]`, die anderen werden übernommen. Die Rotation zählt nicht als Bearbeitung: `editedAt` bleibt, die Revision steigt.
            - Tombstones haben keine Daten und werden nur auf `vaultKeyVersion = toVersion` gesetzt.
            - Jeder Stapel erneuert `rotationHeartbeatAt`.
        - **Abschluss** `POST /api/v1/vaults/:id/rotation/complete`:
            - Geht nur, wenn kein Eintrag mehr `vaultKeyVersion < toVersion` hat und alle Verlaufseinträge die aktuelle `itemKeyVersion` ihres Eintrags tragen (sonst `409 RO-INC`).
            - Löscht die Grants älterer Versionen, setzt `rotatingTo = null` und `keyStale = false`. Audit `vault.rotate`.
        - **Übernahme:** Ist `rotationHeartbeatAt` älter als 10 Minuten, darf ein anderer `manage`-Client die Rotation mit derselben `toVersion` fortsetzen. Den Empfänger-Satz gleicht er über `GET …/rotation` ab; fehlende Grants ergänzt er mit `PUT …/rotation/grants`.
        - **Fehler:** Eine zweite Rotation bei aktiver Rotation ergibt `409 RO-RUN` mit `{ by, heartbeatAt }`.
- **Rotation im Client:**
    - Läuft automatisch nach jedem Sync, solange entsperrt.
    - Höchstens eine Rotation gleichzeitig; Reihenfolge Org → Teams → Vaults.
    - Stapel zu 50 Einträgen, zwischen den Stapeln kurze Pausen, damit die Oberfläche bedienbar bleibt.
    - Beim Sperren hält die Rotation an. Ein Konflikt holt die Einträge neu und versucht es später.
    - Item Key und Daten werden im Worker neu verschlüsselt (`resealItemBlob`), ohne Klartext in JS.
    - Wraps an Empfänger gehen nur an Public Keys aus dem Sync bzw. der Mitgliederliste. Eigene Wraps gehen an `publicKeyOf(handle)`.
- **Bearbeitet-Zeitpunkt:**
    - `Item.editedAt` wird gesetzt beim Anlegen, beim normalen Speichern, Wiederherstellen einer Version und beim Import.
    - Nicht gesetzt wird es bei Rotation, Papierkorb und Meta.
- **„Nach Austritt ändern“:**
    - Der Bericht (Vault-Health) listet Einträge mit Passwort-Feld in Vaults mit `exposedAt`, deren `editedAt < exposedAt`.
    - Ein `manage`-Nutzer kann die Liste für ein Vault als erledigt markieren (`DELETE /api/v1/vaults/:id/exposure`, Audit `vault.exposure.clear`).
- **Audit:** neue Aktionen `team.create`, `team.update`, `team.delete`, `team.member.add`, `team.member.remove`, `team.member.role`, `team.keys.create`, `teamkey.grant`, `teamkey.rotate`, `orgkey.rotate`, `member.role.revert`, `vault.rotate`, `vault.exposure.clear`.
- **Fehlercodes:**
    - Teams: `T-NF` (404), `T-ALL` (409), `T-VG` (409), `T-NK` (Team ohne Key, 409), `T-KE` (Key existiert, 409), `T-LK` (409), `T-MEM` (kein Org-Mitglied, 409)
    - Rotation: `RO-RUN` (409), `RO-SET` (409), `RO-INC` (409), `RO-VER` (falsche `fromVersion`/`toVersion`, 409), `RO-ORD` (erst Org Key bzw. Team Key rotieren, 409)

## Review Focus

1. **Ein Mitglied verlässt ein Team, während eine Rotation läuft oder bevor sie beginnt:**
    - Sofort `404` auf die Team-Vaults.
    - Nach der Rotation öffnet der alte Vault Key keinen neuen Eintrag und keinen neu verschlüsselten Verlaufseintrag (Test mit dem alten Key).
    - Die alten Grants sind erst nach `complete` weg.
    - → Int-Tests in Task 4, Store-Test in Task 6, E2E in Task 8.
2. **Rotation bricht ab** (Tab zu, Sperren, Netz weg) und ein anderer Verwalter setzt fort:
    - Kein Eintrag bleibt auf dem alten Key, keiner wird doppelt rotiert.
    - Gleichzeitige Bearbeitungen landen nicht verloren (`conflicts[]` und Wiederholung).
    - → Int-Tests in Task 4, Store-Tests in Task 6.
3. **Bösartiger Server** liefert einen manipulierten Empfänger-Satz, falsche `team_key`-Requests oder Vaults mit falschem Label:
    - Der Client wrappt neue Vault-, Team- oder Org-Keys nie an einen Key außerhalb von D38 und nie einen privaten Vault Key an ein Team oder eine Org.
    - → Store-Tests in Task 5 und 6.
4. **Letzter Halter und verwaiste Schlüssel:**
    - Bei `T-LK` und `O-LK` geht kein Team und keine Org verloren.
    - Das Rennen beim Herabstufen aus 2a ist geschlossen.
    - Ein Org Key ohne Halter lässt sich durch einen Manager neu anlegen.
    - → Int-Tests in Task 2 und 3.
5. **Großes Vault** (1000 Einträge mit je 20 Verlaufsversionen):
    - Die Rotation läuft in Stapeln mit Fortschritt, die Oberfläche bleibt bedienbar.
    - Kein Stapel überschreitet die Grenzen.
    - Der Speicher im Worker wächst nicht unbegrenzt.
    - → Store-Test mit Fake-API in Task 6, Int-Test mit 200 Einträgen in Task 4.

---

## Dateistruktur nach Phase 2b (neu oder geändert)

```
crates/core/src/crypto/{aad.rs, team.rs, vault.rs, mod.rs}, crates/core/tests/{team.rs, reseal.rs}, crates/core/tests/vectors/team.json
crates/core-wasm/src/{team.rs, vault.rs, lib.rs}, packages/core-wasm/test/{team.test.ts, reseal.test.ts}
apps/server/prisma/{schema.prisma, migrations/…_teams_rotation}
apps/server/src/services/{TeamService, TeamKeyService, RotationService, OrgService, OrgKeyService, KeyRequestService, VaultService, GrantService, ItemService, SyncService}.ts
apps/server/src/routes/{teams.route.ts, rotation.route.ts, vaults.route.ts, orgs.route.ts}, apps/server/src/lib/auth.ts, apps/server/src/utils/{ErrorCodes.ts, dto.ts}
apps/server/test/integration/{teams, teamAccess, rotation, orgRekey}.int.test.ts
apps/web/src/{lib/{teamApi.ts, rotationApi.ts}, stores/{teams.ts, rotation.ts, orgs.ts, items.ts, health.ts}, crypto/{cryptoApi.ts, crypto.worker.ts}}
apps/web/src/components/{org/{TeamList, TeamView, TeamMembers}.vue, vault/{ShareDialog, RotationStatus}.vue}, apps/web/src/views/{OrgView, HealthView}.vue, locales/{en,de}.json
apps/web/e2e/teams.spec.ts
docs/CLIENT.md, BAUPLAN.md, README.md, CHANGELOG.md
```

---

### Task 1: Kern und `core-wasm` – Team Key und Neuverschlüsseln ohne Klartext

**Files:**

- Create: `crates/core/src/crypto/team.rs`, `crates/core/tests/{team.rs, reseal.rs}`, `crates/core/tests/vectors/team.json`, `crates/core-wasm/src/team.rs`, `packages/core-wasm/test/{team.test.ts, reseal.test.ts}`
- Modify: `crates/core/src/crypto/{aad.rs, vault.rs, mod.rs}`, `crates/core-wasm/src/{vault.rs, lib.rs}`

**Interfaces:**

- Consumes: `wrap_key`/`unwrap_key`, `seal_item_blob`/`open_item_blob`, `seal_item_key`/`open_item_key`, Handles.
- Produces (Kern):
    - `aad::team_key(team_id: &str, key_id: u32, grantee_type: &str, grantee_id: &str) -> Vec<u8>`
    - `team::wrap_team_key(private, recipient_public, team_id, key_id, grantee_type, grantee_id) -> Result<String, CoreError>` und `team::unwrap_team_key(envelope, recipient_private, team_id, key_id, grantee_type, grantee_id) -> Result<Secret32, CoreError>`. `grantee_type` ist nur `member` oder `org` (sonst `CoreError::InvalidInput`).
    - `vault::reseal_item_blob(old_key, new_key, envelope, item_id, old_item_key_version, new_item_key_version, schema_version) -> Result<String, CoreError>`: öffnet und versiegelt neu, der Klartext lebt nur in `Zeroizing`.
- Produces (`core-wasm`):
    - `wrapTeamKey(teamHandle, recipientPublicKey, teamId, keyId, granteeType, granteeId): string`
    - `unwrapTeamKey(recipientHandle, envelope, teamId, keyId, granteeType, granteeId): number`
    - `resealItemBlob(oldItemKeyHandle, newItemKeyHandle, envelope, itemId, oldVersion, newVersion, schemaVersion): string`
    - Neue Item Keys entstehen mit `newSymmetricKey()`, das gibt es schon. `sealItemKey(vaultKeyHandle, itemKeyHandle, vaultId, vaultVersion)` gibt es ebenfalls.

- [ ] **Step 1: Failing Tests:**

```rust
#[test] fn aad_team_key_encoding() // hex vector
#[test] fn team_key_round_trip_member_and_org_and_wrong_fields_fail() // jedes Feld einzeln falsch → Decrypt
#[test] fn team_key_rejects_unknown_grantee_type()
#[test] fn team_key_and_org_key_domains_do_not_mix() // beide Richtungen
#[test] fn reseal_item_blob_round_trip_old_key_cannot_open_new() // neuer Envelope öffnet nur mit neuem Key und neuer Version
#[test] fn reseal_item_blob_wrong_old_key_fails_without_output()
#[test] fn vectors_team_json() // feste Schlüssel, eph, nonce → envelope
```

- [ ] **Step 2: Rot prüfen:** `cargo test -p wirevault-core --test team --test reseal` → FAIL.
- [ ] **Step 3: Umsetzen.** Vektoren wie in 2a über `testing::wrap_with`; der Erzeugungsweg steht als Kommentar oben in `tests/team.rs`.
- [ ] **Step 4: Bindings und TS-Tests:**
    - Kette Membership → Team → Vault.
    - Kette Org → Team.
    - `resealItemBlob`: Alt öffnet nicht, neu öffnet.
    - Nach `lockAll()` sind die Handles ungültig.
- [ ] **Step 5: Grün:** `cargo test --workspace`, WASM-Build, `npm test -w @wirevault/core-wasm`, Android-Check wie in 2a.
- [ ] **Step 6: Commit:** `git commit -s -m "add team keys and re-encryption without plaintext to the core"`

---

### Task 2: Server – Teams, Team Keys, „Alle Mitglieder“, `team_key`-Requests

**Files:**

- Create: `src/services/{TeamService, TeamKeyService}.ts`, `src/routes/teams.route.ts`
- Modify:
    - `prisma/schema.prisma` + Migration `teams_rotation` (Teil 1)
    - `src/services/{OrgService, OrgKeyService, KeyRequestService, AuditService, SyncService}.ts`
    - `src/utils/{ErrorCodes, dto}.ts`
- Test: `test/integration/teams.int.test.ts`, Unit-Tests der Dienste

**Interfaces:**

- Consumes: Org-Schicht aus 2a (`lockOrg`, `requireMember`, `isManager`, `KeyRequest` mit `''`-Sentinels, `authRequest`, Audit).
- Produces:
    - **Schema:**

        ```prisma
        model TeamKey { teamId String @id; team Team @relation(… onDelete: Cascade); keyId Int; publicKey Bytes @db.Binary(32); stale Boolean @default(false); createdAt DateTime @default(now()) }
        model TeamKeyGrant { id String @id @default(uuid()); teamId String; team Team @relation(… onDelete: Cascade); granteeType String @db.VarChar(8); granteeId String; keyId Int; envelope String @db.Text; createdAt DateTime @default(now()); @@unique([teamId, granteeType, granteeId, keyId]) @@index([granteeId]) }
        ```

        Dazu die Plugin-Tabellen `Team` und `TeamMember`, so wie better-auth 1.7.30 sie mit `teams.enabled` erwartet (Vorbild: `../WireTerm/WireTerm-Server/prisma/schema.prisma`, ohne die WireTerm-Felder), plus `Team.kind String @db.VarChar(8) @default("custom")` (in der Plugin-Konfiguration als `schema.team.additionalFields.kind` angemeldet) und `Session.activeTeamId`, falls das Plugin es verlangt.

        `KeyRequest` bekommt `teamId String @default("")`, und der Unique-Index wird um `teamId` erweitert. `kind` bekommt die Werte `team_key` und `team_org`. Der Implementer zieht die Relationen nach, die Feldnamen sind verbindlich.

    - **Routen** (alle `requireUnlockedUser`, Änderungen in `authRequest.run`, Org-Lock zuerst):
        - `GET /api/v1/orgs/:orgId/teams`: jedes Mitglied. Antwort `[{ id, name, kind, isMember, memberCount, key: null | { keyId, publicKey, stale } }]`.
        - `POST /api/v1/orgs/:orgId/teams`: Org-Manager. Body `{ name, key: { keyId: 1, publicKey, grants: [{ granteeType, granteeId, envelope }] } }`. Der Ersteller wird Teammitglied. Die Grants enthalten den eigenen Membership Key und bei D36 den Org Key. `201`.
        - `PATCH /api/v1/teams/:teamId`: `{ name }`, nur Org-Manager. `DELETE /api/v1/teams/:teamId`: Org-Manager, `T-VG`, `T-ALL`.
        - `GET /api/v1/teams/:teamId/members`: Teammitglieder und Org-Manager. Antwort `[{ memberId, userId, name, email, key: null | { keyId, publicKey }, teamKeyGranted }]`.
        - `POST /api/v1/teams/:teamId/members`: Org-Manager. Body `{ memberId }`. Fehler `T-MEM`, `T-ALL`. Wenn das Mitglied einen Membership Key hat, entsteht ein `team_key`-Request.
        - `DELETE /api/v1/teams/:teamId/members/:memberId`: Org-Manager. Das Mitglied selbst darf auch (Team verlassen). Danach gilt die Stale-Tabelle; bei einzigem Halter `T-LK`.
        - `PUT /api/v1/teams/:teamId/keys`: erster Key für ein Team ohne Key, vor allem für „Alle Mitglieder“. Org-Manager. Fehler `T-KE`.
    - **„Alle Mitglieder“:**
        - Entsteht in `createOrgKeys` und für bestehende Orgs beim ersten Sync eines Managers (Name `All members`, Anzeige übersetzt).
        - Die Mitgliedschaft pflegt der Server in denselben Transaktionen wie Beitritt (`member.join`) und Austritt/Entfernen (`release`).
    - **KeyRequests:** Die Typen `team_key` und `team_org` kommen hinzu, mit der Gültigkeits- und Rechteprüfung aus den Global Constraints. `GET /api/v1/key-requests` liefert für Team-Requests `{ team: { id, keyId, publicKey } }`.
    - **Org-Austritt und Entfernen:**
        - `release` nimmt das Mitglied aus allen Teams, löscht seine `TeamKeyGrant`s und Team-Requests und markiert nach der Stale-Tabelle.
        - Prüft `T-LK` für jedes Team (ein Org-Wrap gilt als Halter).
    - **Plugin-Endpunkte:** Die ändernden Team-Endpunkte des Plugins sind im before-Hook gesperrt (`403 A-OFF`). Das gilt nach der A-2FA- und vor der K-PR-Prüfung aus 2a, mit Test pro Endpunkt.
    - **Dienstfunktionen** (`TeamService.addMember(tx, …)`, `removeMember(tx, …)`, `createTeam(tx, …)`, `deleteTeam(tx, …)`) nehmen einen `tx` und schreiben Audit und Stale selbst, damit der WireCloud-Abgleich (2e) sie wiederverwenden kann.
    - **Sync:** `orgs[].teams[]` mit `{ id, name, kind, isMember, key: null | { keyId, publicKey, stale, grant: null | { envelope }, orgGrant: null | { envelope } } }`. `grant` ist der eigene `TeamKeyGrant` (`member`); `orgGrant` sehen nur Manager mit Org Key.

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'an org manager creates a team with its key; the creator is a team member; with D36 on the org grant is required'
);
test(
	'every org gets exactly one all-members team; it follows joins, removals and leaves; it cannot be renamed, deleted or edited (T-ALL)'
);
test(
	'only org managers add and remove team members; a plain member gets 403 but may leave a custom team'
);
test(
	'the mutating plugin team endpoints (create-team, update-team, remove-team, add-team-member, remove-team-member) answer 403 A-OFF; the reading ones work'
);
test(
	'adding a member with a membership key creates one team_key request; fulfilment by a team member with the team key or an org manager who can open it works; by anyone else 404 KR-NF'
);
test(
	'team_key becomes KR-GONE when the member left the team or the team key id changed'
);
test(
	'removing a member from a team deletes their team key grant, marks the team key stale and the team vaults keyStale with exposedAt'
);
test(
	'the only team key holder cannot leave while others stay and no org wrap exists (T-LK); with an org wrap it works'
);
test(
	'leaving the org removes the member from every team and applies the same rules'
);
test('deleting a team with vault grants is T-VG');
test(
	'sync lists teams with isMember and the own team key grant; orgGrant only for managers with the org key'
);
test('every change writes its audit event with ip; no names in data');
test('team routes need the key proof (K-PR) for changes');
```

- [ ] **Step 2: Rot prüfen.**
- [ ] **Step 3: Migration im Container** (`migrate dev`, danach `prisma generate`; nie `reset`; bei einer Rückfrage SQL über `migrate diff` erzeugen), dann umsetzen.
- [ ] **Step 4: Grün:** Server `npm test`, `test:int`, typecheck, Lint.
- [ ] **Step 5: Commit:** `git commit -s -m "add teams with team keys, the all-members team and team key requests"`

---

### Task 3: Server – Team-Vaults, Zugriffsweg `team`, Org Key neu anlegen, Nacharbeiten aus 2a

**Files:**

- Modify: `src/services/{VaultService, GrantService, ItemService, OrgService, OrgKeyService, SyncService}.ts`, `src/routes/{vaults.route.ts, orgs.route.ts}`, `src/lib/auth.ts`
- Test: `test/integration/{teamAccess, orgRekey}.int.test.ts`, bestehende Suiten grün

**Interfaces:**

- Consumes: Task 2, `reachable()`/`requireAccess` aus 2a.
- Produces:
    - **Zugriffsweg `team`:** in `reachable()` mit der Rangfolge aus den Global Constraints. `VaultDto.via` bekommt den Wert `'team'` und dazu `teamId`.
    - **Grants an Teams:**
        - `POST /api/v1/vaults/:id/grants` nimmt alternativ `{ teamId, role, keyVersion, envelope }` an. Das Team muss zur Org des Vaults gehören und einen Key haben (`T-NK`).
        - `GET …/grants` liefert `granteeType`, `teamId` und `teamName`.
        - Entziehen und Herabstufen folgen der Stale-Tabelle und der Regel „letzter Verwalter“; ein Team-Grant mit `manage` zählt als Verwalter, solange das Team einen Halter hat.
    - **Org Key neu anlegen:**
        - `POST /api/v1/orgs/:orgId/keys/rekey`, nur Org-Manager. Erlaubt, wenn der aktuelle Org Key keinen `OrgKeyGrant` mehr hat (verwaist) oder wenn `stale` gilt und der Aufrufer ihn öffnen kann. Im zweiten Fall ist das die Rotation Schritt 1.
        - Body: `{ keyId: current + 1, publicKey, grants: [{ memberId, envelope }], teamOrgGrants?: [{ teamId, envelope }] }`. `grants` umfasst genau die aktuellen Manager mit Membership Key, sonst `409 RO-SET`. Den Satz liefert `GET …/keys/rekey`.
        - Danach: alte `OrgKeyGrant`s löschen, `stale = false`. Bei D36 an werden alle Org-Vaults `keyStale`, falls der Key verwaist war. Team-Org-Wraps wechseln mit (`teamOrgGrants`) oder werden als `team_org`-Requests angelegt. Audit `orgkey.rotate`.
    - **Nacharbeiten aus 2a (Anhang A, „→ 2b T3“):**
        - **Rennen beim Herabstufen:** `roleChanged` prüft unter dem Org-Lock, ob nach dem Widerruf ein `OrgKeyGrant` der aktuellen `keyId` bleibt, während andere Mitglieder bleiben. Wenn nicht, setzt es die Rolle auf die vorige zurück, behält den Grant, schreibt Audit `member.role.revert` und antwortet `409 O-LK`. Test mit zwei parallelen Herabstufungen.
        - **Schreiben in Org-Vaults:** Item-Änderungen in Org-Vaults (`ItemService` create, update, trash, restore, purge, import) prüfen den Zugriff nach dem Org-Lock erneut mit `tx`.
        - **Grant anlegen:** Prüft `keyVersion` gegen das Ergebnis der erneuten Prüfung in der Transaktion, nicht gegen den Stand vor dem Lock.
        - **Audit bei Austritt:** `releaseAfter` schreibt das Audit-Event `member.remove`/`member.leave` auch dann, wenn das Aufräumen scheitert (`try/finally`).
        - **Fehlertexte:** `K-PR` und `O-LK` in den Fehlertexten der Org-Aufrufe (en, de, Web).

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'a member of a team with the team key reads the team vault via team; without the team key grant or after leaving the team 404'
);
test(
	'a team grant with manage lets team members rename and share the vault; read/write as specified'
);
test('granting to a team of another org or a keyless team: O-NF / T-NK');
test(
	'revoking a team grant marks keyStale and exposedAt; the last manage path rule counts team grants with a holder'
);
test(
	'rekey of an orphaned org key: any org manager may; grants must equal the managers with membership keys (RO-SET); org vaults become keyStale'
);
test(
	'rekey of a stale org key needs the current org key; old org key grants are gone afterwards'
);
test(
	'two concurrent demotions of the last two key holders: one succeeds, the other is reverted with O-LK and the role is back'
);
test(
	'item writes in an org vault re-check access after the org lock (revoked writer gets 404)'
);
test(
	'the rights matrix from 2a extended by team member with/without key and removed team member'
);
```

- [ ] **Step 2: Rot prüfen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün:** Server `npm test`, `test:int`, typecheck, Lint.
- [ ] **Step 5: Commit:** `git commit -s -m "share vaults with teams, rekey orphaned org keys and close the 2a follow-ups"`

---

### Task 4: Server – Vault- und Team-Rotation, Offenlegung

**Files:**

- Create: `src/services/RotationService.ts`, `src/routes/rotation.route.ts`
- Modify:
    - `prisma/schema.prisma` + Migration (Teil 2)
    - `src/services/{ItemService, VaultService, TeamKeyService, SyncService}.ts`, `src/routes/{items.route.ts, vaults.route.ts, teams.route.ts}`
- Test: `test/integration/rotation.int.test.ts`

**Interfaces:**

- Consumes: Task 2 und 3.
- Produces:
    - **Schema:**
        - `Vault`: `rotatingTo Int?`, `rotationBy String?`, `rotationHeartbeatAt DateTime?`, `exposedAt DateTime?`, `rotatedAt DateTime?`
        - `Item`: `editedAt DateTime @default(now())`. Die Migration befüllt es mit `updatedAt`.
    - **Vault-Rotation** (Routen und Regeln aus den Global Constraints):
        - `GET /api/v1/vaults/:id/rotation` liefert `{ fromVersion, toVersion, rotating: null | { by, heartbeatAt }, recipients: [{ granteeType, granteeId, role, publicKey, keyId }], remaining }`. `remaining` zählt die Einträge unter `toVersion`.
        - Dazu `POST …/rotation`, `POST …/rotation/items`, `PUT …/rotation/grants` und `POST …/rotation/complete`.
        - Die Empfänger sind:
            - alle Member-Grants mit dem aktuellen Membership Key des Mitglieds
            - alle Team-Grants mit dem aktuellen Team Key
            - der Org-Grant (bei D36 an) mit dem aktuellen Org Key, der nicht `stale` sein darf, sonst `409 RO-ORD`, weil zuerst der Org Key dran ist
            - bei einem Team-Grant mit `stale` Team Key ebenso `409 RO-ORD` (zuerst das Team)
        - Die Regeln für neue Einträge während der Rotation: Ein neuer Eintrag kommt mit `vaultKeyVersion = toVersion`, sonst `409 RO-VER`.
        - Normales Speichern eines noch nicht rotierten Eintrags bleibt erlaubt, aber nur mit dem neuen Vault Key. Der Client rotiert ihn beim Speichern gleich mit.
    - **Team-Rotation:**
        - `GET /api/v1/teams/:teamId/rotation` liefert die Empfänger: Teammitglieder mit Membership Key, bei D36 den Org Key.
        - `POST /api/v1/teams/:teamId/rotation` mit `{ fromKeyId, toKeyId, publicKey, grants: [...] }` legt den neuen Key an, löscht die alten Grants und setzt `stale = false`.
        - Fehler `RO-SET`, `RO-VER`, `RO-ORD` (Org Key `stale` bei D36).
        - Audit `teamkey.rotate`.
    - **`editedAt`** setzen Anlegen, Speichern, Wiederherstellen einer Version und Import, wie in den Global Constraints.
    - **Offenlegung:**
        - `exposedAt` setzen die Stale-Ereignisse.
        - `DELETE /api/v1/vaults/:id/exposure` (manage) setzt ihn auf `null`, Audit `vault.exposure.clear`.
        - Sync: `vaults[].exposedAt`, `vaults[].rotating`, `items[].editedAt`.
    - **Grenzen:** höchstens 50 Einträge und 4 MiB pro Stapel (`bodyLimit` der Route), Verlauf wie im Import aus 1c.

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'rotation start needs manage, the exact recipient set (RO-SET) and fromVersion = current (RO-VER); a second start is RO-RUN with by and heartbeatAt'
);
test(
	'org grant recipient with a stale org key or a team grant with a stale team key → RO-ORD'
);
test(
	'items batch: per item revision check, conflicts returned, others applied; history re-sealed; editedAt unchanged; revision bumps'
);
test(
	'complete is RO-INC while any item or history entry is on the old version; after complete the old grants are gone and keyStale is false'
);
test('new items during rotation must use toVersion (RO-VER)');
test(
	'takeover after 10 minutes of no heartbeat by another manage client continues the same toVersion; PUT grants fills missing recipients'
);
test(
	'a member removed during rotation: their new grant (if any) is deleted with them, the recipient set shrinks, complete still works'
);
test(
	'200 items rotate in 4 batches within the limits; a 5 MiB batch is refused'
);
test(
	'team rotation replaces the key and its grants; RO-ORD when the org key is stale under D36'
);
test(
	'exposedAt is set by the stale events and cleared by DELETE exposure; editedAt follows only content edits'
);
test(
	'zero knowledge: after a rotation the DB dump holds no plaintext; old vault key cannot open the re-sealed item key'
);
```

- [ ] **Step 2: Rot prüfen.**
- [ ] **Step 3: Migration** (wie Task 2), dann umsetzen.
- [ ] **Step 4: Grün:** Server `npm test`, `test:int`, typecheck, Lint.
- [ ] **Step 5: Commit:** `git commit -s -m "rotate vault and team keys in resumable batches and track exposure"`

---

### Task 5: Web – Team-Store, Schlüsselkette, `team_key`-Bestätigung, Team-Vaults öffnen

**Files:**

- Create: `apps/web/src/lib/teamApi.ts`, `apps/web/src/stores/teams.ts` + Test
- Modify: `apps/web/src/stores/{orgs.ts, items.ts}`, `apps/web/src/crypto/{cryptoApi.ts, crypto.worker.ts}`, `apps/web/src/lib/vaultApi.ts`
- Test: `stores/{teams,orgs,items}.test.ts`

**Interfaces:**

- Consumes: Bindings aus Task 1, Routen aus Task 2 und 3, die Regeln nach Öffnungsweg aus 2a (`VaultKeyRef.orgId`).
- Produces:
    - **`useTeamsStore`:**
        - `teams(orgId)` aus dem Sync, mit Status `ready`, `waiting-team-key`, `needs-team-key` (Org-Manager bei „Alle Mitglieder“ ohne Key).
        - `teamKeyHandle(teamId)`: geöffnet über den eigenen `TeamKeyGrant` (Membership-Handle) oder über `orgGrant` (Org-Handle). Der Public Key wird gegen den Sync geprüft.
        - `createTeam(orgId, name)` erzeugt das Paar, wrappt an den eigenen Membership Key (`publicKeyOf(handle)`) und bei D36 an den Org Key (verifiziert geöffnet).
        - `addMember`, `removeMember`, `leave`.
    - **Öffnungsweg:**
        - `VaultKeyRef` bekommt zusätzlich `teamId`, wenn der Key über ein Team geöffnet wurde.
        - `vault_org` bleibt wie in 2a.
        - `team_key` wird nur erfüllt, wenn der Team Key über die Kette dieser Org geöffnet wurde und `keyId` und Public Key zum Request passen.
        - `team_org` nur mit verifiziertem Org Key derselben Org.
    - **`items.load`** öffnet Team-Vaults über `teamKeyHandle`. Fehlt die Kette, ist das Vault versteckt.
    - **Handles** von Team Keys werden beim Sperren und bei Epochenwechsel freigegeben.

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'team key opened via own grant or via org grant; public key mismatch hides the team'
);
test(
	'createTeam wraps to the own verified membership key and, with D36 on, to the verified org key'
);
test(
	'team_key is fulfilled only with a team key opened through this org and matching keyId/publicKey; a forged request for another org or a private vault is skipped without POST'
);
test(
	'team vaults open via team; a vault labelled as team but opened via user stays private'
);
test('lock releases team key handles');
```

- [ ] **Step 2: Rot prüfen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün:** Web `npm test -- --maxWorkers=2`, typecheck, Lint.
- [ ] **Step 5: Commit:** `git commit -s -m "open team vaults and confirm team keys automatically in the web app"`

---

### Task 6: Web – Rotations-Engine

**Files:**

- Create: `apps/web/src/lib/rotationApi.ts`, `apps/web/src/stores/rotation.ts` + Test
- Modify: `apps/web/src/stores/{items.ts, orgs.ts, teams.ts}`, `apps/web/src/crypto/{cryptoApi.ts, crypto.worker.ts}`

**Interfaces:**

- Consumes: Routen aus Task 3 und 4, `resealItemBlob`, `newSymmetricKey`, `sealItemKey`, `openItemKey`.
- Produces (`useRotationStore`):
    - `run()`: wird nach jedem Sync ausgelöst (über `afterSync`), solange entsperrt. Es läuft höchstens ein Durchgang zur Zeit.
    - Reihenfolge:
        1. stale Org Keys, wo der Client Org-Manager mit Org Key ist
        2. stale Team Keys, wo der Client den Team Key öffnen kann (Teammitglied oder Org-Manager)
        3. Vaults mit `keyStale`, wo der Client `manage` hat
    - Vault-Rotation:
        - Empfänger-Satz holen und jeden Public Key gegen den Sync bzw. die Mitgliederliste prüfen.
        - Neuen Vault Key erzeugen, an alle Empfänger wrappen und den Namen neu verschlüsseln.
        - Start, dann Stapel: Pro Eintrag `openItemKey` (alt), `newSymmetricKey`, `sealItemKey` (neu) und `resealItemBlob` für Daten und jeden Verlaufseintrag.
        - Abschluss.
    - Konflikte: Eintrag neu holen (Sync) und im nächsten Durchgang erneut versuchen.
    - Übernahme bei `RO-RUN` mit Heartbeat älter als 10 Minuten.
    - `progress`: `{ kind, id, done, total } | null`; `lastError`.
    - Beim Sperren hält die Rotation sofort an: Die Stapelgrenze ist der Abbruchpunkt, alle Handles werden freigegeben.
    - Speichert der Nutzer einen noch nicht rotierten Eintrag in einem rotierenden Vault, rotiert der Items-Store ihn mit (neuer Item Key unter `toVersion`).
- Festlegungen:
    - Zwischen den Stapeln gibt es mindestens einen Event-Loop-Tick (`await` auf `setTimeout(0)`).
    - Nie mehr als ein Stapel ist im Speicher.
    - Ein privates Vault (`via: 'user'`) rotiert nie, es hat keine fremden Empfänger.

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'order: stale org key before stale team keys before keyStale vaults; vaults needing them wait (RO-ORD) instead of failing'
);
test(
	'vault rotation wraps the new vault key only to recipients whose public keys match the sync/members list; a manipulated recipient set is refused without POST'
);
test(
	'items are resealed in the worker: no plaintext item reaches JS during rotation (cryptoApi spy: openItem never called)'
);
test(
	'batches of 50 with a tick between; progress counts; lock stops after the current batch and releases handles'
);
test('conflicts are retried after a resync; complete only when remaining is 0');
test(
	'RO-RUN with a fresh heartbeat waits; with a stale heartbeat takes over and fills missing grants'
);
test(
	'a 1000-item fake vault rotates with bounded memory (at most one batch of ciphertext held)'
);
test(
	'saving an unrotated item during rotation writes it under the new version'
);
```

- [ ] **Step 2: Rot prüfen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün:** Web `npm test -- --maxWorkers=2`, typecheck, Lint.
- [ ] **Step 5: Commit:** `git commit -s -m "rotate org, team and vault keys automatically in the background"`

---

### Task 7: Web – Teams verwalten, an Teams teilen, Rotationsstatus, „Nach Austritt ändern“

**Files:**

- Create: `apps/web/src/components/org/{TeamList, TeamView, TeamMembers}.vue`, `apps/web/src/components/vault/RotationStatus.vue` + Tests
- Modify:
    - `apps/web/src/views/{OrgView, HealthView}.vue`
    - `apps/web/src/components/vault/{ShareDialog, Sidebar}.vue`
    - `apps/web/src/stores/health.ts`, `locales/{en,de}.json`

**Interfaces:**

- Consumes: Stores aus Task 5 und 6.
- Produces:
    - **Tab „Teams“** in der Org-Ansicht:
        - Liste mit Status.
        - Org-Manager können Teams anlegen.
        - Pro Team: Mitglieder mit Fingerprint (aus der Team-Mitgliederliste) und Status (bereit, wartet auf Team Key).
        - Hinzufügen und Entfernen (Org-Manager), Verlassen (jedes Mitglied, nicht bei „Alle Mitglieder“).
        - Fehler `T-LK`, `T-ALL`, `T-VG`, `T-MEM` werden verständlich angezeigt.
        - „Alle Mitglieder“ ist sichtbar, aber nicht bearbeitbar.
    - **Teilen-Dialog** zeigt Teams als Empfänger (nur Teams mit Key), mit Rolle; dazu die bestehenden Mitglieder-Grants.
    - **`RotationStatus`:**
        - An Vault, Team und Org erscheint „Rotation läuft (x/y)“ bzw. „Rotation ausstehend“, wenn sie auf den Org Key oder Team Key wartet.
        - In der Seitenleiste ersetzt das den Hinweis „Rotation empfohlen“, sobald eine Rotation läuft.
        - `lastError` mit „Erneut versuchen“.
    - **Bericht (Vault-Health):**
        - Abschnitt „Nach Austritt ändern“: Einträge mit Passwort-Feld in Vaults mit `exposedAt`, deren `editedAt < exposedAt`, gruppiert nach Vault.
        - `manage`-Nutzer können ein Vault als erledigt markieren.
        - Die Zählung bleibt pro Eintrag.
    - Alle Texte in en und de; WireLayer-Komponenten (Lücken in `WIRELAYER-LUECKEN.md`).

- [ ] **Step 1: Failing Tests:** Team-Tab für alle Rollen, „Alle Mitglieder“ gesperrt, Fehlertexte, Teilen an ein Team, Rotationsstatus mit allen Zuständen, Abschnitt im Bericht mit Erledigt-Knopf (nur `manage`).
- [ ] **Step 2: Rot prüfen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün:** Web `npm test -- --maxWorkers=2`, typecheck, Lint, Format.
- [ ] **Step 5: Commit:** `git commit -s -m "manage teams, share with teams and show rotation and exposure in the web app"`

---

### Task 8: E2E, Doku und Gesamtlauf

**Files:**

- Create: `apps/web/e2e/teams.spec.ts`
- Modify: `docs/CLIENT.md`, `BAUPLAN.md` (v0.15, Status 2b), `README.md`, `CHANGELOG.md` (`Unreleased`)

**Interfaces:**

- Consumes: alles aus Task 1 bis 7.
- Produces:
    - **E2E** mit drei Browser-Kontexten (A Owner, B und C Mitglieder) im Container `wirevault_e2e`:
        1. A legt ein Team mit B an und ein Org-Vault mit Eintrag und einem geänderten Verlaufsstand. A gibt das Vault dem Team mit `manage`.
        2. A fügt C hinzu, während A's Client keine Requests erfüllt (wie in 2a über blockierte Routen simuliert). C bekommt den Team Key ohne Klick vom Teammitglied B und liest den Eintrag.
        3. A entfernt C aus dem Team. C verliert den Zugriff sofort. Bei B läuft die Rotation automatisch an (A's Client rotiert in diesem Schritt nicht; Fortschritt sichtbar). Danach ist sie fertig, und das Vault trägt keinen „Rotation empfohlen“-Hinweis mehr.
        4. Der Test prüft über die API, dass die alte Vault-Key-Version keine Grants mehr hat und alle Einträge auf der neuen Version stehen.
        5. Der Bericht zeigt bei A und B „Nach Austritt ändern“ mit dem Eintrag. Nach dem Ändern des Passworts verschwindet er.
    - **`CLIENT.md`** bekommt den Abschnitt „Teams and rotation (2b)“:
        - Schlüsselkette, AAD-Domain, Zugriffsweg `team`, KeyRequests
        - Rotationsprotokoll mit Reihenfolge, Routen, Übernahme und Grenzen
        - Offenlegung, Fehlercodes
        - bekannte Grenzen: Team-Name im Klartext, Rotation schützt nur künftige Änderungen, Übernahme-Zeit
    - **Gesamtlauf** wie in 2a Task 8, mit `free -h` vor E2E, Image und Compose.

- [ ] **Step 1: E2E schreiben, rot prüfen, grün machen.**
- [ ] **Step 2: Doku.**
- [ ] **Step 3: Gesamtlauf.**
- [ ] **Step 4: Commit:** `git commit -s -m "test teams and rotation end to end and document the protocol"`

---

## Rulings in diesem Plan (zur Prüfung)

| #   | Entscheidung                                                                                                     | Warum                                                                                                                                                                          | Kosten, falls falsch                                   |
| --- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| P1  | **Teams in den Plugin-Tabellen, Änderungen nur über eigene Routen**; ändernde Plugin-Endpunkte gesperrt          | Gleiches Datenmodell wie WireTerm und der WireCloud-Abgleich (2e, VERTRAG 8.3); Änderungen bleiben transaktional, weil Plugin-Hooks ohne Transaktion und Request arbeiten (2a) | Plugin-Endpunkte freigeben und Hooks schreiben         |
| P2  | **Keine Team-Rollen; Teams verwalten Org-Owner und -Admins; bestätigen dürfen alle Teammitglieder mit Team Key** | WireCloud kennt keine Team-Rollen (F5); Bestätigen durch Teammitglieder geht schnell und in beiden Modi gleich (VERTRAG 8.4)                                                   | Team-Verwalter als lokale Rolle nachrüsten             |
| P3  | **Team Key bei D36 zusätzlich am Org Key**                                                                       | Admins können immer bestätigen und rotieren; kein Team geht verloren, wenn alle Mitglieder gehen                                                                               | Org-Wrap entfernen (dann `T-LK` häufiger)              |
| P4  | **Rotation N → N+1 mit alten Grants bis zum Abschluss**                                                          | Wiederaufnehmbar, kein Eintrag wird unlesbar, der Entfernte hat seine Grants schon verloren                                                                                    | Mehr Speicher während der Rotation                     |
| P5  | **Neuverschlüsseln im Worker ohne Klartext in JS** (`resealItemBlob`)                                            | Weniger Klartext im Hauptthread, schneller                                                                                                                                     | Eine Kernfunktion mehr                                 |
| P6  | **Übernahme nach 10 Minuten ohne Heartbeat**                                                                     | Ein geschlossener Tab blockiert nicht dauerhaft; 10 Minuten reichen für jeden Stapel                                                                                           | Wert anpassen                                          |
| P7  | **„Nach Austritt ändern“ über `exposedAt` und `editedAt`**                                                       | Kein Klartext am Server, keine Feldhistorie nötig; ein Eintrag verschwindet, sobald er bearbeitet wurde                                                                        | Auch Änderungen anderer Felder lassen ihn verschwinden |
| P8  | **Org-Rotation markiert bei D36 alle Org-Vaults**                                                                | Wer den Org Key hatte, konnte alle Org-Vault-Keys öffnen                                                                                                                       | Viele Rotationen nach dem Entfernen eines Admins       |

---

## Anhang A: Offene kleine Punkte aus 2a

Aus dem Protokoll von 2a. „→ 2b T3“ heißt: in diesem Plan erledigt. Die Punkte aus 1d stehen weiter in Anhang A des [2a-Plans](2026-12-09-phase-2a-organisationen.md).

- **Rennen beim Herabstufen der letzten beiden Schlüssel-Halter** → 2b T3.
- **Org Key ohne Halter** nach einem Austritt während der ersten Schlüssel-Erzeugung → 2b T3 (`rekey`).
- **Schreiben in Org-Vaults ohne erneute Prüfung nach dem Lock** → 2b T3.
- **Grant anlegen prüft `keyVersion` gegen den Stand vor dem Lock** → 2b T3.
- **`releaseAfter` verliert das Audit-Event bei einem Fehler** → 2b T3.
- **Kein Text für `K-PR` in den Org-Fehlern** → 2b T3.
- **Server:**
    - Die Allowlist der lesenden Org-Endpunkte muss bei jedem better-auth-Update neu geprüft werden (Hinweis in `docs/releasing.md` oder Dependabot-Gruppe).
    - Ungültige KeyRequests bleiben in der Tabelle, bis sie wieder genutzt werden.
    - Beim Austritt wird die Prüfung auf den letzten Owner doppelt gemacht (Rennen, wiederherstellbar).
    - Ist D36 aus, setzt das kein `keyStale`.
    - `member.role.update` wird auch ohne Rollenwechsel geschrieben.
    - Löschen der Org und Anlegen eines Vaults laufen nicht atomar.
    - Testhelfer sind doppelt.
    - `PATCH`/`DELETE` auf Grants antworten ohne Body.
    - `pendingKeyRequests` zählt den eigenen Request mit.
- **Web:**
    - Gleichzeitige Loads können ein Vault bis zum nächsten Laden unlesbar machen.
    - Eine doppelte Vault-ID im Sync kann ein Vault verstecken.
    - Die Rollenprüfung nutzt die Rolle aus dem DTO.
    - Das Audit-Log zeigt rohe IDs.
    - Die Checkbox zeigt während `ReauthPrompt` noch den alten Stand.
    - Es gibt `<table>` statt `DataTable`.
    - `ImportWizard` setzt `picked` nicht zurück.
    - Unlesbare Einträge im Papierkorb in Vaults ohne Schreibrecht lassen sich nicht löschen.
- **Kern:**
    - Die Domain-Vermischung ist nur in einer Richtung getestet; das holt 2b T1 für die Team-Domain nach.
    - Der wasm-Negativtest prüft nur `member_id`.
    - Ein Hinweis zur Erzeugung der Vektoren fehlt.
    - `u32` in wasm wird bei falschen JS-Zahlen umgedeutet.
- **Doku und Lauf:**
    - Der `REVISION`-Label des Images ist der Eltern-Commit.
    - Ein Firefox-Test ist wacklig (`account.spec:83`).
