# WireVault Phase 1a (Fundament) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eine selbst gehostete Instanz lässt sich einrichten: Der erste Account wird Admin, weitere Nutzer kommen per Einladung, jeder legt ein Master-Passwort und Recovery-Codes an, entsperrt seinen Schlüssel im Browser und kann ihn wiederherstellen. Die Phase-1-Gates aus Phase 0 sind erfüllt.

**Architecture:**
- Der Rust-Kern bekommt ein Modul `account` (Schlüssel anlegen, entsperren, neu wrappen, Recovery-Codes) mit KDF-Grenzen.
- `core-wasm` hält private Schlüssel nur noch als opake Handles im WASM-Speicher.
- Der Server bekommt Prisma/MariaDB, better-auth (lokaler Modus), eine Registrierungsregel (erster Account = Admin, danach Einladung), optionales SMTP, die Schlüssel-API und Admin-Endpunkte.
- Die Web-App ersetzt die Spike-Seite durch die echte App-Hülle mit Einrichtung, Login, Master-Passwort, Entsperren, Recovery, Einstellungen und Admin-Bereich.

**Tech Stack:** wie Phase 0. Neu: Prisma 7 + `@prisma/adapter-mariadb`, better-auth 1.7 (+ `better-auth/vue`), nodemailer, nunjucks (Mail-Templates), vue-router 4, pinia 3, vue-i18n 11, `@zxcvbn-ts/core`.

**Spec:**
- [BAUPLAN.md](../../../BAUPLAN.md) v0.9, vor allem Abschnitte 2 (D21, D22, D35, D39, D40), 6.2, 6.3, 7, 8.3, 11.3 und Phase 1 in 12.
- Phase-1-Gates in [docs/spikes/phase0.md](../../spikes/phase0.md).
- Vorlage für Server-Muster: `../WireTerm/WireTerm-Server` (`src/lib/auth.ts`, `src/services/AuthService.ts`, `src/routes/keys.route.ts`, `src/database.ts`, `prisma.config.ts`, `test/helpers/{prisma,auth}.ts`).

**Nicht in 1a:**
- Vaults, Einträge, Sync: 1b.
- 2FA für den Login, Vault-Health, Import und Export: 1c.
- Release, `docker-compose.prod.yml` und die Doku zum Selbst-Hosten: 1d.
- Organisationen und Membership Keys: Phase 2. Das better-auth-Plugin `organization` kommt erst dort.

## Global Constraints

Alle Global Constraints aus Phase 0 gelten weiter: [2026-12-09-phase-0.md](2026-12-09-phase-0.md), Abschnitt „Global Constraints“. Dazu gehören Lizenz, Prettier, LF, Docker-only, Node 26, Rust 1.96.0, englische Kommentare, Zero-Knowledge, Plattformneutralität des Kerns, das Format `wv1`, Fehlercodes, Commit-Stil und wenig RAM. Neu oder präzisiert:

- **KDF-Grenzen:** `m` zwischen 19456 und 262144 KiB, `t` zwischen 2 und 10, `p` zwischen 1 und 8. Standard bleibt `m = 65536`, `t = 3`, `p = 1`. Werte außerhalb ergeben `CoreError::KdfParams` (`KDF_PARAMS`).
- **Recovery-Codes:** 8 Stück. Format aus WireTerm: Crockford-Base32 ohne I, L, O und U, 6 Gruppen à 4 Zeichen, mit Bindestrich getrennt. Label = erste Gruppe.
- **Opake Schlüssel:** Private Schlüssel verlassen den WASM-Speicher nie. In JS gibt es nur Handles (`number`). Ausnahme: Recovery-Codes, die dem Nutzer einmal gezeigt werden.
- **Registrierung (D39):** Der erste Account wird Instanz-Admin (`instanceRole = 'admin'`). Danach ist eine Registrierung nur mit gültigem Einladungs-Token möglich, außer bei `REGISTRATION=open`.
- **Mail (D40):** SMTP ist optional. Ohne `SMTP_HOST` gibt es keine Mail-Bestätigung, Einladungen und Reset-Links des Login-Passworts kommen als Link in der API-Antwort, und es gibt keinen Reset durch den Nutzer selbst.
- **Zwei Passwörter (D22):** Das Login-Passwort (better-auth) und das Master-Passwort (nur im Client) sind getrennt. Die Oberfläche benennt beide klar.
- **Frische Sitzung** für Änderungen an Schlüssel-Wraps: Die Sitzung darf höchstens 10 Minuten alt sein, sonst `403 A-RA`.
- **UI:** WireLayer (D15), Texte in en und de mit Englisch als Quelle, Farben nur über Tokens (wie im CAC-Frontend).
- **Neue Env-Variablen:**

  | Variable | Standard / Bedeutung |
  |---|---|
  | `DATABASE_URL` (`_FILE`), `DATABASE_SSL`, `DATABASE_SSL_CA`, `DATABASE_CONNECTION_LIMIT` | wie WireTerm |
  | `PUBLIC_URL` | Pflicht |
  | `BETTER_AUTH_SECRET` (`_FILE`) | Pflicht, mindestens 32 Zeichen |
  | `REGISTRATION` | `invite` (Standard) oder `open`, sonst Startabbruch |
  | `INVITE_TTL_HOURS` | Standard 168 |
  | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` (`_FILE`), `SMTP_FROM` | `SMTP_FROM` ist Pflicht, wenn `SMTP_HOST` gesetzt ist |

## Review Focus

1. **Zwei Leute registrieren sich gleichzeitig als „erster Account“:** Nur einer darf Admin werden, der zweite wird normaler Nutzer oder abgelehnt. Nie zwei Admins. → Test in Task 5.
2. **Seite neu laden, während entsperrt:** Die App zeigt „Entsperren“, ohne Fehler und ohne alten Schlüssel. Die Handles sind weg. → E2E-Test in Task 12.
3. **Server liefert einen manipulierten Wrap** (Wrap passt nicht zum gespeicherten Public Key): Entsperren schlägt mit `KEY_MISMATCH` fehl, nie still mit einem falschen Schlüssel. → Test in Task 2.
4. **Einladungslink abgelaufen, schon benutzt oder zweimal gleichzeitig eingelöst:** klare Ablehnung, höchstens ein Account pro Einladung. → Test in Task 5.
5. **Zwei Tabs legen gleichzeitig Schlüssel an:** Der zweite `POST /keys/me` bekommt `409 K-EX`, der Client lädt dann den vorhandenen Schlüssel statt einen zweiten Recovery-Satz zu zeigen. → Test in Task 7 und Behandlung in Task 10.

---

## Dateistruktur nach Phase 1a (neu oder geändert)

```
crates/core/src/{crypto/kdf.rs, account/{mod.rs, recovery.rs}, error.rs}, crates/core/tests/{vectors.rs, account.rs, envelope_negative.rs}
crates/core-wasm/src/{lib.rs, handles.rs}
packages/core-wasm/test/core-wasm.test.ts
apps/server/prisma/{schema.prisma, migrations/}, apps/server/prisma.config.ts
apps/server/src/{database.ts, lib/{auth.ts, mailer.ts, mails.ts}, services/{AuthService.ts, InstanceService.ts, InviteService.ts, KeyService.ts, PasswordResetService.ts, BreachService.ts}, routes/{auth.route.ts, instance.route.ts, admin.route.ts, keys.route.ts, breach.route.ts}, templates/mail/<name>/{en,de}.njk}
apps/server/test/{helpers/{prisma.ts, auth.ts}, routes/…, services/…}
apps/web/src/{main.ts, App.vue, router.ts, i18n.ts, locales/{en,de}.json, lib/authClient.ts, stores/{session.ts, vault.ts}, crypto/{crypto.worker.ts, workerClient.ts, cryptoApi.ts}, views/{SetupView, LoginView, RegisterView, MasterPasswordView, RecoveryCodesView, UnlockView, RecoverView, SettingsView, AdminView, HomeView}.vue, components/…}
apps/web/e2e/{account.spec.ts}
docker-compose.yml (MariaDB, phpMyAdmin, maildev, e2e-DB), .docker/prod/Dockerfile, scripts/smoke-image.sh, .github/workflows/ci.yml
docs/CLIENT.md (Protokoll: Konten und Schlüssel)
```

Entfernt: `apps/web/src/selftest.ts` (Spike-Seite mit eingebettetem Test-Private-Key) und `apps/web/e2e/selftest.spec.ts`. Ersetzt werden sie durch den echten Ablauf und `account.spec.ts`.

---

### Task 1: KDF-Grenzen und Negativtests für das Envelope-Format (Gates)

**Files:**
- Modify: `crates/core/src/crypto/kdf.rs`, `crates/core/examples/gen_vectors.rs`, `crates/core/tests/vectors/crypto-v1.json`
- Create: `crates/core/tests/envelope_negative.rs`
- Test: Unit-Tests in `kdf.rs`, `tests/envelope_negative.rs`, `tests/vectors.rs`

**Interfaces:**
- Produces:
  - `KdfParams::MIN = { m: 19456, t: 2, p: 1 }` und `KdfParams::MAX = { m: 262144, t: 10, p: 8 }` als Konstanten
  - `impl KdfParams { pub fn check(&self) -> Result<(), CoreError> }`
  - `derive_key` ruft `check()` vor Argon2 auf.

- [ ] **Step 1: Failing Tests schreiben**

```rust
#[test] fn default_params_are_pinned() { assert_eq!(KdfParams::default(), KdfParams { m: 65536, t: 3, p: 1 }); }
#[test] fn params_below_minimum_are_rejected() { for p in [KdfParams{m:19455,t:2,p:1}, KdfParams{m:19456,t:1,p:1}, KdfParams{m:19456,t:2,p:0}] { assert!(matches!(derive_key("x", &[0;16], p), Err(CoreError::KdfParams))); } }
#[test] fn params_above_maximum_are_rejected_without_allocating() { let t = Instant::now(); assert!(matches!(derive_key("x", &[0;16], KdfParams{m:262145,t:3,p:1}), Err(CoreError::KdfParams))); assert!(t.elapsed() < Duration::from_millis(5)); /* ebenso t:11 und p:9 */ }
#[test] fn bounds_themselves_are_accepted() { assert!(derive_key("x", &[0;16], KdfParams::MIN).is_ok()); }
#[test] fn short_salt_is_kdf_params() { assert!(matches!(derive_key("x", &[0;7], KdfParams::MIN), Err(CoreError::KdfParams))); }
```

`tests/envelope_negative.rs`, je Fall `Err(CoreError::InvalidEnvelope)` außer wo angegeben:

```rust
// open(): mit Padding ("…=" an Nonce oder Ciphertext), 3 und 5 Teile, leere Teile, Nonce 23 und 25 Byte,
//         unbekannter Algorithmus "wv1.aesgcm.…", Version "wv2", Nicht-Base64url-Zeichen ('+', '/').
// open(): Ciphertext kürzer als 16 Byte (Tag) → InvalidEnvelope (vor dem Entschlüsseln geprüft).
// unwrap_key(): 4 und 6 Teile, epk 31 und 33 Byte, unbekannter Algorithmus, Ciphertext ≠ 48 Byte → InvalidEnvelope.
#[test] fn wrap_to_low_order_point_is_rejected() { assert!(wrap_key(&k, &[0u8; 32], b"").is_err()); }
#[test] fn wrap_to_low_order_point_has_its_own_code() { assert!(matches!(wrap_key(&k, &[0u8; 32], b""), Err(CoreError::InvalidPublicKey))); }
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test -p wirevault-core'`
Expected: FAIL. Die Grenzen fehlen, ein kurzer Ciphertext liefert `Decrypt`, `InvalidPublicKey` fehlt.

- [ ] **Step 3: Umsetzen.**
  - `check()` mit den Konstanten und einer Salt-Länge von mindestens 8 Byte. Argon2 verlangt 8, die Prüfung liegt aber in `derive_key`.
  - Längenprüfungen in `aead.rs`/`wrap.rs` vor dem Entschlüsseln.
  - Neue Variante `CoreError::InvalidPublicKey` (Code `INVALID_PUBLIC_KEY`) für einen Low-Order-Empfänger in `wrap_key`.
  - In `gen_vectors.rs` die `kdf`-Fälle mit `m=1024, t=1` auf `KdfParams::MIN` umstellen. Die Fälle `aead`, `wrap` und `aad` bleiben byte-gleich (Prüfung mit `git diff`). Vektoren neu erzeugen.

- [ ] **Step 4: Tests laufen grün.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo run -p wirevault-core --example gen_vectors && cargo test -p wirevault-core && cargo clippy --workspace -- -D warnings && git diff --stat crates/core/tests/vectors/'`
Expected: alle PASS. Im Vektor-Diff ändern sich nur die `kdf`-Einträge.

- [ ] **Step 5: core-wasm-Test nachziehen.** `packages/core-wasm/test/core-wasm.test.ts` liest die Vektoren dynamisch, sollte also ohne Änderung grün sein.
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && ./scripts/build-wasm.sh && npm test -w @wirevault/core-wasm'`
Expected: PASS.

- [ ] **Step 6: Commit.**

```bash
git add -A && git commit -s -m "bound the kdf parameters and pin the envelope parser with negative tests"
```

---

### Task 2: Konto-Schlüssel im Kern – anlegen, entsperren, neu wrappen, Recovery-Codes

**Files:**
- Create: `crates/core/src/account/mod.rs`, `crates/core/src/account/recovery.rs`, `crates/core/tests/account.rs`
- Modify: `crates/core/src/lib.rs`, `crates/core/src/crypto/aad.rs`, `crates/core/src/error.rs`, `crates/core/examples/gen_vectors.rs`, `crates/core/tests/vectors/crypto-v1.json`, `crates/core/tests/vectors.rs`

**Interfaces:**
- Consumes: `derive_key`, `random_key`, `random_salt`, `seal`, `open`, `generate_key_pair`, `public_key_of`, `KdfParams` (Task 1).
- Produces (Modul `account`):
  - `pub enum WrapKind { Password, RecoveryCode }`, Text `password` bzw. `recovery_code` (serde, snake_case)
  - `pub struct SecretWrap { pub kdf_salt: [u8; 16], pub kdf_params: KdfParams, pub envelope: String }` (serde camelCase, `kdf_salt` als Bytes)
  - `pub struct RecoveryCode { pub code: Zeroizing<String>, pub label: String, pub wrap: SecretWrap }`
  - `pub struct AccountSetup { pub public_key: [u8; 32], pub private_key: Secret32, pub password: SecretWrap, pub recovery: Vec<RecoveryCode> }`
  - `pub const RECOVERY_CODE_COUNT: usize = 8`
  - `pub fn setup(user_id: &str, key_id: u32, master_password: &str) -> Result<AccountSetup, CoreError>`
  - `pub fn unlock(user_id: &str, key_id: u32, kind: WrapKind, secret: &str, wrap: &SecretWrap, expected_public_key: &[u8; 32]) -> Result<Secret32, CoreError>`
  - `pub fn wrap_private_key(user_id: &str, key_id: u32, kind: WrapKind, secret: &str, private_key: &[u8; 32]) -> Result<SecretWrap, CoreError>`
  - `pub fn new_recovery_codes(user_id: &str, key_id: u32, private_key: &[u8; 32]) -> Result<Vec<RecoveryCode>, CoreError>`
  - `recovery::{new_code() -> Result<Zeroizing<String>, CoreError>, normalize(code: &str) -> Zeroizing<String>, label(code: &str) -> String}`
  - `aad::user_key(user_id: &str, key_id: u32, kind: WrapKind) -> Vec<u8>`, Domain `wirevault/user-key/v1`, Felder user_id, key_id, kind-Text, kodiert wie in Phase 0
  - `CoreError::KeyMismatch`, Code `KEY_MISMATCH`
- Festlegungen:
  - Neue Wraps bekommen ein frisches Salt und `KdfParams::default()`.
  - `unlock` prüft zuerst `wrap.kdf_params.check()`, dann die Ableitung, dann `open` mit `aad::user_key`, dann `public_key_of(private) == expected_public_key` (sonst `KeyMismatch`).
  - Recovery-Codes werden vor der KDF mit `normalize` behandelt: Großschreibung, ohne Leer- und Bindestriche, I→1, L→1, O→0. Mischfehler wie bei Crockford toleriert. Das Ergebnis wird wieder mit Bindestrichen gruppiert.
  - `secret` bei Passwörtern wird wie in `derive_key` NFC-normalisiert.

- [ ] **Step 1: Failing Tests schreiben** in `tests/account.rs`:

```rust
#[test] fn setup_then_unlock_with_password() { let s = setup("u1", 1, "correct horse").unwrap(); let k = unlock("u1", 1, WrapKind::Password, "correct horse", &s.password, &s.public_key).unwrap(); assert_eq!(*k, *s.private_key); }
#[test] fn setup_creates_eight_distinct_recovery_codes_with_labels() { let s = setup("u1", 1, "pw-long-enough").unwrap(); assert_eq!(s.recovery.len(), 8); /* alle Codes verschieden, Format ^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$, label == erste Gruppe */ }
#[test] fn unlock_with_each_recovery_code_tolerates_lowercase_and_spaces() { /* code.to_lowercase().replace('-', " ") entsperrt */ }
#[test] fn unlock_with_nfd_password_matches_nfc_setup() { let s = setup("u1", 1, "Müller🔑").unwrap(); assert!(unlock("u1", 1, WrapKind::Password, "Mu\u{0308}ller🔑", &s.password, &s.public_key).is_ok()); }
#[test] fn wrong_password_is_decrypt_failed() { assert!(matches!(unlock(…, "nope", …), Err(CoreError::Decrypt))); }
#[test] fn wrap_of_other_user_or_key_id_does_not_open() { /* setup für u1/1, unlock mit u2/1 und u1/2 → Decrypt */ }
#[test] fn recovery_wrap_used_as_password_wrap_does_not_open() { /* kind ist in der AAD */ }
#[test] fn tampered_public_key_is_key_mismatch() { let mut pk = s.public_key; pk[0] ^= 1; assert!(matches!(unlock(…, &pk), Err(CoreError::KeyMismatch))); }
#[test] fn server_supplied_weak_params_are_rejected_before_deriving() { let mut w = s.password.clone(); w.kdf_params = KdfParams { m: 1024, t: 1, p: 1 }; assert!(matches!(unlock(…, &w, …), Err(CoreError::KdfParams))); }
#[test] fn rewrap_with_new_password_keeps_the_key() { let w = wrap_private_key("u1", 1, WrapKind::Password, "new pw", &s.private_key).unwrap(); assert_eq!(*unlock("u1", 1, WrapKind::Password, "new pw", &w, &s.public_key).unwrap(), *s.private_key); }
#[test] fn normalize_maps_ambiguous_characters() { assert_eq!(&*recovery::normalize("abcd efgh-ijkl mnop qrst vwxy"), "ABCD-EFGH-1JK1-MN0P-QRST-VWXY"); }
#[test] fn code_with_character_outside_the_alphabet_does_not_unlock() { /* ersten Code nehmen, ein Zeichen durch 'U' ersetzen → unlock ergibt Err(CoreError::Decrypt), kein Panic */ }
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo test -p wirevault-core --test account'`
Expected: FAIL, das Modul `account` fehlt.

- [ ] **Step 3: Umsetzen.**
  - Recovery-Codes aus `C:\Projekte\Wirecore\WireTerm\WireTerm\src-tauri\src\cloud\crypto.rs` (`new_recovery_code`, `normalize_recovery_code`, `recovery_label`, Alphabet, `GROUPS = 6`, `GROUP_LEN = 4`) portieren, ohne `rust_i18n`.
  - `normalize` lässt Zeichen außerhalb des Alphabets nach dem Mapping stehen. Ein solcher Code entsperrt nicht, der Fehler zeigt sich als `Decrypt` und nie als Panic.
  - Ein Vektor-Abschnitt `account` in `gen_vectors.rs` mit fester Eingabe: user_id, key_id, Passwort, fester privater Schlüssel, festes Salt, `KdfParams::MIN`, feste Nonce, erwarteter Envelope, plus `user_key_aad_hex`. Dazu deterministische Hilfen in `crypto::testing`. Vektortest in `tests/vectors.rs` ergänzen.

- [ ] **Step 4: Tests laufen grün.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && cargo run -p wirevault-core --example gen_vectors && cargo test -p wirevault-core && cargo clippy --workspace -- -D warnings && cargo check -p wirevault-core --target wasm32-unknown-unknown'`
Expected: alle PASS.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add account keys to the core: setup, unlock, rewrap and recovery codes"
```

---

### Task 3: core-wasm – opake Schlüssel-Handles und Konto-Funktionen (Gate)

**Files:**
- Create: `crates/core-wasm/src/handles.rs`
- Modify: `crates/core-wasm/src/lib.rs`, `packages/core-wasm/test/core-wasm.test.ts`, `eslint.config.js`, `apps/web/src/crypto.worker.ts` (Spike-Aufrufe auf neue Namen, bis Task 9 ihn ersetzt)

**Interfaces:**
- Consumes: `account::*` (Task 2).
- Produces (JS, wasm-bindgen):
  - `setupAccount(userId: string, keyId: number, masterPassword: string): { publicKey: Uint8Array; password: WrapJs; recovery: { code: string; label: string; wrap: WrapJs }[]; keyHandle: number }`
  - `unlockAccount(userId: string, keyId: number, kind: 'password' | 'recovery_code', secret: string, wrap: WrapJs, expectedPublicKey: Uint8Array): number` (Handle)
  - `rewrapPassword(handle: number, userId: string, keyId: number, newPassword: string): WrapJs`
  - `newRecoveryCodes(handle: number, userId: string, keyId: number): { code: string; label: string; wrap: WrapJs }[]`
  - `releaseKey(handle: number): void`, `lockAll(): void`, `hasKey(handle: number): boolean`
  - `type WrapJs = { kdfSalt: Uint8Array; kdfParams: { m: number; t: number; p: number }; envelope: string }`
  - Primitiven, die geheime Bytes nach JS geben, heißen ab jetzt `unsafeDeriveKey`, `unsafeGenerateKeyPair`, `unsafeUnwrapKey`, `unsafeOpen`. `seal`, `wrapKey`, `aadItemBlob`, `aadItemKey`, `importSshKey`, `breachQuery` und `breachCount` bleiben.
  - Unbekanntes oder freigegebenes Handle ergibt den Fehler `UNKNOWN_KEY_HANDLE`.
- Festlegungen:
  - `handles.rs` ist eine `thread_local! { static KEYS: RefCell<HashMap<u32, Secret32>> }` mit fortlaufender ID ab 1. `lockAll` leert die Map; die Einträge werden durch `Zeroizing` beim Drop gelöscht.
  - ESLint: `no-restricted-syntax` bzw. `no-restricted-imports` verbietet in `apps/**` Importe von `unsafe*` aus `@wirevault/core-wasm`. Ausnahme sind Testdateien.

- [ ] **Step 1: Failing Tests schreiben** in `packages/core-wasm/test/core-wasm.test.ts` (die bestehenden Vektortests auf die `unsafe*`-Namen umstellen):

```ts
test('setupAccount returns a handle, never the private key', () => { const s = setupAccount('u1', 1, 'correct horse battery'); expect(typeof s.keyHandle).toBe('number'); expect(Object.keys(s)).not.toContain('privateKey'); expect(s.recovery).toHaveLength(8); });
test('unlockAccount with password and with a recovery code', () => { /* beide liefern Handles; hasKey(h) === true */ });
test('unlockAccount with a tampered public key throws KEY_MISMATCH', () => { expect(() => unlockAccount('u1', 1, 'password', pw, s.password, flipped)).toThrow('KEY_MISMATCH'); });
test('unlockAccount with weak server params throws KDF_PARAMS', () => { expect(() => unlockAccount(…, { ...s.password, kdfParams: { m: 1024, t: 1, p: 1 } }, …)).toThrow('KDF_PARAMS'); });
test('rewrapPassword produces a wrap that unlocks with the new password', () => {});
test('releaseKey and lockAll invalidate handles', () => { releaseKey(h); expect(hasKey(h)).toBe(false); expect(() => rewrapPassword(h, 'u1', 1, 'x')).toThrow('UNKNOWN_KEY_HANDLE'); /* lockAll ebenso für alle */ });
test('a wrap produced by native rust unlocks in wasm', () => { /* vectors.account: unlockAccount mit dem festen Envelope → Handle */ });
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && ./scripts/build-wasm.sh && npm test -w @wirevault/core-wasm'`
Expected: FAIL.

- [ ] **Step 3: Umsetzen** wie unter Interfaces. Danach kommt der Lint-Check: Ein Import von `unsafeDeriveKey` in einer Datei unter `apps/web/src` meldet einen Fehler. Das kurz prüfen und die Prüfdatei wieder entfernen.

- [ ] **Step 4: Tests laufen grün.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && ./scripts/build-wasm.sh && npm test -w @wirevault/core-wasm && cargo clippy -p wirevault-core-wasm --target wasm32-unknown-unknown -- -D warnings && npm run lint && npm run format:check'`
Expected: alle PASS. Die WASM-Größe (`node scripts/wasm-size.mjs`) im Report notieren.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "keep private keys inside wasm behind opaque handles"
```

---

### Task 4: Prisma und MariaDB im Server

**Files:**
- Create: `apps/server/prisma/schema.prisma`, `apps/server/prisma.config.ts`, `apps/server/src/database.ts`, `apps/server/test/helpers/prisma.ts`, erste Migration unter `apps/server/prisma/migrations/`
- Modify: `apps/server/package.json`, `apps/server/vitest.config.ts`, `apps/server/src/globals.ts`, `apps/server/test/setup.ts` (neu, falls nicht vorhanden), `docker-compose.yml`, `.gitignore`, `CLAUDE.md`

**Interfaces:**
- Produces:
  - `prisma` (default export aus `src/database.ts`)
  - `prismaMock` aus `test/helpers/prisma.ts`; Alias `database` → Mock wie bei WireTerm
  - globale Env-Variablen `DATABASE_URL`, `DATABASE_SSL`, `DATABASE_SSL_CA`, `DATABASE_CONNECTION_LIMIT`
- Schema in dieser Task: nur `datasource db { provider = "mysql" }`, der Generator `prisma-client` mit Ausgabe nach `../src/generated/prisma` (wie WireTerm) und das Modell `InstanceSetting { key String @id @db.VarChar(64), value String @db.Text, updatedAt DateTime @updatedAt }`. Die Tabellen von better-auth kommen in Task 5, die Schlüssel in Task 7. ERD-Generator weglassen.

- [ ] **Step 1: Compose erweitern.** Services nach dem Muster in `../WireTerm/WireTerm-Server/docker-compose.yml`:
  - `wirevault_db`: mariadb:11.4, ohne Port nach außen, Volume `./db-data`, `mem_limit: 1g`
  - `wirevault_phpmyadmin`: Port 8081
  - `wirevault_maildev`: Port 8082 für die Web-UI, 1025 für SMTP

  `wirevault_dev` bekommt `depends_on` und die Env-Variable `DATABASE_URL=mysql://wirevault:wirevault@wirevault_db:3306/wirevault`. `db-data/` kommt in `.gitignore`, `.prettierignore` und `.dockerignore`. Für E2E zusätzlich `wirevault_e2e_db` (Profil `e2e`, `tmpfs` statt Volume, `mem_limit: 512m`).

- [ ] **Step 2: Failing Test schreiben** in `apps/server/test/database.test.ts`:

```ts
test('database module refuses to load without DATABASE_URL', async () => { vi.stubEnv('DATABASE_URL', ''); vi.resetModules(); await expect(import('../src/database.real-import-path')).rejects.toThrow('DATABASE_URL is missing'); });
```

Da `database` in vitest auf den Mock zeigt, importiert der Test die echte Datei über einen relativen Pfad, an dem der Alias nicht greift. Den Pfad beim Umsetzen festlegen.

- [ ] **Step 3: Test ausführen, er schlägt fehl.**
Run: `docker compose up -d && docker compose exec wirevault_dev sh -c 'cd /workspace && npm install && npm test -w @wirevault/server'`
Expected: FAIL, `database.ts` fehlt.

- [ ] **Step 4: Umsetzen** nach WireTerm: `database.ts`, `prisma.config.ts` mit `DATABASE_URL`/`DATABASE_URL_FILE`, `postinstall: prisma generate`, das Mock-Muster aus `test/helpers/prisma.ts` und `vitest.config.ts`. In `CLAUDE.md` ergänzen: Migrationen laufen im Container (`npx prisma migrate dev -w @wirevault/server` bzw. `cd apps/server && npx prisma migrate dev`).

- [ ] **Step 5: Migration erzeugen und gegen die echte DB prüfen.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace/apps/server && npx prisma migrate dev --name init && npx prisma migrate status'`
Expected: Migration angelegt, Status „Database schema is up to date“.

- [ ] **Step 6: Tests, Lint, Typecheck.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server && npm run typecheck -w @wirevault/server && npm run lint && npm run format:check'`
Expected: alle PASS.

- [ ] **Step 7: Commit.**

```bash
git add -A && git commit -s -m "add prisma with mariadb to the server"
```

---

### Task 5: Anmeldung mit better-auth, Registrierungsregel und Einladungen

**Files:**
- Create: `apps/server/src/lib/auth.ts`, `apps/server/src/lib/mailer.ts`, `apps/server/src/lib/mails.ts`, `apps/server/src/services/AuthService.ts`, `apps/server/src/services/InstanceService.ts`, `apps/server/src/services/InviteService.ts`, `apps/server/src/routes/auth.route.ts`, `apps/server/src/routes/instance.route.ts`, `apps/server/src/templates/mail/{email-verification,invitation,password-reset}/{en,de}.njk`, `apps/server/test/helpers/auth.ts`
- Modify: `prisma/schema.prisma` (+ Migration), `globals.ts`, `server.ts` (Startprüfung), `config/routes.ts`, `utils/ErrorCodes.ts`
- Test: `apps/server/test/routes/{auth,instance}.route.test.ts`, `apps/server/test/services/{instance,invite}.test.ts`

**Interfaces:**
- Produces:
  - `requireUser(request): Promise<string>`: Sitzung aus dem Cookie, kein API-Key in 1a
  - `requireFreshUser(request): Promise<string>`: Sitzung höchstens 10 Minuten alt, sonst `403 A-RA`
  - `requireAdmin(request): Promise<string>`: `instanceRole === 'admin'`, sonst `403 A-NATR`
  - `GET /api/v1/instance` (öffentlich) → `{ registration: 'setup' | 'invite' | 'open', mail: boolean }`. `setup` heißt: Es gibt noch keinen Account.
  - better-auth unter `/api/auth/*`. Registrierung über `POST /api/auth/sign-up/email` mit dem Zusatzfeld `inviteToken?: string`.
  - `InviteService.create(createdBy: string, email?: string): Promise<{ id: string; link: string; expiresAt: Date; mailed: boolean }>` und `InviteService.consume(token: string, email: string, tx): Promise<void>`
  - Prisma: die better-auth-Tabellen `User` (Zusatzfelder `instanceRole String @default("user") @db.VarChar(16)`, `locale String @default("en") @db.VarChar(8)`), `Session`, `Account`, `Verification`. Dazu `InstanceInvite { id String @id @default(uuid()), tokenHash String @unique @db.Char(64), email String? @db.VarChar(255), createdById String, expiresAt DateTime, usedAt DateTime?, usedById String?, createdAt DateTime @default(now()) }`.
  - `ErrorCodes`:

    | Konstante | Code |
    |---|---|
    | `AUTH_NOT_AUTHENTICATED` | `A-NA` |
    | `AUTH_NO_ACCESS_TO_RESOURCE` | `A-NATR` |
    | `AUTH_REAUTH_REQUIRED` | `A-RA` |
    | `INVITE_REQUIRED` | `I-RQ` |
    | `INVITE_INVALID` | `I-IV` |
    | `INVITE_EMAIL_MISMATCH` | `I-EM` |
- Festlegungen:
  - Nach WireTerm `src/lib/auth.ts`: `secret`, `baseURL = PUBLIC_URL`, `rateLimit: { enabled: true }`, `emailAndPassword.enabled`, Prisma-Adapter `mysql`. Ohne die Plugins `organization`, `apiKey` und `multiSession`.
  - **Registrierungsregel** in einem better-auth-Hook vor `/sign-up/email` und im `databaseHooks.user.create.before`, beides in einer DB-Transaktion mit Sperre (`SELECT … FOR UPDATE` auf `InstanceSetting` mit key `registration-lock`):
    - kein User vorhanden → `instanceRole = 'admin'`
    - sonst `REGISTRATION=open` → `user`
    - sonst ist ein gültiges `inviteToken` Pflicht. Das Token wird beim Speichern als SHA-256-Hex verglichen, muss unbenutzt und nicht abgelaufen sein, und wenn die Einladung eine E-Mail hat, muss sie gleich der Registrierungs-E-Mail sein (ohne Groß-/Kleinschreibung). Das Token wird in derselben Transaktion verbraucht.
    - Fehler → `403` mit `I-RQ`, `I-IV` bzw. `I-EM`.
  - Das Token hat 32 zufällige Bytes in Base64url. Der Link lautet `${PUBLIC_URL}/register?invite=<token>`. Gespeichert wird nur der Hash.
  - **Mail:** Ist `SMTP_HOST` gesetzt, nutzt der Mailer nodemailer und nunjucks-Templates (de und en, Muster aus WireTerm `lib/mails.ts`), und `emailVerification.sendOnSignUp` ist `true`. Ohne SMTP ist die Bestätigung aus und `InviteService.create` gibt `mailed: false` zurück.
  - Startprüfung in `server.ts`: `PUBLIC_URL` gesetzt, `BETTER_AUTH_SECRET` mindestens 32 Zeichen, `REGISTRATION` ist `invite` oder `open`, bei gesetztem `SMTP_HOST` auch `SMTP_FROM`. Sonst bricht der Start mit klarer Meldung ab.

- [ ] **Step 1: Failing Tests schreiben.** Mit Prisma-Mock und dem better-auth-Mock aus `test/helpers/auth.ts` nach WireTerm. Die Registrierungsregel liegt in `InstanceService.decideRole(email, inviteToken, tx)` und wird direkt getestet:

```ts
test('first account becomes admin', async () => { prismaMock.user.count.mockResolvedValue(0); expect(await decideRole('a@x', undefined, tx)).toBe('admin'); });
test('second account without invite is refused with I-RQ', async () => { prismaMock.user.count.mockResolvedValue(1); await expect(decideRole('b@x', undefined, tx)).rejects.toMatchObject({ status: 403, code: 'I-RQ' }); });
test('REGISTRATION=open lets a second account in as user', async () => { /* eigene Testdatei mit vi.stubEnv */ });
test('valid invite is consumed and gives user', async () => { /* findUnique by tokenHash → unbenutzt, nicht abgelaufen; update usedAt gesetzt */ });
test('expired, used or unknown invite → I-IV', async () => {});
test('invite bound to another email → I-EM, case-insensitive match passes', async () => {});
test('concurrent first sign-ups produce exactly one admin', async () => { /* Sperre: zwei decideRole-Aufrufe nacheinander in der gesperrten Transaktion; der zweite sieht count 1 → ohne Invite I-RQ */ });
test('GET /api/v1/instance reports setup, invite, open and mail flag', async () => {});
test('server refuses to start with REGISTRATION=sometimes or short BETTER_AUTH_SECRET', async () => {});
test('invite link contains only the token, the DB only its sha256', async () => {});
```

Dazu ein Integrationstest gegen die echte MariaDB im Dev-Container (`apps/server/test/integration/registration.int.test.ts`, eigenes vitest-Projekt `npm run test:int -w @wirevault/server`, setzt die Test-DB `wirevault_test` per `prisma migrate reset --force` auf): Zwei parallele Registrierungen ergeben genau einen Admin, und ein Token wird bei parallelem Einlösen genau einmal verbraucht.

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server'`
Expected: FAIL.

- [ ] **Step 3: Umsetzen** nach den Festlegungen. Migration `auth` anlegen.

- [ ] **Step 4: Tests laufen grün**, auch die Integrationstests.
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server && npm run test:int -w @wirevault/server && npm run typecheck -w @wirevault/server && npm run lint'`
Expected: alle PASS.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "sign in with better-auth: the first account is admin, everyone else needs an invite"
```

---

### Task 6: Admin-Endpunkte – Nutzer, Einladungen, Reset-Link für das Login-Passwort

**Files:**
- Create: `apps/server/src/routes/admin.route.ts`, `apps/server/src/services/PasswordResetService.ts`
- Modify: `apps/server/src/lib/auth.ts` (`sendResetPassword`), `config/routes.ts`
- Test: `apps/server/test/routes/admin.route.test.ts`

**Interfaces:**
- Consumes: `requireAdmin`, `InviteService` (Task 5).
- Produces (alle mit `requireAdmin`):
  - `GET /api/v1/admin/users` → `[{ id, email, name, instanceRole, emailVerified, createdAt, hasKeys }]`. `hasKeys` heißt: Es gibt eine Zeile in `UserKeys`; das Feld wird erst ab Task 7 wahr.
  - `POST /api/v1/admin/invites` mit `{ email?: string }` → `201 { id, link, expiresAt, mailed }`
  - `GET /api/v1/admin/invites` → offene Einladungen (ohne Token), `DELETE /api/v1/admin/invites/:id` → 204
  - `POST /api/v1/admin/users/:id/password-reset` → `{ link: string, mailed: boolean }`. Der Link setzt das **Login**-Passwort zurück. Das Master-Passwort bleibt unberührt, und die Oberfläche sagt das.
- Festlegungen:
  - `PasswordResetService.createLink(userId)` ruft `auth.api.requestPasswordReset({ body: { email, redirectTo: `${PUBLIC_URL}/reset-password` } })` auf.
  - `sendResetPassword` in `auth.ts` schreibt den erzeugten Link in einen `AsyncLocalStorage`-Kontext, den `createLink` vorher öffnet, und verschickt bei gesetztem SMTP zusätzlich die Mail.
  - Ohne SMTP und ohne Admin-Kontext (der Nutzer fordert selbst einen Reset an) wird nichts gesendet. Die API antwortet trotzdem wie better-auth, damit keine Konten aufgezählt werden können.

- [ ] **Step 1: Failing Tests:**

```ts
test('non-admin gets 403 A-NATR on every admin route', async () => {});
test('POST invites returns a link and mailed=false without SMTP', async () => {});
test('POST invites with SMTP sends the invitation template and returns mailed=true', async () => { /* mailer gemockt */ });
test('DELETE invite removes an open invite; used invites are not listed', async () => {});
test('password-reset returns the link captured from better-auth and mails it when SMTP is set', async () => { /* auth.api.requestPasswordReset-Mock ruft sendResetPassword mit url auf */ });
test('self-service reset without SMTP sends nothing and does not reveal whether the account exists', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server'`
Expected: FAIL.

- [ ] **Step 3: Umsetzen.**

- [ ] **Step 4: Tests laufen grün.**
Run: wie Step 2, dazu `npm run typecheck -w @wirevault/server && npm run lint`
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "let the instance admin manage users, invites and login password reset links"
```

---

### Task 7: Schlüssel-API

**Files:**
- Create: `apps/server/src/routes/keys.route.ts`, `apps/server/src/services/KeyService.ts`
- Modify: `prisma/schema.prisma` (+ Migration), `config/routes.ts`, `utils/ErrorCodes.ts`, `routes/admin.route.ts` (`hasKeys`)
- Test: `apps/server/test/routes/keys.route.test.ts`

**Interfaces:**
- Consumes: `requireUser`, `requireFreshUser` (Task 5).
- Produces:
  - Prisma:
    - `UserKeys { userId String @id, keyId Int @default(1), algorithm String @default("x25519") @db.VarChar(32), publicKey Bytes @db.Binary(32), createdAt DateTime @default(now()) }`
    - `UserKeyWrap { id String @id @default(uuid()), userId String, keyId Int, type String @db.VarChar(32), label String? @db.VarChar(16), kdfSalt Bytes @db.Binary(16), kdfParams Json, envelope String @db.Text, state String @default("active") @db.VarChar(16), usedAt DateTime?, createdAt DateTime @default(now()) }`, Index auf `(userId, type)`
    - `type` ist `password` oder `recovery_code`. `fido2_prf` und `emergency` folgen später; das Feld bleibt deshalb ein String.
  - `GET /api/v1/keys/me` → `404 K-NF` oder `{ keyId, algorithm, publicKey (b64), wraps: [{ id, type, label, kdfSalt (b64), kdfParams: {m,t,p}, envelope, usedAt }] }`. Nur Wraps mit `state = active`.
  - `POST /api/v1/keys/me` mit `{ publicKey, password: Wrap, recovery: (Wrap & { label })[] }` → `201`. Bei vorhandenem Schlüssel `409 K-EX`. `recovery` muss genau 8 Einträge haben.
  - `PUT /api/v1/keys/me/password` mit `{ password: Wrap }` → `204`, ersetzt den Passwort-Wrap. Braucht `requireFreshUser`.
  - `PUT /api/v1/keys/me/recovery` mit `{ recovery: (Wrap & { label })[] }` (8 Einträge) → `204`, ersetzt alle Recovery-Wraps. Braucht `requireFreshUser`.
  - `POST /api/v1/keys/me/recovery/:id/used` → `204`, setzt `usedAt` (nur eigener Wrap, sonst `404 K-NF`).
  - JSON-Schema `Wrap = { kdfSalt: b64 (genau 16 Byte), kdfParams: { m, t, p: integer }, envelope: string, Muster ^wv1\.xc20p\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$, maxLength 512 }`, `publicKey` genau 32 Byte. `additionalProperties: false` überall.
  - `ErrorCodes`: `KEY_NOT_FOUND = 'K-NF'`, `KEY_EXISTS = 'K-EX'`
- Festlegungen:
  - Der Server prüft `kdfParams` gegen dieselben Grenzen wie der Kern (Konstanten in `KeyService` mit Kommentar auf `crates/core/src/crypto/kdf.rs`). Falsche Werte → `400 V-IP`. Das ist eine zweite Verteidigungslinie, der Client prüft selbst.
  - Das Anlegen geschieht in einer Transaktion. Die Eindeutigkeit über `userId @id` fängt parallele Requests ab; der zweite bekommt `409 K-EX` und nicht 500.

- [ ] **Step 1: Failing Tests:**

```ts
test('GET keys/me without keys → 404 K-NF', async () => {});
test('POST keys/me stores public key, password wrap and exactly 8 recovery wraps', async () => {});
test('POST keys/me twice → 409 K-EX (unique violation mapped, not 500)', async () => { /* zweiter create wirft Prisma P2002 → 409 */ });
test('recovery must have exactly 8 entries; publicKey must be 32 bytes; envelope must match wv1 pattern', async () => {});
test('kdfParams outside bounds → 400 V-IP', async () => {});
test('PUT password with a stale session (> 10 min) → 403 A-RA, fresh → 204', async () => {});
test('PUT recovery replaces all recovery wraps', async () => {});
test('mark recovery used only for own wrap', async () => {});
test('another user cannot read my keys', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server'`
Expected: FAIL.

- [ ] **Step 3: Umsetzen**, Migration `keys` anlegen.

- [ ] **Step 4: Tests laufen grün**, auch die Integrationstests (paralleles `POST` gegen die echte DB → genau ein 201, ein 409).
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server && npm run test:int -w @wirevault/server && npm run typecheck -w @wirevault/server && npm run lint'`
Expected: alle PASS.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "store the account keys: public key, password wrap and recovery wraps"
```

---

### Task 8: Leak-Check hinter der Anmeldung, Cache nach Bytes begrenzt (Gate)

**Files:**
- Modify: `apps/server/src/routes/breach.route.ts`, `apps/server/src/services/BreachService.ts`
- Test: `apps/server/test/routes/breach.*.test.ts`

**Interfaces:**
- Consumes: `requireUser` (Task 5).
- Festlegungen:
  - `GET /api/v1/breach/range/:prefix` braucht eine Sitzung, sonst `401 A-NA`.
  - Der Cache ist auf 50 MiB Text begrenzt. Er misst die Summe von `body.length` und entfernt die ältesten Einträge zuerst. Der `shortcut:`-Kommentar bleibt (pro Prozess).
  - Das Rate-Limit gilt pro Nutzer statt pro IP (`keyGenerator` = User-ID). 600 pro Minute, damit der Vault-Health-Check in 1c einen Vault mit mehreren hundert Einträgen prüfen kann.

- [ ] **Step 1: Failing Tests:**

```ts
test('breach range without session → 401 A-NA', async () => {});
test('cache evicts oldest entries once 50 MiB are exceeded', async () => { /* Service-Unit-Test mit kleinem Limit per Parameter/Env, Einträge à 1 MiB */ });
test('rate limit counts per user, not per IP', async () => { /* zwei Nutzer derselben IP: Limit getrennt */ });
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/server'`
Expected: FAIL.

- [ ] **Step 3: Umsetzen.** Die bestehenden Leak-Check-Tests auf angemeldete Requests umstellen (`loginAs()`).

- [ ] **Step 4: Tests laufen grün.**
Run: wie Step 2, dazu `npm run lint`
Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "put the leak check behind sign-in and bound its cache by size"
```

---

### Task 9: Web-App-Hülle – Router, Store, Sprachen, Einrichtung, Login, Registrierung

**Files:**
- Delete: `apps/web/src/selftest.ts`, `apps/web/e2e/selftest.spec.ts`
- Create: `apps/web/src/{router.ts,i18n.ts,locales/en.json,locales/de.json,lib/authClient.ts,stores/session.ts,views/SetupView.vue,views/LoginView.vue,views/RegisterView.vue,views/HomeView.vue,components/AuthLayout.vue}`, `apps/web/src/crypto/{crypto.worker.ts,workerClient.ts,cryptoApi.ts}` (verschoben und erweitert)
- Modify: `apps/web/src/{main.ts,App.vue}`, `apps/web/package.json`
- Test: `apps/web/src/**/*.test.ts` (vitest, jsdom), `apps/web/src/crypto/workerClient.test.ts` (verschoben)

**Interfaces:**
- Consumes: `GET /api/v1/instance`, better-auth (`sign-up/email` mit `inviteToken`, `sign-in/email`, `sign-out`, `get-session`), Worker-Client aus Phase 0.
- Produces:
  - `cryptoApi.ts`: typisierte Promise-Funktionen über den Worker, gleiche Namen wie die WASM-Exporte aus Task 3 (`setupAccount`, `unlockAccount`, `rewrapPassword`, `newRecoveryCodes`, `releaseKey`, `lockAll`, `breachQuery`, `breachCount`). Handles bleiben im Worker. Der Worker hält höchstens ein aktives Konto-Handle und gibt beim Austausch das alte frei.
  - `stores/session.ts` (pinia): `user`, `instance` (`registration`, `mail`), `load()`, `signOut()`
  - Routen: `/setup` (nur bei `registration === 'setup'`), `/login`, `/register?invite=…`, `/` (Home, braucht Anmeldung). Guards leiten nach Zustand um.
- Festlegungen:
  - Aufbau wie `../CustomerAccountCenter/Frontend`: `createAuthClient` aus `better-auth/vue`, pinia, vue-router, vue-i18n mit en als Quelle und de, WireLayer-Komponenten und -Blocks für die Auth-Layouts (API in `node_modules/@wirecore/wirelayer-vue/llms-full.txt`), Farben über Tokens.
  - Auf Setup-, Login- und Register-Seite steht klar, dass hier das **Login-Passwort** gesetzt wird und das Master-Passwort danach kommt.
  - Die CSP bleibt unverändert. Kein Inline-Style; falls WireLayer-Blocks einen brauchen, im Report notieren und gezielt lösen.

- [ ] **Step 1: Failing Tests schreiben** (vitest + @vue/test-utils, better-auth-Client und fetch gemockt):

```ts
test('router sends everyone to /setup while the instance has no account', async () => {});
test('router sends unauthenticated users to /login otherwise', async () => {});
test('RegisterView passes the invite token from the URL to sign-up', async () => {});
test('RegisterView shows the server error for I-IV and I-EM in the current language', async () => {});
test('SetupView explains login password vs master password', async () => {});
test('cryptoApi never returns a private key field', async () => { /* Fake-Worker: Antwort von setupAccount enthält keyHandle, aber kein privateKey */ });
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/web'`
Expected: FAIL.

- [ ] **Step 3: Umsetzen.** Spike-Dateien löschen. `crypto.worker.ts` auf die Konto-Funktionen umbauen; der Selbsttest entfällt.

- [ ] **Step 4: Tests, Typecheck, Lint, Build.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/web && npm run typecheck -w @wirevault/web && npm run lint && npm run format:check && npm run build -w @wirevault/web && ! grep -rl "OPENSSH PRIVATE KEY" apps/web/dist'`
Expected: alle PASS. Im Build liegt kein Test-Private-Key mehr.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "replace the spike page with the app shell: setup, sign-in and invite sign-up"
```

---

### Task 10: Master-Passwort, Recovery-Codes, Entsperren, Wiederherstellen, Auto-Lock

**Files:**
- Create: `apps/web/src/stores/vault.ts`, `apps/web/src/views/{MasterPasswordView,RecoveryCodesView,UnlockView,RecoverView}.vue`, `apps/web/src/lib/keysApi.ts`, `apps/web/src/lib/passwordStrength.ts`
- Modify: `router.ts`, `locales/*.json`, `apps/web/package.json` (`@zxcvbn-ts/core`, `@zxcvbn-ts/language-common`, `-en`, `-de`)
- Test: `apps/web/src/**/*.test.ts`

**Interfaces:**
- Consumes: `cryptoApi` (Task 9), Schlüssel-API (Task 7).
- Produces:
  - `stores/vault.ts`: Zustand `'no-keys' | 'locked' | 'unlocked'`, `keyHandle` (nur intern), `setup(masterPassword)`, `unlock(masterPassword)`, `recover(code, newMasterPassword)`, `lock()`, Auto-Lock-Timer
  - `keysApi.ts`: `getMyKeys()`, `createMyKeys(payload)`, `replacePasswordWrap(wrap)`, `replaceRecoveryWraps(list)`, `markRecoveryUsed(id)`. Base64 hin und zurück.
  - `passwordStrength.ts`: `score(password, userInputs: string[]): 0..4` (zxcvbn-ts mit den Wörterbüchern common, en, de, wird erst beim Aufruf geladen)
  - Routen: `/master-password` (bei `no-keys`), `/recovery-codes` (direkt danach, einmalig), `/unlock` (bei `locked`), `/recover`
- Festlegungen:
  - **Master-Passwort:** mindestens 12 Zeichen und zxcvbn-Score ≥ 3. E-Mail und Name des Nutzers gehen als `userInputs` hinein. Es muss vom Login-Passwort verschieden sein, aber das prüft der Client nicht, weil er das Login-Passwort nicht speichert. Stattdessen steht ein Hinweistext da.
  - **Ablauf beim Anlegen:** `setupAccount(userId, 1, pw)` → `createMyKeys`.
    - Bei `409 K-EX` wird das Handle freigegeben und der Zustand auf `locked` gesetzt. Es werden keine Recovery-Codes gezeigt (Review Focus 5).
    - Bei Erfolg zeigt die App die Recovery-Codes. Weiter geht es erst, wenn das Häkchen „Ich habe die Codes sicher aufbewahrt“ gesetzt ist. Dazu gibt es „Als Textdatei herunterladen“ (Blob, Dateiname `wirevault-recovery-codes.txt`) und „Kopieren“.
  - **Entsperren:** `getMyKeys` → Passwort-Wrap → `unlockAccount(..., 'password', ...)`. `DECRYPT_FAILED` zeigt „Master-Passwort falsch“. `KEY_MISMATCH` und `KDF_PARAMS` zeigen eine deutliche Warnung („Die Antwort des Servers passt nicht zu deinem Schlüssel“) und versuchen es nicht weiter.
  - **Wiederherstellen:** Der Code wird gegen alle aktiven Recovery-Wraps probiert, zuerst die mit passendem Label. Bei Erfolg folgen ein neues Master-Passwort (`rewrapPassword` → `replacePasswordWrap`), `markRecoveryUsed(id)` und der Hinweis, neue Recovery-Codes zu erzeugen. Braucht eine frische Sitzung, sonst wird zuerst das Login-Passwort abgefragt.
  - **Auto-Lock:** standardmäßig 15 Minuten ohne Eingabe (`pointerdown`, `keydown`), einstellbar zwischen 1 und 240 Minuten in `localStorage`, dazu bei `visibilitychange` → hidden länger als dieselbe Zeit. Sperren ruft `lockAll()` auf und leitet zu `/unlock`. Nach dem Neuladen der Seite ist der Zustand immer `locked` (Review Focus 2).

- [ ] **Step 1: Failing Tests:**

```ts
test('setup refuses master passwords shorter than 12 or with score < 3', async () => {});
test('setup calls setupAccount then POST keys and shows 8 recovery codes once', async () => {});
test('setup on 409 K-EX releases the handle, shows no codes and moves to locked', async () => {});
test('continue is disabled until "saved" is ticked; download produces the 8 codes', async () => {});
test('unlock maps DECRYPT_FAILED to wrong password and KEY_MISMATCH to a server warning', async () => {});
test('recover tries the label-matching wrap first, rewraps the password and marks the code used', async () => {});
test('auto-lock calls lockAll after the configured idle time and routes to /unlock', async () => { /* vi.useFakeTimers */ });
test('fresh page load starts locked even if keys exist', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/web'`
Expected: FAIL.

- [ ] **Step 3: Umsetzen.**

- [ ] **Step 4: Tests, Typecheck, Lint, Build** wie in Task 9, Step 4.
Expected: alle PASS.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "set a master password, keep recovery codes, unlock, recover and auto-lock"
```

---

### Task 11: Einstellungen und Admin-Bereich in der Web-App

**Files:**
- Create: `apps/web/src/views/{SettingsView,AdminView}.vue`, `apps/web/src/lib/adminApi.ts`
- Modify: `router.ts`, `locales/*.json`, `HomeView.vue` (Navigation)
- Test: `apps/web/src/**/*.test.ts`

**Interfaces:**
- Consumes: `stores/vault.ts`, `cryptoApi`, `keysApi` (Task 10), Admin-API (Task 6).
- Produces:
  - `/settings`:
    - Master-Passwort ändern (`rewrapPassword` → `replacePasswordWrap`)
    - neue Recovery-Codes erzeugen (`newRecoveryCodes` → `replaceRecoveryWraps`, danach die Codes-Ansicht wie in Task 10)
    - Auto-Lock-Zeit, Sprache, Sperren, Abmelden
  - `/admin` (nur für `instanceRole === 'admin'`):
    - Nutzerliste mit `hasKeys`
    - Einladung erzeugen (mit oder ohne E-Mail; bei `mailed: false` den Link zum Kopieren anzeigen)
    - offene Einladungen widerrufen
    - Reset-Link für das Login-Passwort erzeugen, mit dem Hinweis „Setzt nur das Login-Passwort zurück, nicht das Master-Passwort. Ohne Master-Passwort oder Recovery-Code bleiben die Daten verschlossen.“
- Festlegungen:
  - Änderungen an Wraps brauchen eine frische Sitzung. Bei `403 A-RA` fragt ein Dialog das Login-Passwort ab (better-auth `signIn.email` mit derselben E-Mail) und wiederholt danach die Aktion.
  - Abmelden ruft vorher `lockAll()` auf.

- [ ] **Step 1: Failing Tests:**

```ts
test('change master password rewraps and PUTs the new wrap, keeps the session unlocked', async () => {});
test('A-RA triggers a login-password prompt and retries once', async () => {});
test('regenerate recovery codes replaces all wraps and shows the new codes once', async () => {});
test('admin route is hidden and guarded for non-admins', async () => {});
test('invite without SMTP shows a copyable link; with SMTP shows "sent"', async () => {});
test('password reset link dialog states that the master password is not affected', async () => {});
test('sign-out calls lockAll before better-auth signOut', async () => {});
```

- [ ] **Step 2: Tests ausführen, sie schlagen fehl.**
Run: `docker compose exec wirevault_dev sh -c 'cd /workspace && npm test -w @wirevault/web'`
Expected: FAIL.

- [ ] **Step 3: Umsetzen.**

- [ ] **Step 4: Tests, Typecheck, Lint, Build** wie in Task 9, Step 4.
Expected: alle PASS.

- [ ] **Step 5: Commit.**

```bash
git add -A && git commit -s -m "add settings for the master password and recovery codes, and the admin area"
```

---

### Task 12: Ende-zu-Ende-Test, Image mit Datenbank, CI und Protokoll-Doku

**Files:**
- Create: `apps/web/e2e/account.spec.ts`, `docs/CLIENT.md`
- Modify: `apps/web/playwright.config.ts`, `docker-compose.yml` (`wirevault_e2e` hängt an `wirevault_e2e_db`), `.docker/prod/Dockerfile`, `scripts/smoke-image.sh`, `.github/workflows/ci.yml`, `README.md`

**Interfaces:**
- Consumes: alles aus den Tasks 1–11.
- Festlegungen:
  - **Playwright:**
    - `webServer` startet mit `DATABASE_URL` auf `wirevault_e2e_db`: `npx prisma migrate reset --force --skip-seed` → Server mit `WEB_ROOT=apps/web/dist`, `HIBP_MODE=off`, `PUBLIC_URL=http://localhost:8080`, `BETTER_AUTH_SECRET=<32+ Zeichen Testwert>`, ohne SMTP.
    - Projekte chromium und firefox, `workers: 1`.
    - Der CSP-Detektor aus Phase 0 (`securitypolicyviolation`) wird übernommen und läuft in jedem Test mit.
  - **Image:** Prisma-CLI, `prisma.config.ts` und die Migrationen kommen ins Runtime-Image, wie bei WireTerm. `CMD` bleibt `node apps/server/dist/server.js`; die Migration läuft in Compose bzw. im Smoke-Test vor dem Start (`npx prisma migrate deploy`), wie bei WireTerm.
  - **Smoke-Test:**
    - startet ein eigenes Docker-Netz mit `mariadb:11.4` und dem Image, führt `migrate deploy` aus und startet den Server mit Pflicht-Env
    - prüft die Punkte aus Phase 0, dazu `GET /api/v1/instance` → `registration: 'setup'` und Breach ohne Sitzung → `401`
    - räumt Netz und Container immer weg
  - **CI:** Der `e2e`-Job bekommt einen `services: mariadb`-Container, der `image`-Job nutzt das neue Smoke-Skript. Alle Jobs behalten den Private-Repo-Guard. Ein neuer Schritt `npm run test:int -w @wirevault/server` mit MariaDB-Service läuft im `node`-Job.
  - **docs/CLIENT.md:** Protokoll für Clients (Muster: WireTerm `CLIENT.md`). Inhalt:
    - Formate `wv1` (Envelope, Wrap, AAD-Domains)
    - KDF-Grenzen
    - die Abläufe Registrieren, Schlüssel anlegen, Entsperren, Wiederherstellen, Master-Passwort ändern, Recovery-Codes erneuern
    - Endpunkte mit Fehlercodes

    Desktop, CLI und Extension bauen später danach.

- [ ] **Step 1: E2E-Test schreiben** in `apps/web/e2e/account.spec.ts`:

```ts
test('first account becomes admin, sets a master password, saves recovery codes and unlocks', async ({ page }) => {
	// /setup → Login-Konto anlegen → /master-password → Codes ablesen, "saved" anhaken → Home zeigt "unlocked"
});
test('reload locks; unlock with master password works; wrong password shows an error', async ({ page }) => {});
test('admin invites a second user who registers via the link and cannot open /admin', async ({ browser }) => {});
test('recover with a recovery code sets a new master password; the code is marked used', async ({ page }) => {});
test('no CSP violation during the whole flow', async ({ page }) => {});
```

- [ ] **Step 2: E2E ausführen, er schlägt fehl**, solange `playwright.config.ts` und Compose noch auf dem Phase-0-Stand sind.
Run: Build im Dev-Container (`./scripts/build-wasm.sh && npm run build -w @wirevault/web && npm run build -w @wirevault/server`), danach `docker compose --profile e2e run --rm wirevault_e2e sh -c 'cd /workspace && npx -w @wirevault/web playwright test'`
Expected: FAIL.

- [ ] **Step 3: Config, Compose, Image, Smoke-Test, CI und Doku umsetzen.**

- [ ] **Step 4: Alles grün.**
Run:
  1. E2E wie in Step 2
  2. `docker build -f .docker/prod/Dockerfile -t wirevault:smoke . && ./scripts/smoke-image.sh wirevault:smoke`
  3. `docker run --rm -v "$PWD":/repo -w /repo rhysd/actionlint:latest`

Jeweils nacheinander, nie parallel.
Expected: E2E 10 von 10 (5 Tests × 2 Browser), Smoke grün, actionlint ohne Meldung.

- [ ] **Step 5: README aktualisieren.** Neue Env-Variablen aus den Global Constraints, Dev-Start mit Datenbank, Hinweis „Phase 1a: noch keine Einträge, Image weiterhin nicht öffentlich betreiben, bis 1d“.

- [ ] **Step 6: Commit.**

```bash
git add -A && git commit -s -m "cover the account flow end to end and run the image with a database"
```

---

## Abschluss von Phase 1a

Übergabe an dich:
- Stand der Oberfläche (Screenshots aus den E2E-Läufen)
- die Liste meiner Entscheidungen
- offene Punkte für 1b

Danach kommt der Plan für 1b (Vault und Einträge).
