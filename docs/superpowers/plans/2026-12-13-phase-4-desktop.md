# WireVault Phase 4 (Desktop-App) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eine Desktop-App (Tauri 2) für Windows, Linux und macOS: über die Web-App verbinden, entsperren, Vault lesen und bearbeiten, offline lesen und offline bearbeiten mit Zusammenführen auf Feldebene, Auto-Lock mit Systemsperre, Auto-Update, SSH-Agent mit Freigabe pro Key und Host, lokaler Socket für CLI und WireTerm, gemeinsames Entsperren mit der Browser-Extension und Entsperren per Windows Hello (BAUPLAN Phase 4, D4, D29, D30, 3 „Desktop-Integration“, 6.5, 6.6).

**Architecture:**

- **Oberfläche wie Web, Rust für Systemnahes** (deine Wahl):
    - Die App zeigt dieselbe Vue-Oberfläche wie die Web-App. Sie nutzt `packages/client` (Sync, Schlüsselkette, Bearbeiten) und `packages/ui`, und der Krypto-Kern läuft als `core-wasm` im Worker der WebView, wie im Web.
    - Seiten der Web-App werden per Vite-Alias aus `apps/web/src` eingebunden, nicht kopiert. Wo eine Seite etwas Plattformabhängiges tut (Abmelden, „in der Web-App öffnen“), bekommt sie es über eine kleine Host-Schnittstelle (`provide`/`inject`), die Web-App behält ihr Verhalten.
    - Das Rust-Backend macht nur, was die WebView nicht kann: Sitzungstoken im OS-Schlüsselspeicher, Rückruf-Server auf `127.0.0.1`, Leerlauf und Systemsperre, Tray, Updater, SSH-Agent (signiert nativ mit `crates/core`), lokaler Socket, Native Messaging, Windows Hello.
    - API-Aufrufe gehen über `@tauri-apps/plugin-http` (Rust-`fetch`), übergeben an `createClient({ fetch })`. Damit braucht der Server kein CORS.
- **Anmeldung über die Web-App** (deine Wahl):
    - Die App öffnet einen Rückruf-Server auf `127.0.0.1:<zufälliger Port>` und dann den System-Browser auf `/connect-desktop` der WireVault-Web-App, mit `port`, `state` und einer PKCE-`challenge`.
    - Dort meldet man sich wie gewohnt an, lokal oder über WireCloud, und bestätigt „Desktop-App verbinden“. Die Web-App lässt den Server einen Einmal-Code anlegen und leitet auf `http://127.0.0.1:<port>/callback?code=…&state=…`.
    - Die App tauscht Code und `verifier` gegen eine **eigene Sitzung** (Bearer, wie die Extension), sichtbar und beendbar in der Sitzungsliste. Das Token steht nie in einer URL.
    - Keine Änderung an WireCloud: Ein Client `wirevault-desktop` dort ist nicht nötig (korrigiert BAUPLAN 10.1).
- **Offline:** Die Offline-Kopie (Chiffrat vom Server) liegt wie bei der Extension in der IndexedDB der WebView. Änderungen ohne Verbindung landen versiegelt in einer Warteschlange und gehen beim nächsten Online-Sein an den Server. Bei `409` führt das vorhandene Zusammenführen des Kerns (`item/merge.rs`) die Fassungen zusammen.
- **Bauen und Testen** (deine Wahl): Automatische Builds und E2E-Tests unter Linux in einem eigenen Container (`.docker/desktop`: WebKitGTK, Xvfb, `tauri-driver`, Secret Service). Windows baue und klicke ich am Ende einmal über einen Windows-Checkout. macOS baut nur die CI.

**Tech Stack:** wie bisher. Neu: Tauri 2 (`tauri`, `tauri-build`) mit den Plugins `http`, `opener`, `updater`, `process`, `single-instance`; `keyring` (wie WireTerm), `tokio`, `zbus` nur unter Linux (logind), `windows` nur unter Windows (Windows Hello, Named Pipes, WTS). E2E über `tauri-driver` mit WebdriverIO (Tauri-Doku), in T1 bestätigt.

**Spec:**

- [BAUPLAN.md](../../../BAUPLAN.md) v0.21: D4, D11, D16, D24, D29, D30, D34; Abschnitt 3 („Desktop-Integration“, „Extension und Desktop“), 5 („Desktop“), 6.5, 6.6, 8.x (SSH-Agent, Auto-Lock), 11.2, 11.4, 12 Phase 4, 14
- Die Global Constraints der Pläne 0 bis Aufräumen, das Protokoll in [docs/CLIENT.md](../../CLIENT.md), WireCloud-Modus in [docs/wirecloud.md](../../wirecloud.md)
- Deine Antworten vom 2026-12-13: ein großer Plan; Anmeldung über die Web-App; Oberfläche wie Web, Rust für Systemnahes; Linux im Container, Windows von Hand.
- Vorlage für Aufbau und Muster: der WireTerm-Client unter `C:\Projekte\Wirecore\WireTerm\WireTerm` (`src-tauri/src/cloud/wirecloud.rs` für den Rückruf-Server, `cloud/idle.rs`, `tauri.conf.json`, Updater, `keyring`). Nur lesen, nichts dort ändern.

**Nicht in Phase 4:**

- Die volle CLI (`wirevault read`, `run`, `inject`), MCP und die WireTerm-Seite der Anbindung (Phase 5). Phase 4 baut den Socket und sein Protokoll, getestet mit einem Testclient.
- Auto-Type, Mobile, Entsperren per FIDO2, Touch ID unter macOS (später; macOS entsperrt mit dem Master-Passwort).
- Registrieren, Login-2FA einrichten, Passkeys fürs Konto, Kontowiederherstellung und Instanz-Verwaltung in der App: Das bleibt in der Web-App, die App öffnet sie im Browser.
- Code-Signing (D24) und das Veröffentlichen von Releases.

## Global Constraints

Alle Global Constraints aus Phase 0 bis zum Aufräumplan gelten weiter (siehe [Phase-3-Plan](2026-12-11-phase-3-browser-extension.md) und [Aufräumplan](2026-12-12-aufraeumen.md)). Dazu gehören: Docker-only im WSL, Node 26, Prettier, LF, englische Kommentare und Doku (BAUPLAN deutsch, UI-Texte mit „du“), Zero-Knowledge, Fehlercodes, `git commit -s` ohne Attribution-Zeilen, wenig RAM (Agents einzeln, schwere Schritte nacheinander und im Vordergrund, `CARGO_BUILD_JOBS=4`, nie `vitest -w`, Playwright `workers: 1`, nie Cargo-Build, Docker-Build und E2E gleichzeitig), nie Playwright oder `prisma migrate reset` gegen die Dev-Datenbank, nichts veröffentlichen und nichts pushen ohne Freigabe, CI-Jobs behalten `if: ${{ !github.event.repository.private }}`, `crates/core` plattformneutral mit Testvektoren, keine Änderung an `../WireCloud` und am WireTerm-Repo.

Neu:

- **Web und Extension unverändert:** Jede bestehende Suite (Unit, Integration, alle E2E-Suiten) bleibt grün. Änderungen an `apps/web` nur für `/connect-desktop` und die Host-Schnittstelle; ihr Web-Verhalten ist gleich.
- **Ort und Namen:**
    - App unter `apps/desktop` (npm-Workspace `@wirevault/desktop`), Rust-Crate `apps/desktop/src-tauri` (Paket `wirevault-desktop`, Mitglied im Cargo-Workspace).
    - `productName` `WireVault`, `identifier` `com.wirecore.wirevault`, Version wie alle Teile (D16; `scripts/version.mjs` zieht `apps/desktop`, `tauri.conf.json` und die Crate mit).
    - Protokoll-Typen von Socket und Native Messaging in einer neuen, plattformneutralen Crate `crates/desktop-ipc` (später nutzt sie die CLI).
- **Desktop-Sitzung (Server):**
    - `POST /api/v1/desktop/codes` braucht eine frische Cookie-Sitzung (`requireFreshUser`). Body `{ challenge }`, base64url ohne Padding, genau 43 Zeichen (SHA-256 des `verifier`). Antwort `201 { code }`: 32 Zufallsbytes base64url. Gespeichert wird nur der SHA-256-Hash. Gültig 60 s, einmal nutzbar.
    - `POST /api/v1/desktop/sessions` ohne Anmeldung, höchstens 10 pro Minute und Adresse. Body `{ code, verifier }`, `verifier` 43 bis 128 Zeichen aus `[A-Za-z0-9-._~]`. Antwort `201 { token, sessionId, userId }`, das Token in der signierten Form des Plugins `bearer`.
    - Ein unbekannter, abgelaufener oder schon genutzter Code oder ein falscher `verifier` gibt `400 DC-CODE`, ohne Unterschied. Der Code ist danach in jedem Fall verbraucht.
    - Desktop-Sitzungen tragen einen `userAgent`, der mit `WireVault desktop` beginnt. Höchstens 10 je Konto, die älteste endet bei einer neuen. Sie zählen nie als frisch.
    - Im WireCloud-Modus gilt die 12-Stunden-Grenze. Audit `session.desktop.create`.
- **Verbinden (Web):**
    - `/connect-desktop?port=<1024–65535>&state=<22–64 Zeichen base64url>&challenge=<43 Zeichen base64url>`. Ungültige Parameter zeigen einen Fehler und leiten nie weiter.
    - Die Seite braucht eine Anmeldung, aber kein Entsperren. Ist die Anmeldung nicht frisch, fragt sie wie `/connect-extension` nach.
    - Weitergeleitet wird erst nach einem Klick auf „Desktop-App verbinden“, und nur auf `http://127.0.0.1:<port>/callback?code=<code>&state=<state>`.
- **Rückruf-Server (App):** nur `127.0.0.1`, zufälliger Port, höchstens 5 Minuten offen, nur `GET /callback` mit `Host: 127.0.0.1:<port>` und passendem `state`, danach geschlossen. Muster: `parse_callback` aus WireTerm.
- **Token-Ablage:**
    - Das Sitzungstoken liegt im OS-Schlüsselspeicher (`keyring`): Dienst `com.wirecore.wirevault`, Konto `session:<Server-Herkunft>`.
    - Gibt es keinen Schlüsselspeicher, wird nichts gespeichert. Die App verbindet dann bei jedem Start neu und sagt das.
    - Nie im Klartext auf der Platte, nie in `localStorage`.
- **Konto-Bindung:** Offline-Kopie, Warteschlange, SSH-Agent-Freigaben, Socket-Freigaben, Kopplung mit der Extension und Windows-Hello-Wrap gehören immer zu `{ Server-Herkunft, userId }`. Verbindet man ein anderes Konto, sieht es nichts davon.
- **Offline-Bearbeitung:**
    - Nur Desktop (`createClient({ offlineEdits: true })`). Web und Extension bearbeiten weiter nur online.
    - Die Warteschlange liegt in der IndexedDB der WebView. Ein Eintrag ist der API-Aufruf, wie er online gesendet worden wäre: versiegelter Inhalt, Client-ID und `base`-Revision. Nichts im Klartext.
    - Abgearbeitet wird der Reihe nach. Bei `409` wird mit `crypto.mergeItems` zusammengeführt und neu gespeichert, wie online. Konflikte zeigt der Eintrag danach an.
    - Ein `401` leert die Warteschlange **nicht**. Sie bleibt bis zum nächsten Verbinden desselben Kontos.
- **Auto-Lock:**
    - Standard 15 Minuten, einstellbar 1 bis 240 oder „nur beim Beenden“, wie in der Extension.
    - Gemessen wird die Leerlaufzeit des Systems, wo das OS sie liefert (Windows `GetLastInputInfo`), sonst die Aktivität in der App.
    - Sperrt sofort bei Systemsperre und Ruhezustand: Windows `WTS_SESSION_LOCK`, Linux logind `Lock` und `PrepareForSleep`. Kopierte Geheimnisse verlassen die Zwischenablage nach 30 s.
- **Fenster und Tray:** eine Instanz (`single-instance`; ein zweiter Start holt das Fenster nach vorn). Schließen versteckt ins Tray, solange SSH-Agent oder Socket an sind. Tray-Menü „Öffnen“, „Sperren“, „Beenden“.
- **SSH-Agent:**
    - Aus, bis man ihn in den Einstellungen einschaltet. Er läuft nur, solange die App läuft.
    - Adressen: Linux `$XDG_RUNTIME_DIR/wirevault/ssh-agent.sock` (sonst `~/.wirevault/ssh-agent.sock`), macOS `~/.wirevault/ssh-agent.sock`. Ordner `0700`, Socket `0600`. Windows Named Pipe `\\.\pipe\wirevault-ssh-agent`, Zugriff nur für den eigenen Nutzer.
    - Protokoll nach draft-miller-ssh-agent: `REQUEST_IDENTITIES` (11 → 12), `SIGN_REQUEST` (13 → 14) mit den Flags `SSH_AGENT_RSA_SHA2_256` (2) und `_512` (4), Erweiterung `session-bind@openssh.com` (27; Host-Schlüssel je Verbindung gemerkt). Alles andere beantwortet er mit `FAILURE` (5). Nachrichten höchstens 256 KiB.
    - Angeboten werden nur Einträge mit einem `sshKey`-Feld samt privatem Schlüssel, die man pro Gerät mit „Im SSH-Agent anbieten“ freigegeben hat. Gespeichert ist das lokal, nicht im Eintrag. Gesperrt bietet er nichts an und bittet beim Signieren um Entsperren (höchstens 60 s, sonst Ablehnung).
    - Jede Signatur braucht eine Freigabe. Der Dialog zeigt Eintrag, Fingerprint, Prozess (Name, PID, Pfad) und Host (Fingerprint des Host-Schlüssels aus `session-bind`, dazu der Name, falls man ihn zugeordnet hat).
    - Freigabe „Einmal“, „Bis zum Sperren“, „Immer für diesen Host“ (lokal gespeichert) oder „Ablehnen“. Nach 60 s ohne Antwort gilt sie als abgelehnt.
    - Mehrere Anfragen warten nacheinander auf einen Dialog. Der private Schlüssel geht nur für die Dauer der Signatur an Rust und wird danach überschrieben (`zeroize`).
- **Lokaler Socket (Desktop-Integration):**
    - Adressen: Linux `$XDG_RUNTIME_DIR/wirevault/desktop.sock` (sonst `~/.wirevault/desktop.sock`), macOS `~/.wirevault/desktop.sock`, Windows `\\.\pipe\wirevault-desktop`. Rechte wie beim Agent.
    - Zeilenweise JSON, höchstens 64 KiB je Zeile, Version 1. Anfragen `{ "v": 1, "id": <n>, "op": … }`.
        - `hello { client }` → `{ server, userId, unlocked }`
        - `list` → Verweise `{ vaultId, itemId, title, fields: [{ id, label, type }] }` ohne Werte
        - `read { itemId, fieldId }` → `{ value }`
    - Fehler `{ ok: false, error: "locked" | "denied" | "not_found" | "bad_request" | "unsupported" }`.
    - `list` und `read` brauchen eine Freigabe je Client-Prozess: „Einmal“, „Bis zum Sperren“, „Ablehnen“. Der Dialog zeigt den Prozess (Name, PID, Pfad aus den Peer-Daten) und bei `read` Eintrag und Feld.
- **Gemeinsames Entsperren mit der Extension (Native Messaging):**
    - Host-Name `com.wirecore.wirevault`. Der Host ist die App selbst, gestartet mit dem Argument, das der Browser übergibt. Sie reicht stdio an den lokalen Socket weiter (`op: "extension.*"`) und startet dabei keine zweite Oberfläche.
    - Die App trägt die Host-Manifeste für Chrome, Edge und Firefox ein (Windows: Registry `HKCU`, Linux: die Manifest-Ordner der Browser, macOS: `~/Library/Application Support/…`). Erlaubt sind nur die konfigurierten Extension-IDs.
    - Kopplung einmal je Extension: Beide zeigen denselben sechsstelligen Code, man bestätigt in der App. Danach kennen beide den öffentlichen X25519-Schlüssel des anderen.
    - Entsperren: Die gesperrte Extension fragt. Die entsperrte App gibt nach Freigabe (Einstellung „Jedes Mal fragen“ oder „Gekoppelter Extension vertrauen“) den Kontoschlüssel, **authentisch versiegelt** an die Extension. Gebunden ist er an `{ Server-Herkunft, userId, Anfrage-Nonce }`; die Extension nimmt ihn nur für ihr eigenes Konto an.
    - Danach beweist die Extension den Schlüsselbesitz für ihre eigene Sitzung wie beim Entsperren mit Passwort. Sperrt die App, sperrt eine verbundene Extension mit.
    - Ohne App bleibt die Extension wie heute.
- **Windows Hello (nur Windows):**
    - Einschalten nur entsperrt und nach Eingabe des Master-Passworts.
    - Ein Schlüssel im Windows-Hello-Speicher (`KeyCredentialManager`, Name `WireVault <userId> <16 Hex-Zeichen von sha256(Server-Herkunft\nuserId)>`, damit zwei Server-Herkünfte nie denselben Schlüssel teilen) signiert die feste Challenge `wirevault-biometric-v1:<Server-Herkunft>:<userId>`.
    - Wrap-Schlüssel = HKDF-SHA256(Signatur, info `wirevault/biometric/v1`). Damit wird der Kontoschlüssel mit dem Kern versiegelt und in den App-Daten abgelegt.
    - Entsperren: Hello-Abfrage, signieren, entsiegeln, `vault.unlockWithKey`.
    - Der Wrap wird gelöscht bei: Ausschalten, Änderung des Master-Passworts, Erneuern des Kontoschlüssels, Trennen des Kontos und drei Fehlversuchen beim Entsiegeln.
    - Unter Linux und macOS wird die Option nicht angezeigt.
- **Auto-Update:** `tauri-plugin-updater` mit `latest.json` aus den GitHub-Releases, geprüft beim Start und über „Nach Updates suchen“, installiert erst nach Bestätigung. Ist kein Update-Schlüssel eingebaut (Entwicklung, E2E), ist der Updater aus. Der öffentliche Schlüssel kommt beim Release-Build per `--config` dazu; das Schlüsselpaar erzeugst du selbst (`docs/releasing.md`).
- **Tests:**
    - Rust-Teile mit `cargo test -p wirevault-desktop -p desktop-ipc` im Desktop-Container.
    - Die App-E2E laufen mit `tauri-driver` unter Xvfb im Compose-Profil `desktop`, eine Suite nach der anderen und gegen die E2E-Datenbank wie die Web-E2E (mit deren Suite-Sperre).
    - Plattformcode für Windows und macOS hat Unit-Tests über Traits; was Linux nicht ausführen kann, steht im Bericht als „nur gebaut“ oder „von Hand“.

## Review Focus

1. **Offline-Änderungen und Sitzungsende:** Ist die App offline, liegen Änderungen in der Warteschlange. Dann wird sie geschlossen, die Sitzung läuft ab (`401`), oder ein anderer Client ändert denselben Eintrag. Erwartung: Nichts geht verloren. Beim nächsten Verbinden desselben Kontos geht alles in Reihenfolge raus; Konflikte werden auf Feldebene zusammengeführt und angezeigt. Ein anderes Konto sieht die Warteschlange nicht. Test in T8 (Unit) und T17 (E2E).
2. **Viele SSH-Anfragen auf einmal und Anfragen im gesperrten Zustand:** `ssh` und `git` stellen mehrere Anfragen gleichzeitig, auch bei minimiertem oder gesperrtem Fenster. Erwartung: Dialoge kommen einer nach dem anderen, ohne Freigabe wird nie signiert, nach 60 s wird abgelehnt, und es gibt keinen Deadlock. Test in T12.
3. **Zweiter Start und abgestürzte Vorgänger:** Ein zweiter Start darf die Sockets nicht übernehmen. Eine liegengebliebene Socket-Datei nach einem Absturz wird beim Start entfernt, wenn niemand darauf hört. Eine fremde Datei an der Stelle wird nicht gelöscht, sondern gemeldet. Test in T4 und T13.
4. **Konto- und Serverwechsel:** Trennen und Verbinden eines anderen Kontos oder Servers. Erwartung: Offline-Kopie, Warteschlange, Agent- und Socket-Freigaben, Kopplung und Hello-Wrap des alten Kontos werden nicht genutzt und nicht angezeigt. Tests in T7, T8, T12, T14 und T15.
5. **Verbinden aus einer fremden Quelle:** Eine Webseite verlinkt auf `/connect-desktop` mit eigenem Port, oder ein lokaler Prozess öffnet sie. Erwartung: Ohne Klick der Person wird nicht weitergeleitet. Der Code nützt ohne den `verifier` der App nichts. Ein zweiter Rückruf, ein falscher `state` oder ein fremder `Host` wird abgelehnt. Tests in T2, T3 und T5.

---

### Task 1: Spike (Desktop unter Linux im Container, WebView-Grenzen)

**Files:** `docs/spikes/desktop.md`, `.docker/desktop/Dockerfile` (vorläufig), Wegwerf-Code unter `spikes/desktop/` (wird am Ende gelöscht)

Klärt mit Belegen und hält jede Antwort in `docs/spikes/desktop.md` fest:

1. **Build im Container:** Baut eine Tauri-2-App unter Linux (WebKitGTK 4.1) im Container mit `CARGO_BUILD_JOBS=4`? Wie viel Speicher braucht der Build, und wie lange dauert er? Mit einem eigenen `target`-Volume, damit der Dev-Container nicht neu baut.
2. **WASM im Worker:** Laufen `core-wasm` im Worker der WebView und Argon2id mit den Werten des Kerns? Welche CSP ist nötig?
3. **HTTP:** Erreicht `@tauri-apps/plugin-http` als `fetch` den Server im Compose-Netz mit Bearer-Token, und wie verhalten sich Fehler ohne Verbindung (für Offline)? Welche TLS-Variante zieht das Plugin? Vorgabe: rustls mit `ring`, kein aws-lc, wie in WireTerm.
4. **E2E:** Startet `tauri-driver` mit WebKitWebDriver unter Xvfb, und welcher Client steuert ihn (WebdriverIO nach Tauri-Doku oder schlanker)?
5. **Schlüsselspeicher im Container:** Funktioniert `keyring` mit einem Secret Service (gnome-keyring mit dbus) im Container?
6. **Tray und Single-Instance** unter Xvfb.
7. **Windows:** Baut derselbe Spike unter Windows (Checkout unter `C:\Projekte\Wirecore\WireVault`)? Das braucht Node 26 unter Windows. Fehlt Node 26, steht das im Bericht, und T17 übernimmt den Windows-Teil.

Stößt der Spike auf eine harte Grenze (etwa: WASM im Worker geht unter WebKitGTK nicht, oder der Build passt nicht in 6 GiB), hält die Umsetzung an, und der Controller fragt dich.

- [ ] Fragen 1–7 beantwortet, mit Befehlen und Messwerten
- [ ] Entscheidungen für T4 und T17 (Image, Driver, Testclient, TLS) im Dokument
- [ ] Spike-Code gelöscht, Dokument und Dockerfile committet

### Task 2: Server: Desktop-Sitzungen

**Files:** `apps/server/prisma/schema.prisma` (neues Modell `DesktopConnectCode`: `id`, `codeHash` unique, `challenge`, `userId`, `expiresAt`, `createdAt`), Migration, `apps/server/src/lib/extension.ts` → gemeinsame Erkennung der Client-Sitzungen (`isClientSession`, `DESKTOP_AGENT`), `src/services/DesktopSessionService.ts`, `src/routes/desktop.route.ts`, `src/services/AuthService.ts` (`requireFreshUser`), `ErrorCodes` (`DC-CODE`), Sitzungsliste (Kennzeichen „Desktop“), Tests unter `apps/server/test`

**Interfaces:**

- Produces: `POST /api/v1/desktop/codes`, `POST /api/v1/desktop/sessions` (Global Constraints), `DESKTOP_AGENT = 'WireVault desktop'`, `createClientSession(userId, request, kind: 'extension' | 'desktop')` (die Extension nutzt dieselbe Funktion, ihr Verhalten bleibt gleich).

- [ ] Integrationstests: Code nur mit frischer Sitzung; `challenge` mit falscher Länge oder falschen Zeichen → 400; Austausch mit richtigem `verifier` → 201 mit Token, das auf `/api/v1/sync` gilt; zweiter Austausch desselben Codes → 400 `DC-CODE`; falscher `verifier` → 400 `DC-CODE`, und der Code ist danach verbraucht; nach 60 s → 400 `DC-CODE`
- [ ] Integrationstests: elfte Desktop-Sitzung beendet die älteste und lässt Extension-Sitzungen in Ruhe; Desktop-Sitzung ist nie frisch (`403 AUTH_REAUTH_REQUIRED`); Audit `session.desktop.create`; WireCloud-Modus: 12-Stunden-Grenze gilt
- [ ] Rate-Limit auf dem Austausch (10/min) getestet; abgelaufene Codes werden beim Anlegen neuer aufgeräumt
- [ ] `docs/CLIENT.md`: Abschnitt „Desktop sessions“

### Task 3: Web: Seite „Desktop-App verbinden“ und Host-Schnittstelle

**Files:** `apps/web/src/views/ConnectDesktopView.vue`, Route `/connect-desktop` in `apps/web/src/router.ts`, `apps/web/src/host.ts` (Host-Schnittstelle mit Web-Standard), die Seiten, die heute selbst abmelden oder Kontoseiten öffnen (`SettingsView.vue`, `VaultView.vue`), Locales, Tests

**Interfaces:**

- Produces: `type AppHost = { kind: 'web' | 'desktop'; signOut(): Promise<void>; openWebApp(path: string): void }`, bereitgestellt per `provide('appHost', …)`. Die Web-App liefert das heutige Verhalten, Desktop (T6) sein eigenes.

- [ ] Unit-Tests: ungültige `port`/`state`/`challenge` zeigen einen Fehler und leiten nicht weiter; ohne Anmeldung zur Anmeldung und zurück (`returnTo` mit den Parametern); nicht frisch → Nachfrage; Klick → Code und Weiterleitung genau auf `http://127.0.0.1:<port>/callback?code=…&state=…`; ohne Klick keine Weiterleitung
- [ ] Bestehende Web-Suiten unverändert grün (Host-Schnittstelle ohne Verhaltensänderung)

### Task 4: App-Gerüst (Tauri, Fenster, Tray, eine Instanz, Container)

**Files:** `apps/desktop/{package.json,vite.config.ts,index.html,src/main.ts,src/App.vue}`, `apps/desktop/src-tauri/{Cargo.toml,build.rs,tauri.conf.json,capabilities/default.json,src/main.rs,src/lib.rs,src/tray.rs,icons/}`, `Cargo.toml` (Workspace-Mitglied), `.docker/desktop/Dockerfile`, `docker-compose.yml` (Profil `desktop`, eigenes `target`-Volume, `mem_limit` nach Spike), `scripts/version.mjs`, Platzhalter-Icons (`tauri icon` aus einer einfachen SVG; echte Icons stehen aus, wie bei der Extension)

**Interfaces:**

- Produces: Tauri-Befehle und -Ereignisse in `src-tauri/src/lib.rs` mit festen Namen, die spätere Tasks erweitern; `main.ts` erstellt den Client mit `createClient({ baseUrl, auth: bearer, fetch, … })` und bindet Seiten aus `apps/web/src` per Alias `@web` ein.

- [ ] App startet im Container unter Xvfb, zeigt eine leere Startseite mit WireLayer; `vite build` und `tauri build --debug` laufen
- [ ] Single-Instance: zweiter Start holt das Fenster nach vorn und beendet sich; Tray mit „Öffnen“, „Sperren“, „Beenden“; Schließen versteckt ins Tray nur, wenn Agent oder Socket an sind
- [ ] CSP der WebView eng gesetzt (kein `unsafe-inline` für Skripte; `wasm-unsafe-eval` wie im Spike nötig), Capabilities nur für die genutzten Plugins
- [ ] `scripts/version.mjs` und sein Test kennen die neuen Dateien

### Task 5: Verbinden, Token-Ablage, Trennen

**Files:** `apps/desktop/src-tauri/src/connect.rs` (Rückruf-Server, PKCE), `src-tauri/src/secrets.rs` (`keyring`), `apps/desktop/src/views/ConnectView.vue` (Server-Adresse, „Im Browser verbinden“), `apps/desktop/src/session.ts`, Tests

**Interfaces:**

- Consumes: T2 und T3.
- Produces: Befehle `connect_start(server) -> { port, state, challenge }`, `connect_wait() -> { code }`, `session_token() -> Option<String>`, `session_store(token)`, `session_forget()`.

- [ ] Rust-Tests (aus WireTerm übernommenes Muster): nur `GET /callback`; falscher `Host`, falscher `state`, falscher Pfad, zweiter Rückruf → abgelehnt; Port nur auf `127.0.0.1`; Zeitlimit 5 Minuten
- [ ] Ablauf: Server-Adresse prüfen (`https`, oder `http` nur für `localhost`/`127.0.0.1`/private Adressen mit Warnung wie die CLI), Browser öffnen, Code tauschen, Token in den Schlüsselspeicher, danach Entsperren
- [ ] Ohne Schlüsselspeicher: kein Speichern, Hinweis, Verbinden bei jedem Start
- [ ] Trennen: Sitzung am Server beenden (`DELETE /api/v1/sessions/:id`), Token und alles Kontogebundene dieses Kontos lokal löschen (Offline-Kopie, Warteschlange nur nach Rückfrage, wenn sie nicht leer ist)

### Task 6: Seiten der App (Entsperren, Vault, Bericht, Orgs, Einstellungen)

**Files:** `apps/desktop/src/router.ts`, `apps/desktop/src/host.ts`, `apps/desktop/src/views/{SettingsView.vue,LockedView.vue}`, Einbindung von `UnlockView`, `VaultView`, `HealthView`, `OrgsView`, `OrgView`, `TransferView` aus `@web`, Locales, Tests

- [ ] Entsperren mit Master-Passwort und Schlüsselbeweis für die eigene Sitzung wie die Extension; die Seiten, die eine frische Cookie-Sitzung brauchen (Master-Passwort ändern, Kontoschlüssel erneuern, Recovery-Codes, Login-2FA, Konto), öffnen die Web-App im Browser über `openWebApp`
- [ ] Einstellungen der App: Server und Konto, Trennen, Auto-Lock, Schließen ins Tray, SSH-Agent (T12), Socket (T13), Extension (T14), Windows Hello (T15), Updates (T10)
- [ ] Unit-Tests für Router und Host (`openWebApp` öffnet die richtige Adresse); jede eingebundene Web-Seite rendert in der App ohne Cookie-Aufruf (`/api/auth/*` wird nie gerufen)

### Task 7: Offline-Kopie

**Files:** `apps/extension/utils/offline.ts` → `packages/client/src/lib/offlineCache.ts` (mit Speicher-Adapter; die Extension nutzt es danach von dort, ihr Verhalten bleibt gleich), `apps/desktop/src/offline.ts`, Hinweis „Offline“ in der App, Tests

- [ ] Die Tests der Extension ziehen mit um, ohne Inhalt zu ändern; Extension-Suiten grün
- [ ] Desktop: Kopie je `{ Server-Herkunft, userId }`; ohne Verbindung öffnet und liest die App das Vault; ein anderes Konto sieht die Kopie nicht
- [ ] Ein `401` leert die Kopie wie in der Extension, aber nicht die Warteschlange (T8)

### Task 8: Offline-Bearbeitung mit Zusammenführen

**Files:** `packages/client/src/lib/pendingQueue.ts`, `packages/client/src/stores/items.ts` (Schreiben über die Warteschlange, wenn `offlineEdits` an und offline), `packages/client/src/index.ts` (`offlineEdits` in `ClientConfig`), Anzeige der wartenden Änderungen in der App, Tests

**Interfaces:**

- Produces: `createClient({ offlineEdits?: boolean, pendingStore?: … })`; `useItemsStore().pending` (Anzahl und Liste); `flushPending()` beim Online-Werden und beim Start.

- [ ] Unit-Tests: Anlegen, Ändern, Löschen offline → in der Warteschlange versiegelt (kein Klartext, nur der API-Body); Online-Werden → der Reihe nach gesendet; `409` → `mergeItems`, neu gespeichert, Konflikte am Eintrag sichtbar; zweiter `409` hintereinander → Eintrag bleibt in der Warteschlange mit Fehler, die übrigen gehen weiter
- [ ] Unit-Tests: ein `401` leert die Warteschlange nicht; ein anderes Konto sieht sie nicht; offline angelegter Eintrag, der offline geändert und gelöscht wird, schickt am Ende nichts oder nur das Löschen (keine Waisen); Schreiben in ein nur lesbares Vault (`WC-SUS`, Rolle `read`) wird schon offline abgelehnt, wie online
- [ ] Web und Extension: `offlineEdits` aus, Verhalten unverändert, Suiten grün

### Task 9: Auto-Lock, Systemsperre, Zwischenablage

**Files:** `apps/desktop/src-tauri/src/idle.rs` (nach WireTerm), `src-tauri/src/lockwatch.rs` (Windows WTS, Linux logind über `zbus`), Anbindung an `vault.lock`, Tests

- [ ] Rust-Tests über einen Trait für die Systemquelle: Leerlauf über der Grenze → Sperren; Systemsperre und Ruhezustand → sofort Sperren; ohne Systemquelle zählt die Aktivität in der App
- [ ] Linux im Container: logind-Signal über dbus ausgelöst → App sperrt (Test im Desktop-Container); Windows-Teil gebaut, von Hand geprüft in T17
- [ ] Zwischenablage: Geheimnis nach 30 s entfernt, nur wenn sie noch denselben Wert hat

### Task 10: Auto-Update

**Files:** `apps/desktop/src-tauri/src/update.rs`, Plugins `updater` und `process`, Einstellungen „Nach Updates suchen“, `docs/releasing.md` (Schlüsselpaar erzeugen, Secrets, `latest.json`)

- [ ] Ohne eingebauten Schlüssel ist der Updater aus, und die Einstellung sagt das; mit Schlüssel prüft die App beim Start und auf Knopfdruck und installiert erst nach Bestätigung
- [ ] Test gegen ein lokales `latest.json` im Container (signiert mit einem Test-Schlüssel, der nur im Test liegt): neue Version erkannt, falsche Signatur abgelehnt

### Task 11: Kern: Signieren für den SSH-Agent

**Files:** `crates/core/src/ssh/agent.rs`, `crates/core/src/ssh/mod.rs`, Testvektoren unter `crates/core/tests/` (und `vectors/`, wie bisher üblich)

**Interfaces:**

- Produces: `pub fn agent_public_blob(public_openssh: &str) -> Result<Vec<u8>, SshError>`, `pub fn agent_sign(private_openssh: &str, data: &[u8], flags: u32) -> Result<Vec<u8>, SshError>` (Signatur-Blob nach RFC 4253/5656/8332; RSA: Flag 4 → `rsa-sha2-512`, 2 → `rsa-sha2-256`, sonst `ssh-rsa`), `pub fn host_key_fingerprint(blob: &[u8]) -> String` (SHA256, Format wie `ssh-keygen -l`).

- [ ] Testvektoren für Ed25519, RSA (alle drei Varianten), ECDSA P-256/P-384/P-521; jede Signatur von `ssh-keygen -Y check-novalidate` bzw. der Gegenprüfung im Test angenommen; verschlüsselte oder fehlende private Schlüssel → Fehler, kein Panik
- [ ] Kern bleibt plattformneutral (kein `std::fs`, keine Sockets); WASM-Build unverändert grün

### Task 12: SSH-Agent in der App

**Files:** `apps/desktop/src-tauri/src/agent/{mod.rs,protocol.rs,listener.rs,peer.rs,approvals.rs}`, `apps/desktop/src/agent/{AgentApproval.vue,agentStore.ts}`, Einstellungen (Ein/Aus, angebotene Schlüssel, Host-Namen zuordnen, gespeicherte Freigaben löschen), Tests

**Interfaces:**

- Consumes: T11 (über die Crate `crates/core` nativ).
- Produces: Ereignis `agent://request { requestId, itemId, fieldId, process, host }`; Befehle `agent_offer(keys)`, `agent_answer(requestId, decision, privateKey?)`.

- [ ] Rust-Tests: Protokoll (Längen, unbekannte Nachrichten → `FAILURE`, 256 KiB Grenze, `session-bind` geparst); Socket-Rechte `0600`/Ordner `0700`; liegengebliebene Socket-Datei ohne Zuhörer wird ersetzt, eine fremde Datei nicht
- [ ] Rust-Tests (Review Focus 2): zehn gleichzeitige `SIGN_REQUEST` → ein Dialog nach dem anderen, keine Signatur ohne Freigabe, Zeitlimit 60 s → `FAILURE`; gesperrt → Bitte um Entsperren, danach weiter oder Ablehnung
- [ ] Container-Test mit echtem OpenSSH: `SSH_AUTH_SOCK=… ssh-add -L` listet nur freigegebene Schlüssel; `ssh-keygen -Y sign` über den Agent erzeugt eine Signatur, die `ssh-keygen -Y verify` annimmt (Freigabe im Test automatisch erteilt)
- [ ] Freigaben „Bis zum Sperren“ enden beim Sperren; „Immer für diesen Host“ gilt nur für genau den Fingerprint und nur für dieses Konto; Windows Named Pipe gebaut, von Hand geprüft in T17

### Task 13: Lokaler Socket und `crates/desktop-ipc`

**Files:** `crates/desktop-ipc/{Cargo.toml,src/lib.rs}` (Nachrichten, Rahmen, Fehler), `apps/desktop/src-tauri/src/ipc/{mod.rs,listener.rs,approvals.rs}`, `apps/desktop/src/ipc/IpcApproval.vue`, Testclient `crates/desktop-ipc/examples/client.rs`, `docs/CLIENT.md` (Abschnitt „Desktop socket“)

- [ ] Unit-Tests der Crate: Serialisierung aller Nachrichten, Zeile über 64 KiB → `bad_request`, unbekannte `op` → `unsupported`, `v` ≠ 1 → `unsupported`
- [ ] App-Tests: `hello` ohne Freigabe; `list` und `read` mit Freigabe je Prozess; „Bis zum Sperren“ endet beim Sperren; gesperrt → `locked`; nicht vorhandenes Feld → `not_found`; `list` liefert nie Werte
- [ ] Container-Test mit dem Testclient gegen die laufende App (Freigabe im Test automatisch); Rechte und liegengebliebene Dateien wie in T12

### Task 14: Gemeinsames Entsperren mit der Extension

**Files:** `apps/desktop/src-tauri/src/native_messaging/{mod.rs,manifests.rs,relay.rs}`, `apps/desktop/src-tauri/src/main.rs` (Host-Modus vor dem Tauri-Start, ohne Single-Instance und ohne Fenster), `apps/extension/utils/desktop.ts`, `apps/extension` Einstellungen („Mit der Desktop-App koppeln“, optionale Berechtigung `nativeMessaging`), `packages/client/src/stores/vault.ts` (`unlockWithKey(key)`, auch für T15), Kopplungsdialoge in App und Extension, `docs/CLIENT.md` („Native messaging“)

**Interfaces:**

- Produces: `vault.unlockWithKey(accountKey: Uint8Array)` (entsperrt wie `unlock`, inklusive Schlüsselbeweis, ohne Argon2id); Socket-Operationen `extension.pair`, `extension.unlock`, `extension.lock` (in `crates/desktop-ipc`).

- [ ] Unit-Tests: Kopplung nur nach Bestätigung mit gleichem Code; Entsperren nur für gekoppelte Extension, nur bei gleichem `{ Server-Herkunft, userId }`, nur mit frischer Nonce (Wiederholung abgelehnt); versiegelt mit dem Kern (authentisch), die Extension prüft den Absender
- [ ] Unit-Tests: App sperrt → verbundene Extension sperrt; ohne App oder ohne Kopplung verhält sich die Extension wie heute; die Host-Manifeste enthalten nur die konfigurierten IDs (Chrome-Store-ID kommt in die Release-Checkliste, für Entwicklung eine feste Test-ID per `key` im Dev-Manifest)
- [ ] Container-Test: Host-Modus über stdio mit dem Format von Native Messaging (4 Byte Länge, JSON) reicht an den Socket weiter; Extension-Suiten grün

### Task 15: Entsperren per Windows Hello

**Files:** `apps/desktop/src-tauri/src/biometric/{mod.rs,windows.rs}`, Einstellungen (nur Windows), Entsperr-Seite (Knopf „Mit Windows Hello entsperren“), Tests

- [ ] Rust-Tests über einen Trait für den Hello-Schlüssel: Ableitung des Wrap-Schlüssels (fester Testvektor), Versiegeln und Entsiegeln, gebunden an `{ Server-Herkunft, userId }`; Wrap gelöscht bei Ausschalten, Master-Passwort-Änderung, Erneuern des Kontoschlüssels, Trennen und drei Fehlversuchen
- [ ] Unter Linux ist die Option nicht sichtbar (Unit-Test); Windows-Teil gebaut und in T17 von Hand geprüft

### Task 16: CI, Release und Doku

**Files:** `.github/workflows/ci.yml` (Desktop-Job: Linux-Build und `cargo test`, Build-Prüfung für Windows und macOS; Pfadfilter), `.github/workflows/release.yml` (`tauri-action`: NSIS, deb, rpm, AppImage, DMG, `latest.json`, Secrets `TAURI_SIGNING_PRIVATE_KEY` und `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, Update-Schlüssel per `--config`), `docs/desktop.md` (Installieren, Verbinden, SSH-Agent mit `SSH_AUTH_SOCK` bzw. `IdentityAgent` und der Windows-Pipe, Socket, Extension koppeln, Windows Hello, unsignierte Builds nach D24), `docs/releasing.md`, `docs/CLIENT.md`, `BAUPLAN.md` (Status, 10.1 korrigiert: kein Client `wirevault-desktop` in WireCloud nötig), `CHANGELOG.md`

- [ ] Jeder neue Job hat `if: ${{ !github.event.repository.private }}`; Workflows mit `actionlint` im Container geprüft, falls verfügbar, sonst sorgfältig gelesen und im Bericht vermerkt
- [ ] Doku-Aussagen gegen den Code geprüft (Pfade, Namen, Grenzen)

### Task 17: E2E, Windows von Hand und Gesamtlauf

**Files:** `apps/desktop/e2e/` (WebdriverIO-Specs, Konfiguration, Helfer; Suite-Sperre der Web-E2E mitbenutzen), Compose-Profil `desktop` für den Lauf, Bericht mit Windows-Prüfung

- [ ] Desktop-E2E unter Xvfb: verbinden über `/connect-desktop` (Browser-Teil mit Playwright im E2E-Container oder direkter Aufruf der Seite, wie in T1 entschieden), entsperren, Eintrag lesen und ändern; Server weg → offline lesen und ändern, Server da → Änderungen gesendet, ein gleichzeitig online geänderter Eintrag zusammengeführt (Review Focus 1); sperren; trennen und anderes Konto verbinden sieht nichts vom alten (Review Focus 4)
- [ ] Desktop-E2E: SSH-Agent mit `ssh-add -L` und `ssh-keygen -Y sign` über die Oberfläche freigegeben; Socket-`read` mit Freigabe über die Oberfläche
- [ ] Windows: Checkout unter `C:\Projekte\Wirecore\WireVault` einrichten, App mit `tauri dev` bauen und über den WebView2-Debug-Port durchklicken (Muster: WireTerm-Client), dabei Verbinden, Entsperren, SSH-Agent mit Windows-OpenSSH über die Pipe, Systemsperre, Windows Hello so weit ohne Gerät möglich; Ergebnis als Tabelle im Bericht. Fehlt Node 26 unter Windows, steht das als offener Handtest im Bericht
- [ ] Gesamtlauf nacheinander: `cargo test --workspace`, Clippy, `npm test`, `test:int`, Typecheck, Format, Lint, alle Builds (inklusive Desktop im Container), Haupt-E2E in beiden Browsern, WireCloud-E2E, Extension-E2E normal und im WireCloud-Modus, Desktop-E2E

## Merkliste (nicht in Phase 4)

- Zurückgestellte Kleinigkeiten nach dem Aufräumplan: im Projektgedächtnis (`parked-minors-after-aufraeumen`). Was Code berührt, den Phase 4 ohnehin ändert (`offline.ts` der Extension, `autofill.content.ts:99-102`, `extension-sources.sh`), darf der jeweilige Task mitnehmen und im Bericht nennen.
- Touch ID unter macOS, Auto-Type, CLI-Seite des Sockets (Phase 5), WireTerm-Anbindung, Code-Signing, echte App-Icons, Chrome-Store-ID der Extension in den Host-Manifesten.
