# Phase 8: Mobile-App (Android, dann iOS) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eine WireVault-App für Android und iOS im vollen Umfang der Mobile-Boards des Designs (D44), mit dem Krypto-Kern nativ in Rust.

**Architecture:** `apps/mobile` ist eine Expo-App (React Native) mit WireLayer Native, aufgebaut wie `apps/mobile` in WireStock. Die Logik kommt aus `packages/client`: Die Pinia-Stores laufen ohne Vue-App auf Vues Reaktivität und werden über einen kleinen Hook an React gebunden (Spike T1). Krypto läuft nicht als WASM (Hermes kann kein WebAssembly), sondern über ein neues Crate `crates/core-native`, das dieselben Anfragen beantwortet wie `packages/client/src/crypto/crypto.worker.ts` und per uniffi-bindgen-react-native als Turbo Module eingebunden wird. Rust wird für Android im Linux-Container gebaut, Gradle läuft unter Windows, getestet wird im Windows-Emulator.

**Tech Stack:** Expo SDK 58, React Native 0.88.2, React 19.3, expo-router, Uniwind, `@wirecore/wirelayer-native`, uniffi / uniffi-bindgen-react-native, Kotlin (Android Autofill-Service, Credential Manager), Swift (iOS Credential-Provider-Extension), vitest, E2E-Werkzeug laut Spike.

**Spec:** `BAUPLAN.md` (D20, D44, Abschnitt 5 „Mobile“, 8.8, 8.9, 13, Phase 8). Design-Boards: `/home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/.superpowers/sdd/design/M-*.dc.html` (40 Boards, 390×844), `Grundlagen*.dc.html`, `canvas.json`. Vorlage für Aufbau und Werkzeuge: `/home/wiifree/Projects/WireCore/Intern/WireStock/apps/mobile` und `/home/wiifree/Projects/WireCore/Intern/WireStock/docs/mobile.md` (nur lesen).

## Global Constraints

- Versionen wie WireStock: `expo ~58.1.5`, `react-native 0.88.2`, `react 19.3.0`, `expo-router ~58.1.2`, `uniwind ^1.14.1`, `@wirecore/wirelayer-native ^0.13.2`, `@wirecore/wirelayer-tokens ^0.9.0`; Expo-Module nur in der zu SDK 58 passenden Version (`npx expo install`).
- App: Name „WireVault“, Android `package` und iOS `bundleIdentifier` `net.wirecore.wirevault`, Scheme `wirevault`, Version `0.1.0`.
- Kein EAS-Cloud-Build, kein OTA-Update, kein Store-Upload, keine Telemetrie, keine Absturzberichte an Dritte.
- Krypto nur im Rust-Kern (`crates/core` über `crates/core-native`); keine JS-Krypto. Jede Antwort von `crates/core-native` ist byte-gleich mit der von `core-wasm` für dieselbe Anfrage; die vorhandenen Testvektoren gelten auch hier. `crates/core` bleibt plattformneutral.
- Sitzungsart `mobile`, User-Agent-Anfang `WireVault mobile`; Verbinden über die Web-App mit Einmal-Code und PKCE (S256), Rücksprung `wirevault://connect`; der QR-Code aus der Web-App enthält nur die Server-Adresse. Keine Änderung in WireCloud.
- Der Kontoschlüssel liegt auf dem Gerät nur versiegelt mit einem Geräteschlüssel aus Android Keystore bzw. iOS Keychain/Secure Enclave; nie in AsyncStorage, Logs, Zwischenablage-Verlauf oder Fehlermeldungen.
- Kopierte Geheimnisse: als sensibel markiert (Android 13+ `EXTRA_IS_SENSITIVE`, iOS `localOnly` + Ablauf) und nach 30 Sekunden gelöscht (Text aus M-Autofill/M-Codes).
- Bildschirmschutz: `FLAG_SECURE` auf Android, Abdeckung in der App-Übersicht auf iOS, solange die App entsperrt ist.
- Oberfläche: Die 40 Mobile-Boards sind die Abnahmeliste, Texte wörtlich aus den Boards; Tokens `--wc-*` hell und dunkel über `@wirecore/wirelayer-tokens`; Schriften Schibsted Grotesk und JetBrains Mono mit der App ausgeliefert (OFL, `expo-font`), nie von Google Fonts geladen; Logo aus `M-Verbinden.dc.html`; Touch-Ziele mindestens 44 px; keine Logos fremder Seiten (Kürzel wie im Design). Deutsch mit „du“, dazu Englisch.
- Was die Boards nicht zeigen, wird nicht erfunden: fehlt ein Zustand, gilt das nächstliegende Board; fehlt eine Funktion, kommt sie auf die Merkliste.
- Android zuerst: alles wird für Android gebaut und im Emulator geprüft. iOS-Code (Swift, Info.plist, Extension) wird mitgeschrieben, aber nur per Typecheck/Unit-Test geprüft und in `docs/mobile.md` als ungeprüft markiert.
- Umgebung (bindend, siehe `rules.md` des Plan-Workspace): Arbeitsverzeichnis `/home/wiifree/Projects/WireCore/Intern/WireVault/WireVault-mobile`, Branch `phase-8`; Container `wirevault_mobile_dev` (`/workspace`); jeder schwere Schritt über `/home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/.superpowers/sdd/heavy`; Metro auf Port 8087, Dev-Server für den Emulator auf Port 8088 mit Datenbank `wirevault_mobile`; Gradle und Emulator unter Windows in `C:\Projekte\Wirecore\WireVault-mobile` (nur npm-Pakete der App und Gradle-Abhängigkeiten laden, sonst nichts auf Windows installieren).

## Review Focus

- Prozess-Tod und Hintergrund: Android beendet die App im Hintergrund; nach dem Neustart darf sie nie entsperrt sein, ohne dass der Nutzer entsperrt hat, und die Auto-Sperre läuft auch, wenn die App im Hintergrund liegt.
- Autofill auf fremden Apps: eine App, die `webDomain` setzt oder sich als Browser ausgibt, bekommt nur Einträge, deren eTLD+1 zur gemeldeten Domain passt; für Apps ohne Domain gilt nur eine im Eintrag gespeicherte `androidapp://<package>`-URL, sonst wird gefragt statt gefüllt.
- Offline-Änderungen überleben das Beenden der App und werden nach dem Wiederverbinden wie in der Desktop-App zusammengeführt oder als Konflikt gezeigt (M-Konflikt); Trennen mit offenen Änderungen fragt (M-Trennen).
- Abgelaufene Sitzung (WireCloud: 12 Stunden) und zu alter Server bzw. zu alte App (M-Update): erneut verbinden ohne Datenverlust, kein Endlos-Neuladen.
- Große Einträge und Anhänge: ein 25-MB-Anhang wird gestreamt geladen und gespeichert, ohne dass die App wegen Speicher abstürzt.

---

### Task 1: Spike und Werkzeugkette

**Files:** `docs/spikes/mobile.md`, `.docker/mobile/Dockerfile`, `scripts/mobile/` (Build- und Sync-Skripte), lokale `docker-compose.override.yml` im Haupt-Checkout (nicht versioniert)

Der Spike beantwortet, jeweils mit Messwert oder Befehl als Beleg:

- [ ] Mobile-Container: `.docker/mobile/Dockerfile` erweitert das Dev-Image um Android-NDK (Version wie unter Windows vorhanden, z. B. 27.1.12297006), Rust-Ziele `aarch64-linux-android` und `x86_64-linux-android`, `cargo-ndk`; Service `wirevault_mobile_dev` in der lokalen Override-Datei mit `mem_limit: 4g`, Mount des Worktrees auf `/workspace`, eigenem Cargo-Target-Volume, gemeinsamem Registry-Volume, Ports 8087 und 8088.
- [ ] Rust nach RN: ein Mini-Crate mit einer uniffi-Funktion, per uniffi-bindgen-react-native als Turbo Module in eine leere Expo-SDK-58-App eingebunden, im Windows-Emulator aufgerufen. Gemessen: Argon2id mit den Parametern des Kerns auf dem Emulator (Dauer).
- [ ] Gradle unter Windows: Dev-Build (`npx expo prebuild` + `gradlew assembleDebug`) mit den im Container gebauten `.so`-Dateien; Sync-Weg WSL → `C:\Projekte\Wirecore\WireVault-mobile` als Skript; Dauer und Speicher des Builds.
- [ ] Stores: ein Pinia-Store aus `packages/client` (z. B. `session`) läuft unter Hermes ohne Vue-App (`createPinia` + `setActivePinia`), ein Hook `useStore(selector)` über `watch` + `useSyncExternalStore` rendert Änderungen. Falls das scheitert: Entscheidung und Begründung für eine eigene schlanke Zustandsschicht.
- [ ] Ablagen: welche `packages/client`-Teile IndexedDB, Web Worker, `window` oder DOM brauchen und welche Naht (Adapter) sie bekommen.
- [ ] WireLayer Native: welche Komponenten die Boards brauchen und welche fehlen (Lücken nach `WIRELAYER-LUECKEN.md` im Haupt-Checkout).
- [ ] Autofill und Passkeys: Machbarkeit Android Autofill-Service und Credential-Manager-Provider als Expo-Modul (Kotlin), auch wie der Dienst an den entsperrten Schlüssel kommt (Authentifizierungs-Activity mit Biometrie).
- [ ] E2E: Werkzeug für Durchläufe im Windows-Emulator, gesteuert aus dem WSL; Reihenfolge der Prüfung: Maestro im Mobile-Container gegen den adb-Server unter Windows, dann Appium (npm) im Container, sonst Handtest-Checkliste. Nichts außer npm-Paketen und Gradle-Abhängigkeiten unter Windows.
- [ ] Ergebnis in `docs/spikes/mobile.md` mit einer Zeile „Entscheidung“ je Punkt. **Haltepunkt:** Scheitert Rust nach RN oder der Gradle-Build grundsätzlich, endet die Umsetzung hier und der Controller entscheidet neu.
- [ ] Commit.

### Task 2: Server und Web: Sitzungsart `mobile` und „App verbinden“

**Files:** `apps/server/src/lib/clientSession.ts`, `apps/server/src/routes/desktop.route.ts`, `packages/client/src/lib/sessionApi.ts`, `apps/web/src/views/ConnectMobileView.vue` (+ Test), Router, Locales, Einstellungen (QR mit Server-Adresse), `docs/CLIENT.md`

**Interfaces:** Produces `ClientKind = 'extension' | 'desktop' | 'cli' | 'mobile'`, `MOBILE_AGENT = 'WireVault mobile'`, `isMobileAgent()`; Web-Route `/connect/mobile?challenge=…&state=…` leitet nach Bestätigung auf `wirevault://connect?code=…&state=…`.

- [ ] Tests zuerst: Server-Integration (Code für `kind: 'mobile'` anlegen und einlösen, Sitzung trägt `WireVault mobile`, Begrenzung pro Art wie bei Desktop, falscher Verifier → abgelehnt), Client-Test für `isMobileAgent` gleich mit Server-Konstante, Web-Test für die Bestätigungsseite.
- [ ] Umsetzung wie die Desktop-Verbindung; die Sitzungsliste zeigt „WireVault mobile (Android/iOS)“.
- [ ] Einstellungen der Web-App: Abschnitt „Handy verbinden“ mit QR-Code, der nur die Server-Adresse enthält (vorhandener QR-Generator aus Task 11 von Phase 6 bzw. Repo).
- [ ] Tests, Format, Lint, Commit.

### Task 3: `crates/core-native`

**Files:** `crates/core-native/` (Cargo, uniffi), `crates/core-native/tests/`, `scripts/mobile/build-native.sh`, `apps/mobile/modules/core/` (generierte Bindings, Turbo Module)

**Interfaces:** Produces Rust `pub fn dispatch(request_json: String) -> Result<String, CoreError>` (Anfrage `{ "type": …, "args": … }` genau wie in `crypto.worker.ts`, Bytes als Base64) und `pub fn dispatch_stream(...)` nur falls der Spike Streaming für Anhänge/Send verlangt; TS `createNativeBackend(): CryptoBackend` in `apps/mobile/src/lib/nativeCrypto.ts`.

- [ ] Paritätstests zuerst: ein Test lädt die vorhandenen Vektoren (`crates/core/tests/vectors`, `scripts/vectors/`) und prüft für jede Anfrageart von `crypto.worker.ts` gleiche Ergebnisse wie `core-wasm` (Rust-Seite gegen die Kernfunktionen, TS-Seite in vitest gegen einen Mock des Moduls mit aufgezeichneten Antworten).
- [ ] Jede Anfrageart aus `crypto.worker.ts`, `send.worker.ts` und `import.worker.ts`, die die App braucht, im Dispatcher; nicht gebrauchte (z. B. CSV-Import-Assistent) werden mit `unsupported` beantwortet und im Report gelistet.
- [ ] Build-Skript: `.so` für `arm64-v8a` und `x86_64` im Mobile-Container über `heavy`; iOS-Ziel (xcframework) als Skript geschrieben, ungeprüft markiert.
- [ ] Tests, Clippy, Commit.

### Task 4: Nähte in `packages/client`

**Files:** `packages/client/src/lib/idb.ts`, `offlineCache.ts`, `pendingQueue.ts`, `autoLock.ts`, `http.ts` (nur falls nötig), neue `packages/client/src/lib/storage.ts`

**Interfaces:** Produces `interface KeyValueStore { get(key): Promise<Uint8Array|string|undefined>; set(key, value): Promise<void>; delete(key): Promise<void>; keys(prefix): Promise<string[]> }` mit `setKeyValueStore(store)`; die IndexedDB-Umsetzung bleibt der Standard.

- [ ] Nur hinzufügen, nichts verschieben oder umbenennen (Phase 6 und 7 arbeiten parallel in diesen Dateien). Web, Desktop und Extension bleiben unverändert grün.
- [ ] Tests: vorhandene Suiten unverändert grün; neuer Test mit einer Speicher-Map als Store für Offline-Cache und Warteschlange.
- [ ] Commit.

### Task 5: App-Gerüst

**Files:** `apps/mobile/` (package.json, app.json, metro.config.js, global.css, `src/app/_layout.tsx`, `src/lib/storeBridge.ts`, `src/lib/storage.ts` (expo-sqlite/expo-secure-store), `src/i18n/`, `src/components/ui/Logo.tsx`, `assets/` mit Schriften und Icons), Workspace-Eintrag im Root-`package.json`

**Interfaces:** Produces `useStore<T>(store, selector): T`; Untere Navigation mit „Tresor, Codes, Generator, Sicherheit, Mehr“ (Text aus den Boards).

- [ ] Aufbau wie WireStock (`expo-router`, Uniwind mit `nativeExtraThemes()`, `userInterfaceStyle: automatic`), App-Id und Scheme aus den Global Constraints, `FLAG_SECURE` bzw. iOS-Abdeckung.
- [ ] Tests (vitest): Store-Brücke rendert Änderungen, i18n vollständig in de und en, Konfiguration.
- [ ] Dev-Build im Emulator startet und zeigt den leeren Verbinden-Screen hell und dunkel.
- [ ] Commit.

### Task 6: Verbinden, Entsperren, Sperren

**Boards:** M-Verbinden, M-Verbinden-Fehler, M-Update, M-Entsperren, M-Biometrie, M-QR, M-Kamera-aus, M-Trennen

- [ ] Verbinden im Browser (`expo-web-browser` Auth-Session, PKCE, `wirevault://connect`), QR-Scan der Server-Adresse (`expo-camera`), Fehlerzustände wie im Board, „App zu alt“ über die API-Revision.
- [ ] Entsperren mit Master-Passwort über den Kern; Fingerabdruck einrichten: Kontoschlüssel versiegelt mit einem biometrisch gebundenen Keystore-Schlüssel (eigenes kleines Expo-Modul oder `expo-secure-store` mit `requireAuthentication`, laut Spike); Auto-Sperre nach Einstellung, auch im Hintergrund; „Jetzt sperren“.
- [ ] Trennen: fragt bei offenen Änderungen, beendet die Server-Sitzung und löscht alles Lokale.
- [ ] Tests: Ablauf-Logik in vitest; E2E Verbinden → Entsperren → Sperren im Emulator.
- [ ] Commit.

### Task 7: Tresor lesen

**Boards:** M-Tresor, M-Tresor-dunkel, M-Tresor-wechseln, M-Suche, M-Suche-leer, M-Leer, M-Eintrag, M-Karte, M-SSH, M-Nur-lesen, M-Codes, M-Generator, M-Sicherheit

- [ ] Liste mit Tresor-Wechsel, Suche, Detailansicht je Typ (alle mitgelieferten Typen inkl. der aus Phase 6 Task 11), Kopieren mit Ablauf, Aufdecken, TOTP mit Countdown, Generator (Kern), Sicherheitsbericht (Vault-Health aus `packages/client`), nur lesbare und gesperrte Orgs wie im Board.
- [ ] Tests und E2E (Liste, Suche, Kopieren, Code).
- [ ] Commit.

### Task 8: Bearbeiten und offline

**Boards:** M-Neu, M-Typauswahl, M-Bearbeiten, M-Konflikt, M-Offline, M-Verlauf, M-Papierkorb

- [ ] Anlegen, Bearbeiten, Typwahl (inkl. eigener Typen), Verlauf, Papierkorb, Anhänge ansehen und herunterladen (gestreamt, Datei über den System-Teilen-Dialog), Offline-Bearbeitung über die Warteschlange aus `packages/client`, Zusammenführen und Konflikt wie Desktop.
- [ ] Tests (Warteschlange überlebt Neustart, Konflikt) und E2E.
- [ ] Commit.

### Task 9: Mehr, Send, Teilen, Notfall, Organisation, Einstellungen

**Boards:** M-Mehr, M-Send, M-Sends, M-Send-Link, M-Eintrag-teilen, M-Notfall, M-Organisation, M-Einstellungen

- [ ] Die Funktionen nutzen die Stores und APIs aus Phase 6 (Send, Reverse Send, Einzelfreigaben mit Fingerabdruck, Notfallzugriff). Alles, was das Board nicht zeigt (z. B. Org-Verwaltung), öffnet die Web-App im Browser.
- [ ] Tests und E2E (Send anlegen und Link teilen, Eintrag teilen).
- [ ] Commit.

### Task 10: Android Autofill-Service

**Boards:** M-Autofill, M-Autofill-an

**Files:** `apps/mobile/modules/autofill/` (Kotlin, Expo-Modul), Einstellungen

- [ ] Autofill-Service mit Authentifizierungs-Activity (entsperren bzw. Biometrie), Treffer nach eTLD+1 der `webDomain` bzw. `androidapp://<package>`; Speichern neuer Logins; Einstieg „Automatisches Ausfüllen einschalten“ öffnet die Systemeinstellung.
- [ ] Tests: Matching in Kotlin-Unit-Tests und vitest; E2E mit einer kleinen Test-App oder Chrome im Emulator.
- [ ] Commit.

### Task 11: Passkeys auf Android

**Board:** M-Passkey

- [ ] Credential-Manager-Provider (Android 14+): Passkeys aus Einträgen anbieten und neue speichern, Format und ES256 wie in Phase 3 (Kern); auf älterem Android ausgeblendet.
- [ ] Tests (Kern-Paritätsvektoren für die Signatur) und E2E auf einer WebAuthn-Testseite im Emulator.
- [ ] Commit.

### Task 12: iOS-Teile (ungeprüft)

- [ ] Credential-Provider-Extension (Passwörter und Passkeys), Face ID, Keychain mit App-Gruppe, Info.plist-Texte, xcframework-Build-Skript; alles per Typecheck und Unit-Test geprüft, was ohne Mac geht.
- [ ] `docs/mobile.md`: Liste „Auf einem Mac bauen und von Hand prüfen“.
- [ ] Commit.

### Task 13: E2E, Doku, Gesamtlauf

- [ ] E2E-Suite im Emulator über alle Boards; Screenshot je Board hell (und dunkel, wo das Board dunkel ist) im Report.
- [ ] `docs/mobile.md` (Entwicklung, Build, Emulator, Handtests, iOS-Liste), `CHANGELOG.md`, BAUPLAN (Stand Phase 8, Abweichungen), `README`-Hinweis.
- [ ] Gesamtlauf aller Suiten des Repos über `heavy`, nacheinander.
- [ ] Commit.

## Merkliste

- Store-Konten und Store-Veröffentlichung (Google Play, App Store) bleiben beim Nutzer.
- Funktionen ohne Board kommen hierher statt in die App.
- Aus Task 9 (die App öffnet dafür die Web-App): einen Send löschen, eine Anfrage anlegen oder löschen, eine fehlgeschlagene Einreichung verwerfen, „Absender verbergen“ (in der App immer aus).
- Aus Task 9: Notfallzugriff: eine Person benennen, ihren Fingerprint bestätigen, eine Einladung annehmen oder ablehnen, Zugriff beantragen, freigegebene Tresore lesen, ein Konto übernehmen (eine Mobile-Sitzung ist nie frisch genug, A-RA), einen Zugriff beenden.
- Aus Task 9: Organisation: Mitglied einladen, Teams, Audit-Log und die Prüfung einer Kontowiederherstellung (Fingerprint-Vergleich, frische Anmeldung) laufen in der Web-App; Mitglieder haben in der App keine Detailansicht.
- Aus Task 9: „An jemanden ohne Konto schicken“ (M-Eintrag-teilen) übernimmt nur den Titel des Eintrags in den neuen Send, keine Werte.
- Aus Task 9: „Zwischenablage leeren“ und „Inhalt in der App-Übersicht verbergen“ (M-Einstellungen) sind feste Regeln der App; ihre Schalter zeigen nur „an“.
- Aus Task 9: Fehler in Send, Teilen, Notfallzugriff und Organisation nennen nur „Server nicht erreichbar“ oder „Etwas ist schiefgelaufen“; die genauen Gründe der Web-App (z. B. abgelehnter Empfänger, Notfall-Status, Einreichung zu groß) fehlen in der App.
- Aus Task 10: Autofill auf dem Handy: URLs mit `regex` füllen dort nie (kein Regex-Abgleich wie im Kern); ein `https`-Eintrag auf einer `http`-Seite wird nicht angeboten (die Extension fragt, die Boards zeigen keine Rückfrage).
- Aus Task 10: Nach dem Ausfüllen eines gesuchten Eintrags in eine App ohne Treffer bietet die App nicht an, `androidapp://<package>` im Eintrag zu speichern; „Speichern“ aus dem Systemdialog legt immer einen neuen Eintrag an (kein „Aktualisieren“ eines vorhandenen wie in der Extension).
- Aus Task 10: Vorschläge direkt in der Tastatur (Inline-Suggestions), Karten und Adressen ausfüllen; ohne Verbindung schließt das Ausfüllen ohne Hinweis.
- Aus Task 11: Passkeys auf dem Handy haben kein Board zum Speichern (die App nutzt die Texte von X-Passkey in der Sheet-Form von M-Passkey) und keinen Schalter in der App: der Anbieter wird in den Systemeinstellungen („Passwörter, Passkeys und Konten“) eingeschaltet; „Nie auf dieser Seite“ und „Passkeys mit WireVault“ aus der Extension fehlen.
- Aus Task 11: Apps (keine Browser) legen keine Passkeys an (keine Prüfung über Digital Asset Links); anmelden können sie nur mit Passkeys aus Einträgen, die ihr `androidapp://<package>` speichern. Als Browser mit Seiten-Origin gelten nur Chrome und Chrome Beta (mitgelieferte Liste); andere Browser behandelt die App wie Apps.
- Aus Task 12 (iOS, ungeprüft): Die Credential-Provider-Extension arbeitet nur mit eingeschaltetem Entsperren per Face ID (Übergabe im Schlüsselbund); Passwörter erscheinen nicht direkt in der QuickType-Leiste (keine Passwort-Identitäten im System, nur über die Liste der Extension); kein „Neu anlegen“ und kein TOTP-Code in der Zwischenablage nach dem Ausfüllen; ein neuer Passkey kommt ohne Auswahl des Eintrags in den ersten passenden beschreibbaren Login (sonst einen neuen) und erst beim nächsten Entsperren der App in den Tresor.
- Aus Task 12 (iOS, ungeprüft): Die App sagt auch auf dem iPhone „Fingerabdruck“ statt „Face ID“ (keine Boards mit iOS-Texten); die Info.plist-Texte gibt es nur auf Deutsch; die Hinweise der Extension (Face ID aus, Neustart, Fehler) stehen auf keinem Board.
- Aus dem Abschlussreview: Ein Server ohne `version` (vor den Mobile-Sitzungen) ist „zu alt“; der Text „Dein Server ist älter als diese App. Verbinden kannst du dich erst nach einem Update des Servers.“ steht auf keinem Board (die App zeigt ihn wie M-Verbinden-Fehler unter dem Adressfeld).
- Aus dem Abschlussreview (Entscheidung des Nutzers): Autofill für eine App, die eine Web-Domain meldet, aber kein bekannter Browser ist (Liste der Passkeys: Chrome, Chrome Beta, mit Signaturschlüssel), zeigt im Sheet „Anfrage von <App-Name>“ (sonst der Paketname); kein Board hat diese Zeile.
- Aus dem Abschlussreview: Große Tresore: 10 000 Einträge brauchten im Debug-Build etwa 800 MB (PSS) und etwa 168 Sekunden vom Entsperren bis zur Liste (Task 7); der Release-Build ist noch nicht gemessen (Handtest in docs/mobile.md).
- Aus dem Abschlussreview: „Zum App Store“ (M-Update) öffnet die Release-Seite des Projekts, solange es keinen Store-Eintrag gibt.
- Aus dem Abschlussreview: Ein Speichern, das auf das Sitzungsende (401) trifft, kann nicht in die Warteschlange (der Tresor sperrt sofort); der Entwurf bleibt höchstens 10 Minuten im Speicher und öffnet sich nach erneutem Verbinden und Entsperren desselben Kontos wieder (kein Board).
