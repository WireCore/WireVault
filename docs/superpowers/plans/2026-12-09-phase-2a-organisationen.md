# WireVault Phase 2a (Organisationen) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nutzer legen Organisationen an, laden Mitglieder ein (auch Personen ohne Konto) und teilen Org-Vaults mit einzelnen Mitgliedern (lesen, schreiben, verwalten). Jede Mitgliedschaft hat ein eigenes Schlüsselpaar (D35). Jede Organisation hat einen Org Key, über den Owner und Admins alle Org-Vaults sehen, pro Org abschaltbar (D36). Neue Admins bekommen den Org Key automatisch vom nächsten geöffneten Admin-Client. Fingerprints, ein Audit-Log pro Organisation und Mails an Admins machen sichtbar, wem vertraut wird (D38). Wer entfernt wird, verliert sofort den Zugriff. Die betroffenen Schlüssel werden als „Rotation empfohlen“ markiert; die Rotation selbst kommt in 2b.

**Architecture:**

- **Organisationen, Mitglieder, Einladungen** kommen vom better-auth-Plugin `organization`, wie bei WireTerm-Server. Teams bleiben in 2a aus; 2b schaltet sie ein.
- **Schlüssel** (alles im Client, der Server speichert nur Public Keys und Wraps):
    - **Membership Key:** X25519-Paar pro Mitgliedschaft. Der private Teil ist an den öffentlichen User Key gewrappt.
    - **Org Key:** X25519-Paar pro Organisation. Der private Teil ist an die Membership Keys der Owner und Admins gewrappt (`OrgKeyGrant`).
    - **Org-Vaults:** Der Vault Key ist an die Membership Keys der berechtigten Mitglieder gewrappt (`VaultGrant`, `granteeType = 'member'`) und, wenn D36 an ist, zusätzlich an den Org Key (`granteeType = 'org'`).
- **Kette beim Öffnen:**
    - Privat: User Key → Vault Key.
    - Org-Vault: User Key → Membership Key → Vault Key.
    - Als Admin über D36: User Key → Membership Key → Org Key → Vault Key.
- **Automatische Bestätigung (6.4):** Der Server legt `KeyRequest`s an, etwa „Org Key an neuen Admin“ oder „Vault Key an den Org Key“. Jeder geöffnete berechtigte Client arbeitet sie ohne Dialog ab: beim Entsperren, nach jedem Sync und alle 5 Minuten.
- **Zugriff** prüft der Server über alle drei Wege (`user`, `member`, `org`). Ohne einen davon gilt weiter `404 VA-NF`.

**Tech Stack:**

- wie 1d
- neu am Server: das better-auth-Plugin `organization` aus `better-auth/plugins` (Version wie `better-auth`, 1.7.30). Die Tabellen hält das Plugin selbst, wie bei WireTerm-Server.
- keine neue Bibliothek in Kern und Web

**Spec:**

- [BAUPLAN.md](../../../BAUPLAN.md) v0.13, vor allem:
    - 2: D21 (nur Vorbereitung), D35, D36, D38, D39, D40
    - 6.2 (Schlüsselhierarchie), 6.3, 6.4 (ohne Teams)
    - 7 (Datenmodell)
    - 8.3 (Audit-Log)
    - 8.6
    - 13
    - Phase 2 in 12
- Deine Antworten vom 2026-12-09:
    - Phase 2 in fünf Teilplänen 2a bis 2e
    - jeder Nutzer darf Organisationen anlegen
    - eine Org-Einladung gilt auch als Registrierung
- Protokoll und bekannte Grenzen in [docs/CLIENT.md](../../CLIENT.md).

**Aufteilung von Phase 2:**

- **2a (dieser Plan):** Organisationen, Membership Keys, Org Key, Org-Vaults mit Rechten pro Mitglied, D36, automatische Bestätigung für den Org Key, Audit-Log, Mails an Admins
- **2b:** Teams, Team Keys, Team „Alle Mitglieder“, automatische Bestätigung für Team Keys, vollständige Rotation beim Austritt (Vault-, Item- und Org-Keys), Liste „Rotation empfohlen“
- **2c:** Account-Recovery durch Org-Admins (D21), Rotation des User Keys, schlanker Provisioner (`crates/cli`, Image `wirecore/wirevault-cli`, D37)
- **2d:** eigene Typen für User und Organisationen, Collections (`ItemOrgMeta`), Geräte- und Session-Übersicht
- **2e:** `AUTH_MODE=wirecloud` mit Events, Limits und den Tickets für das WireCloud-Repo

**Nicht in 2a:**

- Teams, Team Keys und „Alle Mitglieder“: 2b.
- Rotation:
    - Die Rotation selbst (neue Vault-, Item- und Org-Keys, neu verschlüsselter Verlauf) kommt in 2b.
    - 2a markiert nur (`keyStale`, `OrgKey.stale`) und zeigt „Rotation empfohlen“.
- Account-Recovery (D21), Recovery-Wraps des Membership Keys, Provisioner und Service-Konten: 2c.
- Org-Vorlagen, Collections, Geräte-Übersicht: 2d.
- WireCloud: 2e.
- Einträge zwischen Vaults verschieben (privat ↔ Org): BAUPLAN 8.6 „N“. Importieren in ein Org-Vault geht über die vorhandene Import-Route.
- Private Vaults teilen: Ein privates Vault bleibt privat. Geteilt wird über Org-Vaults; Einzelfreigaben kommen in Phase 6.
- Signierte Schlüssel und Key Transparency: später (D38).

## Global Constraints

Alle Global Constraints aus Phase 0 bis 1d gelten weiter: [Phase 0](2026-12-09-phase-0.md), [1a](2026-12-09-phase-1a-fundament.md), [1b](2026-12-09-phase-1b-vault-eintraege.md), [1c](2026-12-09-phase-1c-sicherheit-datenaustausch.md) und [1d](2026-12-09-phase-1d-release-selfhosting.md), jeweils der Abschnitt „Global Constraints“.

Dazu gehören:

- Docker-only, Node 26, Prettier, LF, englische Kommentare und englische Doku im Repo (Ausnahme: `BAUPLAN.md` ist deutsch)
- Zero-Knowledge, Fehlercodes, `git commit -s`, wenig RAM (Agents nacheinander, vitest `--maxWorkers=2`, Playwright `workers: 1`)
- **nie `vitest … -w`**
- Playwright und `prisma migrate reset` nie gegen die Dev-Datenbank
- Nichts veröffentlichen: kein Push, kein Tag, kein `docker login` oder `docker push`
- Änderungen am Kern brauchen Testvektoren; `crates/core` bleibt plattformneutral
- Lücken in WireLayer gehen in `WIRELAYER-LUECKEN.md` (lokal)

Neu oder präzisiert:

- **Rollen:**
    - Org-Rollen sind die des Plugins: `owner`, `admin`, `member`.
    - Vault-Rollen bleiben `read`, `write` und `manage`.
    - Rollen prüft immer der Server. Der Client zeigt sie nur an.
- **Organisation anlegen:**
    - Jeder angemeldete Nutzer darf das (Plugin-Standard, ohne `organizationLimit`). Er wird `owner`. Sein Client legt direkt danach die Org Keys an (Task 5). Bricht das ab, holt es der nächste entsperrte Client eines Owners oder Admins nach.
    - Der Name ist Klartext beim Server (Plugin-Feld). Das steht als bekannte Grenze in `CLIENT.md`. Vault-Namen bleiben verschlüsselt.
- **Einladungen:**
    - Rolle `admin` oder `member`. `owner` wird man nur per Rollenwechsel durch einen Owner.
    - Ablauf nach 7 Tagen (`invitationExpiresIn: 604800`).
    - Der Link heißt `${PUBLIC_URL}/invite/org/<invitationId>`.
    - Mit SMTP geht eine Mail `organisation-invitation` (en, de) raus. Ohne SMTP zeigt die Oberfläche den Link zum Kopieren (D40).
    - **Eine offene Einladung gilt als Registrierung:**
        - Im Sign-up-Body steht `orgInvitationId`.
        - Die Registrierung ist dann auch bei `REGISTRATION=invite` erlaubt, wenn die Einladung `pending`, nicht abgelaufen und an genau diese E-Mail gerichtet ist (Vergleich ohne Groß/Klein).
        - Sonst gilt `403 I-IV` bzw. `403 I-EM`.
        - Die Einladung wird dabei nicht angenommen. Das Annehmen passiert danach mit Schlüsseln im Client (Task 6).
- **Schlüssel:**
    - Membership Key und Org Key haben in 2a immer `keyId = 1`.
    - AAD-Domains, kodiert wie in `crypto/aad.rs`:
        - `wirevault/membership-key/v1` mit den Feldern `user_id`, `org_id` und `key_id` (u32 BE). Das ist der private Membership Key, gewrappt an den User Key.
        - `wirevault/org-key/v1` mit den Feldern `org_id`, `key_id` (u32 BE) und `member_id`. Das ist der private Org Key, gewrappt an einen Membership Key.
        - Vault Keys behalten `wirevault/vault-key/v1`, egal an wen sie gewrappt sind. Der Empfänger steckt schon in der HKDF-Info des Wraps.
    - Die Wraps nutzen weiter `wv1.x25519-xc20p` (`wrap_key`). Es gibt kein neues Format.
    - Ein Client wrappt Vault Keys nur an Public Keys aus der Sync-Antwort bzw. der Mitgliederliste, nie an selbst eingegebene Werte.
- **Fingerprint:**
    - `SHA-256("wirevault/fingerprint/v1" || 0x00 || public_key)`, davon die ersten 16 Bytes als Hex in Kleinbuchstaben, 8 Gruppen à 4 Zeichen mit Leerzeichen dazwischen (`a1b2 c3d4 …`).
    - Angezeigt wird er für den Org Key (beim Beitritt und in den Einstellungen) und für den Membership Key jedes Mitglieds (Mitgliederliste).
- **D36 (Admins sehen alle Org-Vaults):**
    - Die Einstellung `adminsSeeAllVaults` ist standardmäßig an.
    - Ist sie an, braucht jedes Org-Vault einen Grant `granteeType = 'org'`, `granteeId = <orgId>`, `role = 'manage'`. Owner und Admins mit `OrgKeyGrant` haben darüber `manage`.
    - Abschalten löscht alle Org-Grants der Organisation.
    - Einschalten legt pro Org-Vault ohne Org-Grant einen `KeyRequest` vom Typ `vault_org` an.
    - Ist sie aus, muss jedes Org-Vault mindestens einen Grant `member` mit `manage` behalten (Regel „letzter Verwalter“, `409 O-LM`).
- **KeyRequest:**
    - Typen:
        - `org_key`: Org Key an den Membership Key eines Owners oder Admins
        - `vault_org`: Vault Key an den Org Key
    - Ihn legt nur der Server an, nie ein Client.
    - Wer ihn erfüllt:
        - `org_key`: ein Owner oder Admin mit `OrgKeyGrant`
        - `vault_org`: ein Mitglied mit `manage` am Vault oder ein Admin mit Org-Grant
    - Ist er nicht mehr gültig, gibt es `409 KR-GONE` und der Server löscht ihn. Ungültig heißt: andere Rolle, anderer Membership Key, Mitglied weg, Policy aus oder Vault weg.
    - Der Client arbeitet höchstens 50 pro Durchgang ab.
- **Entfernen, Austreten, Herabstufen:**
    - **Entfernen oder Austreten** löscht sofort:
        - den Membership Key
        - alle Vault-Grants `member` dieser Mitgliedschaft
        - ihren `OrgKeyGrant`
        - ihre offenen `KeyRequest`s

        Jedes Vault, an dem sie einen Grant hatte, bekommt `keyStale = true`. Hatte sie einen `OrgKeyGrant`, bekommt der Org Key `stale = true`.

    - **Herabstufen** von `owner` oder `admin` auf `member` löscht den `OrgKeyGrant` und setzt `OrgKey.stale = true`.
    - Eine Organisation lässt sich nur löschen, wenn sie keine Vaults mehr hat (`409 O-VE`).
- **Audit-Log:**
    - Tabelle `AuditEvent` mit den Spalten `id`, `orgId`, `actorUserId`, `action`, `targetType`, `targetId`, `data` (JSON ohne Geheimnisse, Envelopes oder Namen von Vaults), `ip`, `userAgent` (gekürzt auf 255) und `createdAt`.
    - Geschrieben wird in derselben Transaktion wie die Änderung.
    - Aktionen:
        - Org: `org.create`, `org.delete`, `org.keys.create`, `org.policy.update`
        - Mitglieder: `member.invite`, `member.invite.cancel`, `member.join`, `member.role.update`, `member.remove`, `member.leave`, `member.key.create`
        - Org-Key-Grants: `orgkey.grant`, `orgkey.revoke`
        - Vaults: `vault.create`, `vault.delete`, `vault.grant`, `vault.grant.update`, `vault.grant.revoke`
        - KeyRequests: `keyrequest.fulfill`
    - Lesen dürfen nur Owner und Admins: `GET /api/v1/orgs/:orgId/audit?before=<id>&limit=<1..100, Standard 50>`, neueste zuerst.
- **Mails an Admins (D38):**
    - Wird ein `org_key`-Request erfüllt, bekommen alle Owner und Admins der Org außer dem Erfüller die Mail `org-key-granted` (en, de). Sie nennt das Mitglied, seinen Fingerprint und den Erfüller.
    - Ohne SMTP geht keine Mail raus; das Audit-Log genügt.
- **Fehlercodes** (neu, in `ErrorCodes`):
    - `O-NF`: Organisation unbekannt oder kein Mitglied (immer `404`, verrät nichts)
    - `O-NK`: Org ohne Keys (`409`)
    - `O-KE`: Keys existieren schon (`409`)
    - `O-LM`: letzter Verwalter (`409`)
    - `O-VE`: Org hat noch Vaults (`409`)
    - `M-NK`: Mitglied ohne Membership Key (`409`)
    - `M-KE`: Membership Key existiert schon (`409`)
    - `G-EX`: Grant existiert schon (`409`)
    - `G-NF`: Grant unbekannt (`404`)
    - `KR-NF`: Request unbekannt oder nicht erfüllbar (`404`)
    - `KR-GONE`: Request ungültig geworden (`409`)
- **Wartende Mitglieder:**
    - Ein Mitglied ohne Membership Key ist „wartend: Schlüssel fehlen“. Sein eigener Client legt den Key beim nächsten Entsperren an.
    - Ein Admin ohne `OrgKeyGrant` ist „wartend: Freigabe durch einen Admin“.
    - Die Oberfläche sagt das ehrlich: „Zugriff wird freigegeben, sobald ein Admin online ist.“

## Review Focus

1. **Ein entferntes Mitglied:**
    - Danach liefern alle Routen zu Vaults, Items, Grants, Audit und KeyRequests der Org `404`, auch mit noch offener Sitzung.
    - Der nächste Sync enthält weder die Org noch ihre Vaults.
    - Die Vaults tragen `keyStale`.
    - Austreten verhält sich genauso.
    - → Int-Tests in Task 3 und 4, E2E in Task 8.
2. **Ein Client, der mehr will, als er darf:**
    - Ein `member` mit `write` vergibt Grants.
    - Jemand vergibt einen Grant an ein Mitglied einer anderen Org oder an eine erfundene ID.
    - Ein `member` liest das Audit-Log.
    - Ein Admin der Org A handelt in Org B.
    - Ein `member` erfüllt einen `org_key`-Request.
    - Jemand legt für ein anderes Mitglied einen Membership Key an.

    Erwartet sind `404` bzw. `403`, und es ändert sich nichts. → Rechte-Matrix als Int-Test in Task 4.

3. **Beförderung, während kein Admin online ist:**
    - Das Mitglied ist „wartend“, und der nächste entsperrte Admin-Client erfüllt den Request ohne Klick.
    - Wird es vorher wieder herabgestuft, ist der Request ungültig (`KR-GONE`) und wird nie erfüllt.
    - → Int-Test in Task 3, Store-Test in Task 5, E2E in Task 8.
4. **D36 aus, und der letzte Verwalter geht:** Austreten, Entfernen, Herabstufen des letzten `manage`-Grants und das Abschalten von D36 bei einem Vault ohne Mitglied mit `manage` ergeben `409 O-LM`. Nichts verwaist. → Int-Tests in Task 3 und 4.
5. **Registrierung über eine Org-Einladung:**
    - Fehlerfälle: falsche E-Mail (`I-EM`), abgelaufene oder zurückgezogene Einladung (`I-IV`).
    - Bei `REGISTRATION=invite` ohne Einladung gilt weiter `I-RQ`.
    - Nach dem Annehmen öffnet dieselbe Einladung keine zweite Registrierung.
    - Der erste Account der Instanz wird weiter Instanz-Admin.
    - → Int-Tests in Task 2, E2E in Task 8.

---

## Dateistruktur nach Phase 2a (neu oder geändert)

```
crates/core/src/{crypto/{aad.rs, org.rs, mod.rs}, lib.rs}, crates/core/tests/org.rs, crates/core/tests/vectors/org.json
crates/core-wasm/src/{org.rs, lib.rs}, packages/core-wasm/test/org.test.ts
apps/server/prisma/{schema.prisma, migrations/…_organizations}
apps/server/src/lib/{auth.ts, mails.ts}, apps/server/src/templates/mail/{organisation-invitation, org-key-granted}/{en,de}.njk
apps/server/src/services/{OrgService, OrgKeyService, KeyRequestService, AuditService, VaultService, GrantService, SyncService, InstanceService}.ts
apps/server/src/routes/{orgs.route.ts, keyRequests.route.ts, vaults.route.ts, auth.route.ts}, apps/server/src/utils/{ErrorCodes.ts, dto.ts}
apps/server/test/{routes/orgs.route.test.ts, …, integration/{orgs, orgVaults, orgAccess}.int.test.ts}
apps/web/src/{lib/{orgApi.ts, vaultApi.ts, authClient.ts}, stores/{orgs.ts, items.ts, vault.ts}, crypto/{cryptoApi.ts, crypto.worker.ts}}
apps/web/src/views/{OrgsView.vue, OrgView.vue, OrgInviteView.vue, RegisterView.vue, VaultView.vue}, apps/web/src/components/{org/…, vault/{Sidebar, ShareDialog, ItemEditor}.vue}, apps/web/src/{router.ts, locales/{en,de}.json}
apps/web/e2e/orgs.spec.ts
docs/CLIENT.md, BAUPLAN.md
```

---

### Task 1: Kern und `core-wasm` – Membership Key, Org Key, Fingerprint

**Files:**

- Create: `crates/core/src/crypto/org.rs`, `crates/core/tests/org.rs`, `crates/core/tests/vectors/org.json`, `crates/core-wasm/src/org.rs`, `packages/core-wasm/test/org.test.ts`
- Modify: `crates/core/src/crypto/{aad.rs, mod.rs}`, `crates/core-wasm/src/lib.rs`

**Interfaces:**

- Consumes: `wrap_key`, `unwrap_key`, `generate_key_pair`, `public_key_of` (`crypto/wrap.rs`), `handles` in `core-wasm`.
- Produces (Kern):
    - `aad::membership_key(user_id: &str, org_id: &str, key_id: u32) -> Vec<u8>`
    - `aad::org_key(org_id: &str, key_id: u32, member_id: &str) -> Vec<u8>`
    - `org::wrap_membership_key(private: &[u8; 32], user_public: &[u8; 32], user_id, org_id, key_id) -> Result<String, CoreError>` und `org::unwrap_membership_key(envelope, user_private, user_id, org_id, key_id) -> Result<Secret32, CoreError>`
    - `org::wrap_org_key(private, member_public, org_id, key_id, member_id) -> Result<String, CoreError>` und `org::unwrap_org_key(envelope, member_private, org_id, key_id, member_id) -> Result<Secret32, CoreError>`
    - `org::fingerprint(public: &[u8; 32]) -> String`
- Produces (`core-wasm`, alle Schlüssel als Handles, nie als Bytes):
    - `newKeyPair(): { handle: number, publicKey: Uint8Array }`
    - `wrapMembershipKey(membershipHandle, userPublicKey, userId, orgId, keyId): string`
    - `unwrapMembershipKey(accountHandle, envelope, userId, orgId, keyId): number`
    - `wrapOrgKey(orgHandle, memberPublicKey, orgId, keyId, memberId): string`
    - `unwrapOrgKey(membershipHandle, envelope, orgId, keyId, memberId): number`
    - `fingerprint(publicKey: Uint8Array): string`
    - `wrapVaultKey` und `unwrapVaultKey` gibt es schon. Sie nehmen jeden Handle; ein Membership- oder Org-Handle funktioniert ohne Änderung.

- [ ] **Step 1: Failing Tests im Kern:**

```rust
#[test] fn aad_membership_key_encoding() // hex vector, wie aad_item_blob_encoding
#[test] fn aad_org_key_encoding()
#[test] fn membership_key_round_trip_and_wrong_aad_fails() // anderer user_id / org_id / key_id → DecryptFailed
#[test] fn org_key_round_trip_and_wrong_member_fails()
#[test] fn fingerprint_vector() // feste Public Keys aus vectors/org.json → feste Strings, Format ^([0-9a-f]{4} ){7}[0-9a-f]{4}$
#[test] fn vectors_org_json() // wrap_with mit festen eph/nonce → envelope aus org.json, wie die 1b-Vektoren
```

- [ ] **Step 2: Rot prüfen:** `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test -p wirevault-core --test org'` → FAIL.
- [ ] **Step 3: Umsetzen.** Die Vektoren in `org.json` erzeugt `testing.rs` (`wrap_with`) mit festen Schlüsseln, wie bei den 1b-Vektoren.
- [ ] **Step 4: `core-wasm`-Bindings und Test** `packages/core-wasm/test/org.test.ts`:
    - Rundweg User → Membership → Org → Vault Key mit Handles.
    - `fingerprint` gleich dem Rust-Vektor.
    - Falsche IDs ergeben einen Fehler.
    - Nach `lockAll()` sind alle Handles ungültig.
- [ ] **Step 5: Grün:** `cargo test --workspace`, WASM-Build, `npm test -w @wirevault/core-wasm`, `cargo build -p wirevault-core --target aarch64-linux-android` (falls das Target im Image ist, sonst `cargo check` wie in der CI).
- [ ] **Step 6: Commit:** `git commit -s -m "add membership and organisation keys and key fingerprints to the core"`

---

### Task 2: Server – Schema, better-auth `organization`, Registrierung per Org-Einladung, Audit-Dienst

**Files:**

- Modify:
    - `apps/server/prisma/schema.prisma` + Migration `organizations`
    - `src/lib/auth.ts`, `src/services/InstanceService.ts`, `src/routes/auth.route.ts`
    - `src/lib/mails.ts`, `src/utils/ErrorCodes.ts`
- Create:
    - `src/services/AuditService.ts`
    - `src/templates/mail/organisation-invitation/{en,de}.njk`
- Test: `test/integration/orgs.int.test.ts` (Registrierung, Plugin-Grundlagen), `test/services/AuditService.test.ts`

**Interfaces:**

- Consumes: better-auth-Setup und `registrationScope`/`precheck`/`decideRole` aus 1a; `sendTemplatedMail`.
- Produces:
    - **Plugin-Tabellen** `Organization`, `Member`, `Invitation` und `Session.activeOrganizationId`, so wie better-auth 1.7.30 sie erwartet (Vorbild: `../WireTerm/WireTerm-Server/prisma/schema.prisma`, ohne die WireTerm-Felder). Teams bleiben aus: `teams: { enabled: false }`.
    - **Eigene Tabellen** (Kurzform, eine Zeile pro Modell):

        ```prisma
        model MembershipKey { memberId String @id; member Member @relation(… onDelete: Cascade); orgId String; userId String; keyId Int; publicKey Bytes @db.Binary(32); privateWrap String @db.Text; createdAt DateTime @default(now()); @@index([orgId]) @@index([userId]) }
        model OrgKey { orgId String @id; org Organization @relation(… onDelete: Cascade); keyId Int; publicKey Bytes @db.Binary(32); stale Boolean @default(false); adminsSeeAllVaults Boolean @default(true); createdAt DateTime @default(now()) }
        model OrgKeyGrant { id String @id @default(uuid()); orgId String; memberId String; keyId Int; envelope String @db.Text; createdAt DateTime @default(now()); @@unique([orgId, memberId, keyId]) @@index([memberId]) }
        model KeyRequest { id String @id @default(uuid()); orgId String; kind String @db.VarChar(16); memberId String?; vaultId String? @db.Char(36); keyId Int; createdAt DateTime @default(now()); @@unique([kind, orgId, memberId, vaultId, keyId]) @@index([orgId]) }
        model AuditEvent { id String @id @default(uuid()); orgId String?; actorUserId String?; action String @db.VarChar(48); targetType String? @db.VarChar(16); targetId String?; data Json?; ip String? @db.VarChar(64); userAgent String? @db.VarChar(255); createdAt DateTime @default(now()); @@index([orgId, createdAt]) }
        ```

        `Vault` bekommt `ownerOrgId String?` (Relation zu `Organization`, `onDelete: Restrict`), `keyStale Boolean @default(false)` und `@@index([ownerOrgId])`. Es gibt keine Kaskade von `Member` auf `VaultGrant`, weil `granteeId` polymorph ist; das Aufräumen macht Task 3 in den Hooks.

        Die Feldnamen oben sind verbindlich. Relationen und `onDelete` passt der Implementer an die Plugin-Tabellen an.

    - `AuditService.record(tx, { orgId, actorUserId, action, targetType?, targetId?, data?, request? })`. `ip` und `userAgent` kommen aus dem Fastify-Request.
    - **Registrierung:**
        - `precheck(inviteToken, orgInvitationId, email)` und `decideRole(email, inviteToken, tx, orgInvitationId?)` akzeptieren eine offene Org-Einladung (siehe Global Constraints).
        - `auth.route.ts` liest `orgInvitationId` aus dem Sign-up-Body.
        - Die Org-Einladung wird **nicht** verbraucht.
    - **Plugin-Optionen:**
        - `invitationExpiresIn: 604800`
        - `sendInvitationEmail` schickt `organisation-invitation` mit dem Link aus den Global Constraints
        - `organizationHooks.afterCreateOrganization` → Audit `org.create`; die Hooks aus Task 3 kommen dort dazu
        - Einladungen mit Rolle `owner` werden abgelehnt (`beforeCreateInvitation`, `400 V-IP`).
    - Der Rest der better-auth-Routen unter `/api/auth/organization/*` bleibt wie vom Plugin. Die 1c-Hooks (Pflicht-2FA, gesperrte Endpunkte) gelten für sie unverändert.

- [ ] **Step 1: Failing Tests:**

```ts
test('any user with keys can create an organisation and becomes owner');
test(
	'sign-up with a pending org invitation for the same email succeeds while REGISTRATION=invite'
);
test('sign-up with an org invitation for another email is 403 I-EM');
test('sign-up with an expired or cancelled org invitation is 403 I-IV');
test('sign-up without any invitation under REGISTRATION=invite stays 403 I-RQ');
test(
	'the org invitation is still pending after sign-up and can be accepted once'
);
test(
	'the first account of an empty instance still becomes instance admin even with an org invitation id'
);
test('an invitation with role owner is refused');
test(
	'an invitation mail is sent with SMTP and contains /invite/org/<id>; without SMTP nothing is sent and the call succeeds'
);
test(
	'AuditService.record writes in the given transaction and never stores fields named envelope, privateWrap or name'
);
```

- [ ] **Step 2: Rot prüfen.** Unit-Tests (`npm test`) und Int-Tests (`npm run test:int`, Datenbank `wirevault_test`).
- [ ] **Step 3: Migration im Container** (`npx prisma migrate dev --name organizations`, nie `reset` gegen die Dev-Datenbank), danach umsetzen.
- [ ] **Step 4: Grün:** Server `npm test`, `test:int`, typecheck, Lint.
- [ ] **Step 5: Commit:** `git commit -s -m "add organisations, the audit log and sign-up through an organisation invitation"`

---

### Task 3: Server – Org Key, Membership Keys, KeyRequests, Policy, Mitglieder-Lebenszyklus

**Files:**

- Create:
    - `src/services/{OrgService, OrgKeyService, KeyRequestService}.ts`
    - `src/routes/{orgs.route.ts, keyRequests.route.ts}`
    - `src/templates/mail/org-key-granted/{en,de}.njk`
- Modify: `src/lib/auth.ts` (`organizationHooks`), `src/lib/mails.ts`, `src/utils/dto.ts`
- Test: `test/routes/orgs.route.test.ts`, `test/integration/orgKeys.int.test.ts`

**Interfaces:**

- Consumes: Schema und `AuditService` aus Task 2; `requireUnlockedUser`, `requireFreshUser` aus `AuthService`.
- Produces (alle Routen brauchen `requireUnlockedUser`):
    - `PUT /api/v1/orgs/:orgId/keys`:
        - Nur Owner oder Admin, einmalig.
        - Body: `{ keyId: 1, publicKey, membership: { publicKey, privateWrap }, grant: { envelope } }`. Base64 wie `toBase64`, Envelopes über das Schema `wrapped`.
        - Legt `OrgKey`, den eigenen `MembershipKey` (falls er fehlt; sonst muss `membership` fehlen) und den eigenen `OrgKeyGrant` an.
        - Antworten: `201`, `409 O-KE` wenn Keys existieren, `409 M-KE` wenn ein Membership Key mitgeschickt wird, obwohl einer existiert.
        - Danach legt der Server `org_key`-Requests für alle anderen Owner und Admins mit Membership Key an.
    - `PUT /api/v1/orgs/:orgId/membership-key`:
        - Nur der Aufrufer für sich selbst. Body: `{ keyId: 1, publicKey, privateWrap }`.
        - Antworten: `201` oder `409 M-KE`.
        - Ist der Aufrufer Owner oder Admin und hat die Org Keys, entsteht ein `org_key`-Request.
    - `GET /api/v1/orgs/:orgId/members` (jedes Mitglied):
        - `[{ memberId, userId, name, email, role, joinedAt, key: null | { keyId, publicKey } , orgKeyGranted: boolean }]`.
        - `orgKeyGranted` sieht nur ein Owner oder Admin, sonst ist es `false`.
    - `GET /api/v1/orgs/:orgId/invitations` (nur Owner und Admins): `[{ id, email, role, status, expiresAt, link }]`. `link` ist der Einladungslink für den Fall ohne SMTP. Anlegen und Zurückziehen bleiben beim Plugin.
    - `PATCH /api/v1/orgs/:orgId/policy`:
        - Owner oder Admin mit frischer Sitzung (`requireFreshUser`). Body: `{ adminsSeeAllVaults: boolean }`.
        - Aus: löscht alle Org-Grants der Org. Vorher gilt die Regel „letzter Verwalter“ für jedes Org-Vault (`409 O-LM` mit `{ vaultIds }`).
        - An: legt pro Org-Vault ohne Org-Grant einen `vault_org`-Request an.
    - `GET /api/v1/orgs/:orgId/audit?before=&limit=`: nur Owner und Admins.
    - `GET /api/v1/key-requests`:
        - Liefert die Requests, die der Aufrufer erfüllen kann, über alle seine Orgs.
        - Form: `[{ id, orgId, kind, keyId, member?: { memberId, userId, name, key: { keyId, publicKey } }, vault?: { id, keyVersion }, org: { keyId, publicKey } }]`.
    - `POST /api/v1/key-requests/:id`:
        - Body: `{ envelope }`.
        - Prüft die Gültigkeit unter einem Lock (`SELECT … FOR UPDATE` auf die Request-Zeile) und legt dann `OrgKeyGrant` bzw. den Org-Grant am Vault an.
        - Antworten: `204`, `404 KR-NF` (unbekannt oder nicht erfüllbar), `409 KR-GONE`.
        - Bei `org_key` gehen die Mail `org-key-granted` und der Audit-Eintrag raus.
    - **Plugin-Hooks** (`organizationHooks`):
        - **Vor dem Entfernen oder Austreten:**
            - Ist D36 aus, gilt die Regel „letzter Verwalter“: `409 O-LM`.
            - Der letzte Owner bleibt Plugin-Regel.
            - Der Implementer prüft, ob `leaveOrganization` dieselben Hooks auslöst. Wenn nicht, sperrt er den Pfad `/organization/leave` zusätzlich im before-Hook von `auth.ts` (Test für beide Wege).
        - **Nach dem Entfernen oder Austreten:** das Aufräumen aus den Global Constraints und Audit `member.remove` bzw. `member.leave`.
        - **Nach einem Rollenwechsel:**
            - Herabstufen löscht den `OrgKeyGrant`, setzt `OrgKey.stale` und schreibt `orgkey.revoke`.
            - Befördern legt einen `org_key`-Request an, wenn Keys und ein Membership Key da sind.
            - Audit `member.role.update`.
        - **Vor dem Löschen der Org:** `409 O-VE`, wenn noch Vaults da sind. Danach Audit `org.delete` mit `orgId = null`, damit der Eintrag bleibt.
        - **Nach dem Annehmen einer Einladung:** Audit `member.join`.
- Festlegungen: Diese Routen sehen nur Mitglieder. Für alle anderen gilt immer `404 O-NF`, für zu schwache Rollen `403 A-NATR`.

- [ ] **Step 1: Failing Tests (Auswahl, alle als Int-Test gegen `wirevault_test`):**

```ts
test(
	'owner sets org keys once; second PUT is 409 O-KE; a plain member gets 403 A-NATR; a stranger gets 404 O-NF'
);
test(
	'setting org keys creates org_key requests for other admins that already have membership keys'
);
test(
	'a member creates only their own membership key; a second PUT is 409 M-KE'
);
test(
	'promoting a member with a membership key creates one org_key request; an admin with the org key sees it in GET /key-requests, a member does not'
);
test(
	'fulfilling an org_key request stores the grant, writes orgkey.grant and keyrequest.fulfill, mails the other admins'
);
test(
	'demoting before fulfilment makes POST /key-requests/:id answer 409 KR-GONE and deletes the request'
);
test(
	'removing a member deletes membership key, member vault grants, org key grant and requests; marks their vaults keyStale and the org key stale'
);
test('leaving behaves like removing, including O-LM');
test(
	'with adminsSeeAllVaults off, removing or leaving the last manage member of a vault is 409 O-LM'
);
test(
	'policy off deletes org grants; policy on creates vault_org requests for vaults without one'
);
test(
	'policy off is refused with 409 O-LM and the vault ids when a vault has no manage member grant'
);
test('deleting an org with vaults is 409 O-VE');
test(
	'audit is readable by owner and admin only, newest first, paginated with before and limit'
);
test('PATCH policy without a fresh session is 403 A-RA');
```

- [ ] **Step 2: Rot prüfen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün:** Server `npm test`, `test:int`, typecheck, Lint.
- [ ] **Step 5: Commit:** `git commit -s -m "add organisation and membership keys, key requests and the member lifecycle"`

---

### Task 4: Server – Org-Vaults, Grants pro Mitglied, Zugriff über alle Wege, Sync

**Files:**

- Create: `src/services/GrantService.ts`
- Modify:
    - `src/services/{VaultService, ItemService, FolderService, SyncService}.ts` (überall, wo `requireAccess` oder `listForUser` genutzt wird)
    - `src/routes/vaults.route.ts`, `src/utils/dto.ts`
- Test: `test/integration/{orgVaults, orgAccess}.int.test.ts`, bestehende Vault- und Item-Tests weiter grün

**Interfaces:**

- Consumes: Tabellen und Hooks aus Task 2 und 3.
- Produces:
    - **`requireAccess(userId, vaultId, need)`** prüft alle drei Wege:
        - `user`: der private Grant
        - `member`: ein Grant an eine Mitgliedschaft des Aufrufers
        - `org`: der Aufrufer ist Owner oder Admin mit `OrgKeyGrant`, D36 ist an und es gibt einen Org-Grant

        Rückgabe ist `{ role, grant, via: 'user' | 'member' | 'org', orgId }` mit dem höchsten Rang. Gibt es keinen Weg, gilt `404 VA-NF`. `RANK` wird `Map<Role, number>`, das ist ein Punkt aus Anhang A.

    - **`POST /api/v1/vaults`** bekommt optional `orgId`:
        - Ohne `orgId` bleibt alles wie bisher.
        - Mit `orgId`:
            - Der Aufrufer ist Mitglied mit Membership Key, sonst `409 M-NK`, und die Org hat Keys, sonst `409 O-NK`.
            - `grant.envelope` ist an den eigenen Membership Key gewrappt und wird als `member`/`manage` gespeichert.
            - Ist D36 an, ist `orgGrant: { envelope }` Pflicht (`400 V-IP`, wenn es fehlt). Ist D36 aus, muss es fehlen.
            - Audit `vault.create` (Daten: `{ vaultId }`, kein Name).
    - **`GET /api/v1/vaults/:id/grants`** (`manage`, nur Org-Vaults): `[{ id, granteeType, memberId?, name?, email?, role, keyVersion }]`.
    - **`POST /api/v1/vaults/:id/grants`** (`manage`):
        - Body: `{ memberId, role, keyVersion, envelope }`.
        - Das Ziel ist ein Mitglied derselben Org mit Membership Key: `404 O-NF` für Fremde, `409 M-NK` ohne Key, `409 G-EX` bei Doppelung.
        - Audit `vault.grant`.
    - **`PATCH /api/v1/vaults/:id/grants/:grantId`** `{ role }` und **`DELETE …`**:
        - Beim Löschen wird das Vault `keyStale`.
        - Herabstufen oder Löschen des letzten `manage`-Grants eines Mitglieds bei D36 aus: `409 O-LM`.
        - Org-Grants lassen sich hier nicht ändern; sie folgen der Policy (`400 V-IP`).
        - Audit `vault.grant.update` bzw. `vault.grant.revoke`.
    - **Private Vaults** nehmen keine Grants an: `400 V-IP`.
    - **Sync** (`GET /api/v1/sync`):
        - `vaults[]` bekommt `orgId: string | null`, `via` und `keyStale`. `grant` ist der Grant des gewählten Weges.
        - Neues Feld `orgs: OrgDto[]`:

            ```ts
            type OrgDto = {
            	id: string;
            	name: string;
            	slug: string;
            	role: 'owner' | 'admin' | 'member';
            	policy: { adminsSeeAllVaults: boolean };
            	// `grant` only for owners and admins with an OrgKeyGrant.
            	orgKey: null | {
            		keyId: number;
            		publicKey: string;
            		stale: boolean;
            		grant: null | { envelope: string };
            	};
            	membership: {
            		memberId: string;
            		key: null | {
            			keyId: number;
            			publicKey: string;
            			privateWrap: string;
            		};
            	};
            	// Owners and admins only: open org_key and vault_org requests of this org.
            	pendingKeyRequests: number;
            };
            ```

        - `items` und `metas` folgen den sichtbaren Vaults wie bisher.

    - **Vault löschen** braucht `manage` über einen beliebigen Weg (Audit `vault.delete`). Umbenennen braucht `manage`. Items schreiben braucht `write` oder höher.

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'a member with a membership key creates an org vault; with D36 on the orgGrant is required, with D36 off it is refused'
);
test(
	'creating an org vault without org keys is 409 O-NK; without own membership key 409 M-NK'
);
test(
	'a manage member grants read to another member; the grantee sees the vault in sync with via=member and can read but not write items'
);
test(
	'write grantee can create items but not grant; read grantee gets 403 A-NATR on item writes'
);
test(
	'owner/admin with org key grant sees every org vault via=org with role manage while D36 is on; after policy off only own member grants'
);
test(
	'a member of org B never sees org A vaults; granting to an org B member or an unknown id is 404 O-NF'
);
test(
	'revoking a grant marks the vault keyStale and the grantee gets 404 VA-NF at once'
);
test('private vaults refuse grants with 400 V-IP');
test(
	'the rights matrix: every vault, item, grant, sync and audit route x {owner, admin w/o key, admin, manage, write, read, non-member, removed} answers as specified'
);
test(
	'zero knowledge: after creating an org with keys, vaults, grants and items the database dump contains none of the test plaintexts'
);
```

- [ ] **Step 2: Rot prüfen.**
- [ ] **Step 3: Umsetzen.** Die bestehenden Vault-, Item-, Folder-, Import- und Verlaufs-Routen laufen alle über die neue `requireAccess`. Kein Pfad fragt `granteeType: 'user'` noch direkt ab.
- [ ] **Step 4: Grün:** Server `npm test`, `test:int`, typecheck, Lint.
- [ ] **Step 5: Commit:** `git commit -s -m "add organisation vaults with per member grants and access through every path"`

---

### Task 5: Web – Org-Store, Schlüsselkette und automatische Bestätigung

**Files:**

- Create: `apps/web/src/lib/orgApi.ts`, `apps/web/src/stores/orgs.ts`, `apps/web/src/stores/orgs.test.ts`
- Modify:
    - `apps/web/src/crypto/{cryptoApi.ts, crypto.worker.ts}` (Bindings aus Task 1)
    - `apps/web/src/lib/vaultApi.ts` (DTOs aus Task 4)
    - `apps/web/src/stores/{items.ts, vault.ts}`
- Test: `stores/orgs.test.ts`, `stores/items.test.ts`, `crypto/cryptoApi.test.ts`

**Interfaces:**

- Consumes: Routen aus Task 3 und 4; `unlockedKeys()` aus dem Vault-Store; die Bindings aus Task 1.
- Produces (`useOrgsStore`):
    - `orgs`: aus dem Sync, mit `status`:
        - `'ready'`
        - `'needs-membership-key'`
        - `'needs-org-keys'`: Owner oder Admin, die Org hat keine Keys
        - `'waiting-org-key'`: Admin ohne Grant
    - `membershipHandle(orgId)` und `orgKeyHandle(orgId)`: Handles im Worker, beim Sperren freigegeben.
    - `afterSync(sync)`: legt fehlende Membership Keys an (für jede Org mit `membership.key === null`) und, für Owner oder Admins, fehlende Org Keys (`PUT /keys`).
        - Org Keys entstehen nur für eine Org ohne Keys und nur einmal; bei `409 O-KE` wird neu synchronisiert.
        - Danach ruft `afterSync` `processKeyRequests()` auf.
    - `processKeyRequests()`:
        - Holt `GET /key-requests` und erfüllt jeden Request mit `wrapOrgKey` bzw. `wrapVaultKey(vaultHandle, orgPublicKey, …)`, höchstens 50 pro Durchgang.
        - `KR-GONE` und `KR-NF` überspringt er still. Andere Fehler beenden den Durchgang und erscheinen in `lastError`.
        - Das läuft beim Entsperren, nach jedem `load()` und alle 5 Minuten, solange entsperrt ist. Die Zeit wird beim Sperren gestoppt.
    - `createOrg(name)`: better-auth `organization.create` mit einem `slug` aus Name und Zufallssuffix, danach sofort `PUT /keys` und Sync.
    - **Items-Store:**
        - `load()` öffnet Vault Keys über die Kette passend zu `via`: `user` mit dem Account-Handle, `member` mit dem Membership-Handle, `org` mit dem Org-Handle.
        - Vaults, deren Kette fehlt (wartend), erscheinen nicht und zählen nicht als „unlesbar“.
        - `createVault(orgId?)` erzeugt bei `orgId` den Vault Key, wrappt ihn an den eigenen Membership Key (aus `membership.key.publicKey` im Sync) und bei D36 an den Org-Public-Key.
        - `grant(vaultId, memberId, role)` wrappt an `members[].key.publicKey`.
- Festlegungen:
    - Ein Membership Key wird nur an den **verifizierten** eigenen Public Key gewrappt (`unlockedKeys().publicKey`, nie aus dem Sync).
    - Alle Handles (Membership, Org, Vault) werden beim Sperren und Abmelden freigegeben (`lockAll`).

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'afterSync creates a membership key for an org without one, wrapped to the verified public key'
);
test(
	'afterSync creates org keys once for an owner of a keyless org; 409 O-KE triggers a resync instead of a second key'
);
test(
	'processKeyRequests fulfils org_key with wrapOrgKey to the member public key and vault_org with wrapVaultKey to the org public key'
);
test(
	'processKeyRequests skips KR-GONE and stops on other errors with lastError set'
);
test('the 5 minute timer runs only while unlocked and stops on lock');
test(
	'load opens org vaults via member and via org; vaults with a missing chain are hidden, not unreadable'
);
test('lock releases membership, org and vault handles');
```

- [ ] **Step 2: Rot prüfen** (`npm test -w @wirevault/web -- --maxWorkers=2`).
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün:** Web `npm test`, typecheck, Lint.
- [ ] **Step 5: Commit:** `git commit -s -m "open organisation vaults and confirm key requests automatically in the web app"`

---

### Task 6: Web – Organisationen verwalten und beitreten

**Files:**

- Create:
    - `apps/web/src/views/{OrgsView, OrgView, OrgInviteView}.vue`
    - `apps/web/src/components/org/{MemberList, InviteDialog, OrgSettings, AuditList, Fingerprint}.vue`
    - Tests dazu
- Modify:
    - `apps/web/src/router.ts`, `apps/web/src/views/RegisterView.vue`, `apps/web/src/components/AuthForm.vue` (`orgInvitationId`)
    - `apps/web/src/lib/authClient.ts` (`organizationClient`)
    - `locales/{en,de}.json`, Navigation

**Interfaces:**

- Consumes: `useOrgsStore`, better-auth `organizationClient` (create, invite, cancel, accept, updateMemberRole, removeMember, leave, delete), Routen aus Task 3.
- Produces:
    - **Routen:**
        - `/orgs`: Liste und „Organisation anlegen“.
        - `/orgs/:orgId` mit Tabs: Mitglieder, Einladungen, Einstellungen, Audit-Log (die letzten beiden nur für Owner und Admins).
        - `/invite/org/:invitationId`: Beitreten.
    - **Mitgliederliste:**
        - Spalten: Name, E-Mail, Rolle, Fingerprint des Membership Keys und Status (bereit, wartend auf Schlüssel, wartend auf Freigabe).
        - Owner und Admins sehen Rolle ändern und Entfernen.
        - Fehler `O-LM` zeigen eine Meldung, die die betroffenen Vaults benennt.
    - **Einladen:**
        - E-Mail und Rolle (`member` oder `admin`).
        - Ohne SMTP (`GET /api/v1/instance` meldet das schon) zeigt die Oberfläche danach den Link mit Kopier-Knopf.
    - **Beitreten (`/invite/org/:id`):**
        - **Nicht angemeldet:** Anmelden oder Registrieren. Die Registrierung trägt `orgInvitationId` mit; die E-Mail ist vorbelegt und gesperrt.
        - **Angemeldet, aber noch ohne Schlüssel:** erst die Schlüssel-Einrichtung aus 1a, dann zurück hierher.
        - **Angemeldet und entsperrt:** Die Seite zeigt Org-Name, Rolle, den Fingerprint des Org Keys (falls vorhanden) mit dem Hinweis zum Vergleichen (D38), dazu „Beitreten“. Das Beitreten nimmt die Einladung an, legt den Membership Key an und synchronisiert.
        - **Andere E-Mail angemeldet:** eine klare Meldung mit Abmelden.
    - **Einstellungen:**
        - Schalter D36 mit einer Erklärung, was er bedeutet. Er braucht eine frische Sitzung über `ReauthPrompt` und Wiederholung, wie in 1c.
        - Fingerprint des Org Keys.
        - Hinweis „Rotation empfohlen“, wenn `orgKey.stale`.
        - Austreten; für Owner Löschen. `O-VE` erklärt, dass erst die Vaults gelöscht werden müssen.
    - **Audit-Log:**
        - Liste mit Zeit, Akteur, Aktion (übersetzt) und Ziel, dazu „Mehr laden“ (`before`).
        - IP und User-Agent nur in der Detailansicht.
    - Alle Texte stehen in en und de. Komponenten kommen aus WireLayer (D15); fehlt dort etwas, kommt es in `WIRELAYER-LUECKEN.md`.

- [ ] **Step 1: Failing Tests:** Komponenten- und View-Tests für alle Zustände der Mitgliederliste, Einladen mit und ohne SMTP, den Beitritts-Ablauf (nicht angemeldet, ohne Schlüssel, entsperrt, falsche E-Mail), den D36-Schalter mit `A-RA`, `O-LM`, `O-VE` und das Blättern im Audit-Log.
- [ ] **Step 2: Rot prüfen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün:** Web `npm test`, typecheck, Lint, Format.
- [ ] **Step 5: Commit:** `git commit -s -m "manage and join organisations in the web app"`

---

### Task 7: Web – Org-Vaults im Tresor

**Files:**

- Create: `apps/web/src/components/vault/ShareDialog.vue` + Test
- Modify:
    - `apps/web/src/views/VaultView.vue`
    - `apps/web/src/components/vault/{Sidebar, ItemEditor, ItemList}.vue`
    - `apps/web/src/components/transfer/*` (Ziel-Vault beim Import)
    - `locales/{en,de}.json`

**Interfaces:**

- Consumes: `useItemsStore` (`createVault(orgId)`, `grant`, Vaults mit `orgId`/`via`/`role`/`keyStale`), `useOrgsStore`.
- Produces:
    - **Seitenleiste:**
        - Unter „Privat“ gruppiert nach Organisation die lesbaren Org-Vaults.
        - Pro Org „Vault anlegen“, sichtbar für jedes Mitglied mit Membership Key, wenn die Org Keys hat.
        - Wartende Orgs zeigen den Status-Hinweis statt Vaults.
    - **Rollen im Editor:**
        - Mit `read` ist der Editor nur lesend: kein Speichern, kein Papierkorb, kein Anlegen.
        - Mit `write` ist alles außer Vault-Verwaltung erlaubt.
        - Mit `manage` gibt es zusätzlich Umbenennen, Löschen und Teilen.
    - **Teilen-Dialog** (`manage`, nur Org-Vaults):
        - Liste der Grants mit Rolle ändern und Entfernen.
        - Mitglied hinzufügen: Auswahl aus den Mitgliedern mit Key, Rolle, Fingerprint sichtbar.
        - Mitglieder ohne Key sind ausgegraut mit Hinweis.
        - Bei D36 an steht der Hinweis „Owner und Admins sehen dieses Vault“.
    - **`keyStale`** zeigt am Vault „Rotation empfohlen“ mit einer Erklärung (die Rotation kommt in 2b).
    - **Import:** Als Ziel lässt sich jedes Vault mit `write` wählen. Export bleibt beim privaten Vault wie in 1c; ein Org-Export kommt später (Anhang B).

- [ ] **Step 1: Failing Tests:** Seitenleiste mit privaten, Org- und wartenden Einträgen; Editor mit `read`, `write` und `manage`; Teilen-Dialog (hinzufügen, Rolle ändern, entfernen, `O-LM`, `M-NK`, `G-EX`); Import in ein Org-Vault.
- [ ] **Step 2: Rot prüfen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün:** Web `npm test`, typecheck, Lint, Format.
- [ ] **Step 5: Commit:** `git commit -s -m "show, create and share organisation vaults in the web app"`

---

### Task 8: E2E, Doku und Gesamtlauf

**Files:**

- Create: `apps/web/e2e/orgs.spec.ts`
- Modify: `docs/CLIENT.md`, `BAUPLAN.md` (v0.14, Status 2a), `README.md` (Funktionsliste), `CHANGELOG.md` (Abschnitt `Unreleased`)

**Interfaces:**

- Consumes: alles aus Task 1 bis 7.
- Produces:
    - **E2E** mit zwei Browser-Kontexten im Container `wirevault_e2e`:
        1. A legt eine Org an. A lädt B ohne SMTP ein und kopiert den Link. B registriert sich über den Link bei `REGISTRATION=invite`, richtet Schlüssel ein, sieht den Org-Fingerprint und tritt bei.
        2. A legt ein Org-Vault mit einem Eintrag an und gibt B `read`. B sieht den Eintrag und kann ihn nicht ändern.
        3. A befördert B zum Admin, B entsperrt. B ist wartend, bis A entsperrt bzw. synchronisiert. Danach sieht B alle Org-Vaults (via `org`), und das Audit-Log zeigt `orgkey.grant`.
        4. A entfernt B. B sieht nach dem nächsten Sync keine Org-Vaults mehr, und das Vault zeigt bei A „Rotation empfohlen“.
    - **`CLIENT.md`** bekommt den Abschnitt „Organisations (2a)“:
        - Schlüsselkette, AAD-Domains, Fingerprint
        - `KeyRequest`s, Sync-Felder, Rollen und Wege, Endpunkte, Fehlercodes
        - bekannte Grenzen: Org-Name im Klartext, Server liefert Public Keys (D38), Rotation erst in 2b
    - Den Gesamtlauf wie in 1d Task 8, ohne Release-Schritte:
        - `cargo test --workspace`
        - WASM, `npm test`, `test:int`, Lint, Format
        - E2E (danach `wirevault_e2e_db` stoppen)
        - Image-Build und `smoke-image.sh`, um die Migration beim Start zu prüfen; `smoke-compose.sh` zuletzt und allein
- [ ] **Step 1: E2E schreiben, rot prüfen, grün machen.**
- [ ] **Step 2: Doku.**
- [ ] **Step 3: Gesamtlauf** mit `free -h` vor E2E, Image und Compose.
- [ ] **Step 4: Commit:** `git commit -s -m "test organisations end to end and document the protocol"`

---

## Rulings in diesem Plan (zur Prüfung)

| #   | Entscheidung                                                                                                        | Warum                                                                                                        | Kosten, falls falsch                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| P1  | **better-auth `organization`** für Orgs, Mitglieder und Einladungen, wie WireTerm-Server                            | Erprobt im Schwesterprojekt, Einladungen und Rollen fertig, Hooks für das Aufräumen vorhanden                | Eigene Tabellen und Routen, falls das Plugin für 2e (WireCloud) nicht passt                                       |
| P2  | **Org-Grant gibt Owner/Admins `manage`**, nicht nur `read`                                                          | BAUPLAN 6.2: „Kein Org-Vault geht verloren“; Admins müssen ein verwaistes Vault neu verteilen können         | Org-Grant auf `read` senken (eine Zeile plus Tests)                                                               |
| P3  | **Org-Name im Klartext beim Server**                                                                                | Plugin-Feld, für Einladungs-Mails und WireCloud (2e) nötig; Vault-Namen bleiben verschlüsselt                | Verschlüsselter Anzeigename als eigenes Feld                                                                      |
| P4  | **Nur Org-Vaults teilbar, private Vaults bleiben privat**                                                           | Einfaches Rechtemodell; Einzelfreigaben kommen in Phase 6 (6.7)                                              | Grants auf private Vaults zulassen                                                                                |
| P5  | **2a markiert nur „Rotation empfohlen“**, die Rotation kommt mit 2b                                                 | Rotation braucht dieselbe Maschinerie für Team Keys; doppelt bauen lohnt nicht                               | Zwischen 2a und 2b bleiben entfernte Mitglieder kryptografisch im Bilde über spätere Änderungen, bis rotiert wird |
| P6  | **Org-Einladung erlaubt die Registrierung nur für genau die eingeladene E-Mail** und wird erst im Client angenommen | Deine Antwort „gilt als Registrierung“; das Annehmen braucht den Membership Key, also den entsperrten Client | Annehmen schon bei der Registrierung                                                                              |
| P7  | **KeyRequest-Abarbeitung alle 5 Minuten** zusätzlich zu Entsperren und Sync                                         | Ein dauerhaft offener Admin-Tab bestätigt ohne Neuladen; 5 Minuten sind billig                               | Intervall anpassen                                                                                                |
| P8  | **Fingerprint: 16 Bytes SHA-256, Hex in Vierergruppen**                                                             | Lesbar, eindeutig genug zum Vergleichen am Telefon; Domain-getrennt                                          | Format ändern, solange niemand Fingerprints abgelegt hat                                                          |

---

## Anhang A: Offene kleine Punkte aus 1d

Aus dem Protokoll von 1d. Die Abschlussprüfung von 1d hat keinen davon als nötig vor dem Merge eingestuft. „→ 2a T4“ heißt: in diesem Plan erledigt. Die offenen Punkte aus 1c stehen weiter in Anhang A des [1d-Plans](2026-12-09-phase-1d-release-selfhosting.md), die aus 1b in Anhang A des [1c-Plans](2026-12-09-phase-1c-sicherheit-datenaustausch.md).

- **Versionsskript:**
    - `setVersion` schreibt Datei für Datei, statt erst alles zu prüfen.
    - Der Coverage-Test listet jeden Verzeichniseintrag auf.
    - Die Regex in `version.mjs` unterscheidet sich nur im Text von der in `release.yml`.
- **Image:**
    - `.dockerignore` nimmt ganz `.docker/prod/` wieder auf.
    - Die Ports im Smoke-Test sind fest.
    - Der Healthcheck vergleicht den Body exakt.
    - Das Label `created` fehlt.
    - Die Image-Größe (797 MB gegenüber 350 MB aus dem Spike) ist nicht erklärt.
- **Startkonfiguration:**
    - Eine unlesbare `BETTER_AUTH_SECRET_FILE` ergibt zwei Zeilen.
    - Die Startzeile ist bei `LOG_LEVEL ≥ warn` unsichtbar.
    - Testfälle für `localhost@evil.com` und `PUBLIC_URL` in Großbuchstaben fehlen.
    - `WIREVAULT_VERSION` heißt in `.env` die Tag-Linie, im Image die volle Version.
- **Compose:**
    - Kein HTTP/3.
    - Die Spoof-Prüfung läuft nur über Caddy.
    - Das `pull` des WireVault-Images ist im Smoke-Test nicht abgedeckt.
    - Ein Tippfehler in `CADDY_TLS` führt zu „File to import not found“.
- **Release:**
    - Der Smoke-Test läuft erst nach dem Push (dokumentiert).
    - `release-notes.mjs` würde Link-Referenzen am Dateiende mitnehmen.
- **Anmeldung:** Nach der erneuten Anmeldung mit einem fremden Passkey bleibt die Sitzung des ursprünglichen Kontos bis zum Ablauf gültig.
- **Code:** `RANK` als `Map<string, number>` verliert die Vollständigkeitsprüfung → 2a T4.

## Anhang B: Für spätere Teilpläne vorgemerkt

- Export eines Org-Vaults (verschlüsselt, mit Verlauf): mit 2b oder 2d entscheiden.
- Einträge zwischen privatem und Org-Vault verschieben (Item Key neu wrappen): BAUPLAN 8.6 „N“.
- Recovery-Wrap des Membership Keys an den Org Key: 2c (D21). Die AAD-Domain `wirevault/membership-recovery/v1` ist dafür reserviert.
