# WireVault Phase 2c (Account-Recovery und Schlüsselwechsel) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ein Mitglied, das sein Master-Passwort und seine Recovery-Codes verloren hat, bekommt seine Org-Daten über einen Owner oder Admin zurück (D21). Das Konto bekommt dabei einen neuen Kontoschlüssel. Der alte Schlüssel bleibt versiegelt erhalten: Findet das Mitglied später einen alten Recovery-Code oder fällt ihm das alte Master-Passwort wieder ein, holt es seine privaten Vaults und die Daten anderer Orgs zurück. Dazu kommen:

- die freiwillige Rotation des Kontoschlüssels
- die Rotation des Membership Keys, wenn ein Admin mit Org Key ausscheidet, solange Recovery an ist

**Architecture:**

- **Recovery-Richtlinie pro Org:**
    - `OrgKey.recoveryEnabled`, Standard aus. Owner und Admins schalten sie, wie D36.
    - Recovery geht nur, solange D36 an ist: Mit Recovery kann jeder Admin den Membership Key jedes Mitglieds öffnen. D36 aus würde dann nichts mehr versprechen.
- **Recovery-Wrap:**
    - Ist Recovery an, wrappt der Client jedes Mitglieds seinen privaten Membership Key zusätzlich an den öffentlichen Org Key: `MembershipKey.recoveryWrap`, AAD `wirevault/membership-recovery/v1`.
    - Das Mitglied sieht dazu einen Hinweis mit dem Org-Fingerprint (D38).
- **Wiederherstellung in zwei Schritten:**
    1. Das Mitglied meldet sich mit dem Login-Passwort an und legt einen **wartenden Kontoschlüssel** an. Das ist ein neues Paar mit `keyId + 1`, mit neuem Master-Passwort, acht neuen Recovery-Codes und einem neuen Datenschlüssel. Danach stellt es pro Org eine **Recovery-Anfrage**.
        - Der bisherige Schlüssel bleibt aktiv, bis ein Admin bestätigt.
        - Das Mitglied bekommt eine Mail („Warst du das?“). Mit dem alten Master-Passwort kann es den wartenden Schlüssel wieder löschen.
    2. Ein anderer Owner oder Admin, der den aktuellen Org Key hat, **bestätigt von Hand**. Sein Client öffnet den Recovery-Wrap mit dem Org Key und wrappt den Membership Key an den wartenden Schlüssel.
        - Der Server tauscht in derselben Transaktion den Kontoschlüssel. Der alte wird versiegelt.
        - Alle Schlüsselbeweise des Kontos werden gelöscht: Andere Geräte müssen neu entsperren.
        - Audit und Mail an das Mitglied.
        - Weitere Orgs bestätigen später auf den dann aktiven Schlüssel.
- **Versiegelter alter Schlüssel:**
    - Die Tabelle `InactiveUserKey` hält ihn mit Zustand `sealed`. Seine Passwort- und Code-Wraps bleiben mit `state = 'sealed'` erhalten.
    - Private Vaults und andere Orgs, die nur der alte Schlüssel öffnet, zeigt der Client als „gesperrt“.
    - **Zurückholen:** Der Client öffnet den alten Schlüssel mit dem alten Master-Passwort oder einem alten Code. Er wrappt neu, was nur der alte öffnet: eigene Vault-Grants, Membership Keys, Ordner und Item-Metadaten. Danach löscht er den alten Schlüssel.
    - Ein gesperrtes privates Vault lässt sich samt Einträgen löschen.
- **Datenschlüssel als Wrap:**
    - Hinweis (nachgetragen): Umgesetzt ist kein X25519-Wrap, sondern ein symmetrisches Siegel (`wv1.xc20p`) unter dem Kontoschlüssel. Es gilt `docs/CLIENT.md`, Abschnitt „Account recovery and key changes (2c)“ (Key chain, AAD domains).
    - `UserKeys.dataKeyWrap` ist der `user_data_key`, gewrappt an den Kontoschlüssel (AAD `wirevault/user-data-key/v1`).
    - `null` heißt wie bisher: Er wird aus dem privaten Schlüssel abgeleitet.
    - So muss eine Rotation des Kontoschlüssels Ordner und Metadaten nicht neu versiegeln.
- **Rotation des Kontoschlüssels** (freiwillig, in den Einstellungen):
    - Ein Aufruf tauscht in einer Transaktion das Paar, den Passwort-Wrap, die acht Codes, den Datenschlüssel-Wrap, alle eigenen User-Grants und alle Membership-Key-Wraps.
    - Eigene private Vaults werden `keyStale`, die Rotations-Engine aus 2b rotiert sie.
- **Rotation des Membership Keys:**
    - `MembershipKey.stale` wird gesetzt, wenn ein Halter des Org Keys ausscheidet, solange Recovery an ist. Er konnte alle Recovery-Wraps öffnen.
    - Der Client des Mitglieds rotiert selbst: neues Paar, alle Envelopes an den alten Membership Key neu gewrappt, neuer Recovery-Wrap an den neuen Org Key.
    - Reihenfolge in der Engine: Org → Membership → Team → Vault.

**Tech Stack:** wie 2b. Keine neue Bibliothek.

**Spec:**

- [BAUPLAN.md](../../../BAUPLAN.md) v0.15, vor allem:
    - 2: D21, D35, D36, D38
    - 6.2 (Mehrere Wege zum User Key, User Key rotieren, Recovery-Codes, Account-Recovery durch Org-Admins)
    - 7 (`UserKeyWrap` mit `sealed`, `MembershipKeys` mit Recovery-Wrap, `OrgKeys` mit Richtlinie „Recovery aktiv“)
    - 13 (Missbrauch der Account-Recovery)
    - Phase 2 in 12
- [2a-Plan](2026-12-09-phase-2a-organisationen.md) und [2b-Plan](2026-12-10-phase-2b-teams-rotation.md) mit ihren Global Constraints. Das Protokoll steht in [docs/CLIENT.md](../../CLIENT.md): „Recovery codes“, „Proof of possession“, „The flows“, „Organisations (2a)“, „Teams and rotation (2b)“.
- Deine Antworten vom 2026-12-10:
    - Der Provisioner wird ein eigener Teilplan **2c2**, direkt nach 2c und vor 2d.
    - Eine Org-Recovery bestätigt ein Owner oder Admin von Hand.
    - Recovery geht nur, solange D36 an ist.
    - Der alte Schlüssel wird nach einer Recovery versiegelt aufgehoben, nicht gelöscht.

**Nicht in 2c:**

- Provisioner (`crates/cli`, `wirevault provision`, Image `wirecore/wirevault-cli`, D37) und Service-Konten: Teilplan 2c2.
- Eigene Typen, Collections, Org-Export, Geräte-Übersicht: 2d. WireCloud: 2e.
- Rate-Limit pro Nutzer statt pro IP: Entscheidung vor dem Release, nicht hier.
- Eine freiwillige Rotation des Membership Keys (Knopf): Er wird nur über `stale` rotiert (Ruling P8).
- Notfallzugriff (`UserKeyWrap` vom Typ `emergency`) und FIDO2-PRF: später.
- Signierte Grants und Key Transparency: später (D38). Der wartende Kontoschlüssel kommt vom Server. Der Admin vergleicht seinen Fingerprint mit dem Mitglied, zum Beispiel am Telefon. Mehr Schutz gibt es nicht.

## Global Constraints

Alle Global Constraints aus Phase 0 bis 2b gelten weiter: [Phase 0](2026-12-09-phase-0.md), [1a](2026-12-09-phase-1a-fundament.md), [1b](2026-12-09-phase-1b-vault-eintraege.md), [1c](2026-12-09-phase-1c-sicherheit-datenaustausch.md), [1d](2026-12-09-phase-1d-release-selfhosting.md), [2a](2026-12-09-phase-2a-organisationen.md) und [2b](2026-12-10-phase-2b-teams-rotation.md), jeweils der Abschnitt „Global Constraints“.

Dazu gehören:

- Docker-only, Node 26, Prettier, LF, englische Kommentare und englische Doku im Repo (Ausnahme: `BAUPLAN.md` ist deutsch)
- Zero-Knowledge, Fehlercodes, `git commit -s`, wenig RAM (Agents nacheinander, vitest `--maxWorkers=2`, Playwright `workers: 1`)
- **nie `vitest … -w`**
- Playwright und `prisma migrate reset` nie gegen die Dev-Datenbank
- Nichts veröffentlichen
- Änderungen am Kern brauchen Testvektoren
- Zustandsändernde Org-Aufrufe brauchen den Schlüsselbeweis (`K-PR`)
- **Automatische Wraps nur nach Öffnungsweg:** Ein Client wrappt nur, was er selbst über die passende Kette geöffnet hat. Ziel ist immer ein Public Key aus dem Sync bzw. der Mitgliederliste (D38), nie ein Wert aus einem Request.

Neu oder präzisiert:

- **AAD-Domains** (Kodierung wie bisher: `domain || 0x00 || je Feld u32-BE-Länge || Bytes`, Zahlen als u32 BE):

    | Domain                             | Felder                                                               | Wofür                                                         |
    | ---------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------- |
    | `wirevault/membership-recovery/v1` | `org_id`, `org_key_id` (u32), `member_id`, `membership_key_id` (u32) | privater Membership Key, gewrappt an den öffentlichen Org Key |
    | `wirevault/user-data-key/v1`       | `user_id`, `key_id` (u32)                                            | `user_data_key` (32 Byte), gewrappt an den Kontoschlüssel     |

    Beide nutzen den X25519-Wrap `wv1.x25519-xc20p`. Der Membership Key an den neuen Kontoschlüssel nutzt die bestehende Domain `membership-key/v1` mit dem `key_id` des Membership Keys.

- **Kontoschlüssel-Generationen:**
    - `UserKeys` ist immer der aktive Schlüssel, `keyId` steigt um 1 pro Wechsel.
    - `InactiveUserKey { userId, keyId, state: 'pending' | 'sealed', publicKey, dataKeyWrap, createdAt }` hat höchstens einen `pending` pro Konto. `sealed` können mehrere sein, wenn mehrere Recoveries hintereinander laufen.
    - `UserKeyWrap.state` kennt `active`, `used`, `pending` und `sealed`. Wraps gehören über `keyId` zu ihrer Generation.
    - `GET /keys/me` liefert unter `wraps` wie bisher nur die aktiven und benutzten Wraps des aktiven Schlüssels.
- **Datenschlüssel:**
    - `UserKeys.dataKeyWrap` bzw. `InactiveUserKey.dataKeyWrap`: `null` heißt abgeleitet (HKDF wie bisher), sonst Wrap nach `user-data-key/v1`.
    - Bei der Rotation wird der bisherige Datenschlüssel an den neuen Schlüssel gewrappt.
    - Ein wartender Recovery-Schlüssel bekommt einen **neuen, zufälligen** Datenschlüssel. Die alten Ordner und Metadaten bleiben bis zum Zurückholen gesperrt.
- **Recovery-Richtlinie:**
    - `OrgKey.recoveryEnabled Boolean @default(false)`.
    - `PATCH /api/v1/orgs/:orgId/policy` nimmt `{ adminsSeeAllVaults?, recoveryEnabled? }` (mindestens eins), nur Owner und Admins, frische Sitzung (`A-RA`).
    - `recoveryEnabled: true` bei D36 aus und `adminsSeeAllVaults: false` bei Recovery an ergeben `409 RC-D36`.
    - Recovery aus löscht alle `recoveryWrap`s der Org und alle offenen Recovery-Anfragen in derselben Transaktion.
- **Recovery-Wrap:**
    - `MembershipKey.recoveryWrap String? @db.Text` und `recoveryOrgKeyId Int?`.
    - Der eigene Client legt ihn an bzw. erneuert ihn nach dem Sync. Das passiert, wenn Recovery an ist, das Mitglied einen Membership Key hat, ein nicht-`stale` Org Key existiert und `recoveryOrgKeyId` fehlt oder vom aktuellen Org Key abweicht.
    - Ziel ist der `orgKey.publicKey` aus dem Sync.
    - Mit der Org-Key-Rotation (2b) löscht der Server alle Recovery-Wraps an die alte `keyId`.
- **Stale Membership Keys:** Wird der Org Key `stale`, weil ein Halter herabgestuft oder entfernt wurde (Stale-Tabelle aus 2b), und ist Recovery an, dann werden in derselben Transaktion alle `MembershipKey`s mit `recoveryWrap` `stale = true`. Das gilt auch für den eigenen Key des Ausscheidenden, falls er bleibt.
- **Recovery-Anfrage:**
    - `RecoveryRequest { id, orgId, memberId, userKeyId, createdAt }`, unique `(orgId, memberId)`. Eine neue Anfrage ersetzt die alte.
    - Ziel ist der Kontoschlüssel `userKeyId`: der wartende oder, nach einer ersten Bestätigung in einer anderen Org, der aktive.
    - Ungültig (`409 RC-GONE`) wird sie, wenn das Mitglied die Org verlassen hat, sich der Membership Key oder `recoveryOrgKeyId` geändert hat, der Ziel-Schlüssel weder wartet noch aktiv ist oder Recovery aus ist.
- **Bestätigen:**
    - Nur Owner und Admins mit `OrgKeyGrant` der aktuellen Org-`keyId`, nie das Mitglied selbst (`403 RC-SELF`).
    - Frische Sitzung und Schlüsselbeweis.
    - Der Client prüft vor dem Wrap, dass der geöffnete Membership Key zum `publicKey` der Mitgliederliste passt. Sonst bricht er ab und zeigt „Daten passen nicht zusammen“.
    - Das Mitglied hat zuvor Name, E-Mail, Zeitpunkt und den Fingerprint des Ziel-Schlüssels gesehen.
- **Schlüsselwechsel und Sitzungen:**
    - Jeder Wechsel des aktiven Kontoschlüssels (Bestätigung einer wartenden Recovery, Rotation) löscht die `SessionKeyProof`s des Kontos. Bei der Rotation bleibt nur die eigene Sitzung.
    - Ein Client, dessen Beweis danach mit `K-PF` scheitert, sperrt sich und meldet „Dein Kontoschlüssel wurde geändert, bitte neu entsperren“.
- **Mails** (neue `MailKind`s, Vorlagen `en`/`de`):
    - `recovery-requested` an das Mitglied: „Wiederherstellung angefragt – warst du das? Wenn nicht: entsperren und abbrechen, Login-Passwort ändern.“
    - `recovery-request` an die Owner und Admins mit Org Key
    - `account-recovered` an das Mitglied: Org und bestätigender Admin
    - Fehler beim Versand werden geloggt, nicht geworfen (wie `sendOrgKeyGrantedMail`).
- **Audit** (neue Aktionen):
    - Org: `org.policy.update` mit `recoveryEnabled` in `data`, `member.recovery.wrap`, `member.recovery.request`, `member.recovery.approve`, `member.recovery.reject`, `member.recovery.cancel`, `member.key.rotate`
    - Konto (`orgId` null): `user.key.pending`, `user.key.pending.cancel`, `user.key.rotate`, `user.key.restore`, `user.key.sealed.delete`
- **Fehlercodes:**
    - `RC-OFF` (409, Recovery aus)
    - `RC-D36` (409)
    - `RC-NW` (409, kein aktueller Recovery-Wrap)
    - `RC-NF` (404)
    - `RC-SELF` (403)
    - `RC-GONE` (409)
    - `K-VER` (409, falsche `keyId`)
    - `K-PEND` (409, wartender Schlüssel vorhanden bzw. keiner da)
    - `K-SEAL` (409, versiegelter Schlüssel vorhanden)
    - `K-SET` (409, Menge der Wraps passt nicht)
    - `M-VER` (409, falsche Membership-`keyId`)
- **Rate-Limits pro Route:**
    - `PUT /keys/me/pending` und `POST …/recovery-requests`: 5 pro Minute
    - `POST /recovery-requests/:id/approve`: 10 pro Minute

## Review Focus

1. **Angreifer mit Login-Passwort (und 2FA), ohne Master-Passwort:**
    - Er kann einen wartenden Schlüssel und Anfragen anlegen, bekommt aber ohne Klick eines anderen Admins keine Daten.
    - Der aktive Schlüssel bleibt bis zur Bestätigung gültig.
    - Das echte Mitglied bekommt eine Mail und kann mit dem alten Master-Passwort abbrechen. Danach ist jede Anfrage `RC-GONE`.
    - → Int-Tests in Task 3, E2E in Task 10.
2. **Admin-Missbrauch und ausgeschiedene Admins:**
    - Kein Admin bestätigt sich selbst.
    - Recovery lässt sich bei D36 aus nicht einschalten und D36 bei Recovery an nicht ausschalten.
    - Nach dem Entfernen eines Admins mit Org Key sind alle Membership Keys mit Recovery-Wrap `stale`. Nach Org- und Membership-Rotation öffnet der alte Org Key weder einen neuen Recovery-Wrap noch einen neuen Membership Key (Test mit dem alten Key).
    - → Int-Tests in Task 2 und 5, Store-Test in Task 9.
3. **Mehrere Orgs und private Daten:**
    - Recovery über Org A gibt nur die Daten von A frei.
    - Org B und private Vaults erscheinen als „gesperrt“, nicht als manipuliert, und gehen nicht verloren.
    - Mit einem alten Recovery-Code oder dem alten Master-Passwort kommen sie vollständig zurück, Ordner und Tags eingeschlossen.
    - Ein gesperrtes privates Vault lässt sich samt Einträgen löschen.
    - → Int-Tests in Task 3 und 4, Store-Tests in Task 8, E2E in Task 10.
4. **Andere Geräte nach dem Schlüsselwechsel:**
    - Eine offene Sitzung mit dem alten Schlüssel schreibt nichts mehr: keine Grants, keine Ordner und keine Einträge mit altem Datenschlüssel (`K-PR`, dann `K-PF`).
    - Der Client sperrt sich mit Hinweis.
    - → Int-Test in Task 3 und 4, Store-Test in Task 8.
5. **Abgebrochene Abläufe:**
    - Zurückholen, das mitten im Stapel abbricht, lässt sich fortsetzen und wrappt nichts doppelt kaputt.
    - Eine Rotation des Kontoschlüssels ist atomar: Nach einem Fehler gilt der alte Schlüssel unverändert.
    - Ein zweiter `PUT /keys/me/pending` ersetzt den ersten samt Anfragen.
    - → Int-Tests in Task 3 und 4, Store-Tests in Task 8 und 9.

---

## Dateistruktur nach Phase 2c (neu oder geändert)

```
crates/core/src/crypto/{aad.rs, org.rs}, crates/core/src/account/mod.rs, crates/core/tests/{recovery_wrap.rs, data_key.rs}, crates/core/tests/vectors/recovery.json
crates/core-wasm/src/{org.rs, account.rs}, packages/core-wasm/test/{recoveryWrap.test.ts, dataKey.test.ts}
apps/server/prisma/{schema.prisma, migrations/…_account_recovery}
apps/server/src/services/{KeyService, RecoveryService, MembershipKeyService, OrgService, OrgKeyService, SyncService, VaultService, AuditService}.ts
apps/server/src/routes/{keys.route.ts, recovery.route.ts, orgs.route.ts, vaults.route.ts}, apps/server/src/lib/mails.ts, apps/server/src/templates/mail/{recovery-requested, recovery-request, account-recovered}/{en,de}.njk
apps/server/src/utils/{ErrorCodes.ts, dto.ts}
apps/server/test/integration/{recoveryPolicy, recovery, userKey, membershipRotation}.int.test.ts
apps/web/src/{lib/{keysApi.ts, recoveryApi.ts}, stores/{vault.ts, orgs.ts, items.ts, recovery.ts, rotation.ts}, crypto/{cryptoApi.ts, crypto.worker.ts}}
apps/web/src/components/org/{OrgSettings.vue, RecoveryRequests.vue, RecoveryNotice.vue}, apps/web/src/components/vault/LockedVaults.vue
apps/web/src/views/{RecoverView.vue, RecoveryWaitView.vue, SettingsView.vue, OrgView.vue}, locales/{en,de}.json
apps/web/e2e/recovery.spec.ts
docs/CLIENT.md, BAUPLAN.md, README.md, CHANGELOG.md
```

Die Dateinamen `keysApi.ts` und `recoveryApi.ts` sind Vorschläge. Gibt es schon eine passende API-Datei, nutzt der Implementer sie.

---

### Task 1: Kern und `core-wasm` – Recovery-Wrap und Datenschlüssel-Wrap

**Files:**

- Create: `crates/core/tests/{recovery_wrap.rs, data_key.rs}`, `crates/core/tests/vectors/recovery.json`, `packages/core-wasm/test/{recoveryWrap.test.ts, dataKey.test.ts}`
- Modify: `crates/core/src/crypto/{aad.rs, org.rs}`, `crates/core/src/account/mod.rs`, `crates/core-wasm/src/` (bei den Org- und Konto-Bindings)

**Interfaces:**

- Consumes: `wrap_key`/`unwrap_key`, `derive_user_data_key`, Handles, `testing::wrap_with` für Vektoren.
- Produces (Kern):
    - `aad::membership_recovery(org_id: &str, org_key_id: u32, member_id: &str, membership_key_id: u32) -> Vec<u8>`
    - `aad::user_data_key(user_id: &str, key_id: u32) -> Vec<u8>`
    - `org::wrap_membership_recovery(membership_private, org_public, org_id, org_key_id, member_id, membership_key_id) -> Result<String, CoreError>`
    - `org::unwrap_membership_recovery(envelope, org_private, org_id, org_key_id, member_id, membership_key_id) -> Result<Secret32, CoreError>`
    - `account::wrap_user_data_key(data_key, user_public, user_id, key_id) -> Result<String, CoreError>`
    - `account::unwrap_user_data_key(envelope, user_private, user_id, key_id) -> Result<Secret32, CoreError>`
- Produces (`core-wasm`, alle mit Handles, kein Schlüssel im JS):
    - `wrapMembershipRecovery(membershipHandle, orgPublicKey, orgId, orgKeyId, memberId, membershipKeyId): string`
    - `unwrapMembershipRecovery(orgHandle, envelope, orgId, orgKeyId, memberId, membershipKeyId): number`
    - `wrapUserDataKey(dataKeyHandle, userPublicKey, userId, keyId): string`
    - `unwrapUserDataKey(userHandle, envelope, userId, keyId): number`
    - Vorhanden und wiederverwendet: `setupAccount(userId, keyId, masterPassword)` (neues Paar samt Wraps für jede `keyId`), `newSymmetricKey()`, `deriveUserDataKey(handle)`, `wrapMembershipKey`, `unwrapMembershipKey`, `unlockAccount`, `publicKeyOf`

- [ ] **Step 1: Failing Tests:**

```rust
#[test] fn aad_membership_recovery_and_user_data_key_encoding() // hex vectors
#[test] fn membership_recovery_round_trip_and_each_wrong_field_fails() // jedes Feld einzeln falsch → Decrypt
#[test] fn membership_recovery_and_membership_key_and_org_key_domains_do_not_mix() // alle Richtungen, Fehler ist Decrypt
#[test] fn user_data_key_round_trip_wrong_user_or_key_id_fails()
#[test] fn wrapped_data_key_equals_derived_key_after_rewrap() // abgeleiteter Key → wrap an neuen Kontoschlüssel → unwrap ergibt dieselben Bytes
#[test] fn vectors_recovery_json() // feste Schlüssel, eph, nonce → envelope, beide Domains
```

- [ ] **Step 2: Rot prüfen:** `cargo test -p wirevault-core --test recovery_wrap --test data_key` → FAIL.
- [ ] **Step 3: Umsetzen.** Der Erzeugungsweg der Vektoren steht als Kommentar oben in `tests/recovery_wrap.rs`. Das holt gleich den 2a-Punkt „Hinweis zur Erzeugung der Vektoren fehlt“ für die neuen Dateien nach.
- [ ] **Step 4: Bindings und TS-Tests:**
    - Kette Org Key → Recovery-Wrap → Membership Key → `wrapMembershipKey` an einen neuen Kontoschlüssel → mit dem neuen Kontoschlüssel öffnen.
    - `deriveUserDataKey(alt)` → `wrapUserDataKey` an neu → `unwrapUserDataKey`: Ein mit dem alten Key versiegelter `sealUserData`-Wert öffnet.
    - Negativtest mit falscher `orgKeyId`.
    - Nach `lockAll()` sind die Handles ungültig.
- [ ] **Step 5: Grün:** `cargo test --workspace`, WASM-Build, `npm test -w @wirevault/core-wasm`, Android-Check wie in 2a.
- [ ] **Step 6: Commit:** `git commit -s -m "add the membership recovery wrap and the wrapped user data key to the core"`

---

### Task 2: Server – Recovery-Richtlinie, Recovery-Wrap, Stale Membership Keys

**Files:**

- Create: `src/services/MembershipKeyService.ts` (falls die Membership-Key-Logik nicht schon in `OrgKeyService` liegt, dann dort), `test/integration/recoveryPolicy.int.test.ts`
- Modify:
    - `prisma/schema.prisma` + Migration `account_recovery` (Teil 1)
    - `src/services/{OrgService, OrgKeyService, SyncService, AuditService}.ts`, `src/routes/orgs.route.ts`, `src/utils/{ErrorCodes, dto}.ts`

**Interfaces:**

- Consumes: `lockOrg`, `requireMember`, `isManager`, `authRequest`, Audit, die Stale-Logik aus 2b (Stelle, an der `OrgKey.stale` beim Herabstufen und Entfernen gesetzt wird), die Org-Key-Rotation aus 2b.
- Produces:
    - **Schema:** `OrgKey.recoveryEnabled Boolean @default(false)`; `MembershipKey.recoveryWrap String? @db.Text`, `recoveryOrgKeyId Int?`, `stale Boolean @default(false)`.
    - **Routen:**
        - `PATCH /api/v1/orgs/:orgId/policy` (wie in den Global Constraints).
        - `PUT /api/v1/orgs/:orgId/membership-key/recovery` mit Body `{ orgKeyId, envelope }` (Envelope-Muster `wv1.x25519-xc20p`, höchstens 512 Zeichen):
            - eigenes Mitglied, `requireUnlockedUser`, Org-Lock
            - Fehler: `RC-OFF`; `M-VER`, wenn kein Membership Key da ist; `RO-VER`, wenn `orgKeyId` nicht die aktuelle `keyId` ist; `RO-ORD`, wenn der Org Key `stale` ist
            - `204`, Audit `member.recovery.wrap`
    - **Sync:**
        - `orgs[].policy.recoveryEnabled`
        - `orgs[].membership.key.recovery: null | { orgKeyId }`, ohne Envelope: Den eigenen Recovery-Wrap braucht der eigene Client nicht.
        - `orgs[].membership.key.stale`
    - **Mitgliederliste** (`GET /orgs/:orgId/members` aus 2a): `recovery: boolean` pro Mitglied (Wrap an den aktuellen Org Key vorhanden), damit Admins sehen, wer wiederherstellbar ist.
    - **Org-Key-Rotation (2b):** Löscht in derselben Transaktion alle `recoveryWrap`s mit `recoveryOrgKeyId < neue keyId`. Die betroffenen Clients legen sie nach dem nächsten Sync neu an.
    - **Stale:** Die Regel aus den Global Constraints an derselben Stelle wie `OrgKey.stale`.

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'recovery is off by default; a manager switches it on with a fresh session; a plain member gets 403'
);
test(
	'recovery cannot be switched on while D36 is off, and D36 cannot be switched off while recovery is on (409 RC-D36)'
);
test(
	'switching recovery off deletes every recovery wrap and every open recovery request of the org'
);
test(
	'a member stores a recovery wrap for the current org key; RC-OFF when off, RO-VER for an old org key id, RO-ORD while the org key is stale'
);
test(
	'the sync shows recoveryEnabled, the own recovery org key id and stale; the member list shows who has a current recovery wrap'
);
test('rotating the org key deletes recovery wraps to the old key id');
test(
	'removing or demoting an org key holder while recovery is on marks every membership key with a recovery wrap stale; with recovery off nothing is marked'
);
test(
	'the policy change writes org.policy.update with recoveryEnabled; the wrap writes member.recovery.wrap'
);
```

- [ ] **Step 2: Rot prüfen:** `docker compose exec wirevault_dev sh -c 'cd /workspace/apps/server && npm run test:int -- recoveryPolicy'` → FAIL. (`test:int` setzt nur die Test-Datenbank zurück.)
- [ ] **Step 3: Umsetzen.** Migration im Container (`npx prisma migrate dev --name account_recovery`). Die neuen Codes kommen in `ErrorCodes.ts`.
- [ ] **Step 4: Grün:** Unit- und Int-Tests des Servers, `format:check`, `lint`.
- [ ] **Step 5: Commit:** `git commit -s -m "add the org recovery policy, the membership recovery wrap and stale membership keys"`

---

### Task 3: Server – wartender Kontoschlüssel, Recovery-Anfragen, Bestätigen

**Files:**

- Create: `src/services/RecoveryService.ts`, `src/routes/recovery.route.ts`, `src/templates/mail/{recovery-requested, recovery-request, account-recovered}/{en,de}.njk`, `test/integration/recovery.int.test.ts`
- Modify:
    - `prisma/schema.prisma` + Migration `account_recovery` (Teil 2, eigene Migration)
    - `src/services/{KeyService, AuditService}.ts`, `src/routes/keys.route.ts`, `src/lib/mails.ts`, `src/config/routes.ts`, `src/utils/{ErrorCodes, dto}.ts`

**Interfaces:**

- Consumes: Task 2 (Recovery-Wrap, Richtlinie), `requireUser`, `requireFreshUser`, `requireUnlockedUser`, Org-Lock, Mail-Helfer.
- Produces:
    - **Schema:**

        ```prisma
        model InactiveUserKey { userId String; user User @relation(… onDelete: Cascade); keyId Int; state String @db.VarChar(16); publicKey Bytes @db.Binary(32); dataKeyWrap String? @db.Text; createdAt DateTime @default(now()); @@id([userId, keyId]) }
        model RecoveryRequest { id String @id @default(uuid()); orgId String; org Organization @relation(… onDelete: Cascade); memberId String; member Member @relation(… onDelete: Cascade); userKeyId Int; createdAt DateTime @default(now()); @@unique([orgId, memberId]) }
        ```

        Dazu `UserKeys.dataKeyWrap String? @db.Text`.

    - **Routen:**
        - `GET /api/v1/keys/me` liefert zusätzlich:
            - `dataKeyWrap`
            - `pending: null | { keyId, publicKey, createdAt }`
            - `sealed: [{ keyId, publicKey, dataKeyWrap, createdAt, wraps: [{ id, type, label, kdfSalt, kdfParams, envelope, usedAt }] }]`
            - `wraps` bleibt wie gehabt.
        - `PUT /api/v1/keys/me/pending` mit Body `{ keyId, publicKey, password: Wrap, recovery: Wrap[8], dataKeyWrap }`:
            - `requireFreshUser`, ohne Schlüsselbeweis (das Mitglied hat den alten Schlüssel nicht).
            - `keyId` muss aktiv + 1 sein, sonst `K-VER`.
            - Ersetzt einen vorhandenen wartenden Schlüssel samt Wraps und aller Anfragen, die auf ihn zielen.
            - `201`, Audit `user.key.pending`, Mail `recovery-requested`.
        - `DELETE /api/v1/keys/me/pending`: `requireUnlockedUser` (Beweis mit dem aktiven Schlüssel). Löscht ihn samt Wraps und Anfragen. `204`, Audit `user.key.pending.cancel`; `K-PEND`, wenn keiner da ist.
        - `GET /api/v1/keys/me/recovery-orgs`: `requireUser`. Antwort `[{ orgId, name, orgKey: { keyId, publicKey }, request: null | { id, userKeyId, createdAt } }]`: alle Orgs mit Recovery an und eigenem Recovery-Wrap an den aktuellen Org Key.
        - `POST /api/v1/orgs/:orgId/recovery-requests` mit Body `{ userKeyId }`:
            - `requireFreshUser`.
            - Ziel ist der wartende Schlüssel, falls `userKeyId` gleich dessen `keyId` ist, sonst der aktive mit derselben `keyId`. Andernfalls `K-VER`.
            - Fehler `RC-OFF`, `RC-NW`.
            - `201 { id }`, Audit `member.recovery.request`, Mail `recovery-request` an die Owner und Admins mit Org Key.
        - `GET /api/v1/orgs/:orgId/recovery-requests`: Owner und Admins mit Org Key, `requireUnlockedUser`. Antwort `[{ id, memberId, userId, name, email, createdAt, userKey: { keyId, publicKey }, membershipKey: { keyId, publicKey }, recovery: { orgKeyId, envelope } }]`.
        - `POST /api/v1/recovery-requests/:id/approve` mit Body `{ privateWrap }`:
            - `requireFreshUser` und `requireUnlockedUser`.
            - Nur ein Manager mit `OrgKeyGrant` der aktuellen `keyId`, nicht der Betroffene selbst.
            - Unter Org-Lock, in einer Transaktion:
                1. `RC-GONE` prüfen.
                2. Ist das Ziel der wartende Schlüssel: Der aktive `UserKeys`-Eintrag wird `InactiveUserKey` mit `sealed`, seine Wraps bekommen `sealed`. Der wartende wird `UserKeys`, seine Wraps bekommen `active`. Alle `SessionKeyProof`s des Kontos werden gelöscht.
                3. `MembershipKey.privateWrap` wird ersetzt.
                4. Die Anfrage wird gelöscht.
            - `204`, Audit `member.recovery.approve`, Mail `account-recovered`.
        - `DELETE /api/v1/recovery-requests/:id`: Das Mitglied selbst (`requireUser`, Audit `member.recovery.cancel`) oder ein Manager mit Org Key (`requireUnlockedUser`, Audit `member.recovery.reject`). `204`.
    - **Austritt und Entfernen** (`release` aus 2a) löschen die Recovery-Anfragen des Mitglieds.
    - **Rate-Limits pro Route** wie in den Global Constraints.

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'with the login password only, a user creates a pending key (K-VER for a wrong key id); the active key stays and unlock data is unchanged; a mail goes out'
);
test(
	'a second PUT pending replaces the first key, its wraps and the requests that targeted it'
);
test(
	'the member cancels the pending key with a proof of the active key; every request becomes RC-GONE'
);
test(
	'recovery-orgs lists only orgs with recovery on and a current own recovery wrap'
);
test(
	'a recovery request needs recovery on and a current recovery wrap (RC-OFF, RC-NW); a new one replaces the old'
);
test(
	'only a manager holding the current org key lists and approves; the member cannot approve their own request (RC-SELF); a plain member gets 403'
);
test(
	'approving activates the pending key, seals the old key with its password and recovery wraps, replaces the membership wrap and deletes every key proof of the account'
);
test(
	'after the approval a session of the member with the old key gets K-PR on sync and K-PF on a new proof'
);
test(
	'a second org approves onto the now active key without another key switch; its request targets the active key id'
);
test(
	'a request becomes RC-GONE when the member left, the membership key or the recovery org key id changed, or the target key is gone'
);
test(
	'approve writes member.recovery.approve and mails the member; reject and cancel write their actions'
);
test('PUT pending and recovery-requests are rate limited per route');
```

- [ ] **Step 2: Rot prüfen:** `npm run test:int -- recovery` → FAIL.
- [ ] **Step 3: Umsetzen.**
    - Die Abläufe liegen in `RecoveryService` und nehmen einen `tx`, wie in 2b.
    - Der Org-Lock kommt vor den Konto-Zeilen. Zwei Bestätigungen für dasselbe Konto aus zwei Orgs dürfen nicht beide den Schlüssel tauschen. Deshalb sperrt die Transaktion zusätzlich die `UserKeys`-Zeile (`FOR UPDATE`).
    - Die Mails gehen erst nach dem Commit raus.
- [ ] **Step 4: Grün:** Server-Tests, `format:check`, `lint`.
- [ ] **Step 5: Commit:** `git commit -s -m "add pending account keys, recovery requests and approval by an org manager"`

---

### Task 4: Server – Zurückholen, Rotation des Kontoschlüssels, gesperrte Vaults löschen

**Files:**

- Create: `test/integration/userKey.int.test.ts`
- Modify: `src/services/{KeyService, VaultService, AuditService}.ts`, `src/routes/{keys.route.ts, vaults.route.ts}`, `src/utils/ErrorCodes.ts`

**Interfaces:**

- Consumes: Task 3 (Generationen, `InactiveUserKey`), `VaultService` (Löschen), `Folder`, `ItemUserMeta`, `MembershipKey`.
- Produces:
    - `GET /api/v1/keys/me/envelopes`: `requireUnlockedUser`. Antwort `{ grants: [{ vaultId, keyVersion, envelope }], membershipKeys: [{ memberId, orgId, keyId, privateWrap }] }`, alle eigenen User-Grants (alle Versionen, auch während einer Vault-Rotation) und alle eigenen Membership Keys. Grundlage für `rotate` (Task 9) und das Zurückholen (Task 8).
    - `POST /api/v1/keys/me/sealed/:keyId/merge`:
        - Body `{ grants: [{ vaultId, keyVersion, envelope }], membershipKeys: [{ memberId, privateWrap }], folders: [{ id, name }], metas: [{ itemId, data }] }`, insgesamt höchstens 500 Einträge.
        - `requireUnlockedUser`.
        - Nur eigene Objekte: User-Grants mit `granteeId = userId`, eigene Membership Keys, eigene Ordner und Metadaten; sonst `404 VA-NF` bzw. `404 K-NF`.
        - Ordner und Metadaten bekommen `revision + 1`, damit andere Geräte sie neu laden.
        - `K-NF`, wenn kein versiegelter Schlüssel mit dieser `keyId` existiert.
        - `204`. Audit `user.key.restore` einmal pro Schlüssel, beim ersten Stapel.
    - `DELETE /api/v1/keys/me/sealed/:keyId`: `requireFreshUser` und `requireUnlockedUser`. Löscht den Schlüssel und seine Wraps. `204`, Audit `user.key.sealed.delete`.
    - `DELETE /api/v1/vaults/:id?withItems=1`: nur für ein privates Vault (`ownerUserId` = Aufrufer, `manage`). Löscht Einträge und Verlauf in derselben Transaktion. Org-Vaults antworten wie bisher mit `VA-NE`.
    - `POST /api/v1/keys/me/rotate`:
        - Body `{ keyId, publicKey, password: Wrap, recovery: Wrap[8], dataKeyWrap, grants: [{ vaultId, keyVersion, envelope }], membershipKeys: [{ memberId, privateWrap }] }`.
        - `requireFreshUser` und `requireUnlockedUser`.
        - `K-PEND` bei wartendem, `K-SEAL` bei versiegeltem Schlüssel, `K-VER` bei falscher `keyId`.
        - `grants` muss genau die Menge aller eigenen User-Grants sein, alle Versionen. `membershipKeys` muss genau alle eigenen Membership Keys enthalten. Sonst `K-SET`.
        - Eine Transaktion tauscht Schlüssel, Wraps und Envelopes. Die alten Wraps werden gelöscht, nicht versiegelt. Die `SessionKeyProof`s aller anderen Sitzungen werden gelöscht.
        - Alle eigenen privaten Vaults werden `keyStale` (ohne `exposedAt`).
        - `204`, Audit `user.key.rotate`.

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'merge re-wraps own user grants, membership keys, folders and metas of a sealed key in batches; foreign ids are 404; folders and metas get a new revision'
);
test('merge is idempotent: the same batch twice leaves the latest envelopes');
test(
	'deleting the sealed key removes it with its wraps; merge afterwards is K-NF'
);
test(
	'a private vault deletes with its items via withItems=1; an org vault still answers VA-NE'
);
test(
	'rotate swaps the key, password and recovery wraps, the data key wrap, every own user grant and membership wrap in one transaction'
);
test(
	'rotate refuses an incomplete or foreign set (K-SET), a wrong key id (K-VER), a pending (K-PEND) or sealed key (K-SEAL), and changes nothing'
);
test(
	'rotate keeps the own key proof, deletes the proofs of other sessions and marks own private vaults keyStale without exposedAt'
);
```

- [ ] **Step 2: Rot prüfen:** `npm run test:int -- userKey` → FAIL.
- [ ] **Step 3: Umsetzen.** Die Body-Grenze von `rotate` reicht für 2000 Grants. Mehr verweigert die Route mit `413`, mit einem Kommentar `shortcut:`.
- [ ] **Step 4: Grün.**
- [ ] **Step 5: Commit:** `git commit -s -m "restore data of a sealed account key, rotate the account key and delete locked private vaults"`

---

### Task 5: Server – Rotation des Membership Keys

**Files:**

- Create: `test/integration/membershipRotation.int.test.ts`
- Modify: `src/services/{MembershipKeyService, KeyRequestService, RotationService}.ts`, `src/routes/orgs.route.ts`

**Interfaces:**

- Consumes: Task 2 (`stale`, Recovery-Wrap), `VaultGrant` (`member`), `TeamKeyGrant` (`member`), `OrgKeyGrant`, die KeyRequest-Regeln aus 2a/2b.
- Produces:
    - `GET /api/v1/orgs/:orgId/membership-key/envelopes`: eigenes Mitglied, `requireUnlockedUser`. Antwort `{ vaultGrants: [{ vaultId, keyVersion, envelope }], teamKeyGrants: [{ teamId, keyId, envelope }], orgKeyGrants: [{ keyId, envelope }] }`: genau die Menge, die `rotate` verlangt.
    - `POST /api/v1/orgs/:orgId/membership-key/rotate`:
        - Body `{ keyId, publicKey, privateWrap, recovery: null | { orgKeyId, envelope }, vaultGrants: [{ vaultId, keyVersion, envelope }], teamKeyGrants: [{ teamId, keyId, envelope }], orgKeyGrants: [{ keyId, envelope }] }`.
        - Eigenes Mitglied, `requireUnlockedUser`, Org-Lock.
        - `keyId` muss alt + 1 sein, sonst `M-VER`. Bei stale Org Key gilt `RO-ORD`: Erst muss der Org Key rotieren, sonst ginge der neue Recovery-Wrap an einen offengelegten Key.
        - Die drei Listen müssen genau alle Envelopes an diesen Membership Key enthalten, sonst `K-SET`.
        - Bei Recovery an ist `recovery` Pflicht und muss an den aktuellen Org Key gehen (`RO-VER`).
        - Eine Transaktion ersetzt alles und setzt `stale = false`.
        - Offene `team_key`- und `org_key`-Requests für dieses Mitglied werden auf die neue Membership-`keyId` umgeschrieben bzw. neu angelegt, wie 2b es beim Wechsel des Membership Keys verlangt.
        - `204`, Audit `member.key.rotate`.
    - Läuft eine Vault-Rotation (2b), gilt der Empfänger-Satz weiter mit `memberId`. Ein Grant, den die Rotation an den alten Membership Key gewrappt hat, fällt unter `K-SET` und wird mit umgewrappt. Kein Sonderfall.

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'a member rotates their stale membership key: every vault, team key and org key envelope is replaced, a new recovery wrap is stored, stale is cleared'
);
test(
	'an incomplete set is K-SET, a wrong key id M-VER, a stale org key RO-ORD, a missing or old recovery wrap with recovery on RO-VER; nothing changes'
);
test(
	'after org key rotation and membership rotation the old org key opens neither the new recovery wrap nor anything wrapped to the new membership key'
);
test(
	'open team_key and org_key requests for the member follow the new membership key id'
);
test(
	'a membership rotation during a vault rotation keeps the vault rotation completable'
);
```

- [ ] **Step 2: Rot prüfen:** `npm run test:int -- membershipRotation` → FAIL. Der dritte Test öffnet die Wraps mit Testschlüsseln über `@wirevault/core-wasm` wie die Rotationstests aus 2b.
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün:** Server komplett (Unit + Int).
- [ ] **Step 5: Commit:** `git commit -s -m "rotate a stale membership key with every envelope wrapped to it"`

---

### Task 6: Web – Richtlinie, automatischer Recovery-Wrap, Hinweis

**Files:**

- Create: `src/components/org/RecoveryNotice.vue`
- Modify: `src/stores/orgs.ts`, `src/lib/orgApi.ts`, `src/components/org/{OrgSettings.vue, MemberList.vue}`, `src/views/OrgView.vue`, `src/crypto/{cryptoApi.ts, crypto.worker.ts}`, `locales/{en,de}.json`
- Test: `src/stores/orgs.test.ts`, `src/components/org/org.test.ts`

**Interfaces:**

- Consumes: Task 1 (`wrapMembershipRecovery`), Task 2 (Sync-Felder, `PUT …/membership-key/recovery`, `PATCH …/policy`), `ReauthPrompt` für `A-RA`, `Fingerprint.vue`.
- Produces:
    - `orgs` store: Nach jedem Sync gilt für jede Org mit `policy.recoveryEnabled`, offenem eigenem Membership Key, nicht-`stale` Org Key und fehlender oder alter `recovery.orgKeyId`: `wrapMembershipRecovery(membershipHandle, orgKey.publicKey, …)` → `PUT`.
        - Der Org Key kommt aus dem Sync; ein Mitglied ohne Org Key kann ihn nicht öffnen (D38). Der Hinweis zeigt deshalb den Fingerprint.
        - Fehler bleiben pro Org und blockieren nichts.
    - `RecoveryNotice.vue` in `OrgView`, solange Recovery an ist:
        - Text: „Admins dieser Organisation können dein Konto wiederherstellen, wenn du Master-Passwort und Recovery-Codes verlierst. Sie sehen dabei nur Daten dieser Organisation.“
        - Dazu der Org-Fingerprint und der Zustand „eingerichtet“ / „wird eingerichtet“.
    - `OrgSettings.vue`: Schalter „Account-Recovery“.
        - Deaktiviert mit Erklärung, solange D36 aus ist. Umgekehrt ist der D36-Schalter bei Recovery an deaktiviert und erklärt.
        - Der Fehlertext `RC-D36` steht in `useOrgErrorText`.
    - `MemberList.vue`: Spalte bzw. Abzeichen „wiederherstellbar“ aus `recovery`.

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'with recovery on, an unlocked member wraps the opened membership key to the sync org key and stores it once'
);
test(
	'no wrap while the org key is stale or missing, with recovery off, or when the stored org key id is current'
);
test('an old recovery org key id leads to a new wrap after org key rotation');
test(
	'the notice shows the org fingerprint and the state; the settings switch is disabled with D36 off and the D36 switch with recovery on'
);
test('switching recovery on asks for re-authentication on A-RA and retries');
```

- [ ] **Step 2: Rot prüfen:** `npm test -w @wirevault/web -- orgs org.test` → FAIL.
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün:** Web-Tests, `format:check`, `lint`.
- [ ] **Step 5: Commit:** `git commit -s -m "set up the membership recovery wrap and the recovery policy in the web app"`

---

### Task 7: Web – Wiederherstellen anfragen und bestätigen

**Files:**

- Create: `src/stores/recovery.ts`, `src/lib/recoveryApi.ts`, `src/views/RecoveryWaitView.vue`, `src/components/org/RecoveryRequests.vue`
- Modify: `src/views/{RecoverView.vue, OrgView.vue}`, `src/stores/vault.ts`, `src/router` (Route für `RecoveryWaitView`), `locales/{en,de}.json`
- Test: `src/stores/recovery.test.ts`, `src/views/recoverView.test.ts` (oder bestehende View-Tests erweitern)

**Interfaces:**

- Consumes: Task 3 (Routen), `setupAccount`, `newSymmetricKey`, `wrapUserDataKey`, `unwrapMembershipRecovery`, `unwrapOrgKey`-Kette aus `orgs`, `wrapMembershipKey`, `publicKeyOf`, `fingerprint`, `assertStrong` aus `vault`.
- Produces:
    - **Mitglied** (`RecoverView`): Neben „Recovery-Code“ gibt es den Weg „Über eine Organisation“, sichtbar, wenn `GET /keys/me/recovery-orgs` nicht leer ist. Ablauf:
        1. Hinweis: „Private Vaults und andere Organisationen bleiben gesperrt, bis du einen alten Recovery-Code oder dein altes Master-Passwort eingibst.“
        2. Neues Master-Passwort mit Stärkeprüfung.
        3. `setupAccount(userId, activeKeyId + 1, pw)`, neuer Datenschlüssel (`newSymmetricKey` → `wrapUserDataKey`), `PUT /keys/me/pending` (bei `A-RA`: Login-Passwort, neu anmelden, wiederholen).
        4. Anfragen an die gewählten Orgs.
        5. Die acht neuen Codes einmal zeigen und bestätigen lassen (wie beim Einrichten).
        6. `RecoveryWaitView`: zeigt pro Org den Stand und den Fingerprint des neuen Schlüssels zum Vorlesen. Fragt alle 30 Sekunden `GET /keys/me` ab. Ist der wartende Schlüssel aktiv, geht es zum Entsperren mit dem neuen Passwort.
    - Steht ein wartender Schlüssel offen, während jemand mit dem **alten** Passwort entsperrt, zeigt die App einen Banner: „Es wurde eine Wiederherstellung angefragt. Warst du das nicht? [Abbrechen]“ (`DELETE /keys/me/pending`).
    - **Admin** (`RecoveryRequests.vue` in `OrgView`, nur für Manager mit Org Key): Liste mit Name, E-Mail, Zeitpunkt und Fingerprint des Ziel-Schlüssels, dazu „Bestätigen“ und „Ablehnen“. Bestätigen:
        - Bestätigungsdialog: „Hast du mit <Name> gesprochen und den Fingerprint verglichen?“
        - `unwrapMembershipRecovery(orgHandle, …)`, dann `publicKeyOf(handle)` == `membershipKey.publicKey` (sonst Abbruch).
        - `wrapMembershipKey(handle, userKey.publicKey, userId, orgId, membershipKey.keyId)` → `approve` (Beweis, `A-RA`).
        - Das Handle wird immer freigegeben.
    - `vault` store: Scheitert ein Beweis mit `K-PF`, sperrt sich der Client und zeigt „Dein Kontoschlüssel wurde geändert. Bitte neu entsperren.“

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'the member flow sets up key id + 1 with a fresh data key, sends pending and one request per chosen org, shows the codes once'
);
test(
	'the wait view polls and moves to unlock when the pending key became active'
);
test(
	'unlocking with the old password while a key is pending shows the banner; cancel deletes the pending key'
);
test(
	'an admin approval opens the recovery wrap with the org key, refuses when the opened public key differs from the member list, and wraps to the target user key'
);
test(
	'approval is not offered for the own request and not to managers without the org key'
);
test('a K-PF on a proof locks the client with the key-changed message');
```

- [ ] **Step 2: Rot prüfen** → FAIL.
- [ ] **Step 3: Umsetzen.** Fehlertexte für `RC-*`, `K-VER` und `K-PEND` stehen in `useOrgErrorText` bzw. dem Fehlertext der Konto-Views.
- [ ] **Step 4: Grün.**
- [ ] **Step 5: Commit:** `git commit -s -m "request an account recovery through an org and approve it as an org manager"`

---

### Task 8: Web – gesperrte Daten anzeigen und zurückholen

**Files:**

- Create: `src/components/vault/LockedVaults.vue`
- Modify: `src/stores/{vault.ts, items.ts, orgs.ts}`, `src/views/{SettingsView.vue, VaultView.vue}`, `locales/{en,de}.json`
- Test: `src/stores/vault.test.ts`, `src/stores/items.test.ts`, `src/stores/orgs.test.ts`

**Interfaces:**

- Consumes: Task 1 (`unwrapUserDataKey`, `wrapUserDataKey`), Task 3 (`sealed` in `/keys/me`), Task 4 (`merge`, `DELETE sealed`, `withItems`), `unlockAccount`, `wrapVaultKey`, `wrapMembershipKey`, `sealUserData`/`openUserData`.
- Produces:
    - **Datenschlüssel:** Beim Entsperren gilt `dataKeyWrap ? unwrapUserDataKey(handle, …) : deriveUserDataKey(handle)`. Das ersetzt die direkte Ableitung in `items.ts`.
    - **Gesperrt statt manipuliert:** Gibt es einen versiegelten Schlüssel, gelten private Vaults, deren Grant der aktive Schlüssel nicht öffnet, als `locked`. Dasselbe gilt für Orgs, deren Membership Key er nicht öffnet. Ordner und Metadaten, die der aktive Datenschlüssel nicht öffnet, fallen weg (Eintrag ohne Ordner), statt zu warnen. Ohne versiegelten Schlüssel bleibt die Warnung wie bisher.
    - **`LockedVaults.vue`** (Sidebar bzw. Einstellungen):
        - Listet gesperrte Vaults und Orgs.
        - „Zurückholen“ mit altem Master-Passwort oder altem Recovery-Code.
        - „Gesperrtes Vault löschen“ (`withItems=1`, mit Bestätigung).
        - „Alten Schlüssel aufgeben“ (`DELETE sealed`, mit Warnung).
    - **Zurückholen** (`vault.restoreSealed(keyId, secret)`):
        1. Den versiegelten Schlüssel öffnen: `unlockAccount` mit dessen `keyId`, Wrap und `publicKey`, Code-Wraps in der Reihenfolge aus „Recover“.
        2. Alles sammeln, was der alte öffnet und der aktive nicht: User-Grants und Membership-Key-Wraps aus `GET /keys/me/envelopes`, Ordner und Metadaten aus dem Sync (alter Datenschlüssel aus `dataKeyWrap` oder abgeleitet). Neu wrappen bzw. versiegeln für den aktiven Schlüssel.
        3. `merge` in Stapeln zu höchstens 500.
        4. Danach `DELETE sealed` und neu laden.
        5. Bricht es ab, setzt der nächste Versuch einfach neu an, weil nur Gesperrtes gesammelt wird. Benutzte Codes markiert der Client wie beim „Recover“.
    - Alle Handles werden in `finally` freigegeben, auch der alte Schlüssel.

- [ ] **Step 1: Failing Tests:**

```ts
test('unlock uses the wrapped data key when present and derives it otherwise');
test(
	'with a sealed key, an unreadable private vault and org show as locked, not as tampered; without one the tamper warning stays'
);
test(
	'restore with an old recovery code re-wraps grants and membership keys, reseals folders and metas, then deletes the sealed key'
);
test(
	'restore with the old master password works the same; a wrong secret changes nothing'
);
test('an interrupted restore resumes and only sends what is still locked');
test('a locked private vault is deleted with its items after confirmation');
```

- [ ] **Step 2: Rot prüfen** → FAIL.
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün.**
- [ ] **Step 5: Commit:** `git commit -s -m "show data of a sealed account key as locked and restore it with an old secret"`

---

### Task 9: Web – Kontoschlüssel rotieren, Membership-Rotation in der Engine

**Files:**

- Modify: `src/stores/{vault.ts, rotation.ts}`, `src/views/SettingsView.vue`, `src/components/vault/RotationStatus.vue`, `locales/{en,de}.json`
- Test: `src/stores/vault.test.ts`, `src/stores/rotation.test.ts`

**Interfaces:**

- Consumes: Task 4 (`rotate`), Task 5 (`membership-key/rotate`), die Engine aus 2b (Reihenfolge, Stapel, Backoff, Fehler pro Subjekt), `setupAccount`, `wrapUserDataKey`, `wrapVaultKey`, `wrapMembershipKey`, `wrapTeamKey`, `wrapOrgKey`, `wrapMembershipRecovery`.
- Produces:
    - **Einstellungen → „Kontoschlüssel erneuern“** (`vault.rotateAccountKey(masterPassword)`):
        - Nur ohne wartenden und ohne versiegelten Schlüssel, sonst erklärender Hinweis.
        - Das Master-Passwort wird erneut abgefragt und geprüft (Entsperren mit dem aktiven Wrap).
        - `setupAccount(userId, keyId + 1, pw)`. Den bisherigen Datenschlüssel an den neuen wrappen.
        - Alle eigenen User-Grants und Membership Keys aus `GET /keys/me/envelopes` (Task 4) mit dem alten Schlüssel öffnen und an den neuen wrappen.
        - `rotate` aufrufen (Beweis, `A-RA`). Danach das neue Handle übernehmen und die acht neuen Codes einmal zeigen.
        - Schlägt etwas fehl, bleibt der alte Schlüssel offen, und der neue Handle wird freigegeben.
    - **Engine:** Neuer Schritt `membership` zwischen Org und Team. Für jede Org mit `membership.key.stale`, solange der Org Key nicht `stale` ist:
        - Neues Paar mit `newKeyPair()`.
        - Alle Envelopes an den alten Membership Key öffnen: Vault-Grants über `via: member`, Team-Key-Grants, `OrgKeyGrant`. Neu wrappen an den neuen Key und den Recovery-Wrap an den aktuellen Org Key anlegen.
        - Die Envelopes kommen aus `GET …/membership-key/envelopes` (Task 5).
        - `rotate`. Bei `K-SET` neu laden und im nächsten Durchgang wiederholen.
    - Die 2b-Punkte aus Anhang A zur Engine (Stillstand nach `429`, liegen gebliebener Fehler bei `again = true`) werden hier mit erledigt.

- [ ] **Step 1: Failing Tests:**

```ts
test(
	'rotating the account key re-wraps every own grant and membership key, wraps the old data key, sends one rotate and shows new codes'
);
test('a failed rotate keeps the old key usable and releases the new handle');
test(
	'the engine rotates a stale membership key after the org key and before teams; not while the org key is stale'
);
test(
	'membership rotation re-wraps vault, team and org key envelopes and adds a recovery wrap to the current org key; K-SET reloads and retries'
);
test('after a 429 the engine resumes without waiting for the next sync');
test(
	'a stale per-subject error is cleared when the subject succeeds on a re-entered run'
);
```

- [ ] **Step 2: Rot prüfen** → FAIL.
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Grün.**
- [ ] **Step 5: Commit:** `git commit -s -m "rotate the account key in settings and stale membership keys in the rotation engine"`

---

### Task 10: E2E, Protokoll und Gesamtlauf

**Files:**

- Create: `apps/web/e2e/recovery.spec.ts`
- Modify: `docs/CLIENT.md`, `BAUPLAN.md`, `README.md`, `CHANGELOG.md`, `apps/web/e2e/database.ts` (falls Helfer fehlen)

**Interfaces:**

- Consumes: alles aus Task 1 bis 9.
- Produces:
    - **`recovery.spec.ts`** (Playwright, `workers: 1`, nur gegen die E2E-Datenbank):
        1. Owner A schaltet Recovery an. Mitglied B sieht den Hinweis, und der Recovery-Wrap steht in der Datenbank.
        2. B hat ein privates Vault mit einem Eintrag und einem Ordner. B „vergisst“ das Passwort und fragt über die Org an. Danach Mail-Prüfung über maildev.
        3. A sieht die Anfrage mit dem Fingerprint und bestätigt. B entsperrt mit dem neuen Passwort und sieht das Org-Vault. Das private Vault ist „gesperrt“.
        4. B holt mit einem alten Recovery-Code zurück: Das private Vault, der Eintrag und der Ordner sind wieder da, der versiegelte Schlüssel ist weg.
        5. A entfernt Admin C, der den Org Key hatte. Nach dem nächsten Entsperren von A und B sind Org Key, Membership Key von B und Org-Vault rotiert. Der alte Org Key öffnet den neuen Recovery-Wrap von B nicht (Prüfung über die Datenbank und `core-wasm`).
        6. B erneuert den Kontoschlüssel in den Einstellungen. Eine zweite Sitzung von B wird gesperrt.
    - **`docs/CLIENT.md`:**
        - Neuer Abschnitt „Account recovery and key changes (2c)“ mit AAD-Domains, Generationen, Flows, Endpunkten und Fehlern.
        - Die Flows „Unlock“ (Datenschlüssel) und „Recover“ (Weg über die Org) ergänzt.
        - Die Zeile „`membership-recovery/v1` is reserved“ ersetzt.
        - Known limitations: Der wartende Kontoschlüssel kommt vom Server, deshalb der Fingerprint-Vergleich (D38). Wer vor der Membership-Rotation noch nicht online war, hat bis dahin Envelopes an einen offengelegten Membership Key. Die Rotation des Kontoschlüssels rotiert keine Membership Keys.
    - **`BAUPLAN.md` v0.16:**
        - D21 präzisiert: Recovery nur mit D36, Bestätigung von Hand, alter Schlüssel versiegelt.
        - 6.2 angepasst: Die „angebotene Rotation des Membership Keys nach Recovery“ entfällt (P8).
        - Phase-2-Stand: 2c umgesetzt, Provisioner als 2c2.
    - **README** und **CHANGELOG** `[Unreleased]`.

- [ ] **Step 1:** `recovery.spec.ts` schreiben und laufen lassen: `docker compose exec wirevault_dev sh -c 'cd /workspace/apps/web && npx playwright test recovery'` (die Konfiguration nutzt die E2E-Datenbank; nie gegen die Dev-Datenbank).
- [ ] **Step 2:** Doku schreiben.
- [ ] **Step 3: Gesamtlauf, nacheinander** (vorher `free -h`):
    - `cargo test --workspace`
    - Server Unit und Int
    - Web
    - `npm test -w @wirevault/core-wasm`
    - volle E2E-Suite
    - `scripts/smoke-image.sh`
    - `format:check`, `lint`
- [ ] **Step 4: Commit:** `git commit -s -m "check account recovery end to end and document the recovery protocol"`

---

## Rulings in diesem Plan (zur Prüfung)

| #   | Entscheidung                                                                                                                    | Warum                                                                                                                                                               | Kosten, falls falsch                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| P1  | **Bestätigung von Hand durch einen anderen Owner/Admin mit Org Key** (deine Antwort)                                            | Login-Passwort und 2FA allein dürfen keine Org-Daten freigeben                                                                                                      | Langsamer; eine automatische Bestätigung ließe sich später als Org-Option ergänzen                 |
| P2  | **Recovery nur bei D36 an** (deine Antwort)                                                                                     | Mit Recovery öffnet jeder Admin jeden Membership Key; D36 aus würde sonst nichts versprechen                                                                        | Orgs ohne D36 haben keine Recovery                                                                 |
| P3  | **Alter Schlüssel versiegelt, Zurückholen mit altem Geheimnis** (deine Antwort)                                                 | Nichts geht still verloren                                                                                                                                          | Mehr Code (`merge`, gesperrte Anzeige)                                                             |
| P4  | **Wartender Schlüssel, aktiv erst nach Bestätigung**; Abbrechen mit dem alten Master-Passwort                                   | Ein Angreifer mit Login-Passwort kann das Konto nicht aussperren; das echte Mitglied bekommt eine Mail                                                              | Ein Schritt mehr für das Mitglied (Wartebildschirm)                                                |
| P5  | **Datenschlüssel als Wrap** (`dataKeyWrap`, `null` = abgeleitet)                                                                | Die Rotation muss Ordner und Metadaten nicht neu versiegeln; alte Konten brauchen keine Migration                                                                   | Eine Kernfunktion und ein Feld mehr                                                                |
| P6  | **Membership Keys `stale`, wenn ein Org-Key-Halter geht, solange Recovery an ist**; Reihenfolge Org → Membership → Team → Vault | Der Ausgeschiedene konnte alle Recovery-Wraps öffnen; sonst wäre die 2b-Rotation gegen ihn wirkungslos                                                              | Zusätzliche Rotationen nach jedem Admin-Abgang                                                     |
| P7  | **Rotation des Kontoschlüssels markiert private Vaults `keyStale`**, rotiert aber keine Membership Keys                         | Ein offengelegter Kontoschlüssel kannte die Vault Keys; die Engine aus 2b rotiert sie ohnehin. Org-Seite: Membership Keys gehören zur Org und rotieren über `stale` | Bei Verdacht auf Kompromittierung bleiben Org-Daten bis zu einem Admin-Abgang offen (dokumentiert) |
| P8  | **Keine angebotene Rotation des Membership Keys nach einer Recovery**                                                           | Bei Recovery an kann jeder Admin ihn ohnehin öffnen; die Rotation brächte nichts                                                                                    | BAUPLAN 6.2 wird angepasst                                                                         |
| P9  | **Owner und Admins schalten Recovery**, wie D36                                                                                 | Bei D36 an sehen Admins die Org-Vaults ohnehin; Recovery gibt ihnen nichts Neues                                                                                    | Nur Owner schalten lassen: eine Rollenprüfung                                                      |
| P10 | **Provisioner als eigener Teilplan 2c2** (deine Antwort)                                                                        | Eigener Block mit Service-Konten, Rust-HTTP-Client und Image                                                                                                        | Teams warten bis dahin auf offene Clients                                                          |
| P11 | **`rotate` verlangt die vollständige Menge** (`K-SET`) statt Stapeln                                                            | Ein Konto hat wenige User-Grants und Membership Keys; atomar ist einfacher und sicherer                                                                             | Sehr große Konten (> 2000 Grants) brauchen später Stapel                                           |

---

## Anhang A: Offene kleine Punkte aus 2b

Aus dem Protokoll von 2b. „→ 2c T9“ heißt: in diesem Plan erledigt. Die offenen Punkte aus 2a stehen weiter in Anhang A des [2b-Plans](2026-12-10-phase-2b-teams-rotation.md).

- **Engine:**
    - Nach einem `429` steht die Rotation bis zum nächsten Sync → 2c T9.
    - Ein Fehler pro Subjekt bleibt bei `again = true` liegen → 2c T9.
- **Kern:**
    - Kein `reseal`-Test mit falscher `schema_version`.
    - Die Domain-Vermischung prüft nur `is_err()` statt `Decrypt` (die neuen Tests in T1 prüfen `Decrypt`).
    - Der AAD-Hex-Test liegt in der Integrationsdatei.
- **Server:**
    - `assertNotSoleTeamKeyHolder` behandelt eine fehlende `OrgKey`-Zeile wie D36 aus (harmlos).
    - `vaultOrgGrants` ist pro Rekey hart auf 5000 begrenzt (`shortcut`).
    - Das Löschen eines Teams prüft nicht `O-LM` davor und danach (`T-VG` blockiert ohnehin).
    - Die Lock-Reihenfolge nimmt an, dass `deleteMany` ein einzelnes `DELETE` ist.
    - `vault_org` lässt sich auch über `manage` per Team erfüllen.
    - Testlücken: Wiederherstellen und Purge prüfen erneut nur indirekt; Rekey `T-LK` bei D36 aus.
    - Rekey-Sackgasse, wenn der einzige Halter seinen Pfad zur alten Version mitten in einer Rotation bekam (M8).
- **Web:**
    - Rennen bei überlappendem `openChain` (wie 2a).
    - Kein Test für den Import in ein Vault ohne Schreibrecht.
    - Die Überschrift im Bericht „Nach Austritt ändern“ ist leer, wenn das Vault verschwunden ist.
- **E2E und Lauf:**
    - `teams.spec` Schritt 4 prüft nicht, dass der Team Key rotiert ist.
    - `tsc`-Hinweis in `RotationStatus.test.ts:80`.
- **Vor dem Release:** Rate-Limit pro Nutzer bzw. Sitzung statt pro IP (NAT).
