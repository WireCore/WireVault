# WireVault Phase 1b (Vault und Einträge) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nach dem Entsperren hat jeder Nutzer ein privates Vault. Darin legt er Einträge der sechs mitgelieferten Typen an, mit eigenen Feldern, TOTP, Generator und SSH-Keys. Er ordnet sie in Ordner, Tags und Favoriten, sucht und sortiert sie, nutzt Papierkorb und Versionsverlauf. Zwei Tabs, die denselben Eintrag ändern, verlieren nichts. Vorher wird die 1b-Vorbedingung aus 1a geschlossen: Wer nur das Login-Passwort kennt, kann weder Schlüssel-Wraps noch Vault-Daten ändern.

**Architecture:**

- **Besitznachweis (R8):** Der Client beweist pro Sitzung einmal, dass er den privaten Schlüssel hat. Das ist ein ECDH-MAC gegen einen flüchtigen X25519-Schlüssel des Servers. Erst danach sind Wrap-Änderungen und alle Vault-Routen offen.
- **Kern:**
    - neue Schlüssel- und AAD-Funktionen für Vault Key, Item Key, Vault-Namen und persönliche Metadaten
    - das Eintragsmodell v1 mit Vorlagen
    - Zusammenführen auf Feldebene
    - TOTP, Passwort- und Passphrasen-Generator
    - SSH-Keys erzeugen
- **`core-wasm`:** Alle neuen Funktionen arbeiten nur mit Handles. Rohe Schlüsselbytes kommen nicht mehr nach JS.
- **Server:**
    - Modelle `Vault`, `VaultGrant`, `Item`, `ItemHistory`, `Folder`, `ItemUserMeta`
    - Revisionen mit `If-Match`, `409` mit dem aktuellen Stand, Tombstones und IDs vom Client (6.6)
    - Rechteprüfung über `VaultGrant`
- **Web:** dreispaltige Vault-Ansicht mit Seitenleiste, Liste und Detail, Editor für alle Feldtypen, Papierkorb, Verlauf.

**Tech Stack:**

- wie 1a
- neu im Kern: `totp`-Logik selbst (HMAC aus `hmac`/`sha1`/`sha2`, schon vorhanden) und die EFF-Wortliste als eingebettete Datei
- neu im Web: `jsqr` (QR-Code aus einem Bild lesen, lazy geladen) und `uuid` (UUIDv7)

**Spec:**

- [BAUPLAN.md](../../../BAUPLAN.md) v0.9, vor allem:
    - 6.2 (AAD, Item Keys, Versionen)
    - 6.3, 6.5 (Felder im Schema), 6.6 (Sync)
    - 7 (Datenmodell)
    - 8.1 (Eintragsmodell), 8.2, 8.4 (SSH erzeugen)
    - 13 (Rechte-Tests, Zero-Knowledge-Test)
    - Phase 1 in 12
- 1b-Gate in [docs/spikes/phase0.md](../../spikes/phase0.md) (Phase-1-Gates) und „Known limitations“ in [docs/CLIENT.md](../../CLIENT.md).
- Offene Punkte aus der 1a-Abschlussprüfung, in Task 2, 5 und 8 eingeplant.

**Nicht in 1b:**

- Leak-Check beim Speichern, Vault-Health, 2FA für den Login, Import und Export (auch SSH-Export): 1c.
- Mehrere private Vaults in der Oberfläche und Verschieben zwischen Vaults: Phase 2, zusammen mit Team-Vaults. API und Schema können schon mehrere Vaults.
- Anhänge und der Feldtyp `file`, Passkeys (Feldtyp `passkey`): später. Das Modell kennt beide Typnamen und bewahrt sie (siehe Global Constraints).
- Delta-Sync (`?since=`) und Offline-Bearbeitung: Phase 4. 1b liefert den vollen Stand.
- Automatisches Leeren des Papierkorbs: später.
- Team Keys, `TemporaryGrant`, Notfallzugriff: Phase 2 und später. `VaultGrant` hat schon `granteeType` und `state`, damit dafür keine Daten umgebaut werden müssen.

## Global Constraints

Alle Global Constraints aus Phase 0 und Phase 1a gelten weiter: [2026-12-09-phase-0.md](2026-12-09-phase-0.md) und [2026-12-09-phase-1a-fundament.md](2026-12-09-phase-1a-fundament.md), Abschnitte „Global Constraints“. Dazu gehören:

- Docker-only, Node 26, Prettier, LF, englische Kommentare
- Zero-Knowledge, Plattformneutralität des Kerns, opake Handles, das Format `wv1`, Fehlercodes
- Commit-Stil (`git commit -s`), wenig RAM, WireLayer, Texte in en und de

Ausdrücklich gilt weiter: **nie `vitest … -w` (Watch-Modus)**. Playwright und `prisma migrate reset` laufen nie gegen die Dev-Datenbank.

Neu oder präzisiert:

- **Besitznachweis:** `tag = HKDF-SHA256(ikm = X25519(user_private, server_epk), salt = nonce, info = "wirevault/proof/v1" || server_epk || user_public, L = 32)`.
    - `nonce` hat 32 Byte.
    - Ein Low-Order-`server_epk` ergibt `INVALID_PUBLIC_KEY`.
    - Der Server vergleicht mit `timingSafeEqual`. Eine Challenge gilt 2 Minuten, nur einmal und nur für die Sitzung, die sie geholt hat.
- **Persönlicher Datenschlüssel:** `user_data_key = HKDF-SHA256(ikm = user_private, salt = leer, info = "wirevault/user-data/v1", L = 32)`. Er ist symmetrisch und verschlüsselt Ordnernamen und `ItemUserMeta`. Er wird nie gespeichert, nur abgeleitet.
- **Neue AAD-Domains** (Kodierung wie in `crypto/aad.rs`):

    | Domain                    | Felder                      | Wofür                                          |
    | ------------------------- | --------------------------- | ---------------------------------------------- |
    | `wirevault/vault-key/v1`  | vault_id, vault_key_version | X25519-Wrap des Vault Keys in `VaultGrant`     |
    | `wirevault/vault-name/v1` | vault_id, vault_key_version | Vault-Name, mit dem Vault Key versiegelt       |
    | `wirevault/folder/v1`     | user_id, folder_id          | Ordnername, mit `user_data_key` versiegelt     |
    | `wirevault/item-meta/v1`  | user_id, item_id            | `ItemUserMeta`, mit `user_data_key` versiegelt |

    Für Item Key und Blob bleiben die vorhandenen Domains `item-key/v1` und `item-blob/v1`, unverändert.

- **Schema-Version des Eintrags:** `1`. Sie steht in der AAD des Blobs und als `schemaVersion` in der Datenbank.
- **Eintragsformat v1** (JSON im Blob, camelCase). Das Format ist dauerhaft:

    ```json
    {
    	"type": "login",
    	"templateVersion": 1,
    	"title": "Example",
    	"sections": [
    		{
    			"id": "main",
    			"label": null,
    			"fields": [
    				{
    					"id": "username",
    					"type": "text",
    					"role": "username",
    					"label": null,
    					"value": "alice"
    				},
    				{
    					"id": "0193…",
    					"type": "concealed",
    					"role": null,
    					"label": "PIN",
    					"value": "1234"
    				}
    			]
    		}
    	]
    }
    ```

    - **Feldtypen und Werte:**
        - `text`, `concealed`, `url`, `email`, `phone`, `number`, `multiline` (Markdown), `totp`, `reference` (Item-ID): String
        - `date`: `YYYY-MM-DD`
        - `monthYear`: `YYYY-MM`
        - `boolean`: Bool
        - `select`: String, dazu `options: string[]`
        - `address`: `{ street, city, postalCode, region, country }`
        - `sshKey`: `{ privateKey: string | null, publicKey, fingerprint, keyType, comment }`. `privateKey` ist ein unverschlüsselter OpenSSH-PEM, wie 8.4 es vorgibt.
    - **Unbekannte Feldtypen** (z. B. `file` und `passkey` von späteren Clients) sind gültig und bleiben unverändert erhalten, beim Lesen, Bearbeiten und Zusammenführen. Ein Client darf nie Daten löschen, die er nicht versteht.
    - **IDs:**
        - Felder und Abschnitte aus Vorlagen haben feste IDs (`main`, `username`, `password` …).
        - Eigene Felder und Abschnitte bekommen eine UUIDv7.
        - IDs sind innerhalb eines Eintrags eindeutig.
    - **`label: null`** bei Vorlagenfeldern: Der Client übersetzt über `templates.<type>.fields.<id>`.
    - **Grenzen:**
        - Klartext-JSON höchstens 196608 Byte (192 KiB)
        - höchstens 50 Abschnitte und 500 Felder
        - Titel höchstens 1000 Zeichen, ein Wert höchstens 65536 Zeichen
        - Verstöße ergeben `ITEM_INVALID` bzw. `ITEM_TOO_LARGE`

- **Mitgelieferte Vorlagen** (`templateVersion` 1, im Kern als Daten). Alle Felder liegen im Abschnitt `main`, außer bei `apiCredential.env`:

    | Typ             | Felder (id: Typ, Rolle)                                                                                                                                  |
    | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | `login`         | username: text (username), password: concealed (password), url: url, totp: totp, notes: multiline                                                        |
    | `note`          | notes: multiline                                                                                                                                         |
    | `card`          | cardholder: text, number: concealed, expiry: monthYear, cvv: concealed, pin: concealed, notes: multiline                                                 |
    | `identity`      | firstName, lastName: text; email: email; phone: phone; address: address; birthDate: date; company: text; notes: multiline                                |
    | `sshKey`        | key: sshKey, notes: multiline                                                                                                                            |
    | `apiCredential` | token: concealed, username: text, url: url, expires: date, notes: multiline; Abschnitt `env` (leer, eigene `concealed`-Felder mit Label = Variablenname) |

- **Zusammenführen (6.6):** `merge(base, mine, theirs)` arbeitet auf `title`, `type`, Abschnitten (per ID) und Feldern (per ID).
    - Eine Seite ändert, die andere nicht: Die Änderung gilt.
    - Beide ändern dasselbe Feld unterschiedlich: `mine` gewinnt, die Feld-ID steht in `conflicts`. Der Stand von `theirs` bleibt über `ItemHistory` erhalten.
    - Eine Seite löscht, die andere ändert: Die Änderung bleibt.
    - Reihenfolge: die von `theirs`, danach die neuen Felder von `mine`.
- **IDs vom Client:** Vaults, Einträge und Ordner haben eine UUIDv7 in Kleinbuchstaben. Der Server prüft gegen `^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`.
- **Revisionen:**
    - Sie beginnen bei 1, jede Änderung zählt hoch.
    - Änderungen brauchen `If-Match: "<revision>"`. Fehlt der Header, kommt `428 S-PR`. Ist die Revision veraltet, kommt `409 S-CF` mit `{ code, current }`, wobei `current` den aktuellen Stand in derselben Form wie im Sync enthält.
    - Antworten auf Änderungen tragen `ETag: "<revision>"` und `{ revision }`.
- **Papierkorb und Tombstones:**
    - In den Papierkorb: `deletedAt` wird gesetzt.
    - Endgültig löschen (nur aus dem Papierkorb): `data` und `itemKey` werden `null`, `purgedAt` wird gesetzt, der Verlauf gelöscht. Die Zeile bleibt als Tombstone.
- **Verlauf:** Jede Änderung von `data` legt den vorherigen Stand als `ItemHistory` ab. Das macht der Server: Er kopiert den Ciphertext, denn die AAD bindet ihn nicht an die Revision. Höchstens 100 Einträge pro Item, der älteste fällt weg.
- **Rechte:**
    - `VaultGrant.role` ist `read`, `write` oder `manage`. In 1b bekommt der Eigentümer `manage`.
    - Ohne aktiven Grant sieht man ein Vault und seine Einträge nicht: `404`, nicht `403`, damit nichts über die Existenz verraten wird.
    - Schreiben braucht `write` oder `manage`, Umbenennen und Löschen des Vaults `manage`.
- **Besitznachweis nötig (`403 K-PR`)** für:
    - `PUT /keys/me/password`, `PUT /keys/me/recovery`, `POST /keys/me/recovery/:id/used`
    - alle Routen unter `/api/v1/vaults`, `/api/v1/items`, `/api/v1/folders`, `/api/v1/sync`
- **Neue Fehlercodes:**
    - Server:
        - `K-PR` (Nachweis fehlt), `K-PF` (Nachweis falsch, abgelaufen oder schon benutzt)
        - `VA-NF`, `VA-NE` (Vault nicht leer)
        - `IT-NF`, `IT-EX` (ID schon vergeben), `IT-TR` (nur aus dem Papierkorb löschbar)
        - `F-NF`, `F-CY` (Ordner-Zyklus)
        - `S-PR`, `S-CF`
    - Kern: `ITEM_INVALID`, `ITEM_TOO_LARGE`, `TOTP_INVALID`, `GENERATOR_OPTIONS`, `SSH_GENERATE`
- **Größen am Server:**
    - `data` höchstens 262144 Zeichen, `itemKey`, Grant-Envelope und Vault-Name höchstens 512 Zeichen
    - Ordnername und Meta höchstens 4096 Zeichen
    - Muster für symmetrische Envelopes: `^wv1\.xc20p\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$`, für Wraps: `^wv1\.x25519-xc20p\.(?:[A-Za-z0-9_-]+\.){3}[A-Za-z0-9_-]+$`
- **Generator:**
    - Passwort: Länge 4 bis 128, Standard 20. Klassen `lower`, `upper`, `digits`, `symbols` (`!@#$%^&*-_=+?`), Standard alle; aus jeder gewählten Klasse mindestens ein Zeichen. Option `avoidAmbiguous` ohne `0O1lI`.
    - Passphrase: 3 bis 20 Wörter, Standard 5, aus der EFF-Large-Wordlist (7776 Wörter); Trenner Standard `-`; Optionen `capitalize` und `includeNumber`.
    - Zufall per Rejection Sampling, nie per Modulo.
    - Der Kern liefert `entropyBits`.
    - Die Lizenz der Wortliste (CC BY 3.0 US) steht in `THIRD_PARTY_NOTICES.md`.
- **TOTP:** `otpauth://totp/…` oder ein bloßes Base32-Secret. `algorithm` SHA1/SHA256/SHA512, `digits` 6 bis 8, `period` 1 bis 300 s, Standard SHA1/6/30.
- **SSH erzeugen:** `ed25519` (Standard), `rsa3072`, `rsa4096`, `ecdsa256`, `ecdsa384`, `ecdsa521`. Das Ergebnis hat dieselbe Form wie `importSshKey`.

## Review Focus

1. **Zwei Tabs speichern denselben Eintrag:** Der zweite bekommt `409`, führt Feld für Feld zusammen und speichert erneut. Keine Änderung geht verloren, der Nutzer sieht einen Hinweis bei Konflikten. → Tests in Task 3 (merge), Task 7 (Integration: zwei `PUT` mit gleicher Revision → genau ein 409) und Task 10 (Web: 409 → merge → erneutes Speichern).
2. **Der Server vertauscht Schlüssel oder Blobs** (Item Key eines anderen Vaults, Blob eines anderen Eintrags, Grant mit falscher Version): Das Öffnen schlägt mit `DECRYPT_FAILED` fehl. Die Liste zeigt den Eintrag als „nicht lesbar“, statt abzustürzen oder falsche Daten zu zeigen. → Tests in Task 1 und Task 9.
3. **Angreifer mit Login-Passwort, aber ohne Schlüssel** (frische Sitzung): `PUT /keys/me/*`, `POST …/used` und jede Vault-Route ergeben `403 K-PR`. Ein Nachweis mit falschem Tag, abgelaufener oder fremder Challenge ergibt `403 K-PF`. → Tests in Task 2.
4. **Sperren während der Bearbeitung** (Auto-Lock oder Knopf): Danach liegen keine entschlüsselten Einträge mehr im Store und im DOM, alle Handles sind frei. Die App zeigt „Entsperren“. → Tests in Task 8 und E2E in Task 12.
5. **Sehr großer Inhalt** (z. B. ein Log mit 1 MB in eine Notiz eingefügt): Klare Meldung `ITEM_TOO_LARGE` vor dem Senden. Kein 500 und kein hängender Tab. → Tests in Task 3 und Task 10.

---

## Dateistruktur nach Phase 1b (neu oder geändert)

```
crates/core/src/{crypto/{proof.rs, vault.rs, aad.rs}, item/{mod.rs, template.rs, merge.rs}, totp.rs, generator/{mod.rs, eff_large.txt}, ssh/generate.rs, error.rs, lib.rs}
crates/core/tests/{vectors.rs, item.rs, totp.rs, generator.rs, ssh_generate.rs}, crates/core/tests/vectors/crypto-v1.json
crates/core-wasm/src/{lib.rs, vault.rs}, packages/core-wasm/test/{core-wasm.test.ts, vault.test.ts}
apps/server/prisma/{schema.prisma, migrations/…_proof, …_vaults}
apps/server/src/{services/{KeyProofService, VaultService, ItemService, FolderService, SyncService}.ts, routes/{keys, vaults, items, folders, sync}.route.ts, utils/{ErrorCodes.ts, revision.ts}}
apps/server/test/{routes/…, services/…, integration/{proof, items}.int.test.ts}
apps/web/src/{lib/{http.ts, vaultApi.ts, uuid.ts}, stores/{vault.ts, items.ts}, crypto/{crypto.worker.ts, cryptoApi.ts}, views/VaultView.vue, components/vault/{Sidebar, ItemList, ItemDetail, ItemEditor, FieldView, FieldEditor, GeneratorDialog, TotpCode, SshKeyField, HistoryDialog, FolderDialog}.vue, locales/{en,de}.json}
apps/web/e2e/{vault.spec.ts, database.ts}
docs/CLIENT.md, docs/spikes/phase0.md, BAUPLAN.md (Abschnitt 7), THIRD_PARTY_NOTICES.md, eslint.config.*
```

`HomeView.vue` geht in `VaultView.vue` auf.

---

### Task 1: Kern – Besitznachweis, Vault- und Item-Schlüssel, persönlicher Datenschlüssel

**Files:**

- Create: `crates/core/src/crypto/proof.rs`, `crates/core/src/crypto/vault.rs`
- Modify: `crates/core/src/crypto/{aad.rs, mod.rs}`, `crates/core/src/lib.rs`, `crates/core/tests/vectors.rs`, `crates/core/tests/vectors/crypto-v1.json`
- Test: `crates/core/tests/vectors.rs`, Unit-Tests in den neuen Modulen

**Interfaces:**

- Consumes: `wrap_key`, `unwrap_key`, `seal`, `open`, `public_key_of`, `random_key`, `Secret32`, `aad::encode` (vorhanden).
- Produces (`wirevault_core::crypto`):
    - `proof::possession_tag(private: &[u8;32], server_epk: &[u8;32], nonce: &[u8;32]) -> Result<[u8;32], CoreError>`
    - `vault::user_data_key(private: &[u8;32]) -> Secret32`
    - `vault::wrap_vault_key(vault_key: &[u8;32], recipient_public: &[u8;32], vault_id: &str, version: u32) -> Result<String, CoreError>`
    - `vault::unwrap_vault_key(envelope: &str, private: &[u8;32], vault_id: &str, version: u32) -> Result<Secret32, CoreError>`
    - `vault::seal_item_key(vault_key, item_key, vault_id, vault_version) -> Result<String, CoreError>` und `vault::open_item_key(vault_key, envelope, vault_id, vault_version) -> Result<Secret32, CoreError>` (AAD `item-key/v1`)
    - `vault::seal_item_blob(item_key, item_id, item_key_version, plaintext: &[u8]) -> Result<String, CoreError>` und `vault::open_item_blob(item_key, envelope, item_id, item_key_version, schema_version) -> Result<Zeroizing<Vec<u8>>, CoreError>`. Beim Versiegeln ist `schema_version` immer `ITEM_SCHEMA_VERSION = 1`.
    - `vault::seal_vault_name` / `open_vault_name` (AAD `vault-name/v1`)
    - `vault::seal_user_data(data_key, kind: UserDataKind, user_id, id, plaintext)` / `open_user_data(…)` mit `enum UserDataKind { Folder, ItemMeta }` (AAD `folder/v1` bzw. `item-meta/v1`)
    - `aad::{vault_key, vault_name, folder, item_meta}` mit den Domains aus den Global Constraints

- [ ] **Step 1: Failing Tests:**

```rust
#[test] fn possession_tag_matches_vector() { /* aus crypto-v1.json "proof": user_private_hex, server_epk_private_hex, nonce_hex, tag_hex */ }
#[test] fn possession_tag_rejects_low_order_epk() { /* epk = [0;32] → Err(InvalidPublicKey) */ }
#[test] fn possession_tag_differs_per_nonce_and_per_key() {}
#[test] fn user_data_key_matches_vector_and_is_stable() {}
#[test] fn vault_key_wrap_roundtrip_and_aad_binding() { /* falsche vault_id oder version → Decrypt */ }
#[test] fn item_key_from_other_vault_fails() { /* seal mit vault A, open mit vault_id B → Decrypt */ }
#[test] fn item_blob_swapped_between_items_fails() { /* Blob von item 1 unter id item 2 → Decrypt */ }
#[test] fn item_blob_with_wrong_schema_version_fails() {}
#[test] fn folder_and_item_meta_domains_do_not_cross() { /* seal als Folder, open als ItemMeta mit gleicher id → Decrypt */ }
#[test] fn aad_domains_encode_as_documented() { /* hex-Vektoren für vault_key, vault_name, folder, item_meta */ }
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test -p wirevault-core'`
      Expected: FAIL (Funktionen fehlen).

- [ ] **Step 3: Umsetzen.**
    - Die Vektoren für `proof` und `user_data_key` erzeugt ein Test mit festen Eingaben, mit `--ignored` und Ausgabe, wie in Phase 0.
    - Die Werte prüft eine zweite Implementierung gegen: Node `crypto` (`diffieHellman` + `hkdfSync`) im Dev-Container. Das Skript dafür kommt nach `scripts/vectors/proof.mjs` und wird eingecheckt, Task 2 nutzt es wieder.
    - Der Vektor-Eintrag `proof` bekommt die Felder `user_private_hex`, `user_public_hex`, `server_epk_private_hex`, `server_epk_hex`, `nonce_hex`, `tag_hex`.

- [ ] **Step 4: Tests laufen grün**, `cargo clippy` und `cargo fmt --check` sauber.
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test -p wirevault-core && cargo clippy -p wirevault-core -- -D warnings && cargo fmt --check'`
      Expected: alle PASS.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add the possession proof, vault and item keys and the user data key to the core"
```

---

### Task 2: Server – Besitznachweis, Wrap-Schutz, offene Punkte aus 1a (Gate)

**Files:**

- Create: `apps/server/src/services/KeyProofService.ts`, `apps/server/test/services/KeyProofService.test.ts`, `apps/server/test/integration/proof.int.test.ts`
- Modify:
    - `prisma/schema.prisma` + Migration `proof`
    - `services/AuthService.ts` (`requireUnlockedUser`)
    - `routes/keys.route.ts`, `utils/ErrorCodes.ts`
    - `docs/CLIENT.md`, `docs/spikes/phase0.md`
- Test: `apps/server/test/routes/keys.route.test.ts` (erweitern)

**Interfaces:**

- Consumes: Vektor `proof` aus Task 1, `requireUser`, `requireFreshUser`, `getKeys`.
- Produces:
    - Prisma:
        - `KeyChallenge { id String @id @default(uuid()), sessionId String, tagHash Bytes @db.Binary(32), expiresAt DateTime, createdAt DateTime @default(now()) }`, Index auf `sessionId`
        - `SessionKeyProof { sessionId String @id, session Session @relation(onDelete: Cascade), verifiedAt DateTime }`
        - `UserKeyWrap` bekommt `user User @relation(fields: [userId], references: [id], onDelete: Cascade)` (offener Punkt aus 1a: FK vor dem ersten Löschpfad).
    - `POST /api/v1/keys/me/proof/challenge` → `201 { id, serverPublicKey (b64), nonce (b64) }`. Ohne Schlüssel `404 K-NF`.
    - `POST /api/v1/keys/me/proof` mit `{ id, tag (b64, 32 Byte) }` → `204` und `SessionKeyProof` für die aktuelle Sitzung. Sonst `403 K-PF`. Die Challenge wird in jedem Fall gelöscht.
    - `requireUnlockedUser(request): Promise<string>` – wie `requireUser`, verlangt aber einen `SessionKeyProof` der aktuellen Sitzung, sonst `403 K-PR`.
    - `proofTag(serverPrivate: KeyObject, userPublic: Uint8Array, serverPublic: Uint8Array, nonce: Uint8Array): Buffer` (exportiert für den Vektortest)
    - `ErrorCodes`: `KEY_PROOF_REQUIRED = 'K-PR'`, `KEY_PROOF_FAILED = 'K-PF'`
- Festlegungen:
    - Der Server erzeugt pro Challenge ein flüchtiges X25519-Paar (`crypto.generateKeyPairSync('x25519')`) und berechnet sofort den erwarteten Tag. Er speichert nur `sha256(tag)` und verwirft den privaten Schlüssel. Er hält also kein Geheimnis, das einen Wrap öffnet.
    - Ein geteiltes Geheimnis aus lauter Nullen (Low-Order-Public-Key des Nutzers) ergibt `403 K-PF`.
    - `PUT /keys/me/password` und `PUT /keys/me/recovery` brauchen eine frische Sitzung **und** den Nachweis. `POST /keys/me/recovery/:id/used` braucht den Nachweis; sonst könnte ein Angreifer mit Login-Passwort alle Codes als benutzt markieren.
    - Abgelaufene Challenges räumt `KeyProofService` beim Anlegen einer neuen mit auf (`deleteMany expiresAt < now`).

- [ ] **Step 1: Failing Tests:**

```ts
test('proofTag reproduces the core vector', () => {
	/* crypto-v1.json "proof" → tag_hex */
});
test('challenge without keys → 404 K-NF', async () => {});
test('correct tag → 204, then PUT keys/me/password with fresh session → 204', async () => {});
test('PUT password / PUT recovery / POST used without proof → 403 K-PR', async () => {});
test('wrong tag, expired challenge, challenge of another session, reused challenge → 403 K-PF', async () => {});
test('proof belongs to the session: a second session of the same user has none', async () => {});
test('low-order user public key → 403 K-PF, not 500', async () => {});
```

Integrationstest (`proof.int.test.ts`, echte DB): Sitzung löschen → `SessionKeyProof` verschwindet (Cascade). Nutzer löschen → seine `UserKeyWrap`-Zeilen verschwinden.

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server'`
      Expected: FAIL.

- [ ] **Step 3: Umsetzen**, Migration `proof` anlegen (im Container, siehe `CLAUDE.md`).
    - Die Web-App ruft den Nachweis erst in Task 8 auf. Bis dahin brechen in der E2E-Suite die Abläufe „Master-Passwort ändern“ und „Recovery“; das ist erwartet und wird in Task 8 wieder grün.
    - Docs:
        - `docs/CLIENT.md`: Abschnitt „Proof of possession“ mit Ablauf und Formel. „Known limitations“: den Punkt zum Login-Passwort ersetzen durch „closed in 1b by the possession proof“ und die verbleibende Grenze nennen: Ein manipulierter Server kann weiterhin Daten löschen oder alte Stände ausliefern.
        - `docs/spikes/phase0.md`: Das 1b-Gate als erledigt markieren.

- [ ] **Step 4: Tests laufen grün.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server && npm run test:int -w @wirevault/server && npm run typecheck -w @wirevault/server && npm run lint'`
      Expected: alle PASS.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "require a proof of key possession for wrap changes"
```

---

### Task 3: Kern – Eintragsmodell v1, Vorlagen, Zusammenführen

**Files:**

- Create: `crates/core/src/item/{mod.rs, template.rs, merge.rs}`, `crates/core/tests/item.rs`
- Modify: `crates/core/src/{lib.rs, error.rs}`

**Interfaces:**

- Produces (`wirevault_core::item`):
    - `struct Item { r#type: String, template_version: u32, title: String, sections: Vec<Section> }`
    - `struct Section { id, label: Option<String>, fields: Vec<Field> }`
    - `struct Field { id, r#type: String, role: Option<String>, label: Option<String>, value: serde_json::Value, options: Option<Vec<String>>, #[serde(flatten)] extra: Map }`. `extra` bewahrt unbekannte Schlüssel.
    - `parse(json: &[u8]) -> Result<Item, CoreError>`: prüft das Format aus den Global Constraints und die Grenzen. Bekannte Feldtypen werden typgeprüft, unbekannte nur auf eine gültige `id`.
    - `to_json(&Item) -> Result<Vec<u8>, CoreError>`: inklusive Größenprüfung.
    - `templates() -> &'static [Template]`, `Template { r#type, version, sections: [{ id, fields: [{ id, r#type, role }] }] }`, und `new_item(r#type: &str) -> Result<Item, CoreError>` (leere Werte nach Vorlage).
    - `merge(base: &Item, mine: &Item, theirs: &Item) -> MergeResult { item: Item, conflicts: Vec<String> }`
    - `CoreError::{ItemInvalid, ItemTooLarge}` → `ITEM_INVALID`, `ITEM_TOO_LARGE`
- Festlegungen: `serde_json` wird normale Abhängigkeit des Kerns (bisher nur dev).

- [ ] **Step 1: Failing Tests** (`crates/core/tests/item.rs`):

```rust
#[test] fn every_template_creates_a_valid_item() {}
#[test] fn login_template_has_documented_field_ids_and_roles() { /* username: role username, password: role password */ }
#[test] fn unknown_field_type_and_unknown_keys_survive_parse_and_to_json() { /* {"type":"passkey","value":{...},"x":1} bytegleich nach Roundtrip (serde_json::Value-Vergleich) */ }
#[test] fn duplicate_field_ids_are_invalid() {}
#[test] fn wrong_value_shape_is_invalid() { /* boolean mit "yes", date "2026-13-01", monthYear "2026-1" */ }
#[test] fn limits() { /* 501 Felder → ItemInvalid; Wert 65537 Zeichen → ItemInvalid; 200 KiB gesamt → ItemTooLarge */ }
#[test] fn merge_takes_one_sided_changes_from_both() {}
#[test] fn merge_same_field_changed_on_both_sides_prefers_mine_and_reports_conflict() {}
#[test] fn merge_delete_vs_change_keeps_the_change() {}
#[test] fn merge_keeps_theirs_order_then_appends_new_fields_of_mine() {}
#[test] fn merge_keeps_unknown_field_types() {}
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test -p wirevault-core --test item'`
      Expected: FAIL.

- [ ] **Step 3: Umsetzen.**

- [ ] **Step 4: Tests laufen grün**, clippy und fmt sauber (Befehl wie Task 1).

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add the item model, built-in templates and field-level merge to the core"
```

---

### Task 4: Kern – TOTP, Generator, SSH-Keys erzeugen

**Files:**

- Create:
    - `crates/core/src/totp.rs`, `crates/core/src/generator/{mod.rs, eff_large.txt}`, `crates/core/src/ssh/generate.rs`
    - `crates/core/tests/{totp.rs, generator.rs, ssh_generate.rs}`, `THIRD_PARTY_NOTICES.md`
- Modify: `crates/core/src/{lib.rs, error.rs, ssh/mod.rs}`, `crates/core/Cargo.toml` (Feature für Schlüsselerzeugung bei `ssh-key`, falls nötig)

**Interfaces:**

- Produces:
    - `totp::parse(input: &str) -> Result<TotpParams, CoreError>` mit `TotpParams { secret: Zeroizing<Vec<u8>>, algorithm: Sha1|Sha256|Sha512, digits: u32, period: u64, issuer: Option<String>, account: Option<String> }`
    - `totp::code(params: &TotpParams, unix_seconds: u64) -> TotpCode { code: String, remaining: u64 }`
    - `generator::password(opts: &PasswordOptions) -> Result<Zeroizing<String>, CoreError>`, `generator::passphrase(opts: &PassphraseOptions) -> Result<Zeroizing<String>, CoreError>`, `generator::entropy_bits(…) -> f64`. Die Optionen sind `serde`-fähig (camelCase), die Standardwerte stehen in den Global Constraints.
    - `ssh::generate(kind: SshGenerateKind, comment: &str) -> Result<Detected, CoreError>`. Das Ergebnis läuft durch denselben Normalisierungspfad wie der Import (`privateOpenssh`, `publicOpenssh`, beide Fingerprints).
    - `CoreError::{TotpInvalid, GeneratorOptions, SshGenerate}`
- Festlegungen:
    - Die Wortliste wird mit `include_str!` eingebettet. Ein Test prüft 7776 eindeutige Zeilen.
    - RSA-4096 kann im Browser mehrere Sekunden dauern. Das ist hinnehmbar, der Aufruf läuft im Worker.

- [ ] **Step 1: Failing Tests:**

```rust
// totp.rs
#[test] fn rfc6238_appendix_b_vectors() { /* SHA1/256/512, 8 Stellen, T = 59, 1111111109, 1111111111, 1234567890, 2000000000, 20000000000 */ }
#[test] fn parses_otpauth_uri_and_bare_base32_with_spaces_and_lowercase() {}
#[test] fn rejects_bad_digits_period_algorithm_and_secret() { /* digits 5/9, period 0/301, algorithm MD5, Secret "!!!" → TotpInvalid */ }
#[test] fn remaining_counts_down_to_period_boundary() {}
// generator.rs
#[test] fn password_has_requested_length_and_one_of_each_class() { /* 1000 Läufe */ }
#[test] fn avoid_ambiguous_excludes_0_o_1_l_i() {}
#[test] fn bounds() { /* Länge 3/129, keine Klasse, Wörter 2/21 → GeneratorOptions */ }
#[test] fn passphrase_uses_eff_words_and_separator() {}
#[test] fn wordlist_has_7776_unique_words() {}
#[test] fn entropy_bits_for_defaults() { /* 5 Wörter ≈ 64,6 Bit */ }
// ssh_generate.rs
#[test] fn generated_keys_reimport_with_same_fingerprint() { /* jeder Typ außer rsa4096: generate → import(privateOpenssh) → gleicher fingerprintSha256 */ }
#[test] #[ignore] fn rsa4096_generates() {}
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test -p wirevault-core --test totp --test generator --test ssh_generate'`
      Expected: FAIL.

- [ ] **Step 3: Umsetzen.**

- [ ] **Step 4: Tests laufen grün**, clippy und fmt sauber. Danach die WASM-Größe messen und im Commit-Text nennen (`scripts/build-wasm.sh`, Größe von `core_bg.wasm`, Vergleich mit Phase 0 aus `docs/spikes/phase0.md`).

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add totp, password and passphrase generator and ssh key generation to the core"
```

---

### Task 5: `core-wasm` – Handle-API für Vault und Einträge, Lint-Lücke schließen

**Files:**

- Create: `crates/core-wasm/src/vault.rs`, `packages/core-wasm/test/vault.test.ts`
- Modify: `crates/core-wasm/src/lib.rs`, `eslint.config.*`, `packages/core-wasm/test/core-wasm.test.ts`

**Interfaces:**

- Consumes: Tasks 1, 3 und 4. Handles aus `handles.rs`.
- Produces (JS-Namen). Alle Schlüssel sind Handles (`number`), Envelopes sind Strings:
    - `publicKeyOf(handle) -> Uint8Array`
    - `proveKeyPossession(accountHandle, serverPublicKey: Uint8Array, nonce: Uint8Array) -> Uint8Array`
    - `newSymmetricKey() -> handle`
    - `wrapVaultKey(vaultKeyHandle, recipientPublic, vaultId, version) -> string`
    - `unwrapVaultKey(accountHandle, envelope, vaultId, version) -> handle`
    - `sealItemKey(vaultKeyHandle, itemKeyHandle, vaultId, vaultVersion) -> string`
    - `openItemKey(vaultKeyHandle, envelope, vaultId, vaultVersion) -> handle`
    - `sealItem(itemKeyHandle, itemId, itemKeyVersion, item: ItemJs) -> string`: prüft und versiegelt mit Schema-Version 1
    - `openItem(itemKeyHandle, envelope, itemId, itemKeyVersion, schemaVersion) -> ItemJs`
    - `sealVaultName` / `openVaultName (vaultKeyHandle, vaultId, version, …)`
    - `deriveUserDataKey(accountHandle) -> handle`
    - `sealUserData(dataKeyHandle, kind: 'folder' | 'item-meta', userId, id, value: unknown) -> string` / `openUserData(…) -> unknown` (JSON)
    - `itemTemplates() -> TemplateJs[]`, `newItem(type) -> ItemJs`, `validateItem(item) -> void` (wirft `ITEM_INVALID`/`ITEM_TOO_LARGE`), `mergeItems(base, mine, theirs) -> { item, conflicts }`
    - `totpCode(input: string, unixSeconds: number) -> { code, remaining, period, digits }`
    - `generatePassword(opts) -> { value, entropyBits }`, `generatePassphrase(opts) -> { value, entropyBits }`
    - `generateSshKey(kind, comment) -> SshKey`
    - TS-Typen `ItemJs`, `SectionJs`, `FieldJs`, `TemplateJs` im `typescript_custom_section`
- Festlegungen (offene Punkte aus 1a):
    - Die rohen Exporte `seal(key: &[u8], …)` und `wrapKey(key: &[u8], …)` fallen weg. Mit Handles braucht JS sie nicht mehr. Die `unsafe*`-Exporte bleiben nur für die Vektortests.
    - Die Lint-Sperre lässt sich bisher über `import * as wasm` umgehen. Dagegen kommt `no-restricted-syntax` mit den Selektoren `MemberExpression[property.name=/^unsafe/]` und `ImportSpecifier[imported.name=/^unsafe/]` für `apps/**`.

- [ ] **Step 1: Failing Tests** (`vault.test.ts`, gegen das gebaute Paket):

```ts
test('publicKeyOf returns the public key of an unlocked account handle', () => {});
test('proveKeyPossession matches the core vector', () => {});
test('vault key: wrap for own public key, unwrap with account handle, wrong vaultId → DECRYPT_FAILED', () => {});
test('item roundtrip: newItem(login) → sealItem → openItem gives the same item', () => {});
test('openItem with blob of another item id → DECRYPT_FAILED', () => {});
test('sealItem of an oversized item → ITEM_TOO_LARGE', () => {});
test('folder and item-meta user data do not cross', () => {});
test('mergeItems reports conflicts', () => {});
test('totpCode for RFC vector', () => {});
test('generatePassword respects options; generateSshKey(ed25519) has SHA256 fingerprint', () => {});
test('no export returns raw secret key bytes except the unsafe* test helpers', () => {
	/* Objekt-Keys des Moduls prüfen: kein seal, kein wrapKey */
});
```

Lint-Test: eine temporäre Datei unter `apps/web/src/` mit `import * as w from '@wirevault/core-wasm'; w.unsafeOpen` ergibt einen Lint-Fehler (in den Test-Notizen belegen, Datei wieder löschen).

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm run build -w @wirevault/core-wasm && npm test -w @wirevault/core-wasm'`
      Expected: FAIL.

- [ ] **Step 3: Umsetzen.** Bisherige Aufrufer von `seal`/`wrapKey` in Tests auf die neue API umstellen.

- [ ] **Step 4: Tests laufen grün**, `npm run lint` ohne Fehler, Web-Build ok.
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm run build -w @wirevault/core-wasm && npm test -w @wirevault/core-wasm && npm run lint && npm run build -w @wirevault/web'`

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "expose vault, item, totp, generator and ssh functions with key handles in core-wasm"
```

---

### Task 6: Server – Datenmodell für Vaults, Einträge, Ordner und Metadaten

**Files:**

- Modify: `prisma/schema.prisma` + Migration `vaults`, `utils/ErrorCodes.ts`
- Create: `apps/server/src/services/{VaultService, ItemService, FolderService}.ts`, `apps/server/src/utils/revision.ts`, `apps/server/test/services/{VaultService, ItemService, FolderService}.test.ts`

**Interfaces:**

- Consumes: `requireUnlockedUser` (Task 2).
- Produces:
    - Prisma (IDs der Client-Objekte als `String @id @db.Char(36)`):
        - `Vault { id, ownerUserId String?, owner User? @relation(onDelete: Cascade), name String @db.Text, keyVersion Int @default(1), travelSafe Boolean @default(false), approvalRequired Boolean @default(false), revision Int @default(1), createdAt, updatedAt }`
        - `VaultGrant { id String @id @default(uuid()), vaultId (Cascade), granteeType String @db.VarChar(16), granteeId String, role String @db.VarChar(16), keyVersion Int, envelope String @db.Text, state String @default("active") @db.VarChar(16), createdAt }`, `@@unique([vaultId, granteeType, granteeId, keyVersion])`, `@@index([granteeType, granteeId])`
        - `Item { id, vaultId (Cascade), itemKey String? @db.Text, itemKeyVersion Int @default(1), vaultKeyVersion Int, schemaVersion Int, data String? @db.MediumText, revision Int @default(1), deletedAt DateTime?, purgedAt DateTime?, createdAt, updatedAt }`, `@@index([vaultId])`
        - `ItemHistory { id String @id @default(uuid()), itemId (Cascade), revision Int, itemKeyVersion Int, schemaVersion Int, data String @db.MediumText, createdAt }`, `@@unique([itemId, revision])`
        - `Folder { id, userId (Cascade), parentId String?, name String @db.Text, revision Int @default(1), deletedAt DateTime?, createdAt, updatedAt }`, `@@index([userId])`
        - `ItemUserMeta { userId (Cascade), itemId (Cascade), data String @db.Text, revision Int @default(1), updatedAt }`, `@@id([userId, itemId])`
    - Services (alle bekommen `userId` und prüfen den Grant selbst):
        - `VaultService`: `listForUser`, `create(userId, { id, name, keyVersion, grant: { envelope } })` (Grant `user`/`manage`), `rename(userId, id, revision, name)`, `remove(userId, id, revision)` (`409 VA-NE`, solange nicht alle Items `purgedAt` haben), `requireAccess(userId, vaultId, need: 'read' | 'write' | 'manage')`
        - `ItemService`: `create`, `update`, `trash`, `restore`, `purge`, `history`
        - `FolderService`: `create`, `update`, `remove`; dazu `ItemUserMeta` `put`
        - `revision.ts`: `parseIfMatch(header): number` (`428 S-PR`) und `assertRevision(current, expected, currentDto)` (`409 S-CF`)
    - `ErrorCodes`: alle neuen Server-Codes aus den Global Constraints
- Festlegungen:
    - Jede Änderung läuft als bedingtes Update (`updateMany where { id, revision: expected }` → `count === 0` → aktueller Stand → 409). Das verhindert Lost Updates ohne Sperren.
    - `update` mit neuem `data` schreibt in derselben Transaktion den alten Stand nach `ItemHistory` und kürzt auf 100.
    - Änderungen an Items in einem gelöschten Vault oder an Tombstones (`purgedAt`) ergeben `404 IT-NF`.
    - Ordner: `parentId` muss ein eigener, nicht gelöschter Ordner sein. Zyklen werden über die Elternkette geprüft (`400 F-CY`). Löschen eines Ordners setzt `deletedAt` bei ihm und allen Unterordnern.

- [ ] **Step 1: Failing Tests** (Services mit gemockter DB wie in 1a):

```ts
test('user without grant gets 404 for vault and its items', async () => {});
test('read grant cannot write; write grant cannot rename or delete the vault', async () => {});
test('update with stale revision → 409 S-CF with current item', async () => {});
test('update stores the previous data in ItemHistory and keeps at most 100', async () => {});
test('purge only from trash (IT-TR), clears data and itemKey, deletes history, keeps tombstone', async () => {});
test('create with an existing item id → 409 IT-EX', async () => {});
test('vault delete with live items → 409 VA-NE', async () => {});
test('folder cycle → 400 F-CY; folder of another user as parent → 404 F-NF', async () => {});
test('deleting a folder marks its subfolders deleted', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server'`

- [ ] **Step 3: Umsetzen**, Migration `vaults` im Container anlegen.

- [ ] **Step 4: Tests laufen grün** (wie Task 2, inklusive `test:int` und typecheck).

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add vaults, grants, items, history, folders and item metadata to the server"
```

---

### Task 7: Server – Routen für Sync, Vaults, Einträge und Ordner

**Files:**

- Create:
    - `apps/server/src/routes/{sync, vaults, items, folders}.route.ts`, `apps/server/src/services/SyncService.ts`
    - `apps/server/test/routes/{sync, vaults, items, folders}.route.test.ts`, `apps/server/test/integration/items.int.test.ts`
- Modify: `apps/server/src/config/routes.ts`

**Interfaces:**

- Consumes: Services aus Task 6, `requireUnlockedUser`.
- Produces (alle Antworten JSON, alle Routen brauchen den Besitznachweis):
    - Sync:
        - `GET /api/v1/sync` → `{ vaults: VaultDto[], items: ItemDto[], folders: FolderDto[], metas: MetaDto[] }`
        - `VaultDto = { id, name, keyVersion, revision, role, grant: { envelope, keyVersion }, travelSafe, approvalRequired }`
        - `ItemDto = { id, vaultId, itemKey, itemKeyVersion, vaultKeyVersion, schemaVersion, data, revision, deletedAt, purgedAt, updatedAt }`. Tombstones kommen mit `data = itemKey = null`.
        - `FolderDto = { id, parentId, name, revision, deletedAt }`, `MetaDto = { itemId, data, revision }`
    - Vaults:
        - `POST /api/v1/vaults` mit `{ id, name, keyVersion: 1, grant: { envelope } }` → `201 VaultDto`
        - `PATCH /api/v1/vaults/:id` (`If-Match`) mit `{ name }` → `{ revision }`
        - `DELETE /api/v1/vaults/:id` (`If-Match`) → `204`
    - Einträge:
        - `POST /api/v1/vaults/:vaultId/items` mit `{ id, itemKey, itemKeyVersion, vaultKeyVersion, schemaVersion, data }` → `201 { revision: 1 }`
        - `PUT /api/v1/items/:id` (`If-Match`) mit `{ data, schemaVersion, itemKey?, itemKeyVersion?, vaultKeyVersion? }` → `{ revision }`
        - `POST /api/v1/items/:id/trash` und `POST /api/v1/items/:id/restore` (`If-Match`) → `{ revision }`
        - `DELETE /api/v1/items/:id` (`If-Match`) → `204`
        - `GET /api/v1/items/:id/history` → `[{ revision, itemKeyVersion, schemaVersion, data, createdAt }]`, neueste zuerst
        - `PUT /api/v1/items/:id/meta` mit `{ data }` und optional `If-Match` (fehlt er, darf noch keine Meta existieren, sonst `409 S-CF`) → `{ revision }`
    - Ordner:
        - `POST /api/v1/folders` mit `{ id, parentId, name }` → `201 { revision: 1 }`
        - `PUT /api/v1/folders/:id` (`If-Match`) mit `{ parentId, name }` → `{ revision }`
        - `DELETE /api/v1/folders/:id` (`If-Match`) → `204`
- Festlegungen:
    - Jede Route hat ein JSON-Schema mit `additionalProperties: false`, die ID- und Envelope-Muster und die Größen aus den Global Constraints. `bodyLimit` für die Item-Routen: 300 KiB.
    - `409 S-CF` liefert `{ code: 'S-CF', current: ItemDto | FolderDto | MetaDto | VaultDto }`.

- [ ] **Step 1: Failing Tests:**

```ts
test('every vault, item and folder route without proof → 403 K-PR', async () => {
	/* Tabelle aller Routen */
});
test('rights per route: user B gets 404 on every route for user A’s vault, items and folders', async () => {});
test('PUT item without If-Match → 428 S-PR; stale → 409 S-CF with current', async () => {});
test('ids must be UUIDv7; envelopes must match the patterns; data > 262144 chars → 400 V-IP', async () => {});
test('sync returns tombstones without data', async () => {});
test('meta is per user: user B cannot see or overwrite user A’s meta', async () => {});
```

Integration (`items.int.test.ts`, echte DB):

```ts
test('two concurrent PUTs with the same revision: exactly one 200, one 409', async () => {});
test('zero knowledge: after creating vault, item, folder and meta with marker plaintexts sealed by the test, no table contains the markers', async () => {
	/* Die Envelopes erzeugt der Test mit @wirevault/core-wasm; danach SELECT * aller Tabellen, JSON.stringify, Suche nach den Markern */
});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün** (Befehl wie Task 2).
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add sync, vault, item and folder routes with revisions and rights checks"
```

---

### Task 8: Web – HTTP-Schicht, Besitznachweis, Vault-Store, offene Punkte aus 1a

**Files:**

- Create:
    - `apps/web/src/lib/{http.ts, vaultApi.ts, uuid.ts}`, `apps/web/src/stores/items.ts`
    - `apps/web/src/lib/http.test.ts`, `apps/web/src/stores/items.test.ts`
- Modify:
    - `apps/web/src/lib/{keysApi.ts, adminApi.ts}` (über `http.ts`)
    - `apps/web/src/stores/vault.ts`, `apps/web/src/crypto/{crypto.worker.ts, cryptoApi.ts}`
    - `apps/web/src/views/{RecoveryCodesView, SettingsView}.vue`, `locales/{en,de}.json`
    - `apps/web/src/stores/vault.test.ts` bzw. vorhandene View-Tests

**Interfaces:**

- Consumes: Routen aus Task 2 und 7, WASM-API aus Task 5.
- Produces:
    - `http.ts`:
        - `apiFetch<T>(path, init & { ifMatch?: number }) : Promise<T>`, wirft `ApiError` (vorhanden, mit `status`, `code`, `body`)
        - Bei `401` ruft es den registrierten Handler `onUnauthenticated` auf: Sitzung zurücksetzen, `vault.lock()`, Wechsel zu `/login`. Das ist der globale 401-Punkt aus 1a.
    - `vaultApi.ts`: eine Funktion pro Route aus Task 2 (Proof) und Task 7, typisiert mit den DTOs.
    - `stores/vault.ts`:
        - Nach `setup`, `unlock` und `recover` läuft `prove()`: Challenge holen, `proveKeyPossession`, senden.
        - `publicKey` (verifiziert: Ergebnis von `publicKeyOf(handle)`, nur nach erfolgreichem Unlock) wird gehalten. Vault Keys für sich selbst werden nur an diesen Schlüssel gewrappt, nie an einen vom Server gelieferten.
        - In `recover` liegt der Nachweis vor `replacePasswordWrap` und `markRecoveryUsed`.
    - `stores/items.ts` (Pinia):
        - Zustand: `vaults`, `items: Map<id, DecryptedItem>`, `unreadable: Set<id>`, `folders`, `metas`
        - Aktionen:
            - `load()`: Sync; fehlt ein Vault, wird ein privates angelegt (Name `t('vault.defaultName')`); Vault Keys und Item Keys entpacken; alles entschlüsseln.
            - `create(type)`, `save(item, base)`, `trash`, `restore`, `purge`, `emptyTrash`, `history(id)`, `restoreVersion(id, revision)`
            - `setMeta(id, patch)`, `createFolder`, `renameFolder`, `moveFolder`, `deleteFolder`
            - `clear()`: alle Daten verwerfen. `vault.lock()` ruft `clear()` vor `lockAll()` auf.
        - `DecryptedItem = { id, vaultId, revision, item: ItemJs, deletedAt, updatedAt }`, `Meta = { folderId: string | null, tags: string[], favorite: boolean, lastUsedAt: string | null }`
    - Worker und `cryptoApi`: alle neuen WASM-Funktionen aus Task 5 durchreichen.
- Festlegungen:
    - **Sperren:** `lock()` leert `items` und alle Handles, bevor `status = 'locked'` gesetzt wird (Review Focus 4).
    - **Nicht lesbare Einträge:** Schlägt `openItemKey` oder `openItem` fehl, landet die ID in `unreadable`. Der Rest lädt weiter (Review Focus 2).
    - **Recovery-Codes neu erzeugen** (offener Punkt aus 1a), zwei Fälle:
        - Geht die Antwort auf `PUT /keys/me/recovery` verloren (Netzfehler), lädt der Store die Schlüssel neu. Stimmen die Labels mit dem neuen Satz überein, gilt es als gespeichert und die Codes werden gezeigt. Sonst kommt eine Fehlermeldung.
        - Auf `/recovery-codes` warnt `beforeunload`, solange die Codes nicht bestätigt sind.
    - Die ersten Item Keys bekommen Version 1, Vault Keys ebenso.
    - Drei kleine Punkte aus dem Review von 1a, Task 10. Prüfen und beheben, falls noch offen:
        - Ein Netzfehler in `vault.init()` ergibt eine leere Seite statt einer Fehlermeldung mit „Erneut versuchen“.
        - Die Aktivitäts-Listener des Auto-Locks hängen in der Bubble-Phase. Sie gehören in die Capture-Phase, damit `stopPropagation` sie nicht verschluckt.
        - Von `/recover` fehlt ein Link zurück zu `/unlock`.

- [ ] **Step 1: Failing Tests:**

```ts
test('apiFetch sends If-Match as quoted revision and maps 409 to ApiError with body.current', async () => {});
test('any 401 calls the unauthenticated handler once and rejects', async () => {});
test('unlock runs the possession proof before loading items', async () => {});
test('load creates the private vault when sync has none, wrapped to the verified public key', async () => {});
test('an item whose key fails to open lands in unreadable, others load', async () => {});
test('lock clears items, folders, metas and releases handles before status changes', async () => {});
test('recover proves possession before replacing the password wrap', async () => {});
test('regenerate codes: lost PUT response with matching labels on reload → codes shown', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/web'`
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, die E2E-Suite aus 1a wieder grün (der Lauf ist nur im Container `wirevault_e2e` erlaubt, siehe 1a, Task 12):
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/web && npm run lint && npm run build -w @wirevault/web'`, danach die E2E-Suite im Container `wirevault_e2e`.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "load and decrypt the vault after a proof of possession in the web app"
```

---

### Task 9: Web – Vault-Ansicht: Seitenleiste, Liste, Suche, Detail

**Files:**

- Create:
    - `apps/web/src/views/VaultView.vue`
    - `apps/web/src/components/vault/{Sidebar, ItemList, ItemDetail, FieldView, TotpCode}.vue`
    - `apps/web/src/components/vault/vaultView.test.ts`
- Modify: `apps/web/src/router.ts` (`/` → `VaultView`, `/items/:id`), `locales/{en,de}.json`
- Delete: `apps/web/src/views/HomeView.vue` (Links zu Einstellungen, Admin und Sperren wandern in die Seitenleiste bzw. den Kopf)

**Interfaces:**

- Consumes: `stores/items.ts`, `cryptoApi.totpCode`.
- Produces:
    - Seitenleiste mit diesen Filtern:
        - Alle, Favoriten
        - je ein Eintrag pro Typ
        - Ordnerbaum (verschachtelt)
        - Tags
        - Papierkorb
    - Liste mit Suchfeld und Sortierung (Name, geändert, erstellt, zuletzt genutzt); unter dem Titel steht die Unterzeile des Typs.
    - Detailansicht aller Feldtypen:
        - `concealed` verdeckt mit „Anzeigen“
        - Kopieren für jedes Feld mit Rückmeldung (WireLayer `CopyButton`, offener Punkt aus 1a)
        - `url` als Link mit `rel="noopener noreferrer"`
        - `multiline` als Markdown über die WireLayer-Komponente, ohne `v-html` im eigenen Code
        - `totp` als Code mit Countdown
        - `sshKey` mit Typ, Fingerprint und Public Key zum Kopieren, privater Schlüssel verdeckt
        - unbekannte Typen als „Feld wird von dieser Version nicht unterstützt“
- Festlegungen:
    - **Suche** im Client über Titel, alle Felder vom Typ `text`, `url`, `email`, Tags und Ordnername. Sie ignoriert Groß- und Kleinschreibung und diakritische Zeichen (`normalize('NFD')`). `concealed`-Werte werden nie durchsucht.
    - **Unterzeile pro Typ:**
        - `login`: username, sonst Host der URL
        - `card`: `•••• ` plus die letzten 4 Stellen
        - `identity`: Vor- und Nachname
        - `sshKey`: Fingerprint, gekürzt
        - `apiCredential`: URL
        - `note`: erste Zeile
    - Kopieren setzt `lastUsedAt` in der Meta, ohne die Revision des Eintrags zu ändern.
    - Nicht lesbare Einträge (`unreadable`) erscheinen in der Liste mit Hinweis und ohne Detail.
    - Layout mit WireLayer `AppShell` (oder dem passenden Layout laut `llms-full.txt`), mobil einspaltig.

- [ ] **Step 1: Failing Tests:**

```ts
test('search is case- and accent-insensitive and never matches concealed values', async () => {});
test('sort by name, modified, created and last used', async () => {});
test('folder filter includes items of subfolders', async () => {});
test('concealed field is hidden until revealed; copy sets lastUsedAt via meta', async () => {});
test('unknown field type renders the unsupported notice and no value', async () => {});
test('unreadable item shows the notice and opens no detail', async () => {});
test('totp shows a code and seconds remaining', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, Lint und Build ok (Befehl wie Task 8, ohne E2E).
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "show the vault with sidebar, search, list and item details"
```

---

### Task 10: Web – Editor, Generator, SSH-Keys, TOTP per QR-Code, Konflikte

**Files:**

- Create:
    - `apps/web/src/components/vault/{ItemEditor, FieldEditor, GeneratorDialog, SshKeyField}.vue`
    - `apps/web/src/components/vault/editor.test.ts`
- Modify: `VaultView.vue`, `ItemDetail.vue`, `stores/items.ts`, `locales/{en,de}.json`, `apps/web/package.json` (`jsqr`, `uuid`)

**Interfaces:**

- Consumes: `newItem`, `itemTemplates`, `validateItem`, `mergeItems`, `generatePassword`/`generatePassphrase`, `generateSshKey`, `importSshKey`, `totpCode` aus `cryptoApi`.
- Produces:
    - Neuer Eintrag über eine Typauswahl. Der Editor zeigt die Vorlagenfelder und unterstützt:
        - Abschnitt hinzufügen und umbenennen
        - Feld hinzufügen (Typauswahl aller Typen außer `file` und `passkey`), umbenennen und entfernen
        - zusätzliche URL-Felder für Logins
    - Eingaben pro Feldtyp mit WireLayer:
        - `PasswordInput` mit Generator-Knopf für `concealed`
        - Datum und Monat/Jahr über die passenden Picker
        - `select` mit Optionsliste
        - `address` als Gruppe
        - `boolean` als Schalter
    - `GeneratorDialog`: Umschalter Passwort/Passphrase, alle Optionen aus den Global Constraints, Anzeige der Entropie, „Übernehmen“.
    - `SshKeyField`:
        - Datei hochladen oder Text einfügen, bei verschlüsselten Keys die Passphrase abfragen (`importSshKey`)
        - Erzeugen mit Typauswahl (Standard Ed25519) und Kommentar; Fortschrittsanzeige bei RSA
    - TOTP:
        - Secret oder `otpauth://`-URI einfügen, oder ein Bild mit QR-Code hochladen (`jsqr` lazy, Pixel über ein `OffscreenCanvas` bzw. `canvas`)
        - Vorschau des aktuellen Codes; ungültig → Feldfehler `TOTP_INVALID`
- Festlegungen:
    - **Speichern:**
        - `validateItem` vor dem Senden. `ITEM_TOO_LARGE` und `ITEM_INVALID` erscheinen als Formularfehler (Review Focus 5).
        - Bei `409 S-CF`: `mergeItems(base, mine, current)`, dann mit der neuen Revision erneut speichern. Gibt es Konflikte, nennt ein Toast die Felder (Review Focus 1). Nach zwei 409 in Folge kommt eine Meldung „Eintrag wurde gerade woanders geändert, bitte neu laden“, statt endlos zu wiederholen.
        - `base` ist der entschlüsselte Stand beim Öffnen des Editors.
    - Abbrechen mit Änderungen fragt nach (WireLayer `confirm`).
    - Neue IDs mit `uuid` v7 (`lib/uuid.ts`).

- [ ] **Step 1: Failing Tests:**

```ts
test('new login item shows template fields and saves via sealItem with a UUIDv7 id', async () => {});
test('adding a custom field of each type and removing it again', async () => {});
test('409 → mergeItems → second save with new revision; conflicts named in a toast', async () => {});
test('two 409 in a row → reload message, no third request', async () => {});
test('ITEM_TOO_LARGE shown before any request', async () => {});
test('generator applies a password with the chosen length into the field', async () => {});
test('ssh import asks for the passphrase of an encrypted key and fills the field', async () => {});
test('invalid totp secret shows TOTP_INVALID; QR image with otpauth URI fills the field', async () => {});
test('cancel with changes asks for confirmation', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, Lint und Build ok.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "edit items with all field types, generator, ssh keys, totp qr import and conflict merge"
```

---

### Task 11: Web – Ordner, Tags, Favoriten, Papierkorb, Verlauf

**Files:**

- Create:
    - `apps/web/src/components/vault/{HistoryDialog, FolderDialog}.vue`
    - `apps/web/src/components/vault/organize.test.ts`
- Modify: `Sidebar.vue`, `ItemDetail.vue`, `ItemList.vue`, `stores/items.ts`, `locales/{en,de}.json`

**Interfaces:**

- Consumes: `stores/items.ts` (Task 8).
- Produces:
    - Ordner anlegen, umbenennen, verschieben (inklusive Unterordner) und löschen. Einträge eines gelöschten Ordners erscheinen danach ohne Ordner. Ihre Meta wird beim nächsten Speichern bereinigt, nicht sofort.
    - Pro Eintrag: Ordner wählen, Tags setzen (freie Eingabe mit Vorschlägen aus allen eigenen Tags), Favorit an/aus.
    - Papierkorb:
        - Liste der gelöschten Einträge mit „Wiederherstellen“ und „Endgültig löschen“, dazu „Papierkorb leeren“ (mit Bestätigung)
        - Gelöschte Einträge fehlen in allen anderen Filtern.
    - Verlauf:
        - Liste der Versionen mit Datum
        - Ansicht einer Version (entschlüsselt mit dem Item Key ihrer `itemKeyVersion`)
        - Unterschiede pro Feld zum aktuellen Stand
        - „Diese Version wiederherstellen“ speichert sie als neuen Stand. Der aktuelle Stand landet dabei selbst im Verlauf.
- Festlegungen: Tags sind Strings in der verschlüsselten Meta (`Meta.tags`), keine eigene Tabelle (Ruling, siehe unten).

- [ ] **Step 1: Failing Tests:**

```ts
test('moving a folder into its own subfolder is not offered; server F-CY is shown if it happens', async () => {});
test('deleting a folder leaves its items without folder in the list', async () => {});
test('tags are suggested from all own items and filter the list', async () => {});
test('trash: restore brings the item back; purge removes it; empty trash asks first', async () => {});
test('history shows versions newest first and restoring creates a new revision', async () => {});
test('history diff marks changed, added and removed fields', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests laufen grün**, Lint und Build ok.
- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "organize items with folders, tags, favorites, trash and version history"
```

---

### Task 12: E2E, Zero-Knowledge-Prüfung, Doku

**Files:**

- Create: `apps/web/e2e/vault.spec.ts`
- Modify:
    - `apps/web/e2e/{database.ts, account.spec.ts}`
    - `docs/CLIENT.md`, `BAUPLAN.md` (Abschnitt 7, Phase 1 in 12)
    - `README.md` (falls neue Env-Variablen; erwartet: keine)

**Interfaces:**

- Consumes: alles aus Task 1 bis 11.
- Produces:
    - `database.ts`: `dumpAllRows(): Promise<string>`. Sie liest alle Tabellen der E2E-Datenbank (`SHOW TABLES`, `SELECT *`) und gibt JSON zurück; der Guard `assertE2eDatabase` gilt auch hier.
    - Screenshots unter `apps/web/test-results/screenshots/`: `vault-list`, `item-detail`, `item-editor`, `generator`, `ssh-key`, `history`, `trash`, mobil `vault-list-mobile`.
- `docs/CLIENT.md`, neue Abschnitte:
    - Vaults und Grants
    - Einträge (Format v1, Vorlagen, unbekannte Felder bewahren)
    - Persönliche Daten (`user_data_key`)
    - Sync (Revisionen, `If-Match`, `409`, Tombstones)
    - Zusammenführen
    - alle neuen AAD-Domains und Fehlercodes
    - Known limitations ergänzen: Der Server kann ältere Revisionen ausliefern oder Einträge zurückhalten (die Revision ist nicht authentifiziert). Das Löschen durch einen kompromittierten Server lässt sich nicht verhindern.
- `BAUPLAN.md`, Abschnitt 7 an die Rulings angleichen:
    - `Tag` als Strings in `ItemUserMeta`
    - `user_data_key` abgeleitet
    - `TemporaryGrant` und Team-Tabellen erst später
    - Versionshinweis v0.10

- [ ] **Step 1: E2E-Tests schreiben** (`vault.spec.ts`, Chromium und Firefox, CSP-Detektor wie in 1a):

```ts
test('first unlock creates the private vault; login item with generated password survives reload + unlock', async () => {});
test('edit in two tabs: second save merges, both changes present', async () => {});
test('trash, restore, purge; history restore', async () => {});
test('folder, tag and favorite filters', async () => {});
test('ssh key generate (ed25519) shows a SHA256 fingerprint', async () => {});
test('totp field shows a 6-digit code', async () => {});
test('lock clears the DOM: no item title or field value remains', async () => {});
test('zero knowledge: dumpAllRows() contains none of the plaintext markers (title, username, password, folder name, tag, note)', async () => {});
test('no CSP violations on any vault page', async () => {});
```

- [ ] **Step 2: E2E-Lauf im Container `wirevault_e2e`** (nie gegen die Dev-DB). Fehler beheben, bis alles grün ist.
      Run: wie 1a, Task 12 (`docker compose run --rm wirevault_e2e …`).
      Expected: alle PASS in Chromium und Firefox.

- [ ] **Step 3: Doku schreiben** (`CLIENT.md`, `BAUPLAN.md`).

- [ ] **Step 4: Gesamtlauf, nacheinander:**
      Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test --workspace && npm run build -w @wirevault/core-wasm && npm test && npm run test:int -w @wirevault/server && npm run lint && npm run format:check'`. Danach den Image-Smoke-Test `scripts/smoke-image.sh`, weil die Migrationen im Image laufen müssen.
      Expected: alle PASS.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "cover the vault flows end to end and document the vault protocol"
```

---

## Rulings in diesem Plan (zur Prüfung)

| #   | Entscheidung                                                                                                                                                                            | Warum                                                                                                                                          | Kosten, falls falsch                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| P1  | **Ein privates Vault pro Nutzer in der Oberfläche.** API und Schema können mehrere, die Oberfläche dafür kommt mit den Team-Vaults in Phase 2                                           | Ordner, Tags und Collections decken das Ordnen ab. Die Vault-Auswahl braucht Phase 2 ohnehin                                                   | Eine Vault-Auswahl in der Seitenleiste und „Verschieben“ (Item Key neu wrappen), etwa ein Task              |
| P2  | **Besitznachweis einmal pro Sitzung**, gilt für Wrap-Änderungen und alle Vault-Routen                                                                                                   | Ein Nachweis pro Anfrage kostet einen Round-Trip ohne Sicherheitsgewinn                                                                        | Nachweis pro Anfrage: Middleware anpassen                                                                   |
| P3  | **`user_data_key` per HKDF aus dem privaten Schlüssel abgeleitet**, nicht gespeichert                                                                                                   | Keine Migration für Konten aus 1a, nichts zusätzlich zu wrappen                                                                                | Eigener gewrappter Schlüssel: eine Spalte und ein Wrap                                                      |
| P4  | **Tags als Strings in der verschlüsselten Meta**, keine `Tag`-Tabelle                                                                                                                   | Weniger Tabellen. Umbenennen eines Tags schreibt die Metas der betroffenen Einträge neu                                                        | Eigene Tabelle mit verschlüsselten Namen und Migration der Metas                                            |
| P5  | **Kein Delta-Sync in 1b**, `GET /sync` liefert alles                                                                                                                                    | Web hält nichts offline. Delta-Sync braucht erst der Desktop in Phase 4                                                                        | Keine, Phase 4 ergänzt `?since=`                                                                            |
| P6  | **Papierkorb ohne automatisches Leeren**                                                                                                                                                | Nichts verschwindet ohne Zutun                                                                                                                 | Ein Timer im Server                                                                                         |
| P7  | **SSH-Export nach 1c** (Datenaustausch), in 1b nur Import, Erzeugen und Anzeigen                                                                                                        | Export gehört thematisch zu Import und Export                                                                                                  | Export-Funktionen im Kern und ein Dialog                                                                    |
| P8  | **Vorlagen als Daten im Kern**, nicht im Web-Code                                                                                                                                       | CLI, Desktop und Extension brauchen dieselben Vorlagen                                                                                         | Keine                                                                                                       |
| P9  | **Revision nicht in der AAD** (wie BAUPLAN 6.2), dafür als bekannte Grenze dokumentiert                                                                                                 | Der Server kann den Verlauf kopieren, ohne den Client                                                                                          | Ein manipulierter Server kann alte Stände ausliefern. Rollback-Schutz käme später über signierte Revisionen |
| P10 | **Feldtypen `file` und `passkey`** sind im Format reserviert, aber nicht im Editor                                                                                                      | Anhänge und Passkeys kommen später                                                                                                             | Keine                                                                                                       |
| P11 | **Team-Key-Tabellen und `TemporaryGrant` erst in Phase 2 bzw. später.** Bauplan Phase 1 nennt „Team Keys“ im Schlüsselschema; 1b legt dafür nur `VaultGrant.granteeType` und `state` an | Leere Tabellen ohne Code bringen nichts. Neue Tabellen später sind eine Migration ohne Umbau gespeicherter Daten, und das ist das Ziel von 6.5 | Keine Datenmigration, nur neue Tabellen in Phase 2                                                          |
