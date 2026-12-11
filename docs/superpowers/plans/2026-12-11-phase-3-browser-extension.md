# WireVault Phase 3 (Browser-Extension mit Autofill und Passkeys) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eine Browser-Extension für Chrome, Edge und Firefox (Manifest V3): verbinden, entsperren, suchen, kopieren, Logins ausfüllen (auch mehrseitig), neue und geänderte Logins speichern, Passwörter im Feld erzeugen, TOTP nach dem Ausfüllen, Passkeys speichern und nutzen, dazu fertige Store-Pakete (BAUPLAN Phase 3, D15, D19, D32).

**Architecture:**

- **Gemeinsamer Code statt Kopie** (deine Wahl):
    - `packages/client`: API-Aufrufe, Krypto-Worker mit `core-wasm`, Sync und Schlüsselkette (Mitglied → Org → Team → Vault → Eintrag) und die Pinia-Stores, aus `apps/web/src/{lib,crypto,stores}` herausgelöst.
    - `packages/ui`: die WireLayer-Bausteine, die Web und Extension gemeinsam zeigen (Eintragsansicht, Felder mit Kopieren und TOTP, Generator), wie D15 es vorsieht.
    - Die Web-App nutzt danach beide Pakete, ihr Verhalten bleibt gleich.
- **Anmeldung über die Web-App** (deine Wahl):
    - Die Extension öffnet einmal einen Tab „Extension verbinden“ in der WireVault-Web-App. Dort meldet man sich wie gewohnt an: lokal mit Passwort, 2FA oder Passkey, im WireCloud-Modus über WireCloud.
    - Die Web-App lässt den Server eine **eigene Sitzung für die Extension** anlegen (Bearer, wie beim Provisioner). Sie erscheint in der Sitzungsliste und lässt sich dort beenden.
    - Das Token geht über ein Content-Script der Extension auf der Server-Adresse an die Extension, mit Prüfung der Herkunft. Das funktioniert in Chrome und Firefox und braucht keine Änderung an WireCloud.
    - Das Master-Passwort gibt man danach in der Extension ein. Sie beweist dem Server den Schlüsselbesitz für ihre eigene Sitzung (wie die Web-App).
- **Wo die Schlüssel leben:**
    - Entsperren (Argon2id) läuft im Popup in einem Web Worker.
    - Der entsperrte Zustand liegt in `storage.session`: nur im Arbeitsspeicher, weg beim Beenden des Browsers, übersteht aber das Beenden des Service Workers (Chrome beendet ihn nach etwa 30 s Ruhe).
    - Auto-Lock über `alarms`.
    - Entschlüsseln für das Autofill läuft im Hintergrund mit `core-wasm` (MV3 braucht `wasm-unsafe-eval` in der CSP). Wo der Hintergrund das nicht kann, klärt der Spike in T1.
    - Der Sync-Stand (Chiffrat vom Server) liegt verschlüsselt in `storage.local`, damit Lesen offline geht (BAUPLAN 8.8).
- **Content-Scripts:**
    - Erkennen Login-, Registrierungs- und Passwort-ändern-Formulare, auch mehrseitige (Benutzername und Passwort auf getrennten Seiten).
    - Zeigen Vorschläge und Dialoge in einem **Shadow DOM**, damit das CSS der Seite und WireLayer sich nicht stören.
    - Ausgefüllt wird nur nach einem Klick, nie in unsichtbare Felder und nie in iframes fremder Herkunft (BAUPLAN 14).
- **Matching:** Standard eTLD+1 über die Public Suffix List. Pro URL-Feld wählbar: exakter Host, Regex oder „nie ausfüllen“ (BAUPLAN 8.10). Dafür bekommt das URL-Feld ein Attribut `match` im Kern.
- **Passkeys** (D32):
    - Aufbauend auf dem Spike aus Phase 0 (`docs/spikes/passkeys.md`) mit allen Must-fixes dort.
    - Ein neuer Feldtyp `passkey` im Kern hält den privaten Schlüssel im verschlüsselten Eintrag.
    - Fällt auf den Browser zurück, wenn die Extension gesperrt ist, keinen passenden Passkey hat oder der Nutzer das möchte.
- **Stores:** Die Pakete (zip) für Chrome, Edge und Firefox baut ein Skript, `docs/releasing.md` beschreibt den Upload. Das Hochladen selbst braucht deine Store-Konten und bleibt bei dir.

**Tech Stack:** wie bisher. Extension: WXT 0.20 mit `@wxt-dev/module-vue` (vorhanden aus dem Spike), Vue 3, Pinia, WireLayer (`@wirecore/wirelayer-vue`, `-recipes`), `core-wasm`. Neu: eine Public-Suffix-Bibliothek (`tldts`, in T1 bestätigt) und `cbor-x` aus dem Spike als echte Abhängigkeit. Tailwind aus dem Spike fällt weg, wenn WireLayer es nicht braucht.

**Spec:**

- [BAUPLAN.md](../../../BAUPLAN.md) v0.19: D15, D19, D23, D32; Abschnitt 3 (Aufbau), 4 („Browser-Extension“), 8.8, 8.9, 8.10, 12 Phase 3, 14 (Risiken: Autofill-Fehler)
- [Passkey-Spike](../../spikes/passkeys.md) und [Phase-0-Spike](../../spikes/phase0.md)
- Die Global Constraints der Pläne 0 bis 2e2, das Protokoll in [docs/CLIENT.md](../../CLIENT.md), WireCloud-Modus in [docs/wirecloud.md](../../wirecloud.md)
- Deine Antworten vom 2026-12-11: ein großer Plan; Anmeldung über die Web-App; gemeinsames Paket.
- Vorlage für die Struktur: `../WireLock/browser-extension` (nur Aufbau; `utils/crypto.ts` und `@heroicons/vue` werden nicht übernommen, BAUPLAN 4)

**Nicht in Phase 3:**

- Karten und Adressen im Autofill (BAUPLAN Phase 6), gemeinsames Entsperren mit der Desktop-App (Phase 4), Safari.
- Bearbeiten von Einträgen in der Extension über das Speichern-Dialog hinaus. Anlegen und Ändern macht man in der Web-App; die Extension öffnet sie dafür.
- Offline-Bearbeiten (nur Lesen aus dem Cache).
- Das Hochladen in die Stores und Änderungen an `.github/workflows` (Global Constraints); der Workflow-Schritt für die Pakete kommt auf die Merkliste vor der Veröffentlichung des Repos.
- Ein eigener Extension-Client in WireCloud: nicht nötig, weil die Anmeldung über die Web-App läuft.

## Global Constraints

Alle Global Constraints aus Phase 0 bis 2e2 gelten weiter (siehe [2e-Plan](2026-12-11-phase-2e-wirecloud.md) und [2e2-Plan](2026-12-11-phase-2e2-abo-ende.md), Abschnitt „Global Constraints“). Dazu gehören: Docker-only, Node 26, Prettier, LF, englische Kommentare und Doku (BAUPLAN deutsch), Zero-Knowledge, Fehlercodes, `git commit -s` ohne Attribution-Zeilen, wenig RAM (alles nacheinander und im Vordergrund, nie `vitest -w`, Playwright `workers: 1`), nie Playwright oder `prisma migrate reset` gegen die Dev-Datenbank, nichts veröffentlichen, nichts an `.github/workflows`, `crates/core` plattformneutral mit Testvektoren für Kernänderungen, `AUTH_MODE=local` und `AUTH_MODE=wirecloud` verhalten sich in der Web-App wie bisher.

Neu:

- **Web-App unverändert:** Nach dem Herauslösen (T2, T3) läuft jede bestehende Web-Suite (Unit und beide E2E-Suiten) unverändert grün. Tests ziehen mit dem Code in die Pakete um, ohne Inhalt zu ändern.
- **Pakete:** `packages/client` (`@wirevault/client`) und `packages/ui` (`@wirevault/ui`) als npm-Workspaces wie `packages/core-wasm`. `packages/client` hängt nicht von `vue-router`, Komponenten oder `window.location` ab; was der Aufrufer liefern muss (Basis-URL, Art der Anmeldung, Weiterleitung bei 401), kommt über eine Konfiguration beim Start.
- **Transport:** `createClient({ baseUrl, auth: { kind: 'cookie' } | { kind: 'bearer'; token: () => string | null } })`. Web: `cookie`, gleiche Herkunft. Extension: `bearer` gegen die eingetragene Server-Adresse.
- **Extension-Sitzung (Server):**
    - `POST /api/v1/extension/sessions`: braucht eine frische Cookie-Sitzung (`requireFreshUser`, 10 Minuten) und legt eine neue Sitzung des Nutzers an (`userAgent` beginnt mit `WireVault extension`).
    - Antwort einmalig `{ token, sessionId }`, das Token in der signierten Form, die das Plugin `bearer` annimmt.
    - Höchstens 10 Extension-Sitzungen je Konto. Die älteste endet beim Anlegen einer neuen.
    - Im WireCloud-Modus gilt die 12-Stunden-Grenze auch für Extension-Sitzungen. Danach verbindet man neu (meist ohne Eingabe über das WireCloud-SSO).
    - Audit `session.extension.create`.
    - `/api/auth/*` mit Bearer bleibt wie bisher abgelehnt; die Extension nutzt nur `/api/v1` und beendet ihre Sitzung über `DELETE /api/v1/sessions/:id`.
- **Übergabe des Tokens:**
    - Die Web-Seite `/connect-extension` schickt `{ type: 'wirevault:connect', token, sessionId, server }` per `window.postMessage` an die eigene Herkunft.
    - Das Content-Script der Extension läuft nur auf der eingetragenen Server-Adresse. Es nimmt die Nachricht nur an, wenn `event.origin` gleich der Server-Herkunft ist und `event.source === window`, und gibt sie an den Hintergrund weiter.
    - Die Seite zeigt den Erfolg erst, wenn die Extension mit `{ type: 'wirevault:connected' }` antwortet. Das Token steht nie in der URL.
- **Berechtigungen der Extension:** `storage`, `alarms`, `activeTab`, `scripting`, `clipboardWrite`, `contextMenus` nur wenn T9 sie braucht. Host-Zugriff: die Server-Adresse (beim Einrichten über `optional_host_permissions` angefragt) und für Autofill und Passkeys `<all_urls>` als optionale Berechtigung, die der Nutzer beim ersten Ausfüllen erteilt.
- **Autofill-Regeln (BAUPLAN 14):**
    - Ausfüllen nur nach Klick auf einen Vorschlag oder das Tastenkürzel, nie automatisch beim Laden.
    - Nie in Felder, die nicht sichtbar sind (`display`, `visibility`, Größe 0, außerhalb des Fensters, `aria-hidden`).
    - Nie in iframes, deren Herkunft nicht der obersten Seite entspricht, außer der Eintrag passt auch zur Herkunft des iframes.
    - Matching auf der Herkunft der Seite (Schema + Host), `https` vor `http`: Ein `https`-Eintrag wird auf `http` nur mit Rückfrage angeboten.
- **Feld `match` (Kern):** an Feldern vom Typ `url` optional `"match": "domain" | "host" | "regex" | "never"` (fehlt = `domain`). Bei `regex` steht der Ausdruck im Wert, geprüft gegen die ganze URL, höchstens 500 Zeichen; ein ungültiger Ausdruck passt nie.
- **Feldtyp `passkey` (Kern):** Wert `{ "credentialId": base64url, "rpId": string, "userHandle": base64url, "userName": string, "userDisplayName": string, "privateKey": string (PKCS#8, base64), "algorithm": -7, "signCount": number, "createdAt": RFC 3339, "discoverable": boolean }`. Nur ES256 (`-7`) in Phase 3. Höchstens 8 Passkeys je Eintrag.
- **Fehlercodes neu:** `S-EXL` (409, Grenze der Extension-Sitzungen intern, nie an den Nutzer), `X-NF` (404, Extension-Sitzung nicht gefunden); in der Extension die WebAuthn-Fehler als `DOMException` mit `NotAllowedError`, `InvalidStateError`, `NotSupportedError`, `AbortError` wie die Spezifikation.

## Review Focus

1. **Phishing-Seite:** `bank.example.evil.test` oder `bank-example.test` mit Login-Formular für einen Eintrag `https://bank.example` → keine Vorschläge, kein Ausfüllen, auch nicht über das Tastenkürzel. Unter einem öffentlichen Suffix (`a.github.io` gegen `b.github.io`) passen Einträge nicht zueinander. → T7-Tests.
2. **Login-Formular in einem fremden iframe** (`https://ads.test` eingebettet in `https://bank.example`) → nichts ausgefüllt; ein unsichtbares Passwortfeld neben dem sichtbaren bleibt leer. → T7- und T8-Tests.
3. **Gesperrte Extension oder abgelaufene Sitzung:** Das Content-Script bietet nichts an und wirft keine Fehler in die Seite; das Popup zeigt „Entsperren“ bzw. „Neu verbinden“; WebAuthn-Aufrufe gehen an den Browser. → T5-, T6- und T11-Tests.
4. **Chrome beendet den Service Worker** mitten in einer Sitzung: Der entsperrte Zustand ist danach noch da (bis Auto-Lock oder Browser-Ende), Ausfüllen geht weiter, nichts Entschlüsseltes landet in `storage.local`. → T5-Test.
5. **Passkey-Anfrage für eine fremde `rpId`:** Die Seite `https://evil.test` fragt nach `rpId: "bank.example"` → `NotAllowedError`, nichts wird signiert; die Herkunft kommt aus `sender`, nie aus der Nachricht der Seite. → T11-Test.

---

## Dateiübersicht

| Datei                                                                                                                                   | Task            | Inhalt                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------ |
| `docs/spikes/extension.md` (neu), `apps/extension/` (Spike-Zweig, verworfen)                                                            | T1              | Shadow DOM, WireLayer, CSP, wasm im Hintergrund, `storage.session` |
| `packages/client/` (neu, aus `apps/web/src/{lib,crypto,stores}`), `apps/web/src/**`                                                     | T2              | gemeinsame Logik                                                   |
| `packages/ui/` (neu, aus `apps/web/src/components/vault/*`), `apps/web/src/**`                                                          | T3              | gemeinsame Bausteine                                               |
| `crates/core/src/item/*`, `crates/core/tests/*`, `crates/core-wasm/src/*`, `apps/web` (Editor)                                          | T4              | `match`, `passkey`, Matching im Kern                               |
| `apps/server/src/routes/extension.route.ts` (neu), `services/SessionService` o. ä., `apps/web/src/views/ConnectExtensionView.vue` (neu) | T5              | Extension-Sitzung und Verbinden                                    |
| `apps/extension/` (Popup, Hintergrund, Einrichtung)                                                                                     | T5, T6          | Gerüst, Entsperren, Suche                                          |
| `apps/extension/entrypoints/*.content.ts`, `apps/extension/utils/forms/*`                                                               | T7, T8, T9, T10 | Formulare, Ausfüllen, Speichern, Generator, TOTP                   |
| `apps/extension/entrypoints/passkey-*.content.ts`, `utils/webauthn.ts`                                                                  | T11             | Passkeys                                                           |
| `apps/extension/wxt.config.ts`, `scripts/version.mjs`, `scripts/extension-zip.mjs` (neu), `docs/releasing.md`                           | T12             | Pakete und Release                                                 |
| `apps/extension/e2e/*`, `apps/extension/playwright.config.ts`, Doku                                                                     | T13             | E2E, Doku, Gesamtlauf                                              |

Die Datei- und Komponentennamen sind Vorschläge. Bestehende Muster gehen vor.

---

### Task 1: Spike – Extension-Laufzeit

**Ziel:** Vor dem Bauen klären, was unter MV3 in Chrome und Firefox wirklich geht. Ergebnis ist ein Dokument mit Entscheidungen, kein Produktcode.

**Files:** `docs/spikes/extension.md` (neu). Spike-Code auf einem Wegwerf-Stand in `apps/extension` (danach zurückgesetzt, nur das Dokument wird committet).

**Fragen, je mit Antwort und Beleg (Playwright-Lauf in Chromium, Firefox per `web-ext`-Build und, wo nötig, Checkliste für den Handtest):**

1. Ein WireLayer-Dialog (Button, Eingabe, Liste, Theme hell und dunkel, Fonts) im Shadow DOM auf einer Seite mit aggressivem CSS (`* { all: unset }`, `font-size: 2px`) und auf einer Seite mit strenger CSP (`default-src 'none'`). Werden Styles und Fonts geladen (`web_accessible_resources`, `adoptedStyleSheets`)?
2. WireLayer im Popup unter der Extension-CSP.
3. `core-wasm` im Chrome-Service-Worker (`wasm-unsafe-eval`) und im Firefox-Hintergrund: Entschlüsseln eines Eintrags; Argon2id im Popup-Worker (Zeit messen).
4. `storage.session`: übersteht der Zustand das Beenden des Service Workers (in Chromium erzwingen) und ist er nach Browser-Ende weg? Zugriff aus Content-Scripts sperren (`setAccessLevel('TRUSTED_CONTEXTS')`).
5. Bearer-Aufruf aus dem Hintergrund an einen Server mit `optional_host_permissions` (kein CORS nötig?).
6. Public-Suffix-Bibliothek: `tldts` (Größe, Aktualität der Liste, Lizenz) gegen Alternativen.
7. Übergabe per `window.postMessage` an ein Content-Script auf der Server-Herkunft in Chrome und Firefox.

- [ ] **Step 1:** Spike bauen, Fragen beantworten, Dokument schreiben (Entscheidungen, Grenzen, was T5–T11 anders machen müssen).
- [ ] **Step 2:** Spike-Code verwerfen (`git checkout -- apps/extension` bzw. `git clean` nur in diesem Ordner, nur eigene Dateien).
- [ ] **Step 3: Commit** `record the extension runtime spike`

Stößt der Spike auf eine Grenze, die den Plan ändert (z. B. WireLayer läuft nicht im Shadow DOM), bricht der Task mit BLOCKED und Beleg ab.

### Task 2: `packages/client` aus der Web-App herauslösen

**Files:**

- Create: `packages/client/` (`package.json` als Workspace `@wirevault/client`, `src/`, `vitest.config.ts`)
- Move: aus `apps/web/src/lib/*`, `crypto/*`, `stores/*` alles, was keine Komponenten und keinen Router braucht, samt Tests
- Modify: `apps/web/src/**` (Importe), Wurzel-`package.json` (Workspaces, Testskript)

**Interfaces:**

- **Produziert:**
    - `createClient(config: ClientConfig): void` einmal beim Start. `ClientConfig = { baseUrl: string; auth: { kind: 'cookie' } | { kind: 'bearer'; token: () => string | null }; onUnauthenticated: () => void; createWorker: () => Worker }`.
    - Die Stores (`useVaultStore`, `useItemsStore`, `useOrgsStore`, `useTeamsStore`, `useRotationStore`, `useDataStore`, `useSessionStore`, …) mit unveränderter Schnittstelle, aus `@wirevault/client`.
    - Der better-auth-Client bleibt in der Web-App (Cookie-Anmeldung). Was die Stores von ihm brauchen (z. B. `reauthenticate`), kommt über `ClientConfig` oder bleibt in der Web-App, wenn es nur dort gebraucht wird.
- **Verbraucht:** nichts Neues.

- [ ] **Step 1:** Verschieben ohne Verhaltensänderung, Router- und Komponenten-Abhängigkeiten der Stores über `ClientConfig` ersetzen (in `stores/*` heute: ein `router`-Import, `components/vault/model`-Typen → nach `packages/client` mit umziehen).
- [ ] **Step 2: Prüfen:** `npm test -w @wirevault/client`, die ganze Web-Suite (Exit 0, gleiche Testanzahl wie vorher, Summe aus Web und Client), Typecheck, Lint, Format, Web-Build. Die Haupt-E2E-Suite und die WireCloud-E2E-Suite einmal nacheinander.
- [ ] **Step 3: Commit** `move the web client logic into a shared package`

### Task 3: `packages/ui` – gemeinsame Bausteine

**Files:** `packages/ui/` (neu, `@wirevault/ui`); Move aus `apps/web/src/components/vault/` was die Extension zeigt: Eintragsansicht nur lesend (Felder mit Kopieren, verdeckt/aufdecken, TOTP mit Countdown), Passwort-Generator, Typ-Icons und -Labels, Fehlertexte, die zugehörigen Locales-Schlüssel (`packages/ui/src/locales/{en,de}.json`, von der Web-App eingemischt); `apps/web` (Importe).

- [ ] **Step 1:** Verschieben ohne Verhaltensänderung, Tests mit.
- [ ] **Step 2: Prüfen:** wie T2 (ganze Web-Suite gleich groß und grün, Build, beide E2E-Suiten).
- [ ] **Step 3: Commit** `move shared vault components into a ui package`

### Task 4: Kern – URL-Matching, Feld `match`, Feldtyp `passkey`

**Files:** `crates/core/src/item/mod.rs` (Validierung), neu `crates/core/src/item/matching.rs`, `crates/core/tests/*` und Testvektoren, `crates/core-wasm/src/*`, `packages/client` (Worker-Aufrufe), `apps/web` (Editor: Auswahl `match` am URL-Feld; `passkey`-Felder nur anzeigen und löschen).

**Interfaces:**

- `pub fn url_matches(field_value: &str, mode: MatchMode, page_url: &str, psl: &dyn PublicSuffix) -> bool` mit `MatchMode::{Domain, Host, Regex, Never}`. Die Public-Suffix-Liste kommt als Trait vom Aufrufer (der Kern bleibt plattformneutral; in wasm liefert die Extension die Liste aus `tldts` oder einer eingebetteten Liste – Entscheidung aus T1).
- Validierung: `match` nur an `url`-Feldern und nur mit den vier Werten; Regex höchstens 500 Zeichen und kompilierbar (`regex`-Crate mit Größenlimit); `passkey`-Wert wie in den Global Constraints, höchstens 8 je Eintrag.
- wasm: `urlMatches(value, mode, pageUrl)`, `newPasskeyField(...)` falls nötig, Signieren bleibt in der Extension (WebCrypto).

- [ ] **Step 1: Tests (RED):** `domain_matches_subdomains_of_the_registrable_domain`, `domain_does_not_cross_public_suffix` (`a.github.io` ≠ `b.github.io`), `domain_rejects_lookalikes` (`bank.example.evil.test`, `bank-example.test`), `host_matches_exact_host_only`, `regex_matches_whole_url_and_invalid_never_matches`, `never_never_matches`, `scheme_https_entry_on_http_page_is_flagged`, `match_only_on_url_fields`, `passkey_value_validation` (Pflichtfelder, `algorithm` nur `-7`, Grenze 8), Testvektor für ein Eintrags-JSON mit `match` und `passkey`.
- [ ] **Step 2:** Fehlschlag sehen; **Step 3:** umsetzen; **Step 4:** `cargo test --workspace`, Clippy, WASM-Build und -Tests, Web-Suite (Editor-Tests für `match`), Format, Lint.
- [ ] **Step 5: Commit** `add url match modes and passkey fields to the core`

### Task 5: Extension verbinden (Server, Web, Extension-Gerüst)

**Files:** `apps/server/src/routes/extension.route.ts` (neu), Sitzungs-Service, `utils/ErrorCodes.ts`, Tests `test/integration/extensionSession.int.test.ts`; `apps/web/src/views/ConnectExtensionView.vue` (neu, Route `/connect-extension`), Sitzungsliste (Extension-Sitzungen erkennbar); `apps/extension/` (WXT-Konfiguration für Chrome, Edge, Firefox; Einrichtung mit Server-Adresse; Content-Script `connect.content.ts`; Hintergrund mit Sitzungsverwaltung).

**Interfaces:** wie Global Constraints „Extension-Sitzung“ und „Übergabe des Tokens“. In der Extension: `connect(serverUrl)` öffnet `/connect-extension`, wartet auf das Token, speichert `{ server, token, sessionId }` in `storage.local` (das Token ist nötig, um nach einem Browser-Neustart ohne neues Verbinden zu synchronisieren; es öffnet ohne Master-Passwort keine Daten). `disconnect()` beendet die Sitzung am Server und löscht alles Lokale.

- [ ] **Step 1: Tests (RED):**
    - Server: frische Cookie-Sitzung legt Extension-Sitzung an, Token funktioniert als Bearer auf `/api/v1/keys/me`; alte Cookie-Sitzung (älter als 10 min) → `403 A-RA`; elfte Sitzung beendet die älteste; Bearer auf `/api/auth/get-session` bleibt abgelehnt; `DELETE /api/v1/sessions/:id` beendet sie; im WireCloud-Modus gilt die 12-Stunden-Grenze; Audit `session.extension.create`.
    - Web: `/connect-extension` verlangt frische Anmeldung (sonst `reauthenticate`), schickt die Nachricht nur an die eigene Herkunft, zeigt Erfolg erst nach Antwort der Extension, das Token steht nie in URL oder `localStorage`.
    - Extension (vitest): das Content-Script verwirft Nachrichten fremder Herkunft und von `event.source !== window`.
- [ ] **Step 2–4:** Fehlschlag, umsetzen, Server-Int, Web-Suite, Extension-Tests, Typecheck, Format, Lint grün.
- [ ] **Step 5: Commit** `connect the browser extension through the web app`

### Task 6: Extension – Entsperren, Sync, Suche, Kopieren

**Files:** `apps/extension/entrypoints/popup/*` (WireLayer, `@wirevault/ui`), Hintergrund (Zustand, Auto-Lock), `utils/session.ts` (neu nach dem Muster aus WireLock, ohne dessen `crypto.ts`), Cache in `storage.local`.

**Verhalten:**

- Popup: nicht verbunden → „Verbinden“ mit Server-Adresse; verbunden und gesperrt → Master-Passwort (Worker im Popup), Schlüsselbeweis am Server; entsperrt → Suche über alle lesbaren Einträge (Titel, Benutzername, URL; Einträge zur aktuellen Seite oben), Detailansicht aus `@wirevault/ui`, Kopieren mit Leeren der Zwischenablage nach 30 s (wie Web), „In WireVault öffnen“ (Web-App).
- Auto-Lock: Standard 15 Minuten ohne Benutzung und beim Sperren des Rechners (`idle`), einstellbar 1–240 min oder „beim Schließen des Browsers“; Sperren löscht `storage.session`.
- Sync beim Entsperren, beim Öffnen des Popups (höchstens alle 30 s) und per `alarms` alle 5 Minuten, solange entsperrt; offene Schlüsselanfragen bestätigt die Extension wie die Web-App (BAUPLAN 6.4).
- Offline: Sync-Stand aus `storage.local` lesen, Hinweis „offline“.

- [ ] **Step 1: Tests (RED, vitest + Playwright mit geladener Extension in Chromium):** entsperren und Eintrag finden; falsches Master-Passwort; Auto-Lock löscht den Zustand; Service Worker beendet (`chrome.runtime` neu gestartet über CDP) → noch entsperrt (Review Focus 4); `storage.local` enthält keinen Klartext (Suche nach Titel und Passwort im Speicherabzug); gesperrt nach Browser-Neustart; Schlüsselanfrage wird erfüllt.
- [ ] **Step 2–4:** umsetzen und prüfen (Extension-Tests, Build für Chrome und Firefox, Typecheck, Format, Lint).
- [ ] **Step 5: Commit** `unlock, sync and search in the browser extension`

### Task 7: Formulare erkennen und Matching auf der Seite

**Files:** `apps/extension/utils/forms/*` (Erkennung), `entrypoints/autofill.content.ts`, Hintergrund (Kandidaten zur Seite).

**Verhalten:**

- Erkennung: Login (Benutzer + Passwort), nur Benutzer (erster Schritt mehrseitig), nur Passwort (zweiter Schritt; der Benutzername vom ersten Schritt wird für 5 Minuten pro Tab gemerkt), Registrierung (zwei Passwortfelder oder `autocomplete="new-password"`), Passwort ändern (`current-password` + `new-password`). Signale: `autocomplete`, `type`, `name`/`id`/Label-Wörter (de/en), Sichtbarkeit.
- Kandidaten: Der Hintergrund prüft alle `url`-Felder aller lesbaren Login-Einträge mit `url_matches` (T4) gegen die Herkunft des Frames; Einträge mit `match: never` für diese Seite nie.
- Regeln aus Global Constraints „Autofill-Regeln“.

- [ ] **Step 1: Tests (RED):** Formular-Fixtures (statisches HTML in `apps/extension/test/fixtures/`): bekannte Login-Seiten-Muster (Formular, kein `<form>`, React-artige Eingaben, Shadow DOM der Seite), mehrseitig, Registrierung, Passwort ändern, unsichtbare Lockfelder; Matching-Tests aus Review Focus 1 und 2 im Browser (Playwright, lokale Testseiten unter verschiedenen Hostnamen über die Hosts-Auflösung von Chromium `--host-resolver-rules`).
- [ ] **Step 2–4:** umsetzen und prüfen.
- [ ] **Step 5: Commit** `detect login forms and match entries to the page`

### Task 8: Ausfüllen mit Vorschlägen, TOTP

**Files:** `entrypoints/autofill.content.ts`, `utils/forms/fill.ts`, Shadow-DOM-Overlay (`components/InlineMenu.vue` o. ä.), Tastenkürzel (`commands`).

**Verhalten:**

- Ein kleines Symbol im erkannten Feld; Klick öffnet die Vorschlagsliste im Shadow DOM (Einträge zur Seite, Suche). Auswahl füllt Benutzer und Passwort mit echten Eingabe-Ereignissen (`input`, `change`, für Frameworks), nie in unsichtbare oder fremde iframes.
- Tastenkürzel `Ctrl+Shift+L` (änderbar): füllt mit dem einzigen passenden Eintrag; bei mehreren öffnet es die Liste.
- Gesperrt: Klick auf das Symbol öffnet das Popup zum Entsperren; nach dem Entsperren erscheint die Liste.
- TOTP: Hat der Eintrag ein `totp`-Feld, wird der Code nach dem Ausfüllen in die Zwischenablage kopiert (Hinweis im Overlay); erkennt die Seite ein Code-Feld (`autocomplete="one-time-code"`), wird er dort angeboten.

- [ ] **Step 1: Tests (RED, Playwright):** ausfüllen auf Fixture-Seiten (inkl. React-artiger Eingabe, die nur auf `input`-Ereignisse hört), mehrseitig, Tastenkürzel, gesperrt → Popup, TOTP-Code im Feld und in der Zwischenablage, Review Focus 2 (iframe, unsichtbares Feld), Review Focus 3 (gesperrt: keine Fehler in der Seiten-Konsole).
- [ ] **Step 2–4:** umsetzen und prüfen.
- [ ] **Step 5: Commit** `fill logins and one-time codes from the browser extension`

### Task 9: Speichern und Aktualisieren nach dem Login

**Files:** `utils/forms/submit.ts`, Speichern-Dialog im Shadow DOM, Hintergrund (Anlegen/Ändern über `packages/client`).

**Verhalten:**

- Nach dem Absenden eines Login- oder Registrierungsformulars (Submit, Klick auf den Button, oder Navigation nach Eingabe) merkt sich der Hintergrund Benutzer und Passwort für diesen Tab (nur im Speicher, 2 Minuten).
- Passt kein Eintrag: Dialog „Speichern?“ (Titel aus dem Host, Vault-Auswahl: alle Vaults mit Schreibrecht, Standard das private), Anlegen als Login mit URL (`match` Standard).
- Passt ein Eintrag mit gleichem Benutzer, aber anderem Passwort: Dialog „Aktualisieren?“ (alte Version landet im Verlauf wie beim Bearbeiten in der Web-App, `If-Match`).
- „Nie für diese Seite“: legt eine Ausnahme in den Einstellungen der Extension an (lokal, pro Host).
- Gesperrte Org (`WC-SUS`) oder Grenze (`WC-LIM`): klare Meldung im Dialog.

- [ ] **Step 1: Tests (RED, Playwright):** speichern nach Login, aktualisieren nach Passwortwechsel (Verlauf hat die alte Version), Konflikt `409` bei gleichzeitiger Änderung → neu laden und nachfragen, „Nie“, kein Dialog bei unverändertem Passwort, kein Dialog für fremde iframes, `WC-SUS`-Meldung.
- [ ] **Step 2–4:** umsetzen und prüfen.
- [ ] **Step 5: Commit** `offer to save and update logins from the browser extension`

### Task 10: Generator im Passwortfeld

**Files:** Inline-Menü (T8) für Registrierungs- und Neues-Passwort-Felder, `@wirevault/ui`-Generator, Speichern (T9).

**Verhalten:** In erkannten Registrierungs- und Neues-Passwort-Feldern bietet das Menü „Sicheres Passwort erzeugen“ an (Einstellungen wie der Generator der Web-App, Standard 20 Zeichen). Auswahl füllt beide Passwortfelder und merkt das Passwort für den Speichern-Dialog vor, damit es nach dem Absenden sicher im Vault landet.

- [ ] **Step 1: Tests (RED, Playwright):** Registrierungsformular mit zwei Feldern, Generator füllt beide gleich, danach Speichern-Dialog mit genau diesem Passwort; Passwort-ändern-Formular füllt nur das neue Feld.
- [ ] **Step 2–4:** umsetzen und prüfen.
- [ ] **Step 5: Commit** `generate passwords in registration fields`

### Task 11: Passkeys speichern und nutzen

**Files:** `entrypoints/passkey-main.content.ts`, `passkey-relay.content.ts`, `utils/webauthn.ts`, `utils/cbor.ts` (aus dem Spike), Hintergrund, Dialog „Passkey speichern?“ / „Mit Passkey anmelden?“ im Shadow DOM.

**Verhalten:**

- Alle Must-fixes aus `docs/spikes/passkeys.md`: Herkunft aus `sender.origin`/`sender.url`, `rpId` muss die Herkunft selbst oder ein registrierbares Suffix davon sein (nie ein öffentliches Suffix); jede Weiterleitung mit `catch`; Fehler als `DOMException` mit richtigem Namen; `pubKeyCredParams` (nur `-7`, sonst an den Browser), `excludeCredentials` (vorhandener Passkey → `InvalidStateError`), `signal` (Abbruch → `AbortError`), `toJSON()`, `getClientExtensionResults()`; iframes: nur gleiche Herkunft wie die oberste Seite (sonst Browser).
- `create`: Dialog „Passkey in WireVault speichern?“ mit Eintragsauswahl (passender Login-Eintrag zur Seite oder neuer), Ablehnen → Aufruf geht an den Browser. Der Schlüssel entsteht in der Extension (WebCrypto ES256, exportiert als PKCS#8) und wird als `passkey`-Feld gespeichert, bevor die Seite die Antwort bekommt.
- `get`: passende Passkeys zur `rpId` (und `allowCredentials`); einer → Dialog „Anmelden als …?“, mehrere → Auswahl; signiert mit dem Schlüssel aus dem Eintrag; `signCount` wird hochgezählt und gespeichert (scheitert das Speichern, z. B. bei `WC-SUS`, bleibt die Anmeldung gültig und der Zähler wird beim nächsten Sync nachgetragen; Hinweis im Protokoll der Extension).
- Gesperrt oder kein passender Passkey: an den Browser. `mediation: 'conditional'`: in Phase 3 an den Browser (Spike-Empfehlung).
- Einstellung „Passkeys mit WireVault“ (Standard an), pro Seite abschaltbar.

- [ ] **Step 1: Tests (RED):**
    - Playwright gegen die RP aus dem Spike (`apps/extension/e2e/rp/`): speichern, anmelden zweimal (Zähler wächst), Ablehnen → Browser, gesperrt → Browser, `excludeCredentials` → `InvalidStateError`, Abbruch über `signal`.
    - Review Focus 5: Seite unter `evil.test` fragt `rpId: "bank.example"` → `NotAllowedError`, keine Signatur, keine Nachricht an den Hintergrund mit fremder Herkunft akzeptiert.
    - vitest: Herkunftsprüfung, Fehlerobjekte, CBOR.
- [ ] **Step 2–4:** umsetzen und prüfen.
- [ ] **Step 5: Commit** `store and use passkeys in the browser extension`

### Task 12: Pakete und Release-Prozess

**Files:** `apps/extension/wxt.config.ts` (Name, Icons, Beschreibung, Version aus `scripts/version.mjs`, endgültige Berechtigungen, Firefox-`data_collection_permissions`), `scripts/version.mjs` (Extension mit aufnehmen, falls nicht schon), `scripts/extension-zip.mjs` (neu: baut Chrome/Edge- und Firefox-Paket und die Quell-Zip für die Firefox-Prüfung), `docs/releasing.md` (Abschnitt Extension: Bauen, Prüfen, Hochladen in Chrome Web Store, Edge Add-ons, Firefox Add-ons; Store-Texte und Datenschutzangaben), `apps/extension/README.md` o. ä. für Self-Hoster (Server-Adresse eintragen).

- [ ] **Step 1:** Pakete bauen (`npm run zip -w @wirevault/extension`), Firefox-Paket mit `web-ext lint` prüfen (keine Fehler), Manifest-Berechtigungen gegen die Global Constraints prüfen.
- [ ] **Step 2: Commit** `package the browser extension for the stores`

### Task 13: E2E, Doku, Gesamtlauf

**Files:** `apps/extension/e2e/*` (Konfiguration mit Server und Web wie `apps/web/playwright.config.ts`, Chromium mit geladener Extension wie im Spike), `docs/CLIENT.md` (Extension-Sitzung, Übergabe, `match`, `passkey`), `docs/wirecloud.md` (Extension im WireCloud-Modus: Verbinden über die Web-App, 12-Stunden-Grenze), `docs/spikes/passkeys.md` (Stand), `BAUPLAN.md` (v0.20: Status Phase 3, 4 „Browser-Extension“ mit den Entscheidungen dieses Plans, 10.1: der Client `wirevault-extension` in WireCloud ist nicht nötig), `CHANGELOG.md`, `README.md`.

- [ ] **Step 1: E2E-Gesamtablauf:** verbinden über die Web-App, entsperren, auf einer Testseite ausfüllen, speichern, Generator, Passkey registrieren und anmelden, sperren. Dazu ein Lauf im WireCloud-Modus gegen den nachgebauten WireCloud (Verbinden über die WireCloud-Anmeldung).
- [ ] **Step 2: Handtest-Checkliste** für Firefox und Edge in `docs/spikes/extension.md` (ausfüllen, speichern, Passkeys, Shadow DOM), weil Playwright dort keine Extension lädt. Ergebnisse trägt der Nutzer ein.
- [ ] **Step 3: Doku schreiben** (nur, was der Code tut).
- [ ] **Step 4: Gesamtlauf, strikt nacheinander:** Rust, WASM, Server Unit und Int, `packages/client`, `packages/ui`, Web, Extension (vitest), Builds (Server, Web, CLI, Extension für Chrome und Firefox), Haupt-E2E (beide Browser), WireCloud-E2E, Extension-E2E, Smoke-Image, Format, Lint, Typecheck.
- [ ] **Step 5: Commit** `check the browser extension end to end and document it`

---

## Merkliste

Die offenen Kleinigkeiten aus 2e und 2e2 stehen im Projektgedächtnis (`parked-minors-after-2e`) und werden erledigt, wenn ein Task die Stelle ohnehin anfasst. Darunter die offene Entscheidung zur Höchstdauer von „nur lesen“, wenn WireCloud eine Firma mit beendeter Buchung löscht.

Neu durch diesen Plan:

- Vor der Veröffentlichung des Repos: CI baut die Extension-Pakete (Workflow), dazu der CLI-Build-Schritt aus der Merkliste von 2d.
- Firefox- und Edge-Handtests (T13) vor einem Store-Upload.
