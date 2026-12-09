# WireVault Phase 1c (Sicherheit und Datenaustausch) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Konten lassen sich mit einem zweiten Faktor schützen (TOTP mit Backup-Codes oder Passkey), und der Instanz-Admin kann das vorschreiben. Der Vault-Bericht zeigt geleakte, schwache und mehrfach genutzte Passwörter, und der Editor warnt beim Speichern vor geleakten Passwörtern. Nutzer exportieren ihren Tresor verschlüsselt (mit Papierkorb und Verlauf) oder als CSV und importieren aus WireVault, Bitwarden (auch passwortgeschützt), Chrome, Edge, Firefox und beliebigem CSV. SSH-Keys lassen sich in allen gängigen Formaten exportieren. Die vier Folgeaufgaben aus 1b sind erledigt.

**Architecture:**

- **Login-2FA** läuft vollständig über better-auth: Plugin `twoFactor` (TOTP und Backup-Codes) und das Passkey-Plugin (Anmeldung per Passkey).
    - Das Master-Passwort und der Tresor bleiben davon unberührt (D22).
    - Eine Instanz-Einstellung `require-2fa` sperrt alle Routen außer Anmeldung, 2FA-Einrichtung und Abmelden, bis ein Konto einen zweiten Faktor hat.
- **Vault-Health** läuft nur im Client auf entschlüsselten Daten (BAUPLAN 6.3). Der Leak-Check nutzt den vorhandenen HIBP-Proxy mit k-Anonymität.
- **Import, Export und SSH-Export** sind Parser bzw. Writer im Rust-Kern, ohne Netz und ohne Dateisystem. Die Web-App liest die Datei, der Kern parst sie, die Web-App verschlüsselt jeden Eintrag wie beim normalen Anlegen.
- Der Server bekommt eine Import-Route für ganze Stapel (Einträge mit Verlauf, Papierkorb-Zustand und Meta) und eine Route, die den Verlauf eines Vaults für den Export seitenweise liefert.

**Tech Stack:**

- wie 1b
- neu am Server: better-auth-Plugins `twoFactor` und Passkey (Paketname laut better-auth-Doku für 1.7, Version passend zu `better-auth`)
- neu im Kern: `pbkdf2` (falls nicht schon über `pkcs8` nutzbar) für passwortgeschützte Bitwarden-Exporte, `csv` (oder ein kleiner eigener Parser, falls `csv` nicht für wasm32 baut)
- Web: keine neue Bibliothek außer dem Passkey-Client von better-auth

**Spec:**

- [BAUPLAN.md](../../../BAUPLAN.md) v0.11, vor allem:
    - 2: D7, D22, D40, D41, D42, D43
    - 6.3
    - 8.3 (Vault-Health, 2FA)
    - 8.4 (SSH-Export)
    - 8.5 (Leak-Check)
    - 8.7 (Import und Export)
    - 13, Phase 1 in 12
- Protokoll und bekannte Grenzen in [docs/CLIENT.md](../../CLIENT.md).
- Folgeaufgaben und kleine offene Punkte aus 1b: Task 13 und Anhang A.

**Nicht in 1c:**

- Release, `docker-compose.prod.yml`, Doku zum Selbst-Hosten: 1d.
- 2FA per E-Mail-Code, SMS: nicht geplant.
- Import aus 1PUX, KDBX: Phase 6. Import aus Proton Pass, Passbolt, LastPass, Dashlane: später.
- Konto-gebundene (nicht passwortgeschützte) verschlüsselte Bitwarden-Exporte: Sie brauchen den Bitwarden-Kontoschlüssel und sind nicht lesbar. Der Import meldet das klar.
- Teil-Export einzelner Ordner, Duplikate finden: später (BAUPLAN 8.7, 8.2).
- Fehlende 2FA bei Diensten (2fa.directory), Ablauferinnerungen, Security-Mails: später.
- Audit-Log: Phase 2.

## Global Constraints

Alle Global Constraints aus Phase 0, 1a und 1b gelten weiter:

- [2026-12-09-phase-0.md](2026-12-09-phase-0.md)
- [2026-12-09-phase-1a-fundament.md](2026-12-09-phase-1a-fundament.md)
- [2026-12-09-phase-1b-vault-eintraege.md](2026-12-09-phase-1b-vault-eintraege.md)

Dazu gehören:

- Docker-only, Node 26, Prettier, LF, englische Kommentare
- Zero-Knowledge, opake Handles, Kern plattformneutral
- Format `wv1`, Eintragsformat v1, Fehlercodes
- `git commit -s`, wenig RAM, WireLayer, Texte en und de, strenge CSP
- **nie `vitest … -w`**
- Playwright und `prisma migrate reset` nie gegen die Dev-Datenbank

Neu oder präzisiert:

- **2FA:**
    - TOTP mit SHA1, 6 Stellen, 30 s (better-auth-Standard) und 10 Backup-Codes.
    - Einschalten und Ausschalten verlangen das Login-Passwort. Ein Konto mit Passkey, aber ohne Passwort gibt es nicht; das Login-Passwort bleibt Pflicht.
    - Bei der Anmeldung mit 2FA ist ein zweiter Schritt nötig: TOTP-Code oder Backup-Code. Ein Backup-Code gilt einmal.
    - Für die frische Sitzung (`A-RA`) gilt derselbe Ablauf: Login-Passwort plus zweiter Faktor, oder Passkey.
    - Ein Konto gilt als „mit 2FA“, wenn TOTP aktiv ist oder mindestens ein Passkey registriert ist.
- **Passkey:**
    - Anmeldung ohne Passwort mit `userVerification: 'required'`, Relying Party ID aus dem Host von `PUBLIC_URL`, Origin = `PUBLIC_URL`.
    - Ein Nutzer kann mehrere Passkeys anlegen, umbenennen und löschen. Das Löschen des letzten Passkeys bei Pflicht-2FA ohne TOTP wird abgelehnt (`403 A-2FL`).
- **Pflicht-2FA:**
    - Die `InstanceSetting` mit Key `require-2fa` und Wert `true` oder `false` hat den Standard `false`. Nur der Instanz-Admin ändert sie, mit frischer Sitzung.
    - Ist sie an und hat das Konto keine 2FA, liefern alle API-Routen `403 A-2FA`. Ausgenommen sind `/api/auth/*` (Anmeldung, Abmelden, Sitzung, 2FA- und Passkey-Einrichtung von better-auth) und `GET /api/v1/instance`.
    - Der Admin kann die Einstellung nur einschalten, wenn sein eigenes Konto 2FA hat (`409 A-2FS`), damit er sich nicht selbst aussperrt.
- **2FA zurücksetzen:**
    - Der Admin hat die Route `POST /api/v1/admin/users/:id/reset-2fa` und braucht dafür eine frische Sitzung. Sie schaltet TOTP ab, löscht Backup-Codes und alle Passkeys und beendet alle Sitzungen des Kontos.
    - Mit SMTP bekommt der Nutzer eine Mail (`two-factor-reset`, en und de).
    - Für den Notfall, wenn der einzige Admin ausgesperrt ist, gibt es das Server-Skript `npm run reset-2fa -w @wirevault/server -- <email>`, das im Container läuft.
- **Vault-Health:**
    - **Leak-Check** für alle `concealed`-Felder. Ausgenommen sind die Vorlagenfelder `card.number`, `card.cvv`, `card.pin`, weil PINs und CVVs immer „geleakt“ sind.
    - **Schwach und mehrfach genutzt** nur für Felder mit Rolle `password`.
    - **Schwach:** zxcvbn-Score < 3 (`passwordStrength.ts` aus 1a) oder Länge < 8. Eingaben für zxcvbn sind Titel, Benutzername und die E-Mail des Kontos.
    - **Mehrfach genutzt:** derselbe Wert in mindestens zwei Einträgen. Verglichen wird im Speicher, nichts geht an den Server.
    - **HIBP-Anfragen:** pro Präfix höchstens eine Anfrage pro Lauf, höchstens 4 gleichzeitig. Bei `429 RL` gibt es einen Backoff von 2 s, 4 s und 8 s, danach gilt der Eintrag als „nicht geprüft“.
    - Ergebnisse liegen nur im Speicher und werden beim Sperren verworfen.
    - Liefert der Server `B-OFF` (`HIBP_MODE=off`), zeigt der Bericht „Leak-Check ist auf dieser Instanz aus“ und prüft nur schwach und mehrfach.
- **Leak-Warnung im Editor:** Nach dem Speichern wird jedes geänderte geprüfte Feld gecheckt. Ein Treffer zeigt einen Hinweis am Feld mit der Anzahl, blockiert aber nie.
- **Export-Format** `wirevault-export` v1 (JSON-Datei, Endung `.wvx.json`):

    ```json
    {
    	"format": "wirevault-export",
    	"version": 1,
    	"kdf": {
    		"alg": "argon2id",
    		"m": 65536,
    		"t": 3,
    		"p": 1,
    		"salt": "<b64url 16 B>"
    	},
    	"payload": "wv1.xc20p.<nonce>.<ct>"
    }
    ```

    - Der Schlüssel ist `Argon2id(NFC(export_password), salt, kdf)`, die AAD-Domain `wirevault/export/v1` (Felder: format version als u32).
    - Beim Import gelten die KDF-Grenzen aus 1a (`KdfParams::check`).
    - Das Export-Passwort ist ein eigenes Passwort: mindestens 12 Zeichen und zxcvbn ≥ 3, wie beim Master-Passwort.
    - Klartext des Payloads:

        ```json
        { "exportedAt": "<ISO>", "folders": [{ "id", "parentId", "name" }],
          "items": [{ "item": <Item v1>, "folderId", "tags", "favorite",
                      "trashed": false, "createdAt", "updatedAt",
                      "history": [{ "item": <Item v1>, "createdAt" }] }] }
        ```

    - Die IDs im Export sind nur Verweise innerhalb der Datei. Beim Import vergibt der Client neue IDs.

- **CSV-Export:**
    - Spalten im Bitwarden-CSV-Format (`folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp`), damit andere Manager die Datei lesen.
    - Nicht-Login-Typen gehen als `note` mit ihren Feldern in `fields`.
    - Papierkorb und Verlauf kommen nicht mit.
    - Vorher ein Dialog, der sagt, dass die Datei unverschlüsselt ist. Er braucht ein Häkchen.
- **Import-Formate** (Erkennung im Kern über `import::detect`):
    - WireVault-Export
    - Bitwarden JSON, unverschlüsselt und passwortgeschützt (`encrypted: true, passwordProtected: true`)
    - Bitwarden CSV
    - Chrome- und Edge-CSV (`name,url,username,password,note`)
    - Firefox-CSV (`url,username,password,httpRealm,formActionOrigin,guid,timeCreated,timeLastUsed,timePasswordChanged`)
    - generisches CSV mit Spaltenzuordnung
    - CSV mit Komma oder Semikolon, mit oder ohne UTF-8-BOM, Zeilenumbrüche in Anführungszeichen. UTF-16 wird erkannt und abgelehnt (`IMPORT_ENCODING`).
- **Bitwarden, passwortgeschützt:**
    - KDF aus der Datei: `kdfType` 0 = PBKDF2-SHA256, 1 = Argon2id.
    - Grenzen: PBKDF2 ≤ 10.000.000 Iterationen; Argon2id m ≤ 1048576 KiB, t ≤ 10, p ≤ 16. Darüber gibt es `KDF_PARAMS`, und zwar vor jeder Ableitung.
    - Schlüssel strecken per HKDF-Expand (`enc`, `mac`).
    - EncString Typ 2 (`2.<iv>|<ct>|<mac>`, AES-256-CBC und HMAC-SHA256): erst den MAC prüfen, dann entschlüsseln.
    - `encKeyValidation_DO_NOT_EDIT` prüft das Passwort. Falsch ergibt `DECRYPT_FAILED`.
    - Konto-gebundene Exporte (`encrypted: true` ohne `passwordProtected`) ergeben `IMPORT_UNSUPPORTED`.
- **Abbildung Bitwarden → WireVault:**

    | Bitwarden          | WireVault                                                                                      |
    | ------------------ | ---------------------------------------------------------------------------------------------- |
    | Login (1)          | `login`, URIs als zusätzliche `url`-Felder                                                     |
    | Secure Note (2)    | `note`                                                                                         |
    | Card (3)           | `card`                                                                                         |
    | Identity (4)       | `identity`                                                                                     |
    | SSH Key (5)        | `sshKey`, über den vorhandenen SSH-Import                                                      |
    | Eigene Felder      | Typ 0 → `text`, Typ 1 → `concealed`, Typ 2 → `boolean`, Typ 3 (linked) → übersprungen, Warnung |
    | `favorite`         | Favorit                                                                                        |
    | Ordner             | Ordnerpfad (`/` trennt Ebenen)                                                                 |
    | `passwordHistory`  | Abschnitt „Passwort-Verlauf“ mit verdeckten Feldern                                            |
    | `fido2Credentials` | nicht importiert, Warnung                                                                      |

- **Import-Ziel:** das private Vault (P1 aus 1b).
    - Ordner werden nach Pfad angelegt oder wiederverwendet, Tags und Favoriten übernommen.
    - Einträge aus dem WireVault-Export behalten Papierkorb-Zustand und Verlauf.
    - Duplikate werden nicht erkannt; die Vorschau warnt, wenn das Vault schon Einträge hat.
- **Import-Route am Server:**
    - `POST /api/v1/vaults/:id/items/import` mit `{ items: [...] }`, höchstens 100 Einträge pro Anfrage, `bodyLimit` 8 MiB.
    - Der Client teilt in Stapel ≤ 100 Einträge und ≤ 6 MiB.
    - Jeder Stapel ist eine Transaktion: alles oder nichts.
    - Ein Eintrag hat `{ id, itemKey, itemKeyVersion, vaultKeyVersion, schemaVersion, data, trashed?, meta?, history? }`.
        - `meta` ist eine Meta-Envelope des Nutzers.
        - `history` hat höchstens 100 Einträge `{ data, schemaVersion, itemKeyVersion }`, älteste zuerst.
    - Revisionen: Verlauf 1 bis n, Eintrag n + 1.
    - Braucht `write` am Vault und den Besitznachweis. `IT-EX` bei vergebener ID.
- **Verlauf für den Export:** `GET /api/v1/vaults/:id/history?after=<historyId>&limit=500`.
    - Liefert `{ entries: [{ id, itemId, revision, itemKeyVersion, schemaVersion, data, createdAt }], next }`, sortiert nach `id`.
    - Braucht `read` und den Besitznachweis.
- **SSH-Export:**
    - Formate `openssh` (alle Typen), `pkcs8` (RSA, ECDSA, Ed25519), `pkcs1` (nur RSA, sonst `SSH_EXPORT`), `ppk3`.
    - Optional mit Passphrase:
        - OpenSSH: bcrypt, 16 Runden
        - PKCS#8: PBES2 mit scrypt (log2N 17, r 8, p 1) und AES-256-CBC
        - PKCS#1: alter PEM-DEK-Info-Weg mit AES-256-CBC
        - PPK v3: Argon2id (m 8192, t 21, p 1), die Standardwerte von PuTTYgen
    - Jedes Ergebnis muss sich mit dem vorhandenen Import wieder lesen lassen und denselben Fingerprint ergeben.
- **Neue Fehlercodes:**
    - Server:
        - `A-2FA`: 2FA muss eingerichtet werden
        - `A-2FS`: Admin ohne eigene 2FA kann sie nicht vorschreiben
        - `A-2FL`: letzter Faktor bei Pflicht-2FA
    - Kern:
        - `IMPORT_FORMAT`: nicht erkannt oder kaputt
        - `IMPORT_ENCODING`
        - `IMPORT_UNSUPPORTED`
        - `IMPORT_TOO_LARGE`: Datei > 64 MiB oder > 50000 Einträge
        - `EXPORT_INVALID`
        - `SSH_EXPORT`
    - Falsches Passwort: `DECRYPT_FAILED`.

## Review Focus

1. **Jemand verliert sein 2FA-Gerät:**
    - Ein Backup-Code bringt ihn hinein, und er gilt nur einmal.
    - Ohne Backup-Codes setzt der Admin zurück.
    - Ist der einzige Admin ausgesperrt, hilft das Skript `reset-2fa`.
    - Nie: ein Admin, der sich mit Pflicht-2FA selbst aussperrt.
    - → Tests in Task 1, 2 und 4.
2. **Pflicht-2FA ist an, Konto ohne 2FA meldet sich an:**
    - Es erreicht nur Einrichtung und Abmelden. Jede Vault-, Schlüssel- und Admin-Route liefert `A-2FA`.
    - Nach dem Einrichten geht es ohne neue Anmeldung weiter.
    - → Tests in Task 2 und 4, E2E in Task 14.
3. **Kaputte oder feindliche Import-Dateien:**
    - Beispiele: abgeschnittenes JSON, CSV mit offenen Anführungszeichen, Semikolons oder BOM, 60000 Zeilen, KDF-Parameter mit 10⁹ Iterationen, UTF-16.
    - Erwartet: klare Fehlermeldung in Sekunden. Kein hängender Tab, kein halber Stapel auf dem Server.
    - → Tests in Task 7, 8 und 11, Web in Task 12.
4. **Falsches Export- oder Bitwarden-Passwort:** `DECRYPT_FAILED` mit verständlicher Meldung, kein Absturz, kein Teil-Import. → Tests in Task 6, 8 und 12.
5. **Vault-Bericht mit 500 Passwörtern:**
    - Höchstens so viele HIBP-Anfragen wie verschiedene Präfixe, nie mehr als 4 gleichzeitig. Bei `429` gibt es einen Backoff statt Fehlerflut.
    - Die Oberfläche bleibt bedienbar. Sperren während des Laufs verwirft alle Ergebnisse.
    - → Tests in Task 5.

---

## Dateistruktur nach Phase 1c (neu oder geändert)

```
crates/core/src/{export.rs, import/{mod.rs, detect.rs, csv.rs, bitwarden.rs, bitwarden_crypto.rs, browser.rs, generic.rs, wirevault.rs}, ssh/export.rs, error.rs, lib.rs}
crates/core/tests/{export.rs, import.rs, ssh_export.rs}, crates/core/tests/fixtures/import/…
crates/core-wasm/src/{lib.rs, transfer.rs}, packages/core-wasm/test/transfer.test.ts
apps/server/prisma/{schema.prisma, migrations/…_two_factor}
apps/server/src/{lib/auth.ts, lib/mails.ts, templates/mail/two-factor-reset/{en,de}.njk, services/{AuthService, TwoFactorPolicyService, InstanceService, ItemService, VaultService, FolderService, KeyProofService}.ts, routes/{admin, instance, items, vaults}.route.ts, scripts/reset-2fa.ts}
apps/server/test/{routes/…, services/…, integration/{twoFactor, import}.int.test.ts}
apps/web/src/{lib/{authClient.ts, health.ts, transfer.ts}, stores/{items.ts, health.ts}, views/{LoginView, TwoFactorSetupView, SettingsView, AdminView, HealthView, TransferView}.vue, components/{auth/…, vault/{ItemEditor, FieldView, SshKeyField, HistoryDialog, Sidebar}.vue, transfer/…}, locales/{en,de}.json}
apps/web/e2e/{twoFactor.spec.ts, transfer.spec.ts, vault.spec.ts}
docs/CLIENT.md, BAUPLAN.md, README.md (Skript reset-2fa)
```

---

### Task 1: Server – TOTP und Backup-Codes (better-auth `twoFactor`)

**Files:**

- Modify:
    - `apps/server/src/lib/auth.ts`
    - `prisma/schema.prisma` + Migration `two_factor`
    - `services/AuthService.ts` (frische Sitzung mit 2FA)
    - `apps/web/src/lib/authClient.ts` (Client-Plugin, nur Verdrahtung)
- Test: `apps/server/test/routes/twoFactor.route.test.ts`, `apps/server/test/integration/twoFactor.int.test.ts`

**Interfaces:**

- Consumes: better-auth-Setup aus 1a (`lib/auth.ts`, Prisma-Adapter, Rate-Limits, Hooks).
- Produces:
    - better-auth-Endpunkte des Plugins unter `/api/auth/two-factor/*`: enable (mit Passwort) → TOTP-URI + Backup-Codes, verify-totp, verify-backup-code, disable (mit Passwort), generate-backup-codes.
    - Tabellen und Felder des Plugins, im Prisma-Schema nachgezogen (`User.twoFactorEnabled`, `TwoFactor { id, secret, backupCodes, userId }` laut better-auth-Doku).
    - `issuer` = `WireVault` (bzw. der Host aus `PUBLIC_URL`).
- Festlegungen:
    - Das TOTP-Secret liegt verschlüsselt mit `BETTER_AUTH_SECRET` am Server (better-auth-Standard). Das ist Login-Schutz, nicht Tresor-Schutz, und berührt Zero-Knowledge nicht.
    - Rate-Limit für die Verify-Endpunkte: 5 Versuche pro Minute und Konto (zusätzlich zum globalen Limit).

- [ ] **Step 1: Failing Tests:**

```ts
test('enable requires the login password and returns a totp uri and 10 backup codes', async () => {});
test('sign-in of an account with 2fa returns twoFactorRedirect and no session until verify-totp', async () => {});
test('a valid totp completes sign-in; a wrong one fails; the 6th try in a minute is rate limited', async () => {});
test('a backup code works once and is then rejected', async () => {});
test('disable requires the login password', async () => {});
test('fresh-session flow (A-RA) after re-login with 2fa yields a fresh session', async () => {});
```

Integration (`twoFactor.int.test.ts`, echte DB): enable → sign-out → sign-in → verify-totp (Code aus dem Secret der URI berechnet) → Sitzung da.

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server'`
- [ ] **Step 3: Umsetzen**, Migration `two_factor` im Container anlegen.
- [ ] **Step 4: Tests laufen grün.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server && npm run test:int -w @wirevault/server && npm run typecheck -w @wirevault/server && npm run lint && npm run format:check'`
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add totp and backup codes to the login"
```

---

### Task 2: Server – Passkeys, Pflicht-2FA, Admin-Reset

**Files:**

- Create:
    - `apps/server/src/services/TwoFactorPolicyService.ts`, `apps/server/scripts/reset-2fa.ts`
    - `apps/server/src/templates/mail/two-factor-reset/{en,de}.njk`
    - `apps/server/test/services/TwoFactorPolicyService.test.ts`
- Modify:
    - `lib/auth.ts` (Passkey-Plugin), `prisma/schema.prisma` (+ Migration `passkey`)
    - `services/AuthService.ts`, `routes/{admin,instance}.route.ts`, `lib/mails.ts`
    - `utils/ErrorCodes.ts`, `apps/server/package.json` (Skript `reset-2fa`), `README.md`

**Interfaces:**

- Consumes: Task 1, `InstanceSetting`, `requireAdmin`, `requireFreshUser`, Mailer aus 1a.
- Produces:
    - Passkey-Endpunkte des Plugins unter `/api/auth/passkey/*`: Registrierung, Anmeldung, Liste, Umbenennen, Löschen. RP-ID und Origin aus `PUBLIC_URL`.
    - `hasSecondFactor(userId): Promise<boolean>`: TOTP aktiv oder mindestens ein Passkey.
    - `requireUser` und alle Varianten prüfen die Pflicht-2FA. Ist `require-2fa` an und `hasSecondFactor` falsch, kommt `403 A-2FA`. Die Ausnahmen stehen in den Global Constraints.
    - Das Löschen des letzten Passkeys bei Pflicht-2FA ohne TOTP wird über einen better-auth-Hook vor dem Löschen abgelehnt (`403 A-2FL`). Dasselbe gilt für `disable` von TOTP ohne Passkey.
    - `GET /api/v1/instance` liefert zusätzlich `require2fa: boolean`.
    - `PUT /api/v1/admin/settings/require-2fa` mit `{ enabled }`. Braucht Admin und frische Sitzung, ohne eigene 2FA kommt `409 A-2FS`.
    - `POST /api/v1/admin/users/:id/reset-2fa` braucht Admin und frische Sitzung, Ergebnis `204`. Der Admin kann sich hier nicht selbst zurücksetzen (`400 V-IP`); dafür ist das Skript da.
    - `GET /api/v1/admin/users` liefert zusätzlich `twoFactor: boolean`.
    - Skript `npm run reset-2fa -w @wirevault/server -- <email>`: setzt TOTP, Backup-Codes und Passkeys zurück, beendet die Sitzungen und gibt eine Zeile aus.
    - `ErrorCodes`: `TWO_FACTOR_REQUIRED = 'A-2FA'`, `TWO_FACTOR_SELF = 'A-2FS'`, `TWO_FACTOR_LAST = 'A-2FL'`.
- Festlegungen:
    - Ein Passkey-Login ist eine vollwertige Anmeldung mit Nutzerprüfung. Danach ist kein TOTP-Schritt nötig.
    - Der Besitznachweis für den Tresor (1b) bleibt davon unberührt und hängt an der neuen Sitzung.

- [ ] **Step 1: Failing Tests:**

```ts
test('with require-2fa on, an account without 2fa gets 403 A-2FA on vaults, keys, admin and sync routes', async () => {});
test('exempt routes stay reachable: /api/auth/*, GET /instance, two-factor and passkey setup', async () => {});
test('after enabling totp the same session passes again', async () => {});
test('admin without own 2fa cannot enable require-2fa (409 A-2FS); with 2fa and fresh session he can', async () => {});
test('deleting the last passkey or disabling totp as the last factor under require-2fa → 403 A-2FL', async () => {});
test('reset-2fa clears totp, backup codes and passkeys, ends sessions and mails the user when SMTP is set', async () => {});
test('reset-2fa on oneself → 400 V-IP', async () => {});
test('reset-2fa script resets by email and fails cleanly for an unknown email', async () => {});
```

Integration: Passkey-Registrierung und Anmeldung mit einem Software-Authenticator im Test (z. B. eine kleine WebAuthn-Testhilfe, die eine Attestation `none` mit P-256 erzeugt), gegen die echte DB.

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen**, Migration `passkey` anlegen. README: Abschnitt „Ausgesperrt?“ mit dem Skript.
- [ ] **Step 4: Tests laufen grün** (Befehl wie Task 1).
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add passkey sign-in, required 2fa and admin 2fa reset"
```

---

### Task 3: Web – 2FA in Anmeldung und Einstellungen

**Files:**

- Create: `apps/web/src/components/auth/{TotpStep, BackupCodes, TwoFactorSettings}.vue`, `apps/web/src/components/auth/twoFactor.test.ts`
- Modify: `apps/web/src/components/AuthForm.vue`, `views/{LoginView, SettingsView}.vue`, `lib/{authClient, reauth}.ts`, `locales/{en,de}.json`

**Interfaces:**

- Consumes: Task 1 (better-auth-Client `twoFactor`).
- Produces:
    - **Anmeldung:** Nach Login-Passwort mit `twoFactorRedirect` folgt ein zweiter Schritt mit Eingabe für TOTP-Code und einem Link „Backup-Code verwenden“. Fehler erscheinen als Formularfehler.
    - **Frische Sitzung** (`reauth.ts` aus 1a): derselbe zweite Schritt.
    - **Einstellungen, Abschnitt „Zwei-Faktor-Anmeldung“:**
        - Einschalten mit Login-Passwort.
        - QR-Code der TOTP-URI. Erzeugt im Client, nur als SVG ohne Inline-Styles, z. B. mit WireLayer, falls es eine QR-Komponente gibt; sonst eine kleine Bibliothek, die SVG-Pfade liefert. Die Wahl steht im Report.
        - Das Secret als Text zum Abtippen.
        - Bestätigen mit dem ersten Code.
        - Danach die 10 Backup-Codes mit Download und Kopieren, wie bei den Recovery-Codes aus 1a.
        - Ausschalten mit Login-Passwort.
        - Neue Backup-Codes erzeugen.
- Festlegungen:
    - Die Oberfläche benennt klar, dass es um die **Anmeldung** geht, nicht um das Master-Passwort (D22).
    - Backup-Codes für die Anmeldung und Recovery-Codes für den Tresor werden nie verwechselt: eigene Überschrift und eigener Erklärsatz.

- [ ] **Step 1: Failing Tests:**

```ts
test('login with 2fa shows the totp step; a correct code reaches the vault, a wrong one shows an error', async () => {});
test('backup code link switches the input and signs in', async () => {});
test('enable flow: password → qr and secret → confirm code → backup codes shown once', async () => {});
test('disable asks for the login password', async () => {});
test('reauth after A-RA includes the totp step', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/web'`
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, typecheck, Lint, Build ok. Danach einmal die E2E-Suite im Container `wirevault_e2e` (die Abläufe aus 1a und 1b bleiben grün).
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add totp to sign-in and settings in the web app"
```

---

### Task 4: Web – Passkeys, Pflicht-2FA, Admin

**Files:**

- Create:
    - `apps/web/src/views/TwoFactorSetupView.vue`
    - `apps/web/src/components/auth/PasskeySettings.vue`
    - `apps/web/src/components/auth/passkey.test.ts`
- Modify:
    - `views/{LoginView, SettingsView, AdminView}.vue`, `router.ts`
    - `lib/{authClient, http, adminApi}.ts`, `stores/session.ts`, `locales/{en,de}.json`

**Interfaces:**

- Consumes: Task 2.
- Produces:
    - **Anmeldung:** Knopf „Mit Passkey anmelden“. Fehlt WebAuthn im Browser, ist er ausgeblendet.
    - **Einstellungen:** Passkeys hinzufügen (mit Namen), umbenennen, löschen. Ein Fehler `A-2FL` zeigt eine klare Meldung.
    - **Pflicht-2FA:**
        - `http.ts` behandelt `403 A-2FA` global: Wechsel zu `/two-factor-setup`.
        - Der Router leitet bei `instance.require2fa && !user.twoFactor` jede Route außer Setup, Abmelden und den öffentlichen auf `/two-factor-setup` um.
        - Die Seite bietet TOTP einrichten (Komponenten aus Task 3) oder Passkey hinzufügen, danach geht es weiter zum Ziel.
    - **Admin:**
        - Schalter „2FA für alle vorschreiben“ mit Hinweis. `A-2FS` zeigt „Richte zuerst deine eigene 2FA ein“.
        - In der Nutzerliste die Spalte 2FA und den Knopf „2FA zurücksetzen“ mit Bestätigung.
        - Bei `A-RA` greift der Reauth-Ablauf.
- Festlegungen: Passkeys im E2E-Test laufen nur in Chromium (virtueller Authenticator über CDP). In Firefox wird der Passkey-Test übersprungen, mit Begründung im Test.

- [ ] **Step 1: Failing Tests:**

```ts
test('passkey button hidden without PublicKeyCredential', async () => {});
test('adding, renaming and deleting a passkey; A-2FL shows the last-factor message', async () => {});
test('403 A-2FA anywhere sends the user to /two-factor-setup; after setup the original target loads', async () => {});
test('router redirects every route except setup, sign-out and public ones while 2fa is missing', async () => {});
test('admin toggle shows A-2FS message; reset-2fa asks and refreshes the list', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, typecheck, Lint, Build, E2E-Suite im Container `wirevault_e2e`.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add passkeys, required 2fa setup and admin 2fa controls in the web app"
```

---

### Task 5: Web – Vault-Health und Leak-Warnung

**Files:**

- Create:
    - `apps/web/src/lib/health.ts`, `apps/web/src/stores/health.ts`
    - `apps/web/src/views/HealthView.vue`
    - `apps/web/src/lib/health.test.ts`, `apps/web/src/stores/health.test.ts`
- Modify: `components/vault/{Sidebar, ItemEditor, FieldView, ItemList}.vue`, `router.ts` (`/health`), `stores/vault.ts` (Sperren leert den Health-Store), `locales/{en,de}.json`

**Interfaces:**

- Consumes:
    - `cryptoApi.breachQuery` / `breachCount` (1a)
    - `GET /api/v1/breach/range/:prefix` mit den Codes `B-OFF`, `B-UP` und `RL`
    - `score()` aus `lib/passwordStrength.ts`
    - Items-Store
- Produces:
    - `lib/health.ts`:
        - `checkedFields(entry): { fieldId, value, role }[]`: Regeln aus den Global Constraints
        - `findReused(entries): Map<string, string[]>`: Wert-Hash → Item-IDs, nur im Speicher
        - `leakCheck(values, { concurrency: 4, fetchRange }): Promise<Map<value, count | 'unchecked'>>`: dedupliziert nach Präfix, mit Backoff bei `RL`
    - `stores/health.ts`:
        - `run()`, `results`, `progress`, `disabled`, `clear()`
        - Ein Lauf, der während des Sperrens endet, wird verworfen (Epoch wie im Items-Store).
    - `HealthView`:
        - Zusammenfassung mit drei Zahlen: geleakt, schwach, mehrfach.
        - Listen pro Kategorie. Ein Klick öffnet den Eintrag.
        - „Erneut prüfen“.
        - Hinweis bei `B-OFF`.
    - Seitenleiste: Eintrag „Sicherheitsbericht“.
    - Editor: Nach dem Speichern zeigt ein geändertes geprüftes Feld mit Leak-Treffer einen Hinweis („In N bekannten Datenlecks gefunden“). Es blockiert nichts.
- Festlegungen:
    - Kein Wert und kein voller Hash verlässt den Client, nur das 5-Zeichen-Präfix.
    - Werte werden nie in die URL, in Logs oder in `localStorage` geschrieben.

- [ ] **Step 1: Failing Tests:**

```ts
test('checkedFields: concealed fields leak-checked except card number/cvv/pin; only role=password for weak and reused', () => {});
test('findReused groups identical values across items and ignores one-off values', () => {});
test('leakCheck asks each prefix once, never more than 4 at a time', async () => {});
test('leakCheck backs off on RL (2s, 4s, 8s) and marks values unchecked after that', async () => {
	/* fake timers */
});
test('B-OFF marks the report as disabled and still computes weak and reused', async () => {});
test('lock during a run discards results and leaves the store empty', async () => {});
test('editor shows the leak notice after saving a leaked password and still saves', async () => {});
test('500 items with 300 distinct prefixes → at most 300 range requests', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, typecheck, Lint, Build ok.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add the vault health report and leak warnings in the editor"
```

---

### Task 6: Kern – Export-Format und CSV-Export

**Files:**

- Create: `crates/core/src/export.rs`, `crates/core/tests/export.rs`
- Modify: `crates/core/src/{lib.rs, error.rs, crypto/aad.rs}`, `crates/core/examples/gen_vectors.rs`, `crates/core/tests/vectors/crypto-v1.json`

**Interfaces:**

- Consumes: `derive_key`, `KdfParams` (mit `check`), `seal`/`open`, `item::{Item, parse, to_json}` (1b).
- Produces (`wirevault_core::export`):
    - `struct ExportPayload { exported_at: String, folders: Vec<ExportFolder>, items: Vec<ExportItem> }`. Die Felder stehen in den Global Constraints, serde camelCase. Einträge werden mit `item::parse` geprüft.
    - `seal_export(password: &str, payload: &ExportPayload, params: KdfParams) -> Result<String, CoreError>`: die ganze Datei als JSON-String.
    - `open_export(password: &str, file: &[u8]) -> Result<ExportPayload, CoreError>`:
        - Prüft `format`, `version` und die KDF-Grenzen vor der Ableitung.
        - Ein falsches Passwort ergibt `DECRYPT_FAILED`.
        - Eine kaputte Datei ergibt `EXPORT_INVALID`.
    - `to_bitwarden_csv(payload: &ExportPayload) -> String`: Spalten und Regeln aus den Global Constraints. Korrektes Quoting (RFC 4180); Werte mit `=`, `+`, `-`, `@` am Anfang werden **nicht** verändert, aber in der Warnung genannt.
    - `aad::export(version: u32)`, Domain `wirevault/export/v1`
    - `CoreError::ExportInvalid` → `EXPORT_INVALID`
    - Vektor `export` in `crypto-v1.json` (über `gen_vectors.rs`): Passwort, Salt, Nonce, Payload-JSON und erwartete Datei.

- [ ] **Step 1: Failing Tests:**

```rust
#[test] fn export_roundtrip_keeps_items_history_trash_folders_tags_favorites() {}
#[test] fn wrong_password_is_decrypt_failed() {}
#[test] fn kdf_params_out_of_bounds_are_rejected_before_derivation() { /* m = 2^30 → KdfParams */ }
#[test] fn unknown_format_or_version_is_export_invalid() {}
#[test] fn export_vector_matches() {}
#[test] fn csv_has_bitwarden_header_and_quotes_commas_quotes_newlines() {}
#[test] fn csv_maps_non_login_types_to_notes_with_fields() {}
#[test] fn csv_skips_trash_and_history() {}
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test -p wirevault-core --test export'`
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, clippy und fmt sauber.
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test -p wirevault-core && cargo clippy -p wirevault-core --all-targets -- -D warnings && cargo fmt --check'`
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add the encrypted export format and csv export to the core"
```

---

### Task 7: Kern – Import: Erkennung, CSV, Bitwarden JSON und CSV, Browser, generisch

**Files:**

- Create:
    - `crates/core/src/import/{mod.rs, detect.rs, csv.rs, bitwarden.rs, browser.rs, generic.rs, wirevault.rs}`
    - `crates/core/tests/import.rs`, `crates/core/tests/fixtures/import/*`
- Modify: `crates/core/src/{lib.rs, error.rs}`, `crates/core/Cargo.toml`

**Interfaces:**

- Consumes: `item::{Item, new_item, parse}`, `ssh::import` (für Bitwarden-SSH-Keys), `export::open_export` (Task 6).
- Produces (`wirevault_core::import`):
    - `detect(file: &[u8]) -> Result<Detected, CoreError>` mit den Varianten:
        - `WireVault`
        - `BitwardenJson { password_protected: bool }`
        - `BitwardenCsv`, `ChromeCsv`, `FirefoxCsv`
        - `GenericCsv { headers: Vec<String>, delimiter: char }`
    - `import(file: &[u8], options: ImportOptions) -> Result<ImportResult, CoreError>`
        - `ImportOptions { password: Option<String>, mapping: Option<CsvMapping> }`
        - `CsvMapping { title, username, password, url, totp, notes, folder: Option<usize> }` (Spaltenindizes)
    - `ImportResult { folders: Vec<String /* path */>, items: Vec<ImportedItem>, warnings: Vec<ImportWarning> }`
    - `ImportedItem`:
        - `{ item: Item, folder: Option<String>, tags: Vec<String>, favorite: bool, trashed: bool, history: Vec<Item>, created_at: Option<String> }`
        - `history` und `trashed` nur aus dem WireVault-Export.
    - `ImportWarning { row_or_index: usize, code: String, detail: String }`
        - Codes: `SKIPPED_EMPTY`, `LINKED_FIELD`, `PASSKEY_NOT_IMPORTED`, `SSH_KEY_INVALID`, `FIELD_TRUNCATED`
    - `CoreError::{ImportFormat, ImportEncoding, ImportUnsupported, ImportTooLarge}`
    - CSV-Parser (eigener oder `csv`-Crate):
        - RFC 4180 mit Anführungszeichen und Zeilenumbrüchen
        - Komma oder Semikolon, automatisch erkannt
        - UTF-8-BOM wird entfernt, UTF-16 ergibt `ImportEncoding`
        - höchstens 64 MiB und 50000 Zeilen
- Festlegungen:
    - Die Abbildung von Bitwarden auf WireVault steht in den Global Constraints.
    - Ein Wert über der Feldgrenze von 65536 Zeichen wird gekürzt, mit Warnung `FIELD_TRUNCATED`.
    - Ein Eintrag ohne Titel bekommt den Host der URL oder „Ohne Titel“ (Titel-Schlüssel `import.untitled`, die Übersetzung macht der Client). Dafür liefert der Kern `title = ""` und die Warnung `SKIPPED_EMPTY` nur, wenn der Eintrag ganz leer ist.
    - Passwortgeschützte Bitwarden-Exporte kommen in Task 8. Hier gibt es dafür bis dahin `ImportUnsupported`.
    - Fixtures:
        - Bitwarden JSON und CSV, eigens angelegt nach dem öffentlich dokumentierten Format, mit allen Typen, eigenen Feldern, Ordnern und Favoriten
        - Chrome-, Edge- und Firefox-CSV wie von den Browsern exportiert
        - kaputte Dateien

- [ ] **Step 1: Failing Tests:**

```rust
#[test] fn detects_every_supported_format_and_rejects_random_bytes() {}
#[test] fn bitwarden_json_maps_all_types_fields_folders_favorites() {}
#[test] fn bitwarden_linked_fields_and_passkeys_become_warnings() {}
#[test] fn bitwarden_password_history_becomes_a_concealed_section() {}
#[test] fn bitwarden_csv_and_browser_csvs_import_logins() {}
#[test] fn generic_csv_uses_the_mapping() {}
#[test] fn csv_handles_bom_semicolons_quoted_newlines_and_escaped_quotes() {}
#[test] fn csv_unterminated_quote_is_import_format_with_row() {}
#[test] fn utf16_is_import_encoding() {}
#[test] fn sixty_thousand_rows_is_import_too_large_quickly() {}
#[test] fn wirevault_export_restores_history_trash_tags_favorites() {}
#[test] fn every_imported_item_passes_item_parse() {}
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, clippy und fmt sauber. Danach den WASM-Build und die Größe von `core_bg.wasm` im Commit nennen.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add import parsers for wirevault, bitwarden, browser and generic csv files to the core"
```

---

### Task 8: Kern – passwortgeschützte Bitwarden-Exporte

**Files:**

- Create: `crates/core/src/import/bitwarden_crypto.rs`, `crates/core/tests/fixtures/import/bitwarden-protected-*.json`
- Modify: `crates/core/src/import/{bitwarden.rs, mod.rs}`, `crates/core/tests/import.rs`, `crates/core/Cargo.toml`, `THIRD_PARTY_NOTICES.md` (falls Fixtures aus einem fremden Repo stammen)

**Interfaces:**

- Consumes: Task 7, `aes`, `cbc`, `hmac`, `sha2`, `argon2`, `hkdf` (vorhanden), `pbkdf2`.
- Produces:
    - `bitwarden_crypto::decrypt_protected(password: &str, file: &BitwardenProtected) -> Result<Zeroizing<Vec<u8>>, CoreError>`
    - `import()` mit `password` liest passwortgeschützte Exporte. Ohne Passwort kommt `DECRYPT_FAILED` mit dem Hinweis „Passwort nötig“; `detect` meldet das vorher über `password_protected: true`.
- Festlegungen:
    - Die KDF-Grenzen gelten vor jeder Ableitung (Global Constraints).
    - Der MAC wird vor dem Entschlüsseln geprüft, in konstanter Zeit.
    - Konto-gebundene Exporte ergeben `ImportUnsupported`.
    - **Fixtures:**
        - Bevorzugt echte Testdaten aus dem öffentlichen Bitwarden-Clients-Repo (GPL-3.0; die Lizenz ist mit AGPL-3.0 verträglich). Quelle, Commit und Lizenz kommen in `THIRD_PARTY_NOTICES.md`.
        - Gibt es dort keine passenden Dateien, wird die Fixture mit einer unabhängigen Node-Implementierung nach der öffentlichen Bitwarden-Doku erzeugt (`scripts/vectors/bitwarden-protected.mjs`, eingecheckt). Der Report nennt diese Einschränkung.
    - Je eine Fixture für PBKDF2 und für Argon2id.

- [ ] **Step 1: Failing Tests:**

```rust
#[test] fn protected_pbkdf2_export_imports_with_the_right_password() {}
#[test] fn protected_argon2id_export_imports_with_the_right_password() {}
#[test] fn wrong_password_is_decrypt_failed() {}
#[test] fn tampered_mac_is_decrypt_failed_before_decryption() {}
#[test] fn kdf_iterations_above_cap_are_kdf_params_without_deriving() { /* 10^9 Iterationen, Test endet in < 100 ms */ }
#[test] fn account_restricted_export_is_import_unsupported() {}
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, clippy und fmt sauber.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "import password-protected bitwarden exports"
```

---

### Task 9: Kern – SSH-Export

**Files:**

- Create: `crates/core/src/ssh/export.rs`, `crates/core/tests/ssh_export.rs`
- Modify: `crates/core/src/{ssh/mod.rs, error.rs}`

**Interfaces:**

- Consumes: `ssh::import`/normalisierte `privateOpenssh` (Phase 0, 1b), `ssh-key`, `rsa`, `pkcs8`, `p256/p384/p521`, `argon2`.
- Produces:
    - `ssh::export(private_openssh: &str, format: SshExportFormat, passphrase: Option<&str>, comment: &str) -> Result<Zeroizing<String>, CoreError>` mit `enum SshExportFormat { Openssh, Pkcs8, Pkcs1, Ppk3 }`
    - `CoreError::SshExport` → `SSH_EXPORT`, z. B. für PKCS#1 bei einem Nicht-RSA-Key oder für FIDO-Keys außer OpenSSH
- Festlegungen: Die Parameter für die Verschlüsselung mit Passphrase stehen in den Global Constraints. DSA-Keys gehen nur nach OpenSSH.

- [ ] **Step 1: Failing Tests:**

```rust
#[test] fn every_format_reimports_with_the_same_fingerprint() { /* ed25519, ecdsa256, rsa3072 × openssh/pkcs8/pkcs1(rsa)/ppk3, mit und ohne Passphrase */ }
#[test] fn pkcs1_for_non_rsa_is_ssh_export() {}
#[test] fn encrypted_exports_need_the_passphrase_on_reimport() {}
#[test] fn sk_keys_export_only_as_openssh() {}
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, clippy und fmt sauber.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "export ssh keys as openssh, pkcs8, pkcs1 and ppk v3"
```

---

### Task 10: `core-wasm` – Export, Import und SSH-Export

**Files:**

- Create: `crates/core-wasm/src/transfer.rs`, `packages/core-wasm/test/transfer.test.ts`
- Modify: `crates/core-wasm/src/lib.rs`

**Interfaces:**

- Consumes: Tasks 6 bis 9.
- Produces (JS-Namen):
    - `sealExport(password, payload: ExportPayloadJs) -> string`
    - `openExport(password, file: Uint8Array) -> ExportPayloadJs`
    - `exportCsv(payload) -> string`
    - `detectImport(file: Uint8Array) -> ImportDetectedJs`
    - `importFile(file: Uint8Array, options: { password?, mapping? }) -> ImportResultJs`
    - `exportSshKey(privateOpenssh, format, passphrase?, comment) -> string`
    - TS-Typen im `typescript_custom_section`
- Festlegungen:
    - Diese Funktionen arbeiten auf Klartext, der ohnehin im Client liegt. Sie brauchen keine Handles, geben aber nie Schlüssel heraus.
    - Fehler kommen mit den stabilen Codes. Große Ganzzahlen und andere serde-Fehler werden auf `IMPORT_FORMAT` abgebildet, nie als roher serde-Text (offener Punkt aus 1b, Task 5).
    - Items gehen auf demselben Weg nach JS wie bei `openItem` (1b): Objekte als einfache JS-Objekte, `value` optional.

- [ ] **Step 1: Failing Tests:**

```ts
test('export roundtrip through wasm keeps history and trash', () => {});
test('openExport with a wrong password → DECRYPT_FAILED', () => {});
test('detectImport recognises every fixture format', () => {});
test('importFile of a bitwarden fixture returns items that pass validateItem', () => {});
test('importFile errors use stable codes, never serde text', () => {});
test('exportSshKey roundtrips through importSshKey with the same fingerprint', () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm run build -w @wirevault/core-wasm && npm test -w @wirevault/core-wasm'`
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, Lint, Web-Build ok. WASM-Größe im Commit nennen.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "expose export, import and ssh export in core-wasm"
```

---

### Task 11: Server – Import-Route, Verlauf für den Export, Nacharbeiten aus 1b

**Files:**

- Modify:
    - `apps/server/src/routes/{items, vaults, folders, keys}.route.ts`
    - `services/{ItemService, VaultService, FolderService, KeyProofService}.ts`
- Test: `apps/server/test/routes/import.route.test.ts`, `apps/server/test/integration/import.int.test.ts`, bestehende Tests erweitern

**Interfaces:**

- Consumes: Services und DTOs aus 1b, `requireUnlockedUser`.
- Produces:
    - `POST /api/v1/vaults/:id/items/import` und `GET /api/v1/vaults/:id/history`, beide wie in den Global Constraints beschrieben.
    - **Nacharbeiten aus 1b** (Anhang A, markiert mit „→ 1c T11“):
        - Ordner-Zyklus- und Elternprüfung atomar: In derselben Transaktion wird zuerst die User-Zeile gesperrt (`SELECT … FOR UPDATE`), wie R12 aus 1b.
        - `PUT /items/:id`: `itemKey` und `itemKeyVersion` nur gemeinsam (`dependentRequired`).
        - Eine Proof-Challenge wird nur von der eigenen Sitzung verbraucht (`deleteMany where { id, sessionId }`).
- Festlegungen:
    - Ein Import-Stapel ist eine Transaktion. Bei `IT-EX` oder einem Schemafehler wird nichts angelegt.
    - `meta` landet als `ItemUserMeta` des aufrufenden Nutzers.
    - `trashed: true` setzt `deletedAt`.
    - Der Verlauf bekommt die Revisionen 1 bis n.
    - `GET …/history` liefert nur den Verlauf von Einträgen, die nicht endgültig gelöscht sind.

- [ ] **Step 1: Failing Tests:**

```ts
test('import creates items with history revisions 1..n, item revision n+1, trash state and meta', async () => {});
test('import batch with one existing id → 409 IT-EX and nothing created', async () => {});
test('import over 100 items or with history over 100 → 400 V-IP', async () => {});
test('import without write grant → 403 A-NATR / without grant → 404; without proof → 403 K-PR', async () => {});
test('history export pages with after/limit and returns only the vault’s live items', async () => {});
test('PUT item with itemKey but without itemKeyVersion → 400 V-IP', async () => {});
test('a challenge id from another session is not consumed', async () => {});
```

Integration:

- Import von 3 Stapeln gegen die echte DB.
- Zwei gleichzeitige Ordner-Verschiebungen A→B und B→A: genau eine gelingt, die andere ergibt `F-CY` oder `S-CF`. Es entsteht nie ein Zyklus.

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen** (keine Migration nötig).
- [ ] **Step 4: Tests laufen grün** (Befehl wie Task 1).
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add batch import and history paging to the server and fix 1b leftovers"
```

---

### Task 12: Web – Export, Import und SSH-Export

**Files:**

- Create:
    - `apps/web/src/views/TransferView.vue`
    - `apps/web/src/components/transfer/{ExportPanel, ImportWizard, CsvMapping}.vue`
    - `apps/web/src/lib/transfer.ts`, `apps/web/src/components/transfer/transfer.test.ts`
- Modify:
    - `components/vault/{SshKeyField, FieldView, Sidebar}.vue`, `stores/items.ts`
    - `lib/vaultApi.ts`, `crypto/{crypto.worker, cryptoApi}.ts`, `router.ts` (`/transfer`), `locales/{en,de}.json`

**Interfaces:**

- Consumes: Tasks 10 und 11, Items-Store (Ordner, Meta, `uuid`), `FileUpload` (WireLayer).
- Produces:
    - **Export:**
        - Verschlüsselt:
            - Export-Passwort zweimal eingeben, Stärke prüfen.
            - Alle Einträge laden, auch aus dem Papierkorb. Der Verlauf kommt über `GET …/history` seitenweise und wird entschlüsselt.
            - `sealExport`, dann Download als `wirevault-export-<Datum>.wvx.json`.
        - CSV: Bestätigungsdialog mit Häkchen, dann `exportCsv` und Download.
        - Nach dem Download wird die Object-URL freigegeben.
    - **Import-Assistent:**
        1. Datei wählen (`FileUpload`, ≤ 64 MiB).
        2. `detectImport` erkennt das Format. Danach je nach Format:
            - Passwortfeld bei WireVault und geschütztem Bitwarden
            - Spaltenzuordnung bei generischem CSV, mit den ersten 5 Zeilen als Vorschau
        3. Vorschau: Anzahl pro Typ, Ordner, Warnungen, Hinweis bei nicht leerem Vault.
        4. Import mit Fortschritt:
            - Ordner anlegen
            - Einträge mit neuer UUIDv7 und neuem Item Key versiegeln; der Verlauf wird mit derselben neuen ID und demselben Key versiegelt
            - Meta versiegeln
            - Stapel senden
        5. Ergebnis mit Anzahl und Warnungen.
    - **SSH-Export** im SSH-Feld der Detailansicht: Format wählen, optional eine Passphrase (zweimal), Kommentar. Download als `<titel>.<pub|pem|ppk>`, der private Teil nur nach Bestätigung.
- Festlegungen:
    - Der Import bricht beim ersten fehlgeschlagenen Stapel ab und meldet, wie viele Stapel schon gespeichert sind. Ein erneuter Import würde diese doppeln; die Meldung sagt das.
    - Das Parsen läuft im Worker. Die Seite bleibt bedienbar.
    - Sperren bricht Import und Export ab und verwirft alle Zwischenergebnisse.
    - Kein Klartext landet in `localStorage`, in Logs oder in URLs.

- [ ] **Step 1: Failing Tests:**

```ts
test('encrypted export asks the password twice, checks strength and downloads a .wvx.json', async () => {});
test('export includes trashed items and decrypted history fetched page by page', async () => {});
test('csv export needs the checkbox in the warning dialog', async () => {});
test('import wizard: detect → password → preview → batches of ≤100 items and ≤6 MiB', async () => {});
test('generic csv shows mapping with preview rows and imports with it', async () => {});
test('wrong password shows DECRYPT_FAILED message; IMPORT_FORMAT shows the row', async () => {});
test('a failing batch stops the import and reports saved batches', async () => {});
test('lock during import aborts and clears intermediate data', async () => {});
test('ssh export: pkcs1 hidden for non-rsa keys; passphrase asked twice; download named after the item', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, typecheck, Lint, Build, E2E-Suite im Container `wirevault_e2e`.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "export, import and ssh key export in the web app"
```

---

### Task 13: Web – Folgeaufgaben und Nacharbeiten aus 1b

**Files:**

- Modify:
    - `apps/web/src/stores/{items, vault}.ts`
    - `components/vault/{HistoryDialog, ItemList, ItemDetail, ItemEditor, FieldEditor, Sidebar, GeneratorDialog}.vue`
    - `views/VaultView.vue`, `components/vault/model.ts`, `eslint.config.*`, `locales/{en,de}.json`
    - Kern: `crates/core/src/{item/merge.rs, generator/mod.rs}`
- Test: bestehende Testdateien erweitern

**Interfaces:**

- Consumes: Stand aus 1b und Task 12.
- Produces (vier Folgeaufgaben aus 1b):
    1. **`emptyTrash`:** Er läuft weiter, wenn ein Eintrag fehlschlägt, sammelt die Fehler und meldet „N von M nicht gelöscht“ mit „Neu laden“.
    2. **Vollständige Versionsansicht:**
        - Alle Felder einer alten Version, nicht nur die geänderten, mit verdeckten Werten.
        - Der Vergleich erkennt neben Wertänderungen auch geänderte Feldnamen, Typen und Abschnitte. Eine reine Umbenennung zeigt also Unterschiede.
    3. **Nicht lesbare Einträge:** Im Papierkorb lassen sie sich endgültig löschen, außerhalb in den Papierkorb legen. Beides braucht nur ID und Revision, nichts muss entschlüsselt werden.
    4. **Privates Vault nur einmal:** Das Anlegen beim ersten Entsperren läuft unter `navigator.locks.request('wirevault-default-vault', …)` und synchronisiert innerhalb der Sperre neu. Zwei Tabs desselben Browsers legen so nur ein Vault an.
- Nacharbeiten (Anhang A, markiert mit „→ 1c T13“):
    - TOTP-Vorschau im Editor zählt weiter.
    - Abbrechen ist während des Speicherns deaktiviert.
    - QR-Import übernimmt nur `otpauth://totp/…` oder Base32.
    - `VaultView` bekommt „Erneut versuchen“ nach einem Ladefehler.
    - Kein Handle-Leck in `vault.unlocked()`, wenn `publicKeyOf` wirft.
    - Die Konfliktliste ist deterministisch sortiert (Kern-Merge).
    - Leere und zu lange Passphrasen-Trenner werden abgelehnt (`GENERATOR_OPTIONS`, Länge 0 bis 3 erlaubt, 0 nur mit `capitalize`).
    - Die Lint-Sperre gilt auch für `w['unsafeX']` und Destructuring.
    - `fromFile` wird im SSH-Feld zurückgesetzt.
    - Der Konfliktname `type` ist übersetzt.

- [ ] **Step 1: Failing Tests:** je ein Test pro Folgeaufgabe und pro Nacharbeit, z. B.:

```ts
test('emptyTrash continues after a 409 and reports 1 of 3 not deleted', async () => {});
test('history version view lists all fields; a label-only change shows as changed', async () => {});
test('unreadable trashed item can be purged without decrypting', async () => {});
test('two tabs unlocking first time create one private vault', async () => {
	/* navigator.locks gemockt */
});
test('totp preview refreshes after the period', async () => {});
```

```rust
#[test] fn merge_conflicts_are_sorted() {}
#[test] fn passphrase_separator_bounds() {}
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün:** cargo, WASM-Build, Web-Tests, typecheck, Lint, Build.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "finish the 1b follow-ups: empty trash, full version view, unreadable items, single private vault"
```

---

### Task 14: E2E und Doku

**Files:**

- Create: `apps/web/e2e/{twoFactor.spec.ts, transfer.spec.ts}`
- Modify: `apps/web/e2e/{vault.spec.ts, helpers…}`, `docs/CLIENT.md`, `BAUPLAN.md` (Phase 1 in 12, Status v0.12), `README.md`

**Interfaces:**

- Consumes: alles aus Task 1 bis 13.
- Produces:
    - **E2E** (Chromium und Firefox, CSP-Detektor wie bisher):
        - `twoFactor.spec.ts`:
            - TOTP einschalten. Der Code kommt aus dem angezeigten Secret, im Test mit `cryptoApi.totpCode` oder einer kleinen TOTP-Hilfe berechnet.
            - Abmelden, Anmelden mit Code, Anmelden mit Backup-Code.
            - Pflicht-2FA: Admin schaltet sie ein, ein zweites Konto wird auf Setup geführt.
            - Admin setzt die 2FA zurück.
            - Passkey registrieren und damit anmelden, nur in Chromium (virtueller Authenticator über CDP).
        - `transfer.spec.ts`:
            - Verschlüsselter Export, frisches Konto, Import: Einträge, Verlauf, Papierkorb, Ordner, Tags und Favoriten sind gleich.
            - Bitwarden-JSON-Fixture importieren, ebenso die passwortgeschützte Fixture mit falschem und richtigem Passwort.
            - Chrome-CSV importieren.
            - CSV-Export mit Warnung.
            - SSH-Key exportieren (PPK v3 mit Passphrase) und wieder hochladen: gleicher Fingerprint.
        - `vault.spec.ts`:
            - Der Sicherheitsbericht zeigt ein geleaktes, ein schwaches und ein mehrfach genutztes Passwort.
            - HIBP läuft im E2E mit `HIBP_MODE=offline` und `HIBP_DATA_DIR` auf `apps/web/e2e/fixtures/hibp/`. Dort liegt eine Range-Datei für das Präfix eines festen Test-Passworts. `playwright.config.ts` setzt bisher `HIBP_MODE: 'off'` und wird umgestellt.
            - Ein weiterer Test prüft den Hinweis bei `off` über eine Unit- oder Komponententest-Variante, nicht per E2E.
            - Die Zero-Knowledge-Prüfung aus 1b wird um Marker aus Import und Export erweitert.
    - **`docs/CLIENT.md`, neue Abschnitte:**
        - Login-2FA (Abläufe, Codes `A-2FA`/`A-2FS`/`A-2FL`, Reset, Skript)
        - Vault-Health (was geprüft wird, was den Client verlässt)
        - Export-Format v1 (genau, mit AAD)
        - Import-Formate und Abbildung
        - SSH-Export
        - Import-Route und Verlaufs-Route
        - Known limitations: Das TOTP-Secret liegt am Server; der CSV-Export ist Klartext; bei einem Abbruch können Duplikate aus schon gespeicherten Stapeln entstehen.
    - **`BAUPLAN.md`:** Status v0.12, Phase 1c als erledigt vermerkt.
    - **Screenshots:** `two-factor-setup`, `login-totp`, `passkeys`, `admin-2fa`, `health`, `export`, `import-preview`, `import-mapping`, `ssh-export`.

- [ ] **Step 1: E2E-Tests schreiben.**
- [ ] **Step 2: E2E-Lauf im Container `wirevault_e2e`** (nie gegen die Dev-DB). Fehler beheben, bis alles grün ist. Jeder App-Fehler, den die Tests finden, steht im Report.
- [ ] **Step 3: Doku schreiben.**
- [ ] **Step 4: Gesamtlauf, nacheinander:** `cargo test --workspace`, WASM-Build, `npm test`, `test:int`, Lint, `format:check`, die E2E-Suite und zuletzt allein `scripts/smoke-image.sh`.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "cover 2fa, health, import and export end to end and document them"
```

---

## Rulings in diesem Plan (zur Prüfung)

| #   | Entscheidung                                                                                                               | Warum                                                                                                                                        | Kosten, falls falsch                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Q1  | **Passkey ist eine eigene Anmeldung, kein zweiter Schritt nach dem Passwort**                                              | better-auth bietet Passkeys als Anmeldeart, nicht als zweiten Faktor. Eine Passkey-Anmeldung mit Nutzerprüfung ist für sich schon mehrstufig | Passkey als zweiter Schritt bräuchte ein eigenes Plugin          |
| Q2  | **2FA-Reset durch den Admin beendet alle Sitzungen des Kontos**; für einen ausgesperrten einzigen Admin gibt es ein Skript | Ein verlorenes Gerät kann noch angemeldet sein                                                                                               | Keine                                                            |
| Q3  | **Leak-Check für alle verdeckten Felder außer Kartennummer, CVV und PIN; schwach und mehrfach nur für Passwortfelder**     | PINs und CVVs wären immer „geleakt“ oder „schwach“, der Bericht würde unbrauchbar                                                            | Regel in `checkedFields` ändern                                  |
| Q4  | **Import legt immer neue IDs und neue Item Keys an**, auch beim eigenen Export                                             | Ein Export soll in jedes Konto passen; gleiche IDs würden beim zweiten Import kollidieren                                                    | Keine                                                            |
| Q5  | **Keine Duplikaterkennung beim Import**, nur ein Hinweis bei nicht leerem Vault                                            | Duplikate finden ist eine eigene Funktion (BAUPLAN 8.2, N)                                                                                   | Ein Vergleich nach Titel und URL in der Vorschau                 |
| Q6  | **Ein Import-Stapel ist eine Transaktion, der Import als Ganzes nicht**                                                    | 50000 Einträge in einer Transaktion wären zu groß für eine Anfrage                                                                           | Ein Import-Job am Server mit Wiederaufnahme                      |
| Q7  | **CSV-Export im Bitwarden-Format**                                                                                         | Andere Manager lesen es, auch WireVault selbst                                                                                               | Eigenes Spaltenformat                                            |
| Q8  | **Fixtures für geschützte Bitwarden-Exporte bevorzugt aus dem Bitwarden-Repo**                                             | Nur echte Dateien beweisen Kompatibilität                                                                                                    | Eine unabhängige Zweitimplementierung als Ersatz, mit Restrisiko |
| Q9  | **Die meisten kleinen Punkte aus 1b bleiben für später** (Anhang A); nur die mit Nutzen für 1c kommen in Task 11 und 13    | Sie sind geprüft als „kann warten“ (Abschlussprüfung 1b)                                                                                     | Einzelne Punkte nachziehen                                       |

---

## Anhang A: Offene kleine Punkte aus 1b

Aus dem Protokoll von 1b übernommen. Die Abschlussprüfung von 1b hat keinen davon als nötig vor dem Merge eingestuft. „→ 1c T11/T13“ heißt: in diesem Plan erledigt. Alle anderen bleiben bewusst für später.

**Kern**

- `proof.rs` dupliziert DH, Low-Order-Prüfung und HKDF aus `derive_wrap_key`; eine gemeinsame Hilfsfunktion mit Salt-Parameter wäre sauberer.
- `open_user_data` hat das Envelope als letztes Argument, die anderen `open_*` an zweiter Stelle.
- `scripts/vectors/proof.mjs`: Die Prüfung, ob das Skript direkt läuft, ist bei kodierten Pfaden oder Symlinks still falsch (`pathToFileURL`).
- Fehlende Tests:
    - Item-Key-Envelope als Vault-Name geöffnet
    - `vault_name` mit falscher Version
    - weitere Low-Order-Punkte
    - Abschnitt einseitig hinzugefügt oder entfernt
    - Konflikt beim Abschnittsnamen
    - „mine verschiebt, theirs löscht“
- `gen_vectors` schreibt 2 Leerzeichen, die Datei hat Tabs; ein voller Neulauf erzeugt nur einen Formatierungs-Diff.
- Ein `#[allow(clippy::collapsible_if)]` hat einen falschen Kommentar (ein Let-Chain wäre gleichwertig).
- Konfliktliste nicht deterministisch → 1c T13.
- Konflikte in unbekannten Keys werden nicht gemeldet. Das muss dokumentiert werden.
- Merge kann 50 Abschnitte bzw. 500 Felder überschreiten. Der Fehler kommt erst beim Speichern, der Entwurf bleibt.
- Passphrase:
    - `push_str` und `capitalize` können nicht genullte Puffer hinterlassen.
    - Leerer oder langer Trenner wird angenommen → 1c T13.
- Die Passwort-Entropie ignoriert „eine pro Klasse“ (dokumentiert).
- Keine Tests für zufällige Positionen der Pflichtzeichen und für die Ränder von `below()`.
- Erzeugte SSH-Keys melden `sourceFormat: "openSsh"`.
- Das Präfix `otpauth://` wird mit Groß-/Kleinschreibung verglichen.

**core-wasm**

- Ganzzahlen über 2^53 in fremden Blobs ergeben einen rohen serde-Fehler (Abbildung auf stabile Codes → 1c T10 für die neuen Funktionen).
- `generateSshKey` liefert `null`, wo `importSshKey` `undefined` liefert.
- Die Lint-Selektoren erfassen weder `w['unsafeX']` noch Destructuring → 1c T13.
- Ungültiges UTF-8 im Vault-Namen ergibt `ITEM_INVALID`.

**Server**

- Proof-Challenge kann von fremder Sitzung verbraucht werden → 1c T11.
- `catch {}` um `proofTag` braucht einen Kommentar.
- Kein eigenes Limit für Challenges pro Sitzung; das globale Limit greift.
- PUT-Routen rufen `getSession` doppelt auf.
- Ordner-Zyklusprüfung nicht atomar → 1c T11.
- `purge` prüft `IT-TR` vor der Revision und lädt doppelt.
- `ItemHistory` speichert den alten Item Key nicht. Die Rotation in Phase 2 muss das lösen.
- Fehlende Tests:
    - `restore`, auch eines endgültig gelöschten Eintrags (404)
    - 403 auf dem Item-Pfad
    - tiefer Unterbaum
- Der R12-Racetest ist probabilistisch.
- `prisma format` hat Formatierungsrauschen erzeugt.
- `itemKey` ohne `itemKeyVersion` → 1c T11.
- Der 404-Rechtetest prüft nur den Status, nicht den Code.
- Grenztests für 512 und 4096 Zeichen fehlen.
- `withEtag` liegt in einem Route-Modul.
- Ein Füll-`expect` steht im Integrationstest.
- Keine Paginierung und kein Delta im Sync; doppelte Vaults bei mehreren Grants (Phase 2 und 4).
- Ein Migration-FK auf `UserKeyWrap` ohne Bereinigung verwaister Zeilen.

**Web**

- Epoch-Guards fehlen bei `purge`, `updateFolder` und `deleteFolder` (dort harmlos).
- Fehlende Tests:
    - zweites `K-PR`
    - `beforeunload`
    - Handle-Freigabe beim Sperren während des Ladens
    - gleichzeitige 401
- Handle-Leck in `unlocked()` → 1c T13.
- `CopyButton` setzt `lastUsedAt` auch bei Fehler (WireLayer-Lücke).
- Fehlende Tests:
    - privater SSH-Key verdeckt
    - SSH und Karte nicht durchsucht
    - TOTP-Countdown
    - Epoch bei Ordneraktionen
- Kein „Erneut versuchen“ nach Ladefehler → 1c T13.
- Sortierung nach „erstellt“ ohne Tiebreak bei Nicht-v7-IDs.
- `<Tree>` mit leerem Inhalt könnte sich selbst schließen.
- QR-Import:
    - Der Inhalt wird ungefiltert übernommen → 1c T13.
    - Große Bilder werden in voller Größe decodiert.
- Die TOTP-Vorschau zählt nicht weiter → 1c T13.
- Konfliktname `type` nicht übersetzt → 1c T13.
- Abbrechen während des Speicherns → 1c T13.
- Der Bearbeiten-Knopf erscheint ohne Rollenprüfung (Phase 2).
- Fehlende Tests:
    - erzeugter privater Key im Feldwert
    - Pfad `ITEM_INVALID`
- `fromFile` wird nicht zurückgesetzt → 1c T13.
- Ein offener Bestätigungsdialog bleibt beim Sperren offen (feste Texte).
- Der Status-Zweig des Guards ist nicht einzeln getestet.
- `diffItems` vergleicht nur Werte → 1c T13.
- Tag-Vorschläge enthalten Tags aus dem Papierkorb.
- Fehlende Tests:
    - Store-Wirkung des Papierkorbs
    - `TagsInput`-Grenze
    - Enter im Ordnerdialog
    - Sperren während des Entschlüsselns im Verlauf
- `organize.diffTitle` ist unbenutzt.
- Fehlende Tests:
    - explizites 409 im Zwei-Tab-Test
    - Sperren bei Leerlauf oder verstecktem Tab per E2E
    - „Neu“ vor dem Laden als Unit-Test
- `TEXT_LIKE` in `ItemDetail.vue` doppelt die Typliste des Kerns.
