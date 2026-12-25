# WireVault Aufräumen 2 (geparkte Punkte nach dem ersten Aufräumen bis Phase 8) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jeder geparkte Punkt aus dem ersten Aufräumen und aus den Phasen 4 bis 8 ist am Ende behoben (mit Test, wo es Verhalten ist), nachweislich schon erledigt, überholt oder, nur wo dieser Plan es erlaubt, als akzeptiert dokumentiert. Was sich hier nicht erledigen lässt (Handtests unter Windows, macOS, echtem sshd und auf einem Mac, Store-IDs, Signaturschlüssel, erster echter Release-Lauf), steht danach als eine geordnete Checkliste in `docs/releasing.md`.

**Architecture:**

- **Inventar statt Einzelspezifikation:** Jeder Task bekommt eine Liste von Punkten mit fester ID. Die ID zeigt die Herkunft: `A` = nach dem ersten Aufräumen, `D` = Phase 4 (Desktop), `F` = Phase 5 (CLI, Service-Konten, MCP), `S` = Phase 6 (Ausbau), `U` = Phase 7 (Oberfläche), `M` = Phase 8 (Mobile).
- **Ablauf pro Punkt:**
    1. Gegen den heutigen Code prüfen. Spätere Phasen haben manche Punkte schon erledigt oder überholt.
    2. Ist der Punkt Verhalten: erst ein Test, der den Fehler zeigt (rot), dann der Fix (grün). Ist er Kommentar, Name, Doku oder Struktur: direkt ändern.
    3. Im Bericht eine Zeile pro ID mit genau einem Status:
        - `behoben` + Test oder Stelle,
        - `war erledigt` + Beleg (Commit oder Datei:Zeile),
        - `überholt` + Grund,
        - `akzeptiert` + Doku-Stelle, **nur** bei Punkten, die hier mit „(akzeptieren)“ markiert sind,
        - `Checkliste` + Zeile in `docs/releasing.md`, **nur** bei Punkten, die hier mit „(Checkliste)“ markiert sind.
    4. Hält der Implementierer einen Fix für falsch oder unverhältnismäßig, fragt er nach (`NEEDS_CONTEXT`), statt still zu akzeptieren.
- **Was der Plan vorgibt:** Nur wo ein Punkt eine Entscheidung braucht, steht sie beim Punkt („→ …“). Sonst entscheidet der Implementierer den kleinsten sauberen Fix.
- **Arbeitsort:** Alles läuft im Worktree `WireVault-mobile` auf dem Branch `aufraeumen-2` (von main `32dd6eb`), damit Mobile-Container, Metro, Dev-Server und der Windows-Emulator wie in Phase 8 nutzbar bleiben. Der Haupt-Checkout bleibt auf main.

**Tech Stack:** unverändert (Rust-Kern, Fastify + Prisma + better-auth, Vue 3 + Pinia + WireLayer, WXT-Extension, Tauri 2, Expo/React Native, Playwright, Maestro).

**Spec:**

- Die Projektgedächtnis-Einträge `parked-minors-after-aufraeumen`, `parked-minors-after-phase-4`, `parked-minors-after-phase-5`, `parked-minors-after-phase-6`, `parked-minors-after-phase-7` und `parked-minors-after-phase-8`. Dieser Plan übernimmt sie vollständig; die IDs unten sind die verbindliche Liste.
- Deine Antworten vom 2026-12-25: „Alles abarbeiten“, „Als Release-Checkliste bündeln“, „Autonom, danach mergen und pushen“.

**Nicht in diesem Plan:** neue Funktionen, Änderungen an WireCloud, WireTerm, WireStock oder WireLayer (nur lesen; WireLayer-Lücken nach `WIRELAYER-LUECKEN.md`), Store-Upload, echte Icons, Signaturschlüssel, Veröffentlichung des Repos.

## Global Constraints

Alle Global Constraints aus Phase 0 bis 8 gelten weiter (siehe [Phase-8-Plan](2026-12-23-phase-8-mobile.md) und [Phase-3-Plan](2026-12-11-phase-3-browser-extension.md), jeweils „Global Constraints“): Docker-only, Node 26, Prettier, LF, englische Kommentare und Doku (BAUPLAN deutsch), deutsche UI-Texte in Du-Form, Zero-Knowledge, `git commit -s` ohne Attribution-Zeilen, `crates/core` plattformneutral mit Testvektoren für Kernänderungen, wasm-bindgen `=0.2.130`, nichts veröffentlichen, kein EAS-Cloud-Build, keine Telemetrie.

Wenig RAM (bindend): jeder schwere Schritt (Cargo, Gradle, vitest-Suite, Playwright, Maestro, voller Lint/Typecheck) über `/home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/.superpowers/sdd/heavy`, strikt nacheinander; vitest `--maxWorkers=2`, Playwright `workers: 1`; nie Playwright oder `prisma migrate reset` gegen die Dev-Datenbank; Integrationstests nur gegen `wirevault_test`; E2E-Suiten nie gleichzeitig; gestartete Container danach stoppen.

Abweichend:

- **`.github/workflows` darf in T16 geändert werden**, aber jeder Job behält `if: ${{ !github.event.repository.private }}`. Kein neuer Job ohne diese Bedingung.

Neu:

- **Keine sichtbare Verhaltensänderung außer den Punkten:** Jede bestehende Suite (Rust, WASM, core-native, Server Unit + Integration, Client, UI, Web, Extension, Desktop, Mobile, Haupt-E2E, WireCloud-E2E, Extension-E2E normal und im WireCloud-Modus, Desktop-E2E, Maestro 1 bis 10) bleibt grün. Tests werden nur geändert, wo ein Punkt es verlangt.
- **Fehlercodes:** Ändert ein Punkt einen Fehlercode, ziehen `docs/CLIENT.md`, die Fehlertexte von Web, Extension, Desktop und Mobile mit. Neue Codes nur, wo ein Punkt es sagt.
- **Nur-Windows-Code** (`cfg(windows)`, z. B. F-C3, F-C8, D-H1 bis D-H3, D-L2): Logik, die sich herauslösen lässt, bekommt einen plattformneutralen Unit-Test; der Windows-Teil wird mindestens mit `cargo check` für ein Windows-Ziel geprüft (im Container per `x86_64-pc-windows-gnu`, falls das Ziel installierbar ist, sonst im Windows-Checkout `C:\Projekte\Wirecore\WireVault-mobile` mit dem dort vorhandenen Rust); der Handtest kommt in die Checkliste von T16.
- **Texte ohne Board:** Braucht ein Punkt einen neuen sichtbaren Text, gilt der Stil des nächstliegenden Boards, und der Text bekommt eine Zeile in der Merkliste von `docs/design/boards.md` bzw. `docs/mobile.md`.
- **Bericht pro Task:** Tabelle aller IDs des Tasks mit Status wie oben. Ein Task ist nur fertig, wenn jede ID eine Zeile hat.

## Review Focus

1. **Vertrauensgrenzen werden nur strenger, nie lockerer:** Autofill-Overlay schließt bei unklarer Antwort (A-E2), der App-Name im Mobile-Autofill ist nicht fälschbar (M-1), Passkey-Antworten sperren im Zweifel (M-3), unbekannte Feldtypen verlassen den Desktop-Socket nicht (D-S5). → Tests in T7, T9, T11.
2. **Rate-Limit ohne Orakel:** Antworten auf Token-Anmeldungen verraten nicht mehr, ob eine Token-ID existiert, und fremde IPs können das Limit eines Tokens nicht aufbrauchen. → T2-Tests.
3. **Zwei Freigabe-Dialoge gleichzeitig:** SSH-Agent und Socket fragen gleichzeitig an; es erscheint genau ein Dialog, der zweite wartet, beide Antworten kommen beim richtigen Anrufer an. → T9-Test.
4. **Umbauten ohne sichtbare Wirkung** (gemeinsames Resolver-Crate, Share-Regeln nach `packages/client`, Testhelfer zusammenlegen, Screenshot-Helfer vereinen) ändern nichts am Verhalten: alle bestehenden Suiten grün. → T1, T11, T14.
5. **Lange Werte und viele Einträge:** 200-Zeichen-Titel, 50 Tresore, 20 Orgs zeigen in Web und Extension keine abgeschnittenen Knöpfe und kein Überlaufen; der Test prüft die Darstellung, nicht nur Klassen. → T14.

---

### Task 1: Kern, CLI, desktop-ipc, MCP

**Files:** `crates/core/src/item/*`, `crates/core/src/matching*`, `crates/cli/src/*`, `crates/desktop-ipc/*`, neues Crate für den Resolver, `docs/cli.md`, `docs/wireterm.md`.

Punkte:

- **A-K1** `change_type` überschreibt `extra` des Zielfelds → `extra` des Zielfelds bleibt, nur fehlende Schlüssel kommen dazu; Testvektor.
- **A-K2** Kommentar `matching.rs:20-23` nennt 2 MiB statt 128 KB → korrigieren.
- **A-C1** rustls „0.23“ muss zur ureq-Version passen → Version an ureq koppeln (gleiche Minor), ein Build-Test (`cargo tree -d` ohne doppeltes rustls) im Bericht.
- **F-C1** Resolver doppelt (CLI `reference.rs` und desktop-ipc-Beispiel) → gemeinsames Crate `crates/reference` (plattformneutral), beide nutzen es; bestehende Tests wandern mit.
- **F-C2** Hintergrundprozesse eines `run`/`run_with_secrets` behalten Werte in der Umgebung → in `docs/cli.md` als Grenze beschreiben (akzeptieren).
- **F-C3** Windows-Timeout tötet nur den Kindprozess → Job-Objekt unter Windows, damit der ganze Baum endet; Unix-Prozessgruppe wie bisher.
- **F-C4** MCP: Client-Fehlerantwort mit `id: null` bekommt -32600 → gültige Antworten mit `id: null` still verwerfen (JSON-RPC 2.0), Test.
- **F-C5** `purpose: ""` gilt im Frontend als keiner → leerer Zweck wird schon im MCP-Server abgelehnt (`-32602`), Test.
- **F-C6** Kein `--reveal-private` für `run`/`inject` → Flag wie bei `read`, Tests.
- **F-C7** Externer `kill -INT` im Vordergrund nicht an das Kind weitergereicht → weiterreichen, Test unter Unix.
- **F-C8** Env-Datei unter Windows groß/klein-sensitiv → unter Windows Schlüssel ohne Rücksicht auf Groß/Klein zusammenführen wie das System, Test mit `cfg(windows)`-Logik als Funktion.
- **F-C9** Allow-List im Socket prüft Typ, nicht Form → Form der Werte (z. B. TOTP-Secret base32, SSH-Schlüssel PEM/OpenSSH) vor der Herausgabe prüfen, Test.
- **F-C10** Gelesene Werte nicht überall genullt → `Zeroizing` an den restlichen Stellen der CLI.
- **F-C11** `status` im Token-Modus prüft das Token nicht → `status` ruft eine leichte authentifizierte Route und meldet ungültig/abgelaufen, Test.
- **F-C12** Langlaufender Token-Agent kann seine Sitzung an 5 neuere Anmeldungen verlieren → Agent erneuert die Sitzung bei 401 einmal mit dem Token, Test.
- **F-R1** `<tag>`-Platzhalter in `docs/wireterm.md` und `crates/desktop-ipc/README.md` → durch die Git-Abhängigkeit mit `rev` auf den Merge-Commit dieses Plans ersetzen, Hinweis auf spätere Tags.

- [ ] Punkte abarbeiten; `cargo test --workspace`, Clippy, Testvektoren grün.
- [ ] Commit(s), Bericht.

### Task 2: Server – Anmeldung, Tokens, Recovery

**Files:** `apps/server/src/lib/auth*`, `apps/server/src/routes/*`, `apps/server/src/services/*`, Tests daneben, `docs/CLIENT.md`.

Punkte:

- **A-S1** P-S2: der Hook liest die Sitzung bei Cookie-Anfragen einmal zu viel → einmal pro Anfrage, Test zählt die Lesevorgänge.
- **A-S2** C-S2 antwortet 403 `K-PR` statt 404 `RC-NF` → 404 `RC-NF`, Test, Fehlertexte nachziehen.
- **A-S3** approve-Rennen gibt `RC-GONE` statt `RC-NF` → `RC-NF`, Integrationstest mit zwei gleichzeitigen Freigaben.
- **A-S4** Gestagte `MembershipRewrap`-Zeilen überleben einen gelöschten Vault bis zur nächsten Rotation → beim Löschen des Vaults mit löschen, Test.
- **F-S1** Rate-Limit-Header verraten, ob eine Token-ID existiert (60 vs. 120) → `addHeaders` für die Token-Anmeldung aus, gleiche Antwort für unbekannte und bekannte IDs, Test.
- **F-S2** Wer eine Token-ID kennt, kann deren 60/min mit falschen authKeys aufbrauchen → Schlüssel `token:<id>:<ip>`, Test.
- **F-S3** DB-Lookup pro UUID-förmiger Anmeldung → vorher das IP-Limit prüfen, Test.
- **F-S4** IP-Schlüssel ohne IPv6-/64-Gruppierung → IPv6 auf /64 kürzen, Test.
- **F-S5** 429-Text nennt immer das Token-Limit → Text je nach ausgelöstem Limit.
- **F-S6** Ruhender Manager, den WireCloud später entfernt, behält seine Tokens → beim Entfernen widerrufen, Test.

- [ ] Punkte abarbeiten; Server Unit + Integration grün.
- [ ] Commit(s), Bericht.

### Task 3: Server – WireCloud

**Files:** `apps/server/src/lib/wirecloud/*`, `apps/server/src/services/WireCloud*`, `apps/web/src/lib/session.ts`, `docs/wirecloud.md`.

Punkte:

- **A-W1** `/.well-known/*` unbekannt → 200 HTML → 404 JSON für unbekannte `/.well-known/`-Pfade, Test.
- **A-W2** Audit `wirecloud.ref.drop` ohne `orgId` → `orgId` mitschreiben, Test.
- **A-W3** Snapshot wartet vor der HTTP-Antwort auf den Ablaufschritt → Antwort zuerst, Ablaufschritt danach, Test.
- **A-W4** `session.ts:72` end-session-fetch ohne Timeout → `AbortSignal.timeout(5000)`, Test.
- **A-W5** Abmelden: 64-KiB-Obergrenze in der Doku zu großzügig → Grenze mit Parameter-Overhead richtig nennen.
- **A-W6** Query im End-Session-Endpoint geht beim POST verloren → beim POST die Query des Endpoints als Formularfelder mitschicken, Test.

- [ ] Punkte abarbeiten; Server-Tests und WireCloud-E2E grün.
- [ ] Commit(s), Bericht.

### Task 4: Server – Send, Webhooks, Import, Audit

**Files:** `apps/server/src/services/{Send*,Webhook*,Audit*,Instance*,Import*}`, `apps/server/src/lib/storage/*`, Tests daneben.

Punkte:

- **S-S1** Send-Blob wird vor der Sperrprüfung (WireCloud) hochgeladen → Sperrprüfung zuerst, Test.
- **S-S2** Reverse-Send-MIME des Einsenders ungeprüft → Allow-List wie bei Anhängen, sonst `application/octet-stream`, Test.
- **S-S3** Webhook-Test-Ereignis bei gesperrter Org erlaubt → abgelehnt wie andere Schreibvorgänge (409 wie bei Sperre), Test.
- **S-S4** Seltene unsichtbare Zeichen im Namens-Bereiniger → Unicode-Kategorien `Cf`, `Zl`, `Zp` und Bidi-Steuerzeichen entfernen, Test.
- **S-S5** `record()` macht einen SELECT mehr pro Audit-Ereignis (Webhooks) → Webhook-Ziele pro Org im Speicher mit kurzer Gültigkeit (60 s) oder in derselben Abfrage, Test.
- **S-S6** Webhook-Durchsatz 20 Zeilen/10 s → Stapel von 100 und sofortiger Folgelauf, solange Zeilen warten; Test.
- **S-S7** `/api/v1/instance` liest Limits bei jedem Aufruf → 60 s zwischenspeichern, Test.
- **S-S8** Import hält Dateien bis zum Upload im Speicher → streamen statt puffern, wo der Weg es erlaubt; sonst (akzeptieren) mit Grenze in der Doku.
- **S-S9** Klartextkopien beim gzip-Wachstum nicht genullt → Puffer nach Gebrauch füllen (`fill(0)`).

- [ ] Punkte abarbeiten; Server Unit + Integration grün.
- [ ] Commit(s), Bericht.

### Task 5: Web – Verhalten

**Files:** `apps/web/src/**`, `packages/client/src/**`, Tests daneben.

Punkte:

- **A-B1** Login-Knopf bleibt nach „zurück“ von WireCloud busy (bfcache) → `pageshow` mit `persisted` setzt den Zustand zurück, Test.
- **A-B2** Setup-Token-Dialog verliert das Token ohne Warnung → Rückfrage vor dem Schließen, solange nicht kopiert.
- **A-B3** Fehlgeschlagener Sync nach dem Entfernen einer Freigabe sieht aus wie fehlgeschlagenes Entfernen → getrennte Meldungen, Test.
- **A-B4** Team-Key-Hinweis kann von einer älteren Antwort überschrieben werden → Antworten mit Sequenznummer, ältere verwerfen, Test.
- **A-B5** `emptyTrash` sendet unlesbare Items in `read`-Vaults → nur Items aus beschreibbaren Vaults, Test.
- **A-B6** `keyNotStored` wird bei Sperren/Abmelden nicht gelöscht → löschen, Test.
- **A-B7** Sitzungs-Hinweis „nur auf den Tag genau“ kann einen Tag früh sein → auf ganze Tage abrunden wie der Server, Test.
- **A-B8** Boolean-Schalter ohne aria-Verknüpfung → `aria-labelledby` auf das Label.
- **A-B9** Select-Optionen im Item-Editor normalisieren pro Tastendruck → beim Verlassen des Felds normalisieren.
- **S-B1** Erinnerungen: Zeitraum pro Vault nur gerätelokal (akzeptieren, in der Hilfe nennen).
- **S-B2** „Lange nicht bearbeitet“ zählt ab `editedAt` → ab der letzten Änderung des Geheimnisses (Passwort-Verlauf), sonst `editedAt`; Test.
- **S-B3** Freigabedialog zeigt nicht, dass ein SSH-Zertifikat benutzt wird → Zeile „mit Zertifikat“ im Dialog.
- **U-B1** Host-Erkennung mischt `router.hasRoute` und `useAppHost().kind` → nur `useAppHost().kind`, Test.
- **U-B2** SettingsFrame-Titel hängt an `hasRoute('admin')` → an der Rolle bzw. `useAppHost`.
- **U-B3** ServiceAccounts: leere Token-Liste zeigt „widerrufen“, `tokenExpiry`/`tokenState` ohne App-Locale → leere Liste mit eigenem Text, Datumsformat über die App-Locale, Test.
- **U-B4** Redundantes `loaded &&` in SendsView → entfernen.
- **U-B5** App.vue-Flush-Watcher nur im Code geprüft → Unit-Test.

- [ ] Punkte abarbeiten; Web- und Client-vitest, betroffene Web-E2E grün.
- [ ] Commit(s), Bericht.

### Task 6: Web – Oberfläche

**Files:** `apps/web/src/**`, `apps/web/src/locales/*`, `docs/design/boards.md`.

Punkte:

- **U-W1** Ausgewählte und offene Zeile haben denselben Hintergrund → Unterscheidung wie im Board (Tresor-Ansicht).
- **U-W2** Leere Abschnitte lassen eine leere Rahmenkarte (auch EmergencyVaultView, DuplicatesView und die Extension) → Karte nur mit Inhalt, sonst der Leerzustand des Boards; die Extension-Stellen gleich mit.
- **U-W3** Kopfzeilen-`min-h` fest → aus dem Inhalt, wie im Board.
- **U-W4** Sticky-Footer mit negativen Rändern → ohne negative Ränder (Layout-Container).
- **U-W5** Generator: Segmentbreite und Farbe des `_` → wie im Board.
- **U-W6** RecoverView: Umschalter doppelt, `role="group"` ohne Namen → ein Umschalter, Gruppe benannt.
- **U-W7** InviteInvalid: „Zur Anmeldung“ ist Button statt RouterLink → RouterLink.
- **U-W8** en-Text „The file lies outside the vault“ → „The file is outside the vault.“
- **M-W1** ConnectMobile.vue behält alte Überschrift/Hinweis-Stile neben der SessionList-Karte → Stil der SettingsCard wie die Nachbarkarte.

- [ ] Punkte abarbeiten; Web-vitest, Web-E2E mit den betroffenen Fotos grün; Fotos neu aufnehmen, wo sich etwas sichtbar ändert.
- [ ] Commit(s), Bericht.

### Task 7: Extension – Verhalten und Sicherheit

**Files:** `apps/extension/entrypoints/*`, `apps/extension/utils/**`, Tests daneben.

Punkte:

- **A-E1** Doppeltes Speichern möglich, wenn ein Speichern > 30 s hängt und erneut geklickt wird → Knopf bleibt bis zur Antwort oder zum Abbruch gesperrt, Test.
- **A-E2** `autofill.content.ts:99-102` zeigt das Overlay, wenn die Antwort nicht exakt `false` ist → `ok !== true` (fail closed), Test.
- **A-E3** Click-Gate ignoriert CSS rotate/translate und einige Filter → berechnete Transform-Matrix und `filter`/`opacity` berücksichtigen, Test.
- **A-E4** `nearest()` kann formlose Logins trennen → Felder ohne Formular nach gemeinsamem nächsten Container gruppieren, Test.
- **A-E5** Rescan bei jedem Fokus → nur bei DOM-Änderung seit dem letzten Scan, Test.
- **A-E6** Passkey: `new Uint8Array(b)` akzeptiert Nicht-BufferSource → `TypeError` wie der Browser, Test.
- **A-E7** Rennen kann die Offline-Kopie nach 401 neu anlegen → nach 401 keine Schreibvorgänge in die Offline-Kopie, Test.
- **S-E1** Autofill-Guard ignoriert `formaction` an Submit-Knöpfen → `formaction` als Ziel prüfen wie `action`, Test.
- **U-E1** Hinweis-Karte im Feldmenü nicht an den Viewport geklemmt → klemmen, Test.
- **U-E2** `hover:bg-line` vs. `hover:bg-line-2` Kaskade ungeprüft → festlegen wie im Board, Test der berechneten Farbe.
- **U-E3** Speichern-Dialog mit Lücke bei nur einem Tresor → Tresor-Zeile entfällt, Höhe passt sich an (Gleiche-Größe-Regel gilt nur bei mehreren).
- **U-E4** Avatar zeigt die Server-Initiale → Initiale des Kontonamens, den die Extension beim Verbinden mitbekommt (Exchange-Antwort `name`/`email` wie bei Mobile), sonst Server-Initiale.

- [ ] Punkte abarbeiten; Extension-Unit, Builds Chrome/Firefox, Extension-E2E normal und im WireCloud-Modus grün.
- [ ] Commit(s), Bericht.

### Task 8: Extension – Tests

**Files:** `apps/extension/test/*`, `apps/extension/e2e/*`.

Punkte:

- **D-T1** `saveDialog.test.ts`, `offer.test.ts`, `passkeyDialog.test.ts` haben TS-Typfehler (vitest prüft keine Typen) → Typen reparieren, Extension-Tests in den Typecheck aufnehmen.
- **A-T1** `autofill.test.ts` ist reihenfolgeabhängig → Zustand pro Test zurücksetzen, Test mit zufälliger Reihenfolge (`--sequence.shuffle`) im Bericht.
- **A-T2** `test/trusted.ts` nutzt jsdom-Interna → über öffentliche API (`isTrusted`-Ersatz per `Event`-Wrapper).
- **A-T3** X6-6, X6-7, X11-4, X11-10 schwache Tests → jeweils eine echte Prüfung des Verhaltens.

- [ ] Punkte abarbeiten; Extension-Unit und Typecheck grün.
- [ ] Commit(s), Bericht.

### Task 9: Desktop – Rust

**Files:** `apps/desktop/src-tauri/src/**`, `docs/desktop.md`, `docs/CLIENT.md`.

Punkte:

- **D-A1** Zwei Freigabe-Dialoge (SSH-Agent, Socket) können gleichzeitig offen sein → gemeinsame Warteschlange, ein Dialog zur Zeit, Test.
- **D-A2** SSH-Agent verwirft `is_forwarding` → bei weitergeleiteter Sitzung im Freigabedialog anzeigen, Test.
- **D-A3** Erneutes `session-bind` erlaubt → zweites bind derselben Verbindung ablehnen, Test.
- **D-A4** Host-Zertifikate in `session-bind` vermutlich nicht unterstützt → unterstützen (Host-Schlüssel aus dem Zertifikat), Test mit Zertifikats-Vektor.
- **D-A5** Kein E2E gegen echtes sshd (Checkliste).
- **S-A1** SSH-Agent listet von ssh-key neu kodierte Zertifikatsbytes (nicht-kanonische CA-Zertifikate scheitern) → Original-Bytes des Zertifikats ausgeben, Test mit nicht-kanonischem Zertifikat.
- **S-A2** CLI-Dedupe verwirft das Zertifikat eines zweiten Items mit gleichem Schlüssel → nach (Schlüssel, Zertifikat) deduplizieren, Test.
- **D-S1** Socket: wartende Anfragen in Rust nicht ans Konto gebunden → beim Kontowechsel oder Sperren verwerfen, Test.
- **D-S2** Unbekannte Feldtypen werden herausgegeben → Allow-List der bekannten Typen, Test.
- **D-S3** TOTP-Doku „six-digit“ ungenau → Stellenzahl aus dem Eintrag.
- **D-P1** Kopplung: Slot vom gleichen Nutzer beliebig lange belegbar; Ablauf nur beim Öffnen des Popups geprüft → Ablauf mit Timer in Rust, Test.
- **D-P2** Gleichzeitige Starts überschreiben den Code → zweiter Start bekommt „belegt“, Test.
- **D-P3** „belegt/Limit“ erscheint als „abgelehnt“ → eigener Text (Stil des Kopplungs-Boards), Test.
- **D-C1** Alte Server-Origin bleibt bis zum App-Ende im HTTP-Scope → beim Trennen entfernen, Test.
- **D-C2** `connect_start` erweitert den Scope vor dem Rückruf → erst nach erfolgreichem Tausch, Test.
- **D-C3** Trennen ohne Timeouts → 5 s Timeout pro Abmelde-Aufruf, Test.
- **D-C4** Rückrufseite nur deutsch und meldet „verbunden“ vor dem Tausch → Sprache des Browsers (de/en), Meldung erst nach dem Tausch.
- **D-Q1** Offline-Queue: „Verwerfen“ auch bei wiederholbaren Fehlern → bei wiederholbaren Fehlern „Erneut versuchen“ statt „Verwerfen“, Test.
- **D-Q2** Konflikte nur im Speicher → in der Offline-Ablage, überleben den Neustart, Test.
- **D-Q3** Toter Create + neue Änderung → `IT-NF` gehalten → als neuer Create neu einreihen, Test.
- **D-L1** Re-Lock kurz nach dem Entsperren möglich → Leerlauf-Uhr beim Entsperren zurücksetzen, Test.
- **D-L2** Windows-Lockwatch-Fehler nicht geloggt → loggen (ohne Geheimnisse).
- **D-L3** Kein Delay-Inhibitor bei PrepareForSleep → Delay-Inhibitor über logind, sperren, dann freigeben; Test mit Mock-DBus.
- **D-H1** Windows Hello: Passwortprüfung über volles `vault.unlock` → nur Schlüssel ableiten und prüfen.
- **D-H2** Kein fsync vor rename → fsync der Datei und des Ordners.
- **D-H3** Kaputte Wrap-Datei gilt als „keine“ → als Fehler melden und neu einrichten anbieten, Test.
- **D-X1** `noAuth`-AuthClient aus der Extension kopiert → gemeinsamer Helfer in `packages/client`.
- **D-X2** Relay merkt stdin-EOF während des `extension.lock`-Long-Polls nicht → EOF während des Wartens beenden lässt den Prozess enden, Test.

- [ ] Punkte abarbeiten; Desktop-Rust-Tests, Clippy, Desktop-E2E grün.
- [ ] Commit(s), Bericht.

### Task 10: Desktop – Oberfläche

**Files:** `apps/desktop/src/**`, Tray-Code in `apps/desktop/src-tauri/src/`, `docs/design/boards.md`.

Punkte:

- **U-D1** Banner und Offene-Änderungen-Karte über dem Rahmen statt unter der Kopfzeile → unter der Kopfzeile wie im Board; Stapel bleibt auf 30vh begrenzt.
- **U-D2** Entsperr-Zeile zeigt Server-Host statt Namen → Kontoname, Host als zweite Zeile.
- **U-D3** `aria-label` auf `span` beim Kopplungscode → auf ein Element mit Rolle (`role="status"` oder Code als `output`).
- **U-D4** „Freigabe gilt“-Knöpfe geben sofort frei (akzeptieren, steht in der Merkliste).
- **D-U1** Tray-Texte fest deutsch → aus den App-Locales (de/en).
- **D-T2** Accept-Error-Pause ohne Test → Test.
- **D-T3** Parallele Agent-Anfragen: „zweite wartet noch“ nicht geprüft → Test (mit D-A1).
- **D-T4** Merge-Toast-Text nicht geprüft → Desktop-E2E prüft den Text.

- [ ] Punkte abarbeiten; Desktop-E2E grün, Fotos der geänderten Ansichten neu.
- [ ] Commit(s), Bericht.

### Task 11: Mobile – Sicherheit und Verhalten

**Files:** `apps/mobile/src/**`, `apps/mobile/modules/**`, `packages/client/src/**`, `docs/mobile.md`.

Punkte:

- **M-1** „Anfrage von <App>“ nutzt den von der App gewählten Namen (eine App namens „Chrome“ fälscht ihn) → Name und Paketname, z. B. „Anfrage von Chrome (com.evil.app)“; Kotlin- und vitest-Test.
- **M-2** Nach 401 geretteter Entwurf wird beim Trennen nicht gelöscht → beim Trennen und beim Kontowechsel löschen, Test.
- **M-3** `lockIfDue` vor einer Passkey-Antwort schlägt offen fehl → bei Fehler sperren und nicht antworten, Test.
- **M-4** Zwischenablage: `ClipboardClearService` mit `token == null` stoppt ohne `startForeground` → zuerst `startForeground`, dann stoppen, Test.
- **M-5** Zwischenablage unter Android 14 ungeprüft (Checkliste).
- **M-6** Passkey: `SaveSheet`-Rücknahme läuft nicht, wenn `finishCreate` wirft → auch im Fehlerfall zurücknehmen, Test.
- **M-7** Rücknahme und Abbruch nicht durchgehend geprüft → Maestro-Ablauf für den Abbruch in Phase 10.
- **M-8** Share-Regeln doppelt in Mobile und Web → nach `packages/client`, beide nutzen sie; bestehende Tests grün.
- **M-9** Kein Fetch-Timeout im Mobile-Client → 30 s Timeout, Fehler „Server nicht erreichbar“, Test.
- **M-10** QR hinter einem Proxy zeigt die falsche Adresse → Web-App nutzt `PUBLIC_URL` aus `/api/v1/instance` für den QR-Code, Test.
- **M-11** Testvektor-Signaturen kommen aus dem Kern selbst → Signatur im Vektor-Skript unabhängig erzeugen (deterministisches ECDSA nach RFC 6979 in Node), Vektor bleibt byte-gleich.
- **M-12** `SheetRoot` liegt in `autofill/AutofillRoot.tsx`, obwohl Passkeys ihn auch nutzen → eigene Datei `components/sheet/SheetRoot.tsx`.
- **M-13** Download-Link zeigt auf die Releases-Seite des privaten Repos (Checkliste: Repo öffentlich oder Link anpassen).

- [ ] Punkte abarbeiten; Mobile-vitest, Kotlin-Tests, tsc, Gradle-Build, Maestro 1 bis 10 in einem Lauf grün, Emulator endet im alten Zustand.
- [ ] Commit(s), Bericht.

### Task 12: Mobile – Oberfläche, iOS, E2E

**Files:** `apps/mobile/src/**`, `apps/mobile/modules/autofill/ios-extension/*`, `apps/mobile/e2e/*`, `docs/mobile.md`.

Punkte:

- **M-14** Dunkler Modus erst nach Neustart → `expo-system-ui` (zu SDK 58 passend), Wechsel ohne Neustart; Maestro-Foto.
- **M-15** Website-Wert zeigt die volle URL, Boards zeigen den Host → Host anzeigen, volle URL beim Öffnen/Kopieren.
- **M-16** iOS: Erweiterung schreibt den Passkey vor `completeRegistrationRequest` → erst nach erfolgreichem Abschluss vormerken (ungeprüft, Swift).
- **M-17** iOS: Identitäts-Prüfung setzt eine `.domain`-Kennung voraus (Checkliste: auf dem Mac prüfen).
- **M-18** iOS: App-Texte sagen „Fingerabdruck“ statt „Face ID“ → auf iOS „Face ID“ (Plattform-Abfrage), Test.
- **M-19** iOS: Info.plist-Texte nur deutsch → englische Texte über `InfoPlist.strings` per Config-Plugin, Plugin-Test.
- **M-20** Autofill-E2E tippt die System-Vorschlagsliste über die Bildschirmposition (akzeptieren, dokumentiert).
- **M-21** Restore-Testgerüst (`adb=false`) nicht im Repo → als `apps/mobile/e2e/restore.test.sh` mit Aufruf in der e2e-README.
- **M-22** Foto M-Passkey zeigt die System-Abfrage über dem Sheet → Foto des Sheets vor der Abfrage.
- **M-23** Große Tresore: etwa 800 MB PSS und 168 s bis zur Liste bei 10 000 Einträgen (Debug) → einmal mit Release-Build im Emulator messen, Zahl in `docs/mobile.md`; liegt sie über 300 MB oder 30 s: Liste der Ursachen und eine Zeile in der Merkliste.

- [ ] Punkte abarbeiten; Mobile-vitest, Plugin-Test, tsc, Maestro 1 bis 10 in einem Lauf grün.
- [ ] Commit(s), Bericht.

### Task 13: Server-Testlücken

**Files:** `apps/server/test/**`.

Punkte:

- **A-T4** Kein Test: `/get-session` mit Service-Konto-Cookie → 403 `PV-SVC`.
- **A-T5** Gleiche `vault-grants`-Seite zweimal abgerufen.
- **A-T6** C-K4 Read-Transaktion.
- **A-T7** W-E6 eigener Test statt 500-ms-Sleep im RED.
- **A-T8** W-E13 nur mit injiziertem P2034 → zusätzlich echter Konflikt mit zwei Transaktionen.
- **A-T9** 30-Tage-Grenze knapp davor nur im Sweep → auch über den Soll-Zustand.
- **A-T10** Durch Ablauf ruhendes Mitglied wird nicht durch das Paar geweckt → Test.
- **A-T11** D-T13 RED → Test nachholen.
- **A-T12** Leser ohne Schreibrecht kann Org-Meta nicht löschen → Test.
- **A-T13** W-A4, W-A8, `dropRef`, Cookie-Löschung → je ein Test.
- **S-T1** Notfall-Rennen-Tests mit 500 ms Warten → auf Zustand warten.
- **S-T2** core-wasm-Tests `newRecoveryCodes`/`dataKey` nahe am vitest-Timeout → eigenes Timeout oder kleinere Parameter im Test.

- [ ] Punkte abarbeiten; Server Unit + Integration und core-wasm-Tests grün.
- [ ] Commit(s), Bericht.

### Task 14: E2E-Helfer, Testdaten, Wackler

**Files:** `apps/web/e2e/**`, `apps/desktop/e2e/**`, `apps/server/test/helpers/**`.

Punkte:

- **A-T14** Einladung inline in `provisioner.spec.ts:200-205` → gemeinsamer Helfer.
- **A-T15** Kommentar `suiteServer.ts:4` → korrigieren.
- **A-T16** `startMailServer` beendet das Kind bei Timeout nicht → beenden.
- **S-T3** Keine maildev-E2E für Security-Mails → E2E für mindestens neue Anmeldung und Notfallzugriff.
- **S-T4** Schwache Tests: WLAN-QR „kein Passwort im DOM“, Erinnerung „Items laden“ → echte Prüfung.
- **U-T1** Keine Web-Testdaten mit langen Werten (200-Zeichen-Titel, 50 Tresore, 20 Orgs) → Seed und E2E, der die Darstellung prüft (Bounding-Box, kein Überlauf).
- **U-T2** Long-Value/Clamp-Tests prüfen nur Klassen → Darstellung prüfen.
- **U-T3** Notfall-Fotos laufen in der normalen E2E-Suite → nur mit dem Foto-Schalter wie die übrigen Fotos.
- **U-T4** Drei überlappende Screenshot-Helfer → einer.
- **U-T5** 360-px-Prüfung wartet nicht aufs Layout → warten.
- **U-T6** Rauschen in `vaultView.test.ts` und `transfer.test.ts` → stille Ausgabe.
- **D-T5** Web-E2E-Wackler `orgs.spec.ts:73` → Ursache suchen und beheben.
- **M-T1** Web-E2E-Wackler `account.spec.ts` Wiederherstellungscode (einmal rot in der Gesamtprüfung nach Phase 8) → Ursache suchen und beheben.
- **M-T2** Desktop-E2E-Wackler im Offline-Schritt (Editor-Timeout) → Ursache suchen und beheben.

- [ ] Punkte abarbeiten; Web-E2E, WireCloud-E2E, Desktop-E2E je zweimal hintereinander grün.
- [ ] Commit(s), Bericht.

### Task 15: Fehlende Board-Fotos

**Files:** `apps/web/e2e/**`, `apps/desktop/e2e/**`, `docs/design/boards.md`.

Punkte:

- **U-F1** Ohne Foto: Collection, Rotation, Recovery-pruefen, Nur-lesen, Org-gesperrt, Tarif-Limit, Org-WireCloud, Gesperrte-Daten → Zustände in der Foto-Suite herstellen und aufnehmen; wo ein Zustand nur im WireCloud-Modus geht, in der WireCloud-Suite.
- **U-F2** Ohne Foto: Desktop-Koppeln, Desktop-Update → in der Desktop-E2E aufnehmen.
- **U-F3** Konflikt-Board nicht gebaut → prüfen, ob die Web-App Offline-Konflikte überhaupt kennt; nein: (akzeptieren) mit Grund in `boards.md`.

- [ ] Punkte abarbeiten; Fotos in `boards.md` eintragen.
- [ ] Commit(s), Bericht.

### Task 16: Release – lokal und Checkliste

**Files:** `scripts/*`, `.github/workflows/*`, `docs/releasing.md`, `docs/CLIENT.md`, `crates/core/tests/vectors/*`.

Lokal:

- **A-R1** `scripts/extension-sources.sh:9` erzeugt bei fehlender Version stumm `wirevault-extension--sources.zip` → abbrechen, Test.
- **A-R2** `docs/releasing.md`: Zeilenumbruch in der Checkliste, lange AMO-Zeile → korrigieren.
- **A-R3** `scripts/*.test.mjs` nicht in CI → in einen bestehenden CI-Job (mit `if`-Bedingung).
- **F-R2** SHA256SUMS für die CLI-Binaries fehlen → im Release-Workflow erzeugen und anhängen.
- **F-R3** smoke-compose.sh und smoke-image.sh seit Phase 6 nie gelaufen → hier lokal laufen lassen, Fehler beheben.
- **F-R4** Wertformen der Eintragsfelder einfrieren → `docs/CLIENT.md` erklärt die Wertformen als Version 1, ein Testvektor pro Feldtyp prüft sie; ältere Clients, die Einträge mit Zertifikat ablehnen, stehen als Hinweis dabei.
- **F-R5** Desktop-App und CLI zusammen ausliefern → in `docs/releasing.md` als Regel mit Grund.
- **D-R1** Release braucht zwei Freigaben; das Image ist vor den Desktop-Builds öffentlich → Release als Entwurf zuerst, beide parallel, Veröffentlichung am Ende.
- **S-D1** Einige lange CLIENT.md-Zeilen → umbrechen.

Checkliste in `docs/releasing.md` („Vor dem ersten Release“), geordnet: Schlüssel und IDs, Workflow-Probelauf, Handtests je Plattform, Stores:

- **A-R4** Firefox `scripting.updateContentScripts` von Hand prüfen; echte Icons; Handtest Firefox/Edge (Checkliste).
- **D-R2** Handtests Windows (Node 26), macOS, echtes GNOME/KDE; nach Sperre der Extension kein `wirevault.exe` übrig (Checkliste).
- **D-R3** Update-Schlüsselpaar (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_UPDATER_PUBKEY`); Chrome-/Edge-Store-IDs in `manifests.rs` `CHROMIUM_IDS` (Checkliste).
- **D-R4** Erstes `X.Y.Z-rc.N` als erster Workflow-Lauf; macOS-CI, `cargo audit`, Runner `ubuntu-22.04` prüfen (Checkliste).
- **F-R6** release.yml-Probelauf: Runner `ubuntu-22.04-arm`, macOS-Build der CLI, Windows-CI mit Toolchain 1.96.0 (Checkliste).
- **F-R7** Handtests CLI: Keyring-Altlast bei Datei-Fallback, Windows-Pipe eines anderen Benutzers, Windows-OpenSSH gegen `wirevault ssh-agent`, Konsolen-Flush bei `--confirm`, Strg+C in `run`, macOS-Keychain (Checkliste).
- **S-R1** Handtests sshd mit `TrustedUserCAKeys`, Desktop-Benachrichtigung unter Windows/macOS, Mark-of-the-Web bei Anhang-Downloads (Checkliste).
- **D-R5** E2E gegen echtes sshd (= D-A5) (Checkliste).
- **M-R1** iOS: Mac-Liste aus `docs/mobile.md` (= M-17), Android-14-Zwischenablage (= M-5), Download-Link (= M-13) (Checkliste).

- [ ] Punkte abarbeiten; `smoke-compose.sh`, `smoke-image.sh`, `extension-sources.sh`, YAML-Prüfung, Format, Lint.
- [ ] Commit(s), Bericht.

### Task 17: Abschluss und Gesamtlauf

**Files:** `docs/*`, BAUPLAN, CHANGELOG.

- [ ] Jede ID aus T1 bis T16 hat im zusammengeführten Bericht genau einen Status.
- [ ] Merklisten bereinigen: was in diesem Plan als `akzeptiert` endet, steht an seiner Doku-Stelle; was `Checkliste` ist, steht in `docs/releasing.md`.
- [ ] **Gesamtlauf**, strikt nacheinander über `heavy`, jeweils `free -h` davor: `cargo test --workspace`, Clippy, `npm test` (alle Workspaces), Server-Integration, Typecheck, Format, `npm run lint` als ein Befehl, Builds (Server, Web, CLI, Extension Chrome/Firefox, `web-ext lint`), Haupt-E2E, WireCloud-E2E, Extension-E2E normal und im WireCloud-Modus, Desktop-Rust und Desktop-E2E, Mobile: Kotlin-Tests, Gradle-Build, Maestro 1 bis 10 in einem Lauf. Jeder Schritt endet mit 0.
- [ ] BAUPLAN-Status und CHANGELOG („Aufräumen nach Phase 8“).
- [ ] Commit(s), Bericht mit Gesamttabelle aller IDs.
