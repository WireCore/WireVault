# WireVault: Bauplan für einen eigenen Passwort- und Secret-Manager

Status: v0.29, 2026-12-27 (Die CI ist schneller: Jobs hängen nicht mehr in einer Kette, die Web-E2E laufen in vier Shards auf einem einmal gebauten Stand, ein Job prüft die Mobile-App ohne Build, und ein Job läuft nur, wenn eine Änderung seinen Bereich betrifft (`scripts/ci-changes.mjs`, Abschnitt 11.2); auf GitHub lief davon noch nichts. Die Mobile-App öffnet große Tresore schneller: mit 10 000 Einträgen im Release-Build auf dem Emulator 7 bis 14 s bis zur Liste beim ersten und 9 bis 20 s beim späteren Entsperren, im Median unter 300 MB, siehe Abschnitt „Mobile-Leistung bei großen Tresoren“. Das Aufräumen nach Phase 8 ist umgesetzt: die 189 geparkten Punkte aus dem ersten Aufräumen und den Phasen 4 bis 8 sind behoben, waren schon erledigt oder sind als akzeptiert dokumentiert; was sich nur von Hand, mit Schlüsseln oder im ersten Release-Lauf prüfen lässt, steht als geordnete Checkliste „Vor dem ersten Release“ in `docs/releasing.md`, siehe Abschnitt „Aufräumen nach Phase 8“. Phase 8 ist umgesetzt: die Mobile-App mit React Native (D20), Android im Emulator geprüft, iOS geschrieben, aber ungeprüft; Entscheidungen und Abweichungen im Abschnitt „Phase 8“. Phase 7 ist umgesetzt, Entscheidungen und Abweichungen im Abschnitt „Phase 7“; Phase 6 ist umgesetzt, Entscheidungen und Abweichungen im Abschnitt „Phase 6“. Davor: Phase 3, das Aufräumen nach Phase 3, Phase 4 (Desktop-App) und Phase 5 (CLI, Service-Konten, MCP) sind umgesetzt, die Desktop-E2E laufen im Compose-Profil `desktop`; offen sind die Prüfungen unter Windows und macOS von Hand (Checklisten „Desktop hand test“ und „CLI hand test“ in `docs/releasing.md`, unter Windows fehlt Node 26) und die Veröffentlichung des Releases 0.1.0. Verlauf der Versionen und Phasen: `CHANGELOG.md`; Entscheidungen in Abschnitt 4, Protokoll in `docs/CLIENT.md`. Firefox und Edge sind nur von Hand zu prüfen, Checkliste in `docs/spikes/extension.md`). Phase 0 ist abgeschlossen (Ergebnisse in `docs/spikes/phase0.md`), D11 ist danach bestätigt. Alle Fragen F1 bis F10, die Feature-Runden R1 bis R8 und die Fragen aus der Prüfung P1 bis P4 sind beantwortet (Abschnitt 15), alle Entscheidungen in Abschnitt 2 sind bestätigt. Entscheidungen, die du schon getroffen hast, stehen in Abschnitt 2 als **gesetzt**. Alles mit **Vorschlag** ist meine Empfehlung und noch nicht abgestimmt.

Aufwandsangaben (S/M/L) sind Schätzungen. Aussagen über Bibliotheken, die vor der Umsetzung geprüft werden müssen, sind mit **Spike** markiert. Grundlage sind die Projekte WireTerm-Server, WireTerm (Tauri), CustomerAccountCenter/Frontend, WireLock/browser-extension und WireCloud sowie eine Recherche vom 2026-12-08 (Quellen in Abschnitt 17).

---

## 1. Zweck und Abgrenzung

WireVault ist ein selbst hostbarer Passwort- und Secret-Manager mit Zero-Knowledge-Verschlüsselung, vergleichbar mit 1Password und Bitwarden. Er läuft standalone per Docker Compose oder eingebunden in WireCloud.

**Ziele**
- Zugangsdaten, SSH-Keys, API-Keys, TOTP und Notizen für Personen und Teams sicher speichern und teilen.
- Alle Zielgruppen gut abdecken (F1): Privatnutzer und Familien (einfache Bedienung, Autofill), Teams und Firmen (Teilen, Rechte, Recovery, Audit), IT und Entwickler (SSH, CLI, Automation).
- Zero-Knowledge: Der Server sieht nie Klartext, auch keine Metadaten wie Titel oder URLs.
- SSH ist ein Kernthema, nicht nur ein Eintragstyp: Upload in allen gängigen Formaten, Erzeugen, SSH-Agent, Anbindung an WireTerm.
- Prüfung auf geleakte Passwörter (HIBP) und Vault-Health.
- API-first: Alles, was die Oberflächen können, geht über eine dokumentierte API (OpenAPI). Dazu eine CLI und Anbindungen für Automation und KI-Agenten.
- Einfacher Betrieb: Ein Image auf Docker Hub plus MariaDB, eine `docker-compose.prod.yml`.
- Gleiche Konventionen wie WireTerm, damit Wissen und Code wiederverwendbar sind.

**Nicht-Ziele (vorerst, Vorschlag)**
- Keine Mobile-Apps im ersten Release. Sie kommen mit Phase 8 (D20, Android zuerst, dann iOS). Die Browser-Extension ist eingeplant (Phase 3).
- Passkeys kommen mit der Browser-Extension (Phase 3), nicht in Desktop oder Web.
- Kein SAML und kein SCIM. Föderation kommt über WireCloud.
- Kein Klartext-Zugriff des Servers, auch nicht für Admin-Funktionen. Server-seitige Suche, Server-seitiger HIBP-Abgleich gespeicherter Passwörter usw. sind damit ausgeschlossen.

---

## 2. Entscheidungen

| # | Thema | Entscheidung | Status |
|---|---|---|---|
| D1 | Backend | Node + Fastify, Struktur wie WireTerm-Server | gesetzt |
| D2 | Datenbank | Prisma mit MariaDB als primärer Datenbank | gesetzt |
| D3 | Web-Frontend | Vue 3, Struktur wie CustomerAccountCenter/Frontend | gesetzt |
| D4 | Desktop | Tauri 2, Struktur wie WireTerm-Client | gesetzt |
| D5 | Veröffentlichung | Open Source auf GitHub, Images auf Docker Hub, Installation per `docker-compose.prod.yml` | gesetzt |
| D6 | WireCloud | Einbindung wie WireTerm (`AUTH_MODE=wirecloud`) | gesetzt |
| D7 | Leak-Check | Prüfung gegen Have I Been Pwned (Pwned Passwords) | gesetzt |
| D8 | SSH-Keys | Erzeugen und Hochladen in allen gängigen Formaten | gesetzt |
| D9 | Automation | CLI, API, MCP prüfen | gesetzt (MCP-Umfang: F4) |
| D10 | Repo-Struktur | Monorepo mit npm-Workspaces und Cargo-Workspace (Abschnitt 4) | gesetzt |
| D11 | Krypto-Kern | Ein Rust-Kern, nativ für Desktop und CLI, als WASM fürs Web (Abschnitt 6) | gesetzt (F3), nach Phase 0 bestätigt: Argon2id im Browser 226–242 ms, WASM 464 KiB gzip |
| D12 | Kryptoschema | Das WireTerm-Schema (Argon2id, X25519, XChaCha20-Poly1305, HKDF, Recovery-Codes, Key-Versionen) übernehmen und erweitern | gesetzt |
| D13 | Auslieferung | Ein Docker-Image `wirecore/wirevault`: Fastify liefert API und Web-App aus | gesetzt |
| D14 | Lizenz | AGPL-3.0-only wie WireTerm-Server, für alle Teile des Monorepos | gesetzt (F7) |
| D15 | UI-Bibliothek | WireLayer (`@wirecore/wirelayer-vue`, `-recipes`, `-blocks-vue`) für alle Oberflächen: Web, Desktop und Browser-Extension (Popup, Seitenleiste, Dialoge im Content-Script). Gemeinsame Bausteine in `packages/ui`. WireComponents und wirestyle sind veraltet. | gesetzt |
| D16 | Versionierung | Eine Versionsnummer für alle Teile. Ein Tag `X.Y.Z` erzeugt Image, Desktop-Builds und CLI-Binaries. | gesetzt |
| D17 | MCP | Lokal in der CLI, gibt Referenzen statt Werten zurück. Klartext nur per Opt-in mit Freigabe in der Desktop-App. Kein MCP auf dem Server. | gesetzt (F4) |
| D18 | Zielgruppe | Alle Bereiche gleichwertig: Privat, Teams/Firmen, IT/Entwickler | gesetzt (F1) |
| D19 | Browser-Extension | Eigener Client mit Autofill (Chrome/Edge/Firefox, später Safari), Struktur wie WireLock/browser-extension (WXT + Vue) | gesetzt (F2) |
| D20 | Mobile-Apps | Eigene App für Android und iOS mit React Native (Expo) und WireLayer Native (`@wirecore/wirelayer-native`); Android zuerst, iOS danach; voller Umfang des Designs (D44) in einer Phase (Phase 8). Vorher F2: „vorerst nein“ | gesetzt (2026-12-23) |
| D21 | Account-Recovery | Org-Admins können Konten von Mitgliedern wiederherstellen; pro Organisation abschaltbar, nur bei D36 an. Ein anderer Owner oder Admin mit Org Key bestätigt von Hand nach Fingerprint-Vergleich; der alte Kontoschlüssel wird versiegelt und kommt mit altem Master-Passwort oder Recovery-Code zurück | gesetzt (F6, präzisiert in 2c) |
| D22 | Passwörter | Zwei Passwörter: Login (better-auth bzw. WireCloud) und Master-Passwort, wie WireTerm | gesetzt (F5) |
| D23 | Reihenfolge | Browser-Extension (Phase 3) vor Desktop (Phase 4) | gesetzt (F10) |
| D24 | Code-Signing | Vorerst ohne Kosten (unsigniert wie WireTerm), Signierung ist für später eingeplant (11.2) | gesetzt (F8) |
| D26 | Eintragsmodell | Einträge bestehen aus typisierten Feldern; Eintragstypen sind Vorlagen. Eigene Felder an jedem Eintrag, eigene Typen für User und Organisationen (8.1) | gesetzt |
| D27 | Vorlagen-Änderungen | Weich verbunden: neue Vorlagenfelder erscheinen bei allen Einträgen des Typs, entfernte Felder bleiben als eigene Felder erhalten | gesetzt (R2) |
| D28 | Team-Zugriff | Team-Schlüssel; neue Mitglieder bekommen ihn automatisch von einem geöffneten berechtigten Client. Optional betreibt eine Org einen Provisioner für sofortige Freigabe rund um die Uhr. Gleicher Ablauf standalone und mit WireCloud (6.4) | gesetzt (R1) |
| D29 | Offline | Offline bearbeiten mit Zusammenführen auf Feldebene, ab der Desktop-App (Phase 4) | gesetzt (R3) |
| D30 | Schlüsselschema-Erweiterungen | Notfallzugriff, Vier-Augen-Freigabe, Entsperren per FIDO2/Biometrie und Travel Mode kommen; das Schema sieht sie von Anfang an vor (6.5) | gesetzt (R4) |
| D31 | Vaults und Collections | Ein Eintrag liegt in genau einem Vault (Rechte hängen am Vault). Zusätzlich Collections zum Gruppieren über Vaults hinweg, ohne eigene Rechte (8.2) | gesetzt (R5) |
| D32 | Passkeys | Speichern und Nutzen von Passkeys kommt direkt mit der Browser-Extension (Phase 3) | gesetzt (R6) |
| D33 | Freigaben | Send, Reverse Send und Einzelfreigabe von Einträgen kommen (6.7) | gesetzt (R7) |
| D34 | Mobile-Tauglichkeit | Der Rust-Kern bleibt mobil-tauglich: keine Desktop-Abhängigkeiten im Kern, CI baut ihn auch für Android | gesetzt (R8) |
| D35 | Schlüssel pro Mitgliedschaft | Jede Org-Mitgliedschaft hat ein eigenes Keypair unter dem User Key. Org-Recovery gibt nur die Daten dieser Org frei (6.2) | gesetzt (P1) |
| D36 | Admins und Org-Vaults | Owner und Admins können alle Org-Vaults lesen, pro Org abschaltbar. Ist es aus, kann der letzte Verwalter eines Vaults nicht austreten | gesetzt (P2) |
| D37 | Provisioner früh | Schlanker Provisioner schon in Phase 2, volle CLI in Phase 5 | gesetzt (P3) |
| D38 | Vertrauen in Org-Schlüssel | Risiko hingenommen und sichtbar gemacht: Org-Fingerprint beim Beitritt, Audit-Log, Mail bei Recovery; später Key Transparency | gesetzt (P4) |
| D39 | Registrierung (lokaler Modus) | Der erste Account wird Instanz-Admin, danach nur per Einladungslink. `REGISTRATION=open` schaltet die offene Registrierung ein | gesetzt |
| D40 | Mailserver | SMTP ist optional. Ohne SMTP: keine E-Mail-Bestätigung, Einladungen als kopierbarer Link, Reset des Login-Passworts nur über einen Link, den der Instanz-Admin erzeugt | gesetzt |
| D41 | 2FA für den Login | TOTP mit Backup-Codes und Passkey-Anmeldung (better-auth). Der Instanz-Admin kann 2FA für alle Konten vorschreiben und die 2FA eines Kontos zurücksetzen | gesetzt |
| D42 | Import | Bitwarden JSON (auch passwortgeschützt) und CSV, Chrome-/Edge-/Firefox-CSV, generisches CSV mit Spaltenzuordnung, eigener verschlüsselter Export | gesetzt |
| D43 | Export | Verschlüsseltes JSON mit eigenem Export-Passwort, enthält auch Papierkorb und Versionsverlauf; CSV nur mit Warnung | gesetzt |
| D44 | Oberflächen-Design | Verbindliche Vorlage für alle Clients ist das Design-Artifact „WireVault Oberfläche: Web, Desktop und Mobile“ (https://claude.ai/artifact/1A5ryNTnBN4rJrLEgQcRJM): Seiten „Web und Desktop“, „Mobile App“, „Browser-Extension“ und „WireLayer-Grundlagen“ (die Seite „Login-Vorschläge“ zählt nicht). Daraus kommen Farben (WireLayer-Tokens `--wc-*`, hell und dunkel), Schrift (Schibsted Grotesk, JetBrains Mono für Werte; eingebunden, nicht von Google Fonts geladen), Logo, Layout und Komponentenwahl. Web, Desktop und Extension werden in Phase 7 angeglichen, die Mobile-App entsteht in Phase 8 direkt danach | gesetzt (2026-12-23) |
| D25 | Name | „WireVault“ ist fest. Repo `github.com/WireCore/WireVault`, Images `wirecore/wirevault` und `ghcr.io/wirecore/wirevault` | gesetzt (F9) |

---

## 3. Architektur

```
                         ┌────────────────────────────────────────┐
                         │  Docker-Image wirecore/wirevault       │
  Browser ── HTTPS ───►  │  Fastify: /api/*  (JSON, OpenAPI)      │
  (Web-App, WASM-Kern)   │           /*      (Vue-Build, statisch)│ ──► MariaDB
                         │           /wc/v1/* (WireCloud-Events)  │ ──► Volume: Anhänge
  Desktop (Tauri) ─────► │  Server speichert nur Ciphertext       │
  Browser-Extension ───► │                                        │
  CLI (Rust) ──────────► └────────────────────────────────────────┘
      │                                   ▲
      │ lokaler Socket                    │ JWT (EdDSA, JWKS)
      ▼                                   │
  WireTerm, Skripte, MCP-Clients      WireCloud (optional)
```

- **Server:** Speichert verschlüsselte Blobs, Schlüssel-Grants, Rechte, Audit-Log. Er prüft Rechte, entschlüsselt aber nie. Dadurch ist er klein und leicht zu prüfen, und ein Datenbank-Dump verrät nichts außer der Struktur (Anzahl Einträge, Größen, Zeitstempel).
- **Clients:** Alle Krypto-Operationen laufen im Client. Web, Desktop und CLI nutzen denselben Rust-Kern (D11).
- **Desktop-Integration:** Die entsperrte Desktop-App bietet einen lokalen Socket (Unix-Socket bzw. Named Pipe). CLI, WireTerm und der MCP-Server können darüber Werte anfordern, ohne selbst das Master-Passwort zu kennen. Jede Anfrage braucht eine Freigabe in der Desktop-App, das Muster ist die 1Password-Desktop-Integration. Das beantwortet zwei häufige Wünsche: „CLI an die entsperrte GUI hängen“ und „CLI zu langsam“.
- **Extension und Desktop:** Ist die Desktop-App installiert, entsperrt sie die Browser-Extension mit (Native Messaging). Bei Bitwarden ist das ein Wunsch mit 326 Votes. Ohne Desktop-App funktioniert die Extension eigenständig.

---

## 4. Repo-Struktur (D10)

Du hast mir die Wahl überlassen. Ich empfehle **ein Monorepo** `github.com/WireCore/WireVault`, anders als bei WireTerm.

```
WireVault/
├── apps/
│   ├── server/        Fastify + Prisma (Layout wie WireTerm-Server: config/, routes/, services/, lib/, utils/, templates/)
│   ├── web/           Vue 3 + Vite + WireLayer (Layout wie CAC-Frontend)
│   ├── desktop/       Tauri 2; nutzt die Vue-Oberfläche aus apps/web bzw. packages/ui
│   ├── extension/     Browser-Extension (WXT + Vue, Layout wie WireLock/browser-extension), nutzt core-wasm und packages/ui
│   └── mobile/        React Native (Expo) + WireLayer Native für Android und iOS, Kern nativ über eine Rust-Hülle (Phase 8)
├── crates/
│   ├── core/          Rust: Kryptoschema, Item-Modelle, SSH-Key-Parser, Import-Parser, Sync-Logik
│   ├── core-wasm/     wasm-bindgen-Hülle um core für die Web-App
│   └── cli/           Rust-Binary `wirevault` (CLI, Agent-Modus, MCP-Server)
├── packages/
│   ├── api-types/     Aus dem OpenAPI-Schema generierte TS-Typen und Client
│   ├── client/        API-Aufrufe, Krypto-Backend, Sync und Stores (Web und Extension, seit Phase 3)
│   └── ui/            Gemeinsame Vue-Komponenten und Seiten (Web und Desktop)
├── docker/            prod- und dev-Dockerfiles, docker-compose.yml, docker-compose.prod.yml
├── docs/              CLIENT.md (Protokoll), Kryptografie, Self-Hosting
└── .github/workflows/ ci.yml, release.yml, api-docs.yml
```

**Browser-Extension (Stand v0.20, Phase 3):**
- **Gemeinsamer Code:** `packages/client` (`@wirevault/client`) und `packages/ui` (`@wirevault/ui`) sind aus der Web-App herausgelöst; die Web-App verhält sich unverändert. Der Transport ist beim Start wählbar: `cookie` (Web-App) oder `bearer` (Extension). `core-wasm` läuft in der Extension im Hintergrund im selben Prozess (ein MV3-Service-Worker kann keinen Worker starten); Argon2id beim Entsperren läuft im Popup in einem Worker.
- **Verbinden über die Web-App:** Die Extension öffnet `/connect-extension`, man meldet sich dort wie gewohnt an (lokal oder über WireCloud), die Web-App lässt den Server eine eigene Extension-Sitzung anlegen (Bearer, höchstens 10 je Konto, nie „frisch“, nur `/api/v1`) und gibt das Token per `postMessage` an ein Content-Script, das nur auf der Server-Adresse läuft. Der Hintergrund prüft die Herkunft samt Port über `sender.origin`. Ein eigener Client in WireCloud ist dafür nicht nötig (10.1).
- **Ablage:** Token und Offline-Kopie (Chiffrat vom Server) liegen in der IndexedDB der Extension, an die Content-Scripts nicht herankommen. Der entsperrte Schlüssel liegt in `storage.session` (Chrome und Edge: nur für die Extension selbst, `TRUSTED_CONTEXTS`; Firefox kennt das nicht, dort versiegelt mit einem nicht exportierbaren Schlüssel aus der IndexedDB). Auto-Lock nach 15 Minuten (1 bis 240, oder nur beim Beenden des Browsers) und mit der Bildschirmsperre; kopierte Geheimnisse verlassen die Zwischenablage nach 30 s.
- **Autofill:** Die Content-Scripts laufen erst, wenn der Nutzer den optionalen Zugriff auf alle Seiten (`<all_urls>`) erteilt hat; fehlt er, zeigt das verbundene Popup „Auf allen Seiten erlauben“ und fragt den Browser beim Klick danach. Das Matching macht der Kern (Feld `match` an URL-Feldern: `domain` als Standard über die Public Suffix List mit privaten Einträgen aus `tldts`, `host`, `regex`, `never`); einen `https`-Eintrag gibt es auf einer `http`-Seite nur mit Rückfrage. Geheimnisse gibt der Hintergrund erst beim Ausfüllen nach einem echten Klick (oder dem Tastenkürzel) heraus und prüft dabei den Eintrag erneut gegen den anfragenden Frame; nie in fremde iframes oder unsichtbare Felder. Liste und Dialoge liegen in einem geschlossenen Shadow DOM mit Klicksperre (mindestens 300 ms sichtbar und von der Seite unverändert, pro Frame geprüft).
- **Speichern und Generator:** Erfasst wird nur, was der Nutzer wirklich eingegeben hat, oder das Passwort, das der Hintergrund selbst erzeugt hat (30 Minuten gemerkt). Die Erfassung liegt versiegelt in `storage.session` (2 Minuten), damit sie das Verlassen der Seite und einen beendeten Service Worker übersteht; geschrieben wird nur nach einem Klick. „Nie für diese Seite“ und die Passkey-Einstellungen (an/aus, je Seite) liegen in der IndexedDB der Extension.
- **Passkeys:** ES256, der private Schlüssel im Feldtyp `passkey` des verschlüsselten Eintrags (höchstens 8 je Eintrag). Herkunft und `rpId` kommen aus `sender`, nie von der Seite; erstellt oder signiert wird erst nach einem Klick in der Rückfrage. Die Flags BE und BS sind gesetzt (der Passkey wird mit dem Vault synchronisiert). Liegt einer der `excludeCredentials` im Vault, fragt die Extension zuerst. Gesperrt, ohne passenden Passkey, abgelehnt oder in fremden iframes antwortet der Browser.
- **Firefox:** ab 140 (Android 142), weil `data_collection_permissions` die eingebaute Einwilligung braucht. Firefox und Edge sind nur von Hand zu prüfen (Checkliste in `docs/spikes/extension.md`, noch offen).
- **Bekannte Restrisiken** (`docs/CLIENT.md`, „Known limitations“): ein Element mit `pointer-events: none` über dem Overlay (braucht XSS auf einer passenden Seite), die für die Seite sichtbare Anwesenheit des Overlays, ein Listener der Seite in der Capture-Phase des Fensters, der bei jedem echten Tastendruck den Wert tauschen kann, und die unterschiedliche Größe von Speichern- und Aktualisieren-Dialog.

**Desktop-App (Stand v0.22, Phase 4):** Anleitung in `docs/desktop.md`, Protokoll in `docs/CLIENT.md` („Desktop app“).
- **Aufbau:** Tauri 2 unter `apps/desktop` (Rust-Crate `wirevault-desktop`, im Cargo-Workspace, aber nicht in `default-members`, weil sie WebKitGTK braucht; gebaut und getestet im Compose-Profil `desktop`). Die App zeigt die Seiten der Web-App (`@web`) mit `packages/client` im Bearer-Modus; HTTP läuft über das HTTP-Plugin von Tauri (rustls mit ring).
- **Verbinden über die Web-App:** Die App öffnet `/connect-desktop` im Browser, man meldet sich dort an (lokal oder über WireCloud) und klickt „Desktop-App verbinden“. Der Server gibt einen Einmal-Code an einen Rückruf-Server der App auf `127.0.0.1`, die App tauscht ihn mit ihrem PKCE-`verifier` gegen eine eigene Desktop-Sitzung (höchstens 10 je Konto, nie „frisch“, im WireCloud-Modus 12 Stunden). Das Token liegt im Schlüsselspeicher des Systems. Ein eigener Client in WireCloud ist nicht nötig (10.1).
- **Offline:** Offline-Kopie wie in der Extension, dazu Offline-Bearbeitung (nur Desktop): Änderungen warten versiegelt in einer Warteschlange je Konto und gehen der Reihe nach raus, bei `409` auf Feldebene zusammengeführt (6.6).
- **Sperren:** Auto-Lock nach Leerlauf (Windows: Leerlauf des Systems, sonst Nutzung der App), sofort bei Systemsperre und Ruhezustand (Windows, Linux mit logind); Zwischenablage nach 30 s geleert.
- **SSH-Agent, Desktop-Integration, Extension:** SSH-Agent (Unix-Socket bzw. Named Pipe) mit Freigabe je Signatur und Host aus `session-bind@openssh.com`; lokaler Socket mit JSON-Zeilen (`crates/desktop-ipc`) für CLI und WireTerm mit Freigabe je Programm; Native Messaging für das gemeinsame Entsperren mit der Extension nach Kopplung mit sechsstelligem Code. Alles aus, bis man es einschaltet.
- **Windows Hello:** Der Kontoschlüssel wird mit einem Schlüssel versiegelt, den nur eine Windows-Hello-Signatur ergibt, und lokal abgelegt; nur unter Windows.
- **Release:** `release.yml` baut mit tauri-action NSIS, deb, rpm, AppImage und DMG (macOS universal), unsigniert (D24), mit signiertem `latest.json` für den Updater; das Release bleibt Entwurf, bis `latest.json` geprüft ist (`docs/releasing.md`). Kein `.msi`, weil WiX Vorabversionen wie `rc.1` ablehnt.

**Warum Monorepo:**
- Web, Desktop und CLI teilen den Krypto-Kern. Ändert sich das Schema, müssen alle Teile im selben Commit mitziehen. Mit getrennten Repos braucht man dafür Paket-Releases und Versionsabgleich.
- Web, Desktop und Browser-Extension teilen die Vue-Oberfläche. Bei WireTerm gibt es keine Web-App, deshalb stellt sich die Frage dort nicht.
- Die API-Typen werden aus dem Server erzeugt und von den Clients direkt importiert.
- Eine gemeinsame Version (D16) beantwortet die Frage „Welcher Client passt zu welchem Server?“. WireTerm hat dort heute schon eine Lücke (Client 0.1.6, Server 1.2.0).

**Was es kostet:**
- Die CI braucht Pfadfilter, damit eine Server-Änderung nicht drei Desktop-Builds auslöst.
- Ein Release erzeugt immer alle Artefakte, auch wenn sich nur der Server geändert hat.
- Der Desktop-Build läuft unter Windows (wie WireTerm unter `C:\Projekte\…`), Server und Web unter WSL in Docker. Das Repo wird dann zweimal ausgecheckt. Das ist bei WireTerm durch die getrennten Repos heute schon so ähnlich.

**Verworfen:** Getrennte Repos wie bei WireTerm. Das lohnt sich erst, wenn die Teile wirklich unabhängig sind. Hier hängen sie über den Krypto-Kern und das Protokoll eng zusammen.

**Das Hosting-Deployment** (k3s-Manifeste für die WireCore-Instanz) bleibt wie bei WireTerm ein eigenes GitLab-Repo (`gitlab.com/wirecore/wirevault/backend`), das das Docker-Hub-Image zieht.

---

## 5. Tech-Stack

**Server (`apps/server`)**, übernommen aus WireTerm-Server:
- Node 26, TypeScript, ESM; fastify 5 mit @fastify/cookie, cors, helmet, rate-limit, swagger, static (neu für die Web-App)
- Prisma 7 mit `@prisma/adapter-mariadb`, `prisma.config.ts`, `DATABASE_URL` / `DATABASE_URL_FILE`
- better-auth mit den Plugins `organization`, `multiSession`, `openAPI` und `@better-auth/api-key` (lokaler Modus)
- jose für die WireCloud-JWTs; das Modul `lib/wirecloud/` aus WireTerm-Server übernehmen
- Validierung mit Fastify-JSON-Schema und `additionalProperties: false`, zentraler Error-Handler, Fehlercodes in `utils/ErrorCodes`
- Scalar für die API-Doku, nodemailer, OpenTelemetry, nunjucks-Templates (de/en)
- vitest mit gemockter Datenbank, ESLint mit eslint-plugin-security, Prettier

**Web (`apps/web`, `packages/ui`)**, übernommen aus dem CAC-Frontend:
- Vue 3.5, Vite 8, Tailwind 4, WireLayer, lucide-vue-next
- pinia, vue-router, vue-i18n (de und en, Englisch als Quelle wie bei WireTerm)
- better-auth/vue mit SSO-Client für den WireCloud-Login
- `@tanstack/vue-query` für die API; kein GraphQL (API ist REST mit OpenAPI)
- `core-wasm` für alle Krypto-Operationen, läuft in einem Web Worker, damit Argon2id die UI nicht blockiert

**Desktop (`apps/desktop`)**, übernommen aus dem WireTerm-Client:
- Tauri 2, gleiche Vue-Oberfläche, Rust-Backend mit `crates/core`
- `keyring` für den Geräteschlüssel, `zeroize`, tauri-plugin-updater (GitHub Releases, minisign)
- WireCloud-Login per PKCE wie `cloud/wirecloud.rs` in WireTerm

**Browser-Extension (`apps/extension`)**
- **Vorlage:** `../WireLock/browser-extension`. Daraus übernommen:
  - WXT 0.20 mit `@wxt-dev/module-vue` und Tailwind 4 (`wxt.config.ts`), Manifest V3, ein Codebestand für Chrome, Edge und Firefox (`build`, `build:firefox`, `zip`, `zip:firefox`)
  - Layout `entrypoints/` (popup, background, neu: content-Scripts), `components/`, `composables/`, `utils/`, `types/`, vitest
  - Sitzung über `storage.session` (nur im Arbeitsspeicher, weg beim Beenden des Browsers) plus `alarms` für das Auto-Lock (`utils/session.ts`)
- **Nicht übernommen:**
  - `utils/crypto.ts` (PBKDF2 mit 100.000 Runden und AES-GCM). WireVault nutzt stattdessen `core-wasm` mit Argon2id und dem Schema aus Abschnitt 6.
  - `@heroicons/vue`. WireVault nutzt WireLayer und lucide wie Web und Desktop, damit `packages/ui` in allen drei Clients funktioniert.
- Popup und Seitenleiste mit Vue und `packages/ui`, Krypto über `core-wasm` (MV3 braucht dafür `wasm-unsafe-eval` in der CSP).
- Content-Script erkennt Login-, Registrierungs-, Karten- und Adressformulare und füllt aus. Mehrseitige Logins (Benutzername und Passwort auf getrennten Seiten) von Anfang an berücksichtigen; bei Proton ist das ein Wunsch mit 1.890 Votes.
- Speichern-Dialog nach dem Login, Passwort-Generator im Feld, TOTP nach dem Ausfüllen in die Zwischenablage.
- Passkeys (D32): Ein Script im Seitenkontext ersetzt `navigator.credentials.create/get`, die Extension erzeugt bzw. signiert mit dem Schlüssel aus dem Vault. Rückfall auf den Browser bzw. Sicherheitsschlüssel, wenn der Nutzer das möchte. **Spike** in Phase 0: Verhalten in Chrome, Edge und Firefox, Zusammenspiel mit dem eingebauten Passkey-Dialog des Browsers.
- Matching per eTLD+1 (Public Suffix List), optional exakter Host, Regex oder „nie ausfüllen“ pro URL.
- Veröffentlichung im Chrome Web Store, bei Firefox Add-ons und Edge Add-ons. Die Stores prüfen jede Version, das verlängert Releases um Tage. Self-Hoster tragen ihre Server-URL ein.

**Mobile (`apps/mobile`, Phase 8, D20)**
- React Native mit Expo (Development Builds, keine Expo Go), WireLayer Native (`@wirecore/wirelayer-native`, Uniwind) mit denselben Tokens wie Web und Desktop, Oberfläche nach der Seite „Mobile App“ des Designs (D44).
- Kern nativ: `crates/core` über eine eigene Hülle für React Native (Turbo Module, z. B. uniffi-bindgen-react-native). **Spike**, gleiche Testvektoren wie nativ und WASM.
- Logik aus `packages/client`, die nicht an Vue und Pinia hängt (API, Sync, Schlüsselkette, Rotation), wird gemeinsam genutzt; die Vue-Stores bekommen für React eine eigene schlanke Schicht. **Spike:** wie viel sich ohne Umbau teilen lässt.
- Plattformteile als Expo-Module: Autofill (Android Autofill-Service und Credential Manager für Passkeys; iOS Credential-Provider-Extension), Biometrie mit Schlüssel im Keystore bzw. in der Secure Enclave, Kamera für QR-Codes, Zwischenablage mit Ablauf.
- Verbinden über die Web-App wie Desktop und CLI (Einmal-Code mit PKCE, Rücksprung per App-Link) oder per QR-Code aus der Web-App; kein eigener Client in WireCloud.
- Android wird im WSL gebaut und getestet (Emulator nur, wenn KVM verfügbar ist, **Spike**); iOS baut ein macOS-Runner in der CI, geprüft wird von Hand. Veröffentlichung in Google Play und im App Store erst mit den Store-Konten.

**CLI (`crates/cli`)**
- Rust-Binary, nutzt `crates/core`. Releases für Linux, macOS und Windows über GitHub Releases. Später auch Homebrew, winget, apt.
- Begründung für Rust statt Node: ein Binary ohne Runtime, schneller Start. Bitwardens `bw` ist in Node gebaut und wird oft als langsam kritisiert.

---

## 6. Kryptografie (D11, D12)

### 6.1 Ein Kern für alle Clients

Bitwarden hat seine Clients in den letzten Jahren auf ein Rust-SDK umgestellt, das als WASM in die Web-Clients geht. Ich schlage dasselbe vor:

- `crates/core` enthält Schema, Ableitungen, Ver- und Entschlüsselung, SSH-Parser und Import-Parser.
- Der Kern bleibt plattformneutral (D34): keine Abhängigkeiten auf Tauri, Dateisystem-Pfade oder OS-Schlüsselspeicher. Solche Dinge liegen in Desktop, CLI und `core-wasm`. Die CI baut den Kern zur Kontrolle auch für `aarch64-linux-android`.
- Desktop und CLI binden den Kern nativ ein, die Web-App als WASM.
- Vorteil: Eine Implementierung, ein Satz Testvektoren, keine Abweichungen zwischen Web und Desktop. WebCrypto kann weder Argon2 noch XChaCha20, man bräuchte im Browser ohnehin WASM- oder JS-Bibliotheken.
- Nachteil: Die Web-App braucht Rust im Build (wasm-pack) und lädt ein WASM-Bundle. Die Größe ist zu messen (**Spike**).
- Teile des Codes lassen sich aus `WireTerm/src-tauri/src/cloud/crypto.rs` übernehmen (gleiche Crates: argon2, chacha20poly1305, x25519-dalek, hkdf).
- Verworfene Alternative: TypeScript-Kern mit `@noble/*` und `hash-wasm` fürs Web, Rust für Desktop und CLI. Das wären zwei Implementierungen, die über Testvektoren gleich gehalten werden müssten. Bleibt nur als Notfallplan, falls der Spike in Phase 0 scheitert.

### 6.2 Schlüsselhierarchie

Wie in WireTerm, erweitert um Vaults und Items:

```
Master-Passwort ──Argon2id(salt, params pro User)──► Master Key (KEK)
                                                         │ entschlüsselt
                                                         ▼
                                            User Key (X25519-Keypair, privat gewrappt)
                                                │                       │
                                                │ direkt                │ X25519 + HKDF, eins pro Org
                                                │ (privates Vault)      ▼
                                                │                  Membership Key (X25519-Keypair pro Org-Mitgliedschaft;
                                                │                       │          zusätzlich an den Org Key gewrappt, wenn Recovery aktiv)
                                                │                       │
                                                │                  Team Key (X25519-Keypair pro Team,
                                                │                       │        privat gewrappt pro Membership Key)
                                                ▼                       ▼
                                            Vault Key (symmetrisch, pro Vault, versioniert;
                                                       Org-Vaults zusätzlich an den Org Key, wenn D36 aktiv)
                                                         │ XChaCha20-Poly1305
                                                         ▼
                                            Item Key (pro Item) ──► Item-Daten (alle Felder, inkl. Titel und URL)
```

- **Zwei Passwörter wie bei WireTerm:** Login-Passwort (better-auth bzw. WireCloud) und Master-Passwort sind getrennt. Das Master-Passwort verlässt nie das Gerät. Im WireCloud-Modus ist das ohnehin nötig, weil der Login bei WireCloud liegt. Proton-Nutzer wünschen sich genau das (2.787 Votes). Nachteil: Man muss sich zwei Passwörter merken. Entschieden (D22).
- **Schlüssel pro Mitgliedschaft (D35):** Ein Konto kann Mitglied mehrerer Organisationen sein (WireCloud erlaubt das). Jede Mitgliedschaft hat deshalb ein eigenes Keypair, dessen privater Teil mit dem User Key gewrappt ist. Alles, was zu einer Org gehört (Team Keys, Einzelfreigaben innerhalb der Org, Org-Key für Admins), wird an den Membership Key gewrappt, nicht an den User Key. Private Vaults hängen direkt am User Key. Eine Recovery oder Kompromittierung in Org A berührt so weder Org B noch private Daten. Einzelfreigaben zwischen Personen ohne gemeinsame Org gehen an den User Key.
- **Mehrere Wege zum User Key:** Master-Passwort, Recovery-Codes und später FIDO2 wrappen jeweils denselben privaten User Key. Alle liegen in einer Tabelle `UserKeyWrap` mit dem Typ des Weges. Ein neuer Entsperrweg ist damit nur ein neuer Typ, keine Schemaänderung (6.5).
- **Argon2id:** Startwerte m=64 MiB, t=3, p=1 (über dem OWASP-Minimum, auf Bitwarden-Niveau). Die Parameter werden pro User gespeichert, damit sie erhöht werden können.
- **AEAD:** XChaCha20-Poly1305 mit zufälliger 192-bit-Nonce. Ein Eintrag wird als ein Blob verschlüsselt (alle Felder zusammen). AAD des Blobs = Item-ID, Item-Key-Version und Schema-Version. Die Bindung an das Vault steckt in der AAD des gewrappten Item Keys (Vault-ID, Vault-Key-Version). So kann der Server weder Blobs zwischen Einträgen noch Item Keys zwischen Vaults vertauschen, und Verschieben bleibt ohne Neuverschlüsselung der Daten möglich. Algorithmus und Version stehen als Text im Ciphertext-Header (wie WireTerm), damit später gewechselt werden kann.
- **Item Keys:** Ein Item lässt sich in ein anderes Vault verschieben, ohne die Daten neu zu verschlüsseln. Nur der Item Key wird neu gewrappt. Bitwarden macht das seit 2024 genauso.
- **Rotation:** Vault Keys und Item Keys sind versioniert (`keyId`). Verliert jemand den Zugriff (Team verlassen, Einzelfreigabe zurückgenommen, Vier-Augen-Freigabe abgelaufen), führt der nächste berechtigte Client eine vollständige Rotation durch:
  - neuer Vault Key (bzw. bei Einzelfreigaben nur der betroffene Eintrag),
  - für jeden Eintrag ein neuer Item Key, Daten und Versionsverlauf werden neu verschlüsselt,
  - Anhänge haben je einen eigenen Schlüssel, der mit dem Item Key gewrappt ist. Sie werden neu verschlüsselt; bei großen Vaults läuft das im Hintergrund mit Fortschrittsanzeige.
  - Bis die Rotation fertig ist, steht das Vault als „Rotation läuft“ in der Oberfläche.
  - WireTerm hat dafür schon `stale-keys` und `rewrap`. Bei Bitwarden lassen sich Org-Keys nicht rotieren, das ist dort eine bekannte Schwäche.
  - Was die Rotation leistet: Ausgeschiedene können spätere Änderungen nicht mehr lesen. Was sie nicht leistet: Werte, die jemand schon gesehen oder zwischengespeichert hat, bleiben ihm bekannt. Deshalb schlägt die Oberfläche nach dem Austritt vor, die Passwörter in betroffenen Vaults zu ändern (Liste „Rotation empfohlen“).
- **User Key rotieren:** möglich in den Einstellungen („Kontoschlüssel erneuern“), z. B. nach einem Verdacht auf Kompromittierung. Der Client erzeugt ein neues Keypair mit neuen Recovery-Codes, wrappt alle eigenen Grants und Membership Keys neu und versiegelt den bisherigen Datenschlüssel für den neuen Schlüssel; private Vaults werden danach rotiert. Membership Keys rotieren dabei nicht, sie gehören zur Org (2c).
- **Recovery-Codes:** Etwa 8 Codes, jeder wrappt den privaten User Key (wie WireTerm).
- **Account-Recovery durch Org-Admins (D21):**
  - Jede Organisation hat ein eigenes X25519-Keypair (Org Key). Der private Org Key ist an die Membership Keys aller Owner und Admins gewrappt.
  - Ist Recovery in der Organisation aktiv, wrappt der Client eines Mitglieds seinen privaten **Membership Key** zusätzlich mit dem öffentlichen Org Key. Das passiert beim Beitritt oder beim Einschalten der Richtlinie; das Mitglied sieht einen Hinweis und den Org-Fingerprint (D38).
  - Wiederherstellung: Das Mitglied legt ein neues Master-Passwort und damit einen neuen User Key an. Der Schlüssel wartet, bis ein anderer Owner oder Admin mit Org Key die Anfrage von Hand bestätigt, nachdem er den Fingerprint mit dem Mitglied verglichen hat. Erst dann wird er aktiv; bis dahin kann das echte Mitglied mit dem alten Master-Passwort abbrechen. Der Client des Admins entschlüsselt den Membership Key und wrappt ihn für den neuen User Key. Recovery lässt sich nur bei D36 an einschalten. Der Admin bekommt dabei nur Zugriff auf die Daten dieser Org, die er als Admin ohnehin sehen kann (D36), nie auf private Vaults oder andere Orgs.
  - Der alte User Key wird versiegelt, nicht gelöscht. Private Vaults und andere Orgs kommen mit dem alten Master-Passwort oder einem alten Recovery-Code zurück (bzw. über die Recovery der jeweiligen Org); bis dahin erscheinen sie als „gesperrt“. Das steht beim Einrichten des Kontos deutlich da.
  - Jede Wiederherstellung landet im Audit-Log, das Mitglied bekommt eine Mail. Eine Rotation des Membership Keys wird danach nicht angeboten: Bei Recovery an kann jeder Admin ihn ohnehin öffnen. Verliert ein Halter des Org Keys den Zugang, werden dagegen alle Membership Keys mit Recovery-Wrap rotiert.
  - Schaltet die Organisation Recovery ab, werden alle Recovery-Wraps gelöscht. Verlässt ein Mitglied die Organisation, wird sein Membership Key samt Grants gelöscht.
- **Admins und Org-Vaults (D36):** Ist die Org-Richtlinie „Admins sehen alle Org-Vaults“ aktiv (Standard), wird jeder Vault Key eines Org-Vaults zusätzlich an den Org Key gewrappt. Kein Org-Vault geht verloren, wenn Mitglieder austreten. Ist sie aus, werden diese Wraps gelöscht, und der Server verhindert, dass der letzte Verwalter eines Vaults die Org verlässt oder entfernt wird, bevor er die Verwaltung übergeben hat.
- **Später:** hybride Post-Quantum-Grants (X25519 + ML-KEM) und Signaturen (Ed25519) für Grants. Ein Secret Key nach 1Password-Vorbild ist zurückgestellt; er schützt besser gegen Server-Dumps, erschwert aber die Bedienung.

### 6.3 Was der Server sieht

Nur IDs, Rechte, Zeitstempel, Größen, Revisionsnummern und die gewrappten Schlüssel. Auch der Eintragstyp ist verschlüsselt. Mit eigenen Typen (D26) würde er sonst etwas über den Inhalt verraten, und Limits pro Typ braucht niemand. Suche, Sortierung nach Titel und Vault-Health laufen im Client auf den entschlüsselten Daten.

### 6.4 Team-Zugriff ohne manuelle Bestätigung (D28)

Ziel: Wird jemand in WireCloud oder lokal einem Team hinzugefügt, bekommt er die Vaults des Teams ohne weiteren Klick.

- **Team Keys:** Jedes Team hat ein X25519-Keypair. Vault Keys werden mit dem öffentlichen Team Key gewrappt, nicht für jedes Mitglied einzeln. Jeder, der ein Vault verwaltet, kann es einem Team freigeben, ohne den privaten Team Key zu kennen. Ein neues Mitglied braucht nur einmal den privaten Team Key und bekommt damit alle Vaults des Teams auf einmal.
- **Automatische Bestätigung im Hintergrund:**
  - Der Server legt beim Hinzufügen (WireCloud-Event `team.member_added` bzw. lokale Aktion) einen offenen Auftrag „Team Key an Mitglied X“ an.
  - Jeder geöffnete Client, der den privaten Team Key hat und laut Org-Richtlinie bestätigen darf, holt offene Aufträge per Sync oder Push und wrappt den Team Key für den öffentlichen Schlüssel des neuen Mitglieds. Es gibt keinen Dialog. Der Vorgang steht im Audit-Log.
  - Wer bestätigen darf, legt die Org fest. Standard: Org-Admins und Team-Verwalter. Alternativ: alle Teammitglieder, dann geht es meist schneller.
  - Die Browser-Extension läuft im Hintergrund dauerhaft, deshalb ist meistens ein Client erreichbar. Typische Verzögerung: Sekunden bis Minuten.
- **Provisioner (optional, pro Org, ab Phase 2, D37):**
  - Für sofortige Freigabe rund um die Uhr betreibt die Org einen Provisioner. Das ist die CLI im Modus `wirevault provision`, als Container `wirecore/wirevault-cli`.
  - Er ist ein Service-Konto mit eigenem Keypair, bekommt den privaten Team Key der gewünschten Teams und arbeitet offene Aufträge sofort ab.
  - Er läuft dort, wo die Org ihm vertraut, also auf ihrer eigenen Infrastruktur, auch wenn WireVault bei WireCloud gehostet ist. Wer den Provisioner betreibt, kann technisch auf die Team-Vaults zugreifen. Das steht in der Oberfläche beim Einrichten.
- **Entfernen aus dem Team:** Der Server sperrt sofort, die Team- und Vault-Keys werden als veraltet markiert und vom nächsten berechtigten Client (oder vom Provisioner) rotiert (wie 10.1).
- **Vertrauensgrenze:** Die automatische Bestätigung vertraut der Mitgliederliste und den öffentlichen Schlüsseln, die der Server liefert. Ein manipulierter Server könnte sich so selbst Zugriff verschaffen. Bitwarden hat bei der manuellen Bestätigung dasselbe Problem, solange niemand Fingerprints vergleicht. Dasselbe gilt für den Org Key, an den Mitglieder ihren Membership Key für die Recovery wrappen. Entschieden (D38): Das Risiko wird hingenommen und sichtbar gemacht. Fingerprints von Org und Mitgliedern stehen in der Oberfläche (beim Beitritt optional zu vergleichen), dazu Audit-Log, Mail an Admins bei neuen Bestätigungen und Mail an das Mitglied bei jeder Recovery. Durch die Schlüssel pro Mitgliedschaft (D35) beschränkt sich der mögliche Schaden auf die Daten der jeweiligen Org. Später: Key Transparency (signiertes, prüfbares Schlüsselverzeichnis).
- **Standalone und WireCloud** nutzen denselben Ablauf. Nur die Quelle der Teamzuordnung ist verschieden (better-auth-Teams bzw. WireCloud-Events).
- **Wer erzeugt die Schlüssel?** Der Server kann keine Schlüsselpaare erzeugen. Legt WireCloud per Event eine Organisation oder ein Team an, erzeugt der erste Admin-Client (oder der Provisioner), der sie ohne Schlüssel sieht, Org- bzw. Team-Keypair. Bis dahin sind alle Mitglieder „wartend“.
- **Abarbeiten offener Aufträge:** bei jedem Entsperren und bei jedem Sync eines berechtigten Clients. Eine gesperrte Extension hat keine Schlüssel im Speicher und kann nichts bestätigen. Unter Manifest V3 gibt es keine dauerhafte Push-Verbindung, die Extension fragt per `alarms` regelmäßig nach. Die Oberfläche zeigt wartenden Mitgliedern ehrlich „Zugriff wird freigegeben, sobald ein Admin online ist“.
- **„Alle Mitglieder“:** Jede Organisation hat ein festes Team „Alle Mitglieder“. Darüber werden org-weite Vaults und die verschlüsselten Org-Vorlagen (8.1) verteilt.

### 6.5 Vorbereitete Erweiterungen (D30)

Diese Funktionen kommen später. Das Schema berücksichtigt sie von Anfang an, damit keine gespeicherten Daten umgebaut werden müssen:

| Funktion | Umsetzung im Schlüsselschema | Grenze |
|---|---|---|
| Entsperren per FIDO2 (WebAuthn PRF / hmac-secret) | weiterer `UserKeyWrap` vom Typ `fido2_prf`, Schlüssel aus dem PRF-Ergebnis | Nur Authenticatoren mit PRF; Master-Passwort bleibt als Rückfallweg |
| Entsperren per Biometrie (Windows Hello, Touch ID) | rein lokal: Geräteschlüssel im OS-Schlüsselspeicher wrappt den User Key, Freigabe per Biometrie. Nichts auf dem Server | Nur Desktop (und später Mobile) |
| Notfallzugriff | Vertrauensperson bekommt einen `VaultGrant` (Lesen) oder einen `UserKeyWrap` (Übernahme) im Zustand „versiegelt“. Der Server liefert ihn erst aus, wenn die Wartezeit ohne Widerspruch abgelaufen ist | Die Wartezeit setzt der Server durch, nicht die Kryptografie. Ein manipulierter Server könnte früher freigeben (bei Bitwarden ebenso) |
| Vier-Augen-Freigabe | Vaults oder Einträge mit „Freigabe nötig“ werden nicht an Antragsteller verteilt. Nach Freigabe wrappt der Client des Freigebenden den Item Key für den Antragsteller als `TemporaryGrant` mit Ablauf. Danach löscht der Server den Grant, der Eintrag wird zur Passwort-Rotation markiert | Wer den Wert einmal gesehen hat, kennt ihn. Deshalb Rotation nach Nutzung, und Clients speichern solche Einträge nicht offline |
| Travel Mode | Kennzeichen `travelSafe` pro Vault, Einstellung „Travel Mode“ pro User. Ist sie aktiv, liefert der Server andere Vaults nicht aus, und Clients löschen ihre lokalen Kopien beim nächsten Sync | Nur bei Geräten wirksam, die vor der Reise synchronisiert haben |

### 6.6 Sync und Offline-Bearbeitung (D29)

- **IDs vom Client:** Einträge, Ordner und Vaults bekommen ihre ID (UUIDv7) im Client. Offline angelegte Einträge brauchen dann keine Umbenennung beim Abgleich.
- **Revisionen:** Jede Änderung erhöht die Revision. Der Client schickt die Revision mit, auf der seine Änderung beruht (`If-Match`). Ist sie veraltet, antwortet der Server mit `409` und dem aktuellen Stand.
- **Zusammenführen auf Feldebene:** Felder haben feste IDs (8.1). Der Client vergleicht drei Stände (gemeinsamer Ausgangsstand, eigene Änderung, Server-Stand) und führt Feld für Feld zusammen. Wurde dasselbe Feld auf beiden Seiten geändert, gewinnt der neuere Stand, der andere landet in der Feldhistorie und der Nutzer sieht einen Hinweis. Es geht nichts verloren.
- **Löschungen** sind Tombstones mit Revision, damit offline gelöschte und anderswo geänderte Einträge sauber aufgelöst werden.
- **Offline-Warteschlange:** Die Desktop-App speichert Änderungen verschlüsselt lokal und schickt sie beim nächsten Online-Sein. Web und Extension bearbeiten vorerst nur online, Lesen aus dem lokalen Cache geht in der Extension.
- Der Server-Teil (Revisionen, `409`, Tombstones, Client-IDs) ist ab Phase 1 drin, die Offline-Bearbeitung selbst kommt mit Phase 4.

### 6.7 Freigaben (D33)

| Funktion | Umsetzung | Grenze |
|---|---|---|
| Einzelfreigabe | Der Item Key wird für den öffentlichen Schlüssel einer Person oder eines Teams gewrappt (`ItemGrant`, Rolle lesen oder schreiben). Der Eintrag bleibt in seinem Vault und taucht beim Empfänger unter „Mit mir geteilt“ auf. „Zurücknehmen“ löscht den Grant und markiert den Item Key zur Rotation | Wie bei Vaults: Wer den Wert gesehen hat, kennt ihn |
| Send | Der Client erzeugt einen zufälligen Schlüssel, verschlüsselt Text oder Datei und legt den Ciphertext auf dem Server ab. Der Schlüssel steht nur im URL-Fragment (`#…`), das der Browser nie an den Server schickt. Optionales Passwort: zusätzlicher Schlüssel per Argon2id. Ablauf und maximale Abrufe setzt der Server durch, danach löscht er den Ciphertext | Wer den Link hat, kann ihn öffnen. Abrufzahl gilt nur, solange der Server ehrlich ist |
| Reverse Send | Der Anfragende erzeugt ein Schlüsselpaar für die Anfrage. Der private Schlüssel wird mit dem User Data Key des Anfragenden versiegelt und auf dem Server abgelegt (so übersteht er eine Rotation des Ziel-Vault-Keys; die Übernahme braucht weiter `write` auf dem Ziel-Vault), der öffentliche steht im URL-Fragment. Der Externe öffnet eine Seite ohne Login, sein Browser verschlüsselt die Eingabe mit dem öffentlichen Schlüssel (`core-wasm`). Der Client des Anfragenden entschlüsselt und legt daraus einen Eintrag im Ziel-Vault an | Die Seite für Externe wird vom Server ausgeliefert; ein manipulierter Server könnte dort anderen Code ausliefern (wie bei jeder Web-App, 14) |

Die Endpunkte für Send und Reverse Send sind ohne Login erreichbar. Sie bekommen eigene, strenge Rate-Limits und eine Größenbegrenzung, die der Admin einstellen kann.

---

## 7. Datenmodell (Entwurf)

better-auth bringt `user`, `session`, `account`, `organization`, `member`, `team`, `apikey` mit. Dazu kommen:

| Modell | Inhalt |
|---|---|
| `UserKeys` | Public Key, gewrappter Private Key, KDF-Salt, KDF-Parameter, Algorithmus, `keyId` |
| `UserKeyWrap` | gewrappter privater User Key mit Typ (`password`, `recovery_code`, `fido2_prf`, `emergency`), Label, Parameter, Zustand (`active`, `sealed`) |
| `MembershipKeys` | pro Org-Mitgliedschaft: öffentlicher Schlüssel, privater Teil gewrappt mit dem User Key, optional zusätzlich mit dem Org Key (Recovery), `keyId` |
| `OrgKeys` | öffentlicher Org Key, Fingerprint, Richtlinien (Recovery aktiv, Admins sehen alle Org-Vaults, wer Team-Zugriff bestätigen darf, Export durch Mitglieder erlaubt (`exportAllowed`, 2d)); privater Org Key gewrappt pro Membership Key der Owner/Admins |
| `TeamKeys` | öffentlicher Team Key, `keyId`; privater Team Key gewrappt pro Membership Key (`TeamKeyGrant`). **Ab Phase 2**, 1b legt die Tabelle nicht an |
| `KeyRequest` | offener Auftrag „Schlüssel an Mitglied X“ für die automatische Bestätigung (6.4) |
| `Vault` | gehört einem User (privat) oder einer Organisation; verschlüsselter Name, `travelSafe`, „Freigabe nötig“ |
| `VaultGrant` | Vault Key gewrappt für einen User, ein Team, den Org Key oder ein Service-Konto; Rolle (`read`, `write`, `manage`), `keyId`, Zustand (`active`, `sealed` für Notfallzugriff) |
| `TemporaryGrant` | Item Key für einen Antragsteller nach Vier-Augen-Freigabe, mit Ablauf. **Erst später**, 1b legt die Tabelle nicht an |
| `Item` | ID vom Client (UUIDv7), `vaultId`, gewrappter Item Key, verschlüsselte Daten (inkl. Typ), Revision, `deletedAt` = Papierkorb, `purgedAt` = Tombstone (Daten und Item Key `null`) |
| `ItemTemplate` | eigene Typen: gehört einem User oder einer Org, Version, verschlüsselte Definition. **Abweichung (2d):** keine eigene Tabelle, sondern Datensätze im Datenvault (siehe „Stand 2d“) |
| `ItemHistory` | frühere Versionen (verschlüsselt), Feldhistorie für alle Felder |
| `Attachment` | verschlüsselte Datei im Volume `/data/attachments`, eigener Schlüssel (mit dem Item Key gewrappt), Metadaten verschlüsselt |
| `Folder` | pro User, verschachtelt, Name verschlüsselt mit dem `user_data_key`. **Es gibt keine `Tag`-Tabelle:** Tags sind Strings in `ItemUserMeta` (Umbenennen schreibt die Metas der betroffenen Einträge neu) |
| `Collection` | Gruppe über Vaults hinweg, gehört einem User oder einer Org; Name verschlüsselt. **Abweichung (2d):** keine eigene Tabelle, sondern Datensätze im Datenvault (siehe „Stand 2d“) |
| `ItemUserMeta` | pro User und Eintrag, verschlüsselt mit dem `user_data_key`: Ordner, Tags, Favorit, persönliche Collections, zuletzt genutzt. Andere Vault-Mitglieder sehen davon nichts, und die Revision des Eintrags ändert sich nicht |
| `ItemOrgMeta` | pro Eintrag eines Org-Vaults, verschlüsselt mit dem Item Key (AAD `wirevault/item-org-meta/v1` mit Item-ID und Item-Key-Version): Zuordnung zu Org-Collections. Lesen kann sie, wer den Eintrag lesen kann; ändern darf, wer Schreibrecht am Eintrag hat. **Abweichung (2d):** nicht mit dem Team Key „Alle Mitglieder“, damit sie mit jeder Vault-Rotation mitwandert |
| `ItemGrant` | Item Key gewrappt für eine Person oder ein Team (Einzelfreigabe), Rolle |
| `Send` | ephemere Freigabe: verschlüsselter Inhalt, Ablauf, Max-Abrufe, Abrufzähler, optional Argon2id-Parameter fürs Passwort |
| `SendRequest` | Reverse Send: Ziel-Vault, gewrappter privater Anfrage-Schlüssel, Ablauf, eingereichte Ciphertexts |
| `ServiceAccount`, `ServiceAccountGrant` | Maschinenkonten mit eigenem Keypair, Grants auf einzelne Vaults |
| `AuditEvent` | wer, was, wann, IP, Client; keine Inhalte |
| `Device` | registrierte Geräte, letzte Nutzung, abmelden |
| `ExternalRef` | Zuordnung zu WireCloud-IDs (wie WireTerm): `entityType` (`user`, `org`, `team`), lokale ID, Issuer, WireCloud-ID; ohne Fremdschlüssel |
| `WcEvent` | verarbeitete WireCloud-Events für Idempotenz |
| `WcSequence` | letzte angewendete `sequence` je Bereich (`company:<id>`, `account:<sub>`, `snapshot`) |
| `WcPlan` | Tarif einer Organisation oder eines Kontos (privater Bereich): `planKey`, `limits` (`vaults`, `items`, `members`), `suspendedAt` (Sperre: nur lesen) |
| `WcSeatRefusal` | Konto und Organisation, in die die Grenze `members` die Person nicht aufgenommen hat |

**`user_data_key`:** Der Schlüssel für Ordnernamen und `ItemUserMeta` wird per HKDF-SHA256 aus dem privaten Schlüssel **abgeleitet** (`info = "wirevault/user-data/v1"`) und nie gespeichert. Konten aus 1a brauchen deshalb keine Migration, und es muss nichts zusätzlich gewrappt werden.

**Stand 1b:** `Vault`, `VaultGrant` (mit `granteeType` und `state` für später), `Item`, `ItemHistory`, `Folder` und `ItemUserMeta` sind umgesetzt. Die Team-Tabellen (`MembershipKeys`, `OrgKeys`, `TeamKeys`, `KeyRequest`) und `TemporaryGrant` kommen mit Phase 2 bzw. später als neue Migration, ohne dass gespeicherte Daten umgebaut werden (Ziel von 6.5). **Stand 2a:** `Organization`, `Member`, `Invitation`, `MembershipKey`, `OrgKey`, `OrgKeyGrant`, `KeyRequest` und `AuditEvent` sind umgesetzt; Team Keys und `TemporaryGrant` fehlen noch.

**Stand 2d:** Vorlagen und Collections sind Datensätze (Klartext-JSON im verschlüsselten Item-Blob, `kind` `template` oder `collection`) in versteckten **Datenvaults**: `Vault.dataFor` ist die Nutzer-ID (privates Datenvault) oder die Org-ID (Org-Datenvault), je eines. Das Org-Datenvault ist außer für den anlegenden Admin nur mit dem Team „Alle Mitglieder“ geteilt (Rolle `manage`), hat nie einen Org-Grant, und schreiben oder rotieren dürfen es nur Owner und Admins. Ein Eintrag eines eigenen Typs hat den Typ `t:<Item-ID der Vorlage>`. `ItemUserMeta` trägt die IDs der persönlichen Collections, die neue Tabelle `ItemOrgMeta` (siehe oben) die der Org-Collections. Die Sitzungsliste (`GET /api/v1/sessions`) kommt aus der better-auth-Tabelle `session`; eine eigene Tabelle `Device` gibt es nicht.

**Stand 2e:** `ExternalRef`, `WcEvent`, `WcSequence`, `WcPlan` und `WcSeatRefusal` sind umgesetzt, dazu `Member.dormantAt` und `Team.dormantAt`: Eine **ruhende** Mitgliedschaft (bzw. ein ruhendes Team) zählt überall als nicht vorhanden, ihre Zeilen und Schlüsselkopien bleiben aber liegen: Kehrt die Person zurück, gelten ohne zwischenzeitliche Rotation die alten Wraps wieder. Dazu kommt die leere Tabelle `SsoProvider`, die `@better-auth/sso` verlangt (der Anbieter kommt aus den Einstellungen).

**Teams:** Der Server kann einen Grant speichern, aber nicht ausstellen. Neue Mitglieder bekommen den Team Key deshalb automatisch von einem berechtigten Client oder vom Provisioner (6.4). Bis dahin sind sie „wartend“, wie bei WireTerm mit `key-requests`.

**Anhänge:** Vorschlag: Speicherung im Docker-Volume, S3 später optional. In MariaDB würden Backups und Abfragen unnötig groß.

**PostgreSQL:** nicht vorgesehen. Prisma legt den Datenbanktyp pro Schema fest. WireAuth plant dafür zwei Schemata, das wäre hier nur Mehraufwand.

---

## 8. Funktionen

Priorität: **M** = MVP (Phase 1–2), **N** = nächste Ausbaustufe, **S** = später. Die Phasen stehen in Abschnitt 12.

### 8.1 Eintragsmodell und Eintragstypen (D26, D27)

Aufbau wie bei 1Password: Ein Eintrag ist eine Liste von Feldern in Abschnitten. Ein Eintragstyp ist eine Vorlage, also eine vordefinierte Feldliste.

- **Feldtypen:** Text, verdeckt (Passwort/Secret), URL, E-Mail, Telefon, Zahl, Datum, Monat/Jahr (Karten), TOTP, SSH-Key, Datei, Verweis auf einen anderen Eintrag, Adresse, Auswahl aus einer Liste, Ja/Nein, mehrzeilig (Markdown), Passkey (Credential-ID, privater Schlüssel, Relying Party, User Handle, Zähler).
- **Felder haben feste IDs.** Das braucht man für das Zusammenführen beim Sync (6.6), für die Feldhistorie und für die Verbindung zur Vorlage.
- **Funktionen hängen am Feldtyp, nicht am Eintragstyp:** Jedes verdeckte Feld wird auf Leaks geprüft, jedes URL-Feld nimmt am Autofill teil, jedes TOTP-Feld erzeugt Codes, jedes SSH-Key-Feld wird im Agent angeboten. Ein Feld kann zusätzlich eine Rolle haben (`username`, `password`), damit das Autofill weiß, was wohin gehört. Dadurch funktionieren eigene Typen ohne Sonderlogik.
- **Eigene Felder:** An jeden Eintrag lassen sich weitere Felder und Abschnitte anhängen, unabhängig von der Vorlage.
- **Mitgelieferte Typen** sind Vorlagen im Client-Code: Login, Notiz, Karte, Identität, SSH-Key, API-Credential, später Server/Host, Datenbank, WLAN, Lizenz, Zertifikat, kubeconfig.
- **Eigene Typen:** User legen private Vorlagen an, Org-Admins Vorlagen für die ganze Organisation (verschlüsselt, verteilt über das Team „Alle Mitglieder“). Eine Vorlage hat Name, Icon, Abschnitte und Felder mit Typ, Label, Pflichtfeld, Standardwert.
- **Änderungen an Vorlagen (weich verbunden):** Ein Eintrag merkt sich Vorlage und Version. Beim Anzeigen gleicht der Client mit der aktuellen Vorlage ab: neue Vorlagenfelder erscheinen leer, entfernte Vorlagenfelder bleiben als eigene Felder am Eintrag. Daten werden dafür nie umgeschrieben, es geht nichts verloren.
- **Typ wechseln:** Ein Eintrag kann einer anderen Vorlage zugeordnet werden. Passende Felder werden übernommen, der Rest bleibt als eigene Felder.

| Funktion | Prio |
|---|---|
| Login (Benutzer, Passwort, URLs, TOTP, Notiz, eigene Felder) | M |
| Sichere Notiz (Markdown) | M |
| Karte, Identität | M |
| SSH-Key (siehe 8.4) | M |
| API-Credential / Token, Env-Variablen-Satz (`KEY=VALUE`-Liste) | M |
| Server/Host (Hostname, Port, Benutzer, Jump-Host, Referenz auf SSH-Key), passt zu WireTerm-Profilen | N |
| Datenbank, WLAN, Softwarelizenz, Zertifikat (X.509 / mTLS), kubeconfig | N |
| Eigene Felder an jedem Eintrag | M |
| Eigene Typen (Vorlagen) für User und Organisationen | M (Phase 2) |
| Dokument (Datei als eigener Eintrag) | N |
| Passkeys (über die Browser-Extension) | N (Phase 3) |

### 8.2 Organisation und Bedienung
| Funktion | Prio |
|---|---|
| Ordner (verschachtelt), Tags, Favoriten | M |
| Collections: Einträge über Vaults hinweg gruppieren, z. B. „Kunde Müller“ mit Einträgen aus „Netzwerk“ und „Server“. Ohne eigene Rechte; jeder sieht nur die Einträge, auf die er über das Vault ohnehin Zugriff hat. Persönliche und Org-Collections | M (Phase 2) |
| Schnellsuche (Client-seitig), Sortierung nach Name, Änderung, Erstellung, letzter Nutzung | M |
| Passwort- und Passphrasen-Generator | M |
| TOTP-Codes anzeigen (inkl. Upload eines QR-Codes) | M |
| Papierkorb, Versionsverlauf für alle Felder | M |
| Mehrfachauswahl, Massenbearbeitung, Verschieben per Drag & Drop | N |
| Duplikate finden und zusammenführen | N |
| Tastaturbedienung und Shortcuts | N |
| Ungespeicherte Änderungen nicht verlieren (Entwurf lokal halten) | N |
| Anhänge im Browser anzeigen ohne Download (Bilder, PDF, Text) | N |

### 8.3 Sicherheit und Vault-Health
| Funktion | Prio |
|---|---|
| Leak-Check jedes Passworts beim Speichern und als Bericht (siehe 8.5) | M |
| Schwache Passwörter (`@zxcvbn-ts`), wiederverwendete Passwörter | M |
| Auto-Lock nach Inaktivität, Lock bei System-Lock (Desktop) | M |
| 2FA für den Login (TOTP, Passkey über better-auth bzw. WireCloud) | M |
| Geräte- und Session-Übersicht, Abmelden einzelner Geräte | M |
| Audit-Log pro Organisation | M |
| Fehlende 2FA bei Diensten, die sie anbieten (Datensatz von 2fa.directory) | N |
| Ablaufdaten und Rotationserinnerungen pro Eintrag | N |
| Unsichere URLs (http), alte Passwörter | N |
| Security-Mails (neues Gerät, Export, fehlgeschlagene Entsperrversuche) | N |
| Audit-Log als Webhook / Syslog an ein SIEM | N |
| Entsperren per Biometrie (Desktop, 6.5) | N (Phase 4) |
| Entsperren per FIDO2-Key (WebAuthn PRF / hmac-secret, 6.5) | S (Schema ab Phase 1) |
| Vier-Augen- bzw. Break-Glass-Freigabe, zeitlich begrenzt (6.5) | S (Schema ab Phase 1) |
| IP-Beschränkung pro Organisation | S |
| Travel Mode (6.5) | S (Schema ab Phase 1) |

### 8.4 SSH (gesetzt D8)
| Funktion | Prio |
|---|---|
| Erzeugen: Ed25519 (Standard), RSA 3072/4096, ECDSA P-256/384/521 | M |
| Upload und Import in allen gängigen Formaten (Tabelle unten) | M |
| Passphrase beim Import abfragen; gespeichert wird entschlüsselt im Vault, Export optional mit neuer Passphrase | M |
| Fingerprint (SHA-256, MD5 für Altsysteme), Public Key kopieren, `authorized_keys`-Zeile | M |
| Export: OpenSSH, PKCS#8, PKCS#1, PuTTY PPK v3 | M |
| SSH-Agent in der Desktop-App: Freigabe pro Key (immer, pro Session, pro Host), Dialog zeigt Anfrage-Prozess und Host, kein Limit auf 6 Keys, nur freigegebene Keys werden angeboten | N |
| Host-Zuordnung: welcher Key für welchen Host (statt alle Keys durchprobieren) | N |
| Headless-Agent über die CLI (Server, WSL, CI) | N |
| WireTerm nutzt Keys aus WireVault direkt (siehe 10) | N |
| SSH-Zertifikate: Zertifikate speichern und im Agent ausliefern | N |
| SSH-CA: CA-Key liegt im Vault, Client signiert kurzlebige User-Zertifikate. Kein anderer Passwort-Manager kann das. | S |
| FIDO-Keys (`ed25519-sk`, `ecdsa-sk`): speichern und exportieren ja, Signieren nur mit dem Hardware-Token | M (Speichern) |

Formate beim Upload:

| Format | Erkennung | Hinweis |
|---|---|---|
| OpenSSH (`BEGIN OPENSSH PRIVATE KEY`), unverschlüsselt und mit bcrypt-KDF | Standard seit OpenSSH 7.8 | Crate `ssh-key` |
| PEM PKCS#1 (`BEGIN RSA PRIVATE KEY`), auch Legacy-verschlüsselt (`DEK-Info`) | ältere `ssh-keygen`, OpenSSL | Legacy-Verschlüsselung: **Spike** |
| PKCS#8 (`BEGIN PRIVATE KEY` / `ENCRYPTED PRIVATE KEY`, PBES2) | OpenSSL, Java, Cloud-Anbieter | Crate `pkcs8` |
| SEC1 (`BEGIN EC PRIVATE KEY`) | OpenSSL | Crate `sec1` |
| DSA (`BEGIN DSA PRIVATE KEY`) | Altbestand | Nur speichern und exportieren, mit Warnung |
| PuTTY PPK v2 und v3 (auch verschlüsselt) | Windows-Nutzer | Kein gängiges Rust-Crate, eigener Parser (~200 Zeilen): **Spike** |
| Public Keys: OpenSSH-Einzeiler, RFC 4716 (`BEGIN SSH2 PUBLIC KEY`), SPKI-PEM | | Für Einträge ohne Private Key (z. B. Server-Host-Keys) |
| Zertifikate (`*-cert.pub`) | | Am passenden Key ablegen |

Zum Vergleich: 1Password importiert nur Ed25519 und RSA, kein ECDSA, kein PPK. Bitwarden importiert OpenSSH und PKCS#8, kein PuTTY. Vollständige Formatunterstützung ist damit schon ein Unterscheidungsmerkmal.

Wichtig: Wegen Zero-Knowledge passiert das Parsen im Client (Rust-Kern), nicht im Fastify-Backend. Node-Bibliotheken wie `ssh2` oder `sshpk` helfen deshalb nicht.

### 8.5 Leak-Check (gesetzt D7)
- **Pwned Passwords Range API** (`api.pwnedpasswords.com/range/{5 Zeichen SHA-1}`): kostenlos, kein API-Key, kein Rate-Limit. Mit dem Header `Add-Padding: true`, damit die Antwortgröße nichts verrät. Das Passwort und sein voller Hash verlassen nie den Client (k-Anonymity).
- **Wer fragt an:** Vorschlag: Der Client fragt über einen Proxy-Endpunkt im eigenen Server (`GET /api/breach/range/:prefix`) an, mit Cache. Vorteile: Clients brauchen keinen Zugriff ins Internet, der Server sieht trotzdem nur das 5-Zeichen-Präfix, und Self-Hoster können den Endpunkt auf eine lokale Kopie umstellen.
- **Offline-Modus für Self-Hoster:** Der vollständige Datensatz (mehrere zehn GB) lässt sich mit dem HIBP-Downloader laden. Eine Umgebungsvariable `HIBP_MODE=online|offline|off` schaltet um. Im Offline-Modus liest der Endpunkt aus einem Verzeichnis mit Präfix-Dateien.
- **E-Mail-Prüfung** (`breachedaccount`): braucht einen kostenpflichtigen API-Key (ab ca. 4,39 $/Monat für 10 Anfragen pro Minute). Vorschlag: optional, Admin hinterlegt den Key, Phase N.

### 8.6 Teilen und Teams
| Funktion | Prio |
|---|---|
| Organisationen, Teams, Rollen (Owner, Admin, Mitglied) | M |
| Admins sehen alle Org-Vaults, pro Org abschaltbar (D36) | M (Phase 2) |
| Team-Vaults ohne manuelle Bestätigung: automatisch über geöffnete Clients (6.4) | M (Phase 2) |
| Provisioner für sofortige Freigabe rund um die Uhr (6.4) | M (Phase 2, schlanke Version) |
| Vaults mit Rechten pro User und Team (lesen, schreiben, verwalten) | M |
| Einzelnen Eintrag mit einer Person oder einem Team teilen, ohne eigenes Vault (6.7) | umgesetzt (Phase 6) |
| Eintrag aus einem Team-Vault zurück ins private Vault verschieben | N |
| Send: Text oder Datei per Link, mit Ablauf, Abrufzahl und optionalem Passwort (6.7) | umgesetzt (Phase 6) |
| Reverse Send: Link, über den Externe ein Secret verschlüsselt einreichen (6.7) | umgesetzt (Phase 6) |
| Notfallzugriff (6.5) | umgesetzt (Phase 6) |
| Account-Recovery durch Org-Admin, pro Organisation abschaltbar (D21) | M |

### 8.7 Import und Export
| Funktion | Prio |
|---|---|
| Import: Bitwarden JSON und CSV, generisches CSV, Chrome/Firefox/Edge CSV | M |
| Import: 1Password 1PUX, KeePass KDBX 4 | N |
| Import: Proton Pass, Passbolt, LastPass, Dashlane | S |
| Export: verschlüsseltes JSON (eigenes Format, mit Export-Passwort), CSV mit Warnung | M |
| Teil-Export (einzelne Vaults oder Ordner) | N |

### 8.8 Plattformen
| Plattform | Prio |
|---|---|
| Web-App | M |
| Desktop Windows, macOS, Linux (Tauri) | N |
| CLI | N |
| Browser-Extension (siehe 8.9) | N (Phase 3) |
| Mobile Android und iOS (React Native mit Expo, D20; der Kern ist dafür vorbereitet, D34) | N (Phase 8) |
| Offline lesen: Desktop und Extension halten eine verschlüsselte Kopie | N |
| Offline bearbeiten mit Zusammenführen auf Feldebene (6.6), Desktop | N (Phase 4) |

### 8.9 Autofill (D19)
| Funktion | Prio |
|---|---|
| Ausfüllen von Logins im Browser, Vorschläge passend zur Seite | N |
| Neue und geänderte Logins speichern | N |
| Generator im Passwortfeld, Registrierungsformulare | N |
| Mehrseitige Logins, Login-Felder ohne passende URL | N |
| TOTP nach dem Ausfüllen kopieren oder ausfüllen | N |
| Karten und Adressen ausfüllen | N |
| Gemeinsames Entsperren mit der Desktop-App | N |
| Passkeys speichern und nutzen (WebAuthn-Aufrufe der Seite abfangen, Chrome, Edge, Firefox) | N (Phase 3) |
| Auto-Type in Desktop-Programmen (KeePass-Stil); bei Bitwarden der meistgewünschte offene Punkt (892 Votes) | S |
| Autofill auf dem Handy (Android Autofill-Service, iOS Credential Provider) | N (Phase 8) |

---

## 9. API, CLI und MCP (gesetzt D9)

### 9.1 API
- REST unter `/api/v1`, alle Routen mit JSON-Schema. Daraus entsteht das OpenAPI-Dokument, das per GitHub Pages veröffentlicht wird (wie `api-docs.yml` bei WireTerm).
- Die Web-App und die Clients nutzen dieselbe API. Es gibt keine internen Routen.
- **Wichtig:** Wegen Zero-Knowledge liefert die API nur Ciphertext. Wer sie direkt aufruft, muss selbst entschlüsseln. Für Skripte ist deshalb die CLI der eigentliche Weg, oder ein SDK auf Basis des Kerns (später: `core-wasm` als npm-Paket, Python über PyO3).
- **Service-Konten** für Automation: eigenes Keypair, Zugriff nur auf freigegebene Vaults (nicht die ganze Organisation), Token mit Ablauf. Das Token enthält das Geheimnis zum Entschlüsseln des Service-Konto-Schlüssels (Muster wie Bitwarden Secrets Manager). Begrenzte API-Keys sind bei Bitwarden ein häufiger Wunsch.

### 9.2 CLI (`wirevault`)
```
wirevault login | unlock | lock | status
wirevault item list|get|create|edit|delete    # Ausgabe als Tabelle oder --json
wirevault read "wv://Vault/Eintrag/Feld"      # einen Wert lesen
wirevault run --env-file .env.tpl -- npm start # Referenzen in Env-Variablen auflösen, Kindprozess starten
wirevault inject -i config.tpl -o config.yml  # Referenzen in Dateien ersetzen
wirevault ssh-agent                           # Headless-Agent
wirevault generate [--words 5]
wirevault breach check                         # Leak-Check eines Passworts (umgesetzt v0.23: von stdin oder einer Abfrage; den ganzen Vault prüft die App)
wirevault mcp                                  # MCP-Server über stdio
```
- **Drei Betriebsarten:** (a) an die entsperrte Desktop-App angehängt (lokaler Socket, Freigabe in der App), (b) eigenständig mit Login und Master-Passwort, (c) Service-Konto per Token für CI und Server.
- **Referenzen** `wv://<vault>/<item>/<feld>` funktionieren wie die `op://`-Referenzen von 1Password. WireTerm nutzt heute `op://` über den Go-Sidecar; die gleiche Logik lässt sich auf `wv://` übertragen.

### 9.3 MCP (D17)
Bei einem Passwort-Manager ist MCP nur mit Einschränkungen sinnvoll. Die beiden großen Anbieter gehen gegensätzlich vor:
- **Bitwarden** hat einen offiziellen MCP-Server, der Klartext-Passwörter an das Sprachmodell gibt. Das README warnt selbst davor, ihn über das Netzwerk zu betreiben.
- **1Password** gibt bewusst keine Werte über MCP heraus („access without exposure“). Begründung: Prompt Injection, und ein Secret im Modellkontext lässt sich nicht zurückholen. Stattdessen werden Secrets in Prozesse injiziert oder direkt ins Formular gefüllt.

**Vorschlag** nach dem 1Password-Muster:
- Der MCP-Server läuft lokal in der CLI (`wirevault mcp`), nicht auf dem Server. Der Server kann ohnehin nichts entschlüsseln.
- Tools geben Metadaten und Referenzen zurück: `search_items`, `get_item_metadata`, `list_vaults` liefern Titel, Typ, URL und `wv://`-Referenzen, aber keine Passwörter.
- Tools, die Werte einsetzen, ohne sie zurückzugeben: `run_with_secrets` (Befehl mit injizierten Env-Variablen ausführen, Ausgabe wird auf bekannte Werte gefiltert), `inject_file`.
- Tools, die nur schreiben: `create_item`, `generate_password` (das neue Passwort wird gespeichert und nur als Referenz zurückgegeben), `check_breach`.
- `reveal_secret` gibt es nur, wenn der User es in den Einstellungen freischaltet, und jede Nutzung braucht eine Freigabe in der Desktop-App.
- Jede MCP-Nutzung landet im Audit-Log mit Client-Name.

Entschieden (F4): MCP kommt mit diesem Muster in den Umfang.

**Abweichung (v0.23, Phase 5):** Lesende MCP-Nutzung sieht der Server nicht (Zero-Knowledge, die CLI entschlüsselt lokal). Sie landet deshalb in einem lokalen Protokoll `<config>/wirevault/mcp-audit.log` (JSON-Zeilen mit Zeit, Client-Name, Werkzeug und Referenzen, nie Werte). Schreibende Werkzeuge (`create_item`, `generate_password`) stehen über die normalen Server-Audits im Audit-Log. `reveal_secret` geht nur im Desktop-Modus, mit einer Freigabe in der App für jeden Wert. Grenzen und Einrichtung: `docs/cli.md`.

---

## 10. Einbindung in WireCloud und WireTerm

### 10.1 WireCloud (gesetzt D6)
Grundlage ist `WireCloud/backend/docs/VERTRAG.md`. Das Modul `lib/wirecloud/` (Prüfung der Verwaltungs-Tokens, JWKS) kommt aus WireTerm-Server. **Korrigiert mit v0.19 (Stand 2e)**, Einrichtung und Verhalten in `docs/wirecloud.md`:
- `AUTH_MODE=local|wirecloud`. Im WireCloud-Modus gibt es keinen lokalen Login, keine Registrierung, keine eigene 2FA und keine Verwaltung von Mitgliedern über better-auth (`403 A-OFF`).
- **Web-App per OIDC nach VERTRAG 10.4:** Die Web-App meldet sich beim OIDC-Anbieter von WireCloud an (`@better-auth/sso`, Anbieter `wirecloud` aus den Einstellungen). Der OIDC-Client hängt an der Tool-Instanz, das ID-Token trägt den Claim `wc` (Firmen mit Rolle, Teams und Tarif, privater Zugang, `private_plan` oder `error`). WireVault gleicht bei jeder Anmeldung ab; eine Ablehnung landet auf `/login?wc_error=<Grund>`. Eine Anmeldung gilt höchstens 12 Stunden.
- **Tool-Tokens (EdDSA-JWT) und native Clients:** Gebaut ist nur die Prüfung der Verwaltungs-Tokens (`typ: wc-admin`) für die Ereignisse. Die Browser-Extension (Phase 3), die Desktop-App (Phase 4) und die CLI (Phase 5) verbinden sich über die Web-App und bekommen dort eine eigene Sitzung; für sie gilt die 12-Stunden-Grenze ab dem Verbinden. **Korrigiert mit v0.22:** Für die Desktop-App ist kein eigener Client in WireCloud nötig.
- Zuordnung von Konto (`sub`), Firma und Team über `ExternalRef`. Keine Verknüpfung über E-Mail: Ein bestehendes Konto mit derselben Adresse, das nicht zu diesem `sub` gehört, wird abgelehnt (`email_conflict`).
- `GET /.well-known/wirecloud-tool.json` mit Rollen-Schlüsseln (`owner`, `admin`, `member`), Capabilities und Admin-API. `POST /wc/v1/events` für die elf Ereignisse von VERTRAG 7, auch den Soll-Zustand (`membership.snapshot`). Diese Events entziehen Zugriff, sie löschen keine Daten: Mitgliedschaften und Teams werden **ruhend**, Schlüsselkopien bleiben liegen.
- **Besonderheit Zero-Knowledge:** Wenn WireCloud eine Mitgliedschaft entzieht, sperrt der Server sofort den Zugriff. Die betroffenen Keys werden als „veraltet“ markiert und vom nächsten entsperrten Client rotiert, der sie rotieren darf. Die vollständige Rotation (6.2) schützt alle künftigen Änderungen. Was die Person schon gesehen hat, bleibt ihr bekannt; deshalb erscheint „Rotation empfohlen“ und im Sicherheitsbericht „Nach Austritt ändern“.
- **Teams aus WireCloud:** kommen mit der Anmeldung oder mit `team.member_added`; das Mitglied bekommt den Team Key über einen offenen Auftrag (6.4). Teams verwalteter Organisationen ändert nur WireCloud (`403 WC-MG`), außer dem Provisioner.
- **Limits** (`plan` bzw. `private_plan`) setzt WireVault selbst durch: `vaults`, `items` und `members` (`409 WC-LIM`). `org.suspended` macht eine Organisation oder den privaten Bereich nur lesbar (`409 WC-SUS`), Lesen und Export gehen weiter.
- **Abo-Ende (2e2):** Endet die Buchung einer Firma, schickt WireCloud erst für jede Person, die dadurch den Zugang verliert, `membership.revoked` und danach `org.suspended`; die nächste Anmeldung trägt `no_grant`. WireVault merkt sich am Entzug dessen Zeitpunkt `at` und die verlassenen Teams (`Member.revokedAt`, `revokedTeams`) und weckt bei der Sperre jede Mitgliedschaft wieder auf, deren Entzug höchstens 60 Sekunden davor liegt (Audit `member.wake`). Die Org bleibt so für alle nur lesbar, und eine Anmeldung mit `no_grant` oder `subscription_required` wird zum Lesen zugelassen, solange die Person eine aktive Mitgliedschaft in einer gesperrten Org hat oder ihr privater Bereich gesperrt ist. Solange die Buchung beendet ist, meldet WireCloud der Instanz nichts über die Firma: Wer dann aus ihr entfernt wird, liest weiter mit, bis die Buchung wieder auflebt (auch das Löschen der Firma kommt nicht an, `org.deleted` geht nur an gebuchte Instanzen). `org.resumed` mit `company` beendet deshalb die Sitzungen aller aktiven Mitglieder außer dem Provisioner (Audit `org.resume` mit `data.sessionsEnded`); alle melden sich einmal neu an (über WireCloud, ohne Eingabe, solange dort die Sitzung läuft) und entsperren mit dem Master-Passwort, und der frische Vertrag macht Entfernte ruhend. Kosten: Wer echt weniger als 60 Sekunden vor dem Abo-Ende entfernt wurde, liest während der Sperre wieder mit, schreibt aber nicht mehr. WireCloud schreibt ein Ereignis pro Person; bei sehr großen Firmen kann der erste Entzug deshalb mehr als 60 Sekunden vor der Sperre liegen, und diese Personen bleiben ruhend. Der Entzug hat Org Key, die daran gewrappten Team Keys und die Vaults der Mitglieder als veraltet markiert, und das Aufwecken nimmt das nicht zurück: Der nächste entsperrte Client eines Owners oder Admins rotiert einmal (Rotation geht auch in einer gesperrten Org), bis dahin warten neue Team-Grants und das Org-Datenvault. **Höchstdauer 30 Tage (Aufräumen nach Phase 3):** Eine gesperrte Org bleibt höchstens 30 Tage lesbar (`READ_ONLY_DAYS`, keine Einstellung; genau 30 Tage zählen als abgelaufen). Danach macht ein Prüfschritt (Serverstart, täglich, nach jedem Soll-Zustand) ihre aktiven Mitglieder ruhend wie beim Entzug (Audit `member.dormant` mit `data.reason: 'read-only-expired'`, `revokedAt` bleibt leer, damit kein späteres Abo-Ende sie weckt); bis der Prüfschritt läuft, antworten ihre Routen `403 WC-END`, und die Anmeldung zum Lesen zählt sie nicht mehr. Die Sync nennt `readOnlyUntil`, das Banner „Nur lesbar bis …“. Eine neue Buchung bringt den Zugang über `org.resumed` und die nächste Anmeldung zurück (WireCloud meldet keinen Zugewinn); `org.resumed` beendet dazu auch die Sitzungen der so ruhend Gewordenen. Abmelden in der Web-App beendet im WireCloud-Modus auch die WireCloud-Sitzung (`end_session_endpoint` mit `id_token_hint`; der Client braucht in WireCloud `enableEndSession`, sonst bleibt es beim lokalen Abmelden). `WIRECLOUD_APP_URL` (Standard `WIRECLOUD_URL`) ist die Adresse der WireCloud-Oberfläche, auf die die Web-App verlinkt.

**Änderungen in WireCloud selbst** (eigene Tickets im WireCloud-Repo):
- **`wirevault-cli`: nicht nötig (v0.23).** Die CLI meldet sich wie die Desktop-App über die Web-App an (`/connect-cli`, mit Rückleitung auf `127.0.0.1` oder Code zum Einfügen) und bekommt dort eine eigene CLI-Sitzung beim WireVault-Server; im WireCloud-Modus gilt die 12-Stunden-Grenze ab dem Verbinden. WireCloud und VERTRAG.md brauchen dafür keine Änderung.
- **`wirevault-desktop`: nicht nötig (v0.22).** Die Desktop-App meldet sich nicht selbst bei WireCloud an. Sie öffnet `/connect-desktop` der Web-App, die sich wie gewohnt über WireCloud anmeldet, und tauscht dort einen Einmal-Code mit PKCE gegen eine eigene Sitzung beim WireVault-Server (Abschnitt 4). WireCloud und VERTRAG.md brauchen dafür keine Änderung.
- **`wirevault-extension`: nicht nötig (v0.20).** Die Browser-Extension meldet sich nicht selbst bei WireCloud an, sondern verbindet sich über die Web-App, die sich wie gewohnt über WireCloud anmeldet (Abschnitt 4). WireCloud und VERTRAG.md brauchen dafür keine Änderung.
- ToolInstance und Katalogeintrag für WireVault, OIDC-Client für die Web-App: gibt es in WireCloud (VERTRAG 10.4), einzurichten wie in `docs/wirecloud.md`
- Rollen-Schlüssel: festgelegt auf `owner`, `admin`, `member` (2e)

### 10.2 WireTerm
WireTerm hat schon Secret-Quellen für 1Password (Go-Sidecar mit SDK) und Bitwarden (HTTP in Rust). WireVault kommt als dritte Quelle dazu:
- **Desktop-Integration:** WireTerm fragt über den lokalen Socket der WireVault-Desktop-App Passwörter und SSH-Keys an, mit Freigabe in WireVault. Kein Sidecar nötig.
- **Ohne Desktop-App:** WireTerm bindet `crates/core` als Git-Abhängigkeit ein und spricht direkt mit dem WireVault-Server. Mehr Aufwand, erst wenn nötig.
- **Server-Einträge:** Der Eintragstyp „Server/Host“ (8.1) kann ein WireTerm-Profil referenzieren, oder WireTerm importiert Hosts aus WireVault.
- WireTerm hat schon `mcp.rs`; ob die MCP-Konzepte zusammenpassen sollen, klären wir in Phase 4.

---

## 11. Build, Release und Betrieb

### 11.1 Docker
- **Ein Image** `wirecore/wirevault` (und `ghcr.io/wirecore/wirevault`) für amd64 und arm64. Multi-Stage-Build wie bei WireTerm: Rust/wasm-pack baut `core-wasm`, Vite baut die Web-App, Node baut den Server. Der Builder läuft auf `$BUILDPLATFORM` (Prisma/QEMU-Problem aus WireTerm).
- Läuft als User `node`, Prisma-CLI ist im Image für `migrate deploy`, `/health` für Healthchecks.
- **Tags:** `X.Y.Z`, `X.Y`, `X` (kein „v“), wie bei WireTerm.

`docker-compose.prod.yml` für Self-Hoster (Entwurf):
```yaml
services:
  wirevault:
    image: wirecore/wirevault:1
    restart: unless-stopped
    command: sh -c "npx prisma migrate deploy && node dist/server.js"
    environment:
      DATABASE_URL_FILE: /run/secrets/db_url
      PUBLIC_URL: https://vault.example.com
      AUTH_MODE: local
      HIBP_MODE: online
    secrets: [db_url]
    volumes: [wirevault-data:/data]
    ports: ["127.0.0.1:8080:80"]   # hinter Reverse Proxy mit TLS
    depends_on: { mariadb: { condition: service_healthy } }
  mariadb:
    image: mariadb:11.4
    restart: unless-stopped
    environment: { MARIADB_DATABASE: wirevault, MARIADB_USER: wirevault, MARIADB_PASSWORD_FILE: /run/secrets/db_pw, MARIADB_ROOT_PASSWORD_FILE: /run/secrets/db_root_pw }
    secrets: [db_pw, db_root_pw]
    volumes: [mariadb-data:/var/lib/mysql]
    healthcheck: { test: ["CMD", "healthcheck.sh", "--connect"], interval: 10s }
```
- TLS ist Pflicht: Die Web-Krypto braucht einen sicheren Kontext. Die Doku zeigt Beispiele für Caddy und Traefik.
- Backup: MariaDB-Dump plus Volume. Die Daten sind verschlüsselt, aber ohne Backup gehen sie verloren. Die Doku erklärt beides.

### 11.2 CI und Release (GitHub Actions)
- `ci.yml` mit Pfadfiltern (umgesetzt v0.29): Der Job `changes` ruft `scripts/ci-changes.mjs` auf und liefert die Bereiche `rust`, `server`, `web`, `extension`, `desktop`, `mobile` und `image`; ein Job läuft nur, wenn sein Bereich betroffen ist. Bei einem Tag, unbekannter Basis oder einer Änderung an Workflows, Lockfiles oder der Toolchain laufen alle. Ein neuer Push bricht den älteren Lauf desselben Pull Requests ab; alle anderen Läufe (main, Tags, Release) werden nie abgebrochen. Aufteilung: `version`, `lint`, `server` und `audit` (ohne `npm ci`) unabhängig voneinander; `rust` und `wasm` warten nur auf den kurzen Job `changes`; `mobile` prüft Typen und Unit-Tests ohne Build; `e2e-build` baut Web, Server, CLI und die E2E-Extension einmal, danach laufen `e2e-web` (vier Shards, je eigene Datenbank), `e2e-extension` und `e2e-wirecloud` parallel. Die Liste darunter beschreibt, was die Jobs prüfen:
  - Server und Web: lint, format, typecheck, vitest, `npm audit`
  - Kern: `cargo fmt`, `cargo clippy`, `cargo test`, `cargo audit`, Testvektoren für WASM und nativ, Kontroll-Build für Android
  - Image-Build ohne Push
  - Desktop-Matrix für Windows, Ubuntu und macOS (umgesetzt v0.22: unter Linux Tests der WebView, Build und `cargo test`, unter Windows und macOS `cargo clippy`)
  - CLI (umgesetzt v0.23): Tests unter Linux mit `cargo test`, Prüfung, dass kein OpenSSL im Baum ist (`scripts/cli-tls-check.sh`), unter Windows `cargo clippy` und die Unit-Tests von `crates/cli` und `crates/desktop-ipc`
- `release.yml` bei Tag `X.Y.Z`:
  - Image nach Docker Hub und ghcr (Secrets `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`, Environment `release`)
  - Desktop-Builds über tauri-action: NSIS, deb, rpm, AppImage, DMG, `latest.json` für den Updater (umgesetzt v0.22; das Release bleibt Entwurf, bis `scripts/updater.mjs check` das `latest.json` geprüft hat)
  - CLI-Binaries und das Image `wirecore/wirevault-cli` (für den Provisioner und CI) (Binaries umgesetzt v0.23: Linux x86_64 und arm64, Windows x86_64, macOS arm64 und x86_64, unsigniert; das Image baut der Maintainer noch von Hand, `docs/releasing.md`)
  - Extension-Pakete (zip) für die Stores; Upload in die Stores zunächst manuell, später per Action
  - Alles in einem GitHub-Release mit Download-Tabelle (`scripts/release-notes.mjs` aus WireTerm)
- `api-docs.yml`: OpenAPI und Scalar auf GitHub Pages.
- Dependabot, Issue- und PR-Templates, `SECURITY.md` mit Meldeweg. Für einen Passwort-Manager ist das besonders wichtig.
- Code-Signing (D24): Vorerst wird nicht signiert, wie bei WireTerm. Nutzer sehen dann SmartScreen- und Gatekeeper-Warnungen; die Doku erklärt das. Später:
  - Windows: Die SignPath Foundation signiert Open-Source-Projekte kostenlos (Bedingungen vorher prüfen). Alternativ Azure Trusted Signing (geringe Monatsgebühr).
  - macOS: Signieren und Notarisieren geht nur mit dem Apple Developer Program (99 $/Jahr), eine kostenlose Variante gibt es nicht.
  - Die Release-Pipeline wird so gebaut, dass die Signierung später nur über Secrets eingeschaltet wird.
  - Browser-Extensions signieren die Stores selbst, dafür fallen nur die einmaligen 5 $ für den Chrome Web Store an. Firefox und Edge sind kostenlos.

### 11.3 Entwicklung lokal
- Wie bei WireTerm läuft alles in Docker, mit Node 26: `docker compose up` startet den Dev-Container (Node 26, Rust, wasm-bindgen, PuTTY-Tools) und ab Phase 1 MariaDB, phpMyAdmin und maildev. npm, Prisma, Cargo und Tests laufen im Container, auf dem Host braucht es nur Docker. Browser-Tests laufen in einem eigenen Node-26-Container mit Playwright.
- Wenig RAM im WSL (etwa 11 GiB): Container haben Speicherlimits, Cargo baut höchstens 4 Jobs parallel, schwere Schritte laufen nacheinander.

### 11.4 Desktop-Client unter Windows
- Das Repo liegt im WSL (`/home/wiifree/Projects/WireCore/Intern/WireVault/WireVault`), weil Docker-Mounts unter `/mnt/c` sehr langsam sind.
- Für den Tauri-Client gibt es einen zweiten Checkout unter Windows (`C:\Projekte\Wirecore\WireVault`), wie bei WireTerm. Remote ist bis zum GitHub-Repo das WSL-Repo (`\\wsl.localhost\Ubuntu\home\wiifree\Projects\WireCore\WireVault`, in Windows-Git als `safe.directory` eintragen), danach GitHub.
- Unter Windows laufen nur `apps/desktop` und die Rust-Builds für Tauri (Node 26 und Rust 1.96 auch dort). Server und Web laufen weiter in Docker im WSL; die Desktop-App spricht mit dem Server über `localhost`.
- Zum Durchklicken und für Screenshots wird der vorhandene Ablauf aus WireTerm genutzt (Tauri-Dev-Build unter Windows, WebView2-Debug-Port, playwright-core aus dem WSL).
- Wird ab Phase 4 gebraucht.

---

## 12. Phasenplan

### Phase 0: Spike (S)
- Monorepo-Gerüst mit npm- und Cargo-Workspace, CI-Grundgerüst, Docker-Build mit allen drei Stufen
- `crates/core`: Kryptoschema mit Testvektoren, nativ und als WASM im Browser (Worker), Größe des Bundles messen
- SSH-Parser für alle Formate aus 8.4 gegen Beispieldateien von `ssh-keygen`, OpenSSL und PuTTYgen
- Leak-Check-Proxy gegen die Range-API
- Passkeys in der Extension: WebAuthn abfangen in Chrome, Edge, Firefox
- Abschluss: Entscheidung, ob WASM-Kern trägt (sonst Fallback auf TS-Kern, Frage F3)

### Phase 1: MVP Web und Server (L)

Aufgeteilt in vier Teilpläne unter `docs/superpowers/plans/`: **1a** Fundament (Datenbank, Konten, Registrierung nach D39/D40, Schlüssel, Master-Passwort, Recovery-Codes, Entsperren, Phase-1-Gates aus `docs/spikes/phase0.md`), **1b** Vault und Einträge, **1c** Sicherheit und Datenaustausch (Vault-Health, 2FA für den Login, Import, Export; **erledigt**, Stand v0.12, Protokoll in `docs/CLIENT.md`), **1d** Release und Self-Hosting (Docker-Hub-Release, `docker-compose.prod.yml`, Doku; **umgesetzt** als Release-Kandidat 0.1.0, Veröffentlichung (Tag, Docker Hub) steht noch aus).

- Lokaler Login, Master-Passwort, Recovery-Codes, privates Vault
- Eintragsmodell mit Feldtypen und eigenen Feldern; mitgelieferte Typen Login, Notiz, Karte, Identität, SSH-Key, API-Credential; TOTP; Generator
- Schlüsselschema mit `UserKeyWrap` und den Feldern für 6.5 (`VaultGrant.granteeType` und `state`); Team Keys und `TemporaryGrant` folgen erst in Phase 2 bzw. später; Sync mit Client-IDs, Revisionen und Tombstones (6.6)
- Ordner, Tags, Suche, Papierkorb, Versionsverlauf
- Leak-Check und Vault-Health (geleakt, schwach, wiederverwendet)
- Import Bitwarden und CSV, verschlüsselter Export
- Docker-Hub-Release, `docker-compose.prod.yml`, Self-Hosting-Doku

### Phase 2: Teams und WireCloud (L)
- **Stand:** 2a (Organisationen, Org-Vaults, Org Key, Freigaben, Audit-Log), 2b (Teams, Team-Vaults, Key-Rotation, „Nach Austritt ändern“), 2c (Account-Recovery durch Org-Admins, Kontoschlüssel erneuern), 2c2 (Provisioner, Image `wirecore/wirevault-cli`), 2d (eigene Typen, Collections, Sitzungen, Export-Richtlinie) und 2e (WireCloud-Modus für die Web-App: Anmeldung per OIDC, Ereignisse, ruhende Mitgliedschaften, Sperre, Grenzen) sind umgesetzt; das Release 0.1.0 ist noch nicht veröffentlicht. Die Anmeldung nativer Clients über WireCloud folgt mit Phase 3 und 4
- Organisationen, Teams, Team-Vaults, Rechte, Key-Rotation
- Schlüssel pro Mitgliedschaft, Org Key, Richtlinie „Admins sehen alle Org-Vaults“
- Automatische Bestätigung neuer Teammitglieder über geöffnete Clients (6.4)
- Schlanker Provisioner (`wirevault provision` aus `crates/cli`, Image `wirecore/wirevault-cli`) (D37; **umgesetzt** in 2c2: bestätigt nur `team_key`-Anfragen)
- Eigene Typen für User und Organisationen, Collections (**umgesetzt** in 2d: als Datensätze in Datenvaults)
- Audit-Log, Sitzungsliste (Sitzungen in den Einstellungen ansehen und abmelden, 2d; keine Geräte-Übersicht)
- `AUTH_MODE=wirecloud` mit Events, Limits und den Änderungen in WireCloud (**umgesetzt** in 2e für die Web-App)
- Account-Recovery durch Org-Admins (D21)

### Phase 3: Browser-Extension mit Passkeys (L, durch Passkeys eher L+)

- **Stand:** umgesetzt (v0.20, Entscheidungen in Abschnitt 4): Verbinden über die Web-App, Entsperren, Suche, Offline-Lesen, Auto-Lock, Autofill mit Klick oder Tastenkürzel (auch mehrseitig), Speichern und Aktualisieren, Generator im Feld, TOTP, Passkeys im verschlüsselten Eintrag, Store-Pakete per Skript (`docs/releasing.md`). Offen: die Handtests in Firefox und Edge (`docs/spikes/extension.md`) und das Hochladen in die Stores. Ein Client `wirevault-extension` in WireCloud ist nicht nötig (10.1).

- Extension für Chrome, Edge und Firefox mit Login, Entsperren und Suche
- Oberfläche mit WireLayer (D15) über `packages/ui`, wie Web und Desktop. Der Popup aus dem Phase-0-Spike (nur Tailwind) wird ersetzt. Dialoge, die das Content-Script in fremde Seiten einblendet (Speichern-Dialog, Autofill-Auswahl), laufen in einem Shadow DOM, damit das CSS der Seite und WireLayer sich nicht gegenseitig beeinflussen. **Spike** zu Beginn von Phase 3: WireLayer-Theme und Fonts im Shadow DOM und unter der Extension-CSP.
- Autofill für Logins inkl. mehrseitiger Formulare, Speichern-Dialog, Generator im Feld, TOTP
- Passkeys speichern und nutzen (D32)
- Store-Veröffentlichung und Release-Prozess

### Phase 4: Desktop (L)

- **Stand:** umgesetzt (v0.22, Entscheidungen in Abschnitt 4): Verbinden über die Web-App, Offline-Lesen und -Bearbeiten mit Zusammenführen, Auto-Lock mit Systemsperre, Auto-Update, SSH-Agent, lokaler Socket mit `crates/desktop-ipc`, gemeinsames Entsperren mit der Extension, Windows Hello, CI und Release (`docs/desktop.md`, `docs/releasing.md`). Die Desktop-E2E (`npm run e2e -w @wirevault/desktop`) laufen unter Xvfb gegen die E2E-Datenbank. Offen: die Prüfung unter Windows und macOS von Hand (`docs/releasing.md`, „Desktop hand test“), die Store-IDs der Extension für die Host-Manifeste (`docs/releasing.md`) und echte Icons. Ein Client `wirevault-desktop` in WireCloud ist nicht nötig (10.1).

- Tauri-App mit gemeinsamer Oberfläche, Verbinden über die Web-App (auch mit WireCloud-Login; PKCE nur zwischen App und WireVault-Server), Auto-Update
- Offline-Lesen und Offline-Bearbeitung mit Zusammenführen (6.6), Auto-Lock, Biometrie
- SSH-Agent mit Freigabe pro Key und Host-Zuordnung
- Lokaler Socket für die Desktop-Integration, gemeinsames Entsperren mit der Extension

Entschieden (D23): Extension vor Desktop, weil Autofill der tägliche Nutzen für alle Zielgruppen ist. Desktop und SSH-Agent nutzen vor allem IT und Entwickler. Beide Phasen lassen sich auch parallel bauen, wenn zwei Personen daran arbeiten.

### Phase 5: CLI, Automation und WireTerm (M)

- **Stand:** umgesetzt (v0.23): die CLI `crates/cli` mit den drei Betriebsarten (Desktop-App über den lokalen Socket, eigenständig mit Anmeldung über `/connect-cli` und Master-Passwort, Service-Konto per Token), `read`, `run` mit Maskierung, `inject`, `item`, `generate`, `breach check`, Headless-SSH-Agent und MCP-Server (Abweichung beim MCP-Audit in 9.3); Service-Konten mit Nur-Lese-Freigaben und Tokens mit Ablauf in den Org-Einstellungen; der Socket-Client in `crates/desktop-ipc` mit Anleitung für WireTerm (`docs/wireterm.md`); CLI-Binaries im Release und eine Windows-Prüfung in CI (11.2). Doku: `docs/cli.md`, Betrieb der Service-Konten in `docs/self-hosting.md`. Tests: `cargo test`, `apps/web/e2e/cli.spec.ts` gegen den Server, die Desktop-E2E für den Desktop-Modus. Offen: die WireTerm-Seite der Anbindung (im WireTerm-Repo), die Prüfungen der CLI von Hand unter Windows und macOS (`docs/releasing.md`, „CLI hand test“) und das Image `wirecore/wirevault-cli` im Release-Workflow.

- CLI mit allen drei Betriebsarten, `read`, `run`, `inject`, Headless-Agent
- Service-Konten mit begrenztem Zugriff
- MCP nach 9.3
- WireTerm-Anbindung über die Desktop-Integration

### Phase 6: Ausbau (M bis L)

- **Stand:** umgesetzt (v0.24, 2026-12-23). Protokoll in `docs/CLIENT.md` („Files, Send, sharing and emergency access (6)“), Betrieb in `docs/self-hosting.md` (Dateispeicher, Grenzen, SIEM-Webhooks, Security-Mails, 2FA-Liste). Handtests (Desktop-Benachrichtigung, echter `sshd` mit Zertifikat, Firefox/Edge) und das Einfrieren der Eintragsformate vor dem ersten Release stehen noch aus (Release-Block vor der Veröffentlichung).

- Send, Reverse Send, Einzelfreigaben (6.7)
- Weitere mitgelieferte Typen, Import 1PUX und KDBX
- Notfallzugriff
- SSH-Zertifikate im Agent, Ablauferinnerungen, 2FA-Hinweise, Security-Mails, SIEM-Webhook
- Duplikate, Massenbearbeitung
- Karten und Adressen im Autofill

Abweichungen und Entscheidungen beim Bau (gelten als gesetzt):

- **Dateispeicher:** `fs` oder `s3` (`STORAGE_DRIVER`), nur Ciphertext unter zufälligen Namen. Die S3-Tests laufen gegen Versity Gateway (Compose-Profil `s3`) statt MinIO, weil das MinIO-Image nicht mehr zu beziehen ist; der Plan braucht nur einen S3-kompatiblen Testserver. Grenzen sind Klartextgrenzen, der Server nimmt den Ciphertext samt Block-Overhead an; Kontingente zählen Ciphertext-Bytes. Der Aufräumlauf löscht nie Datensätze, nur Dateien ohne Datensatz (älter als eine Stunde); fehlende Dateien werden gezählt und dem Admin angezeigt.
- **Anhänge:** am Eintrag nur in Eintrags-Vaults (nicht in Datenvaults), Download auch für Automatisierungs-Tokens, Export als ZIP-Container, der in TypeScript gelesen wird (kein `zip` im Kern dafür; der Import 1PUX nutzt `zip` im Kern).
- **Einzelfreigaben:** Org-Einträge nur an Mitglieder und Teams derselben Org, private Einträge nur an Personen, die mindestens eine Org mit dem Besitzer teilen (keine globale Personensuche, sonst Konten-Aufzählung). Grants und Notfall-Wraps benutzen die authentische Wrap-Form (`x25519a`), damit der Server keinen Eintrag und keine Freigabe fälschen kann. Empfänger mit `write` bearbeiten über die normalen Routen, teilen aber nicht weiter und verschieben oder löschen nicht. Empfänger sehen nur die aktuelle Fassung, nie den Verlauf (alte Passwörter gehen nicht mit, der Client blendet „Verlauf“ bei geteilten Einträgen aus). „Mit mir geteilt“ ist ein Filter der Vault-Ansicht, keine eigene Seite.
- **Send und Reverse Send:** Der Link wird nur einmal angezeigt (der Schlüssel wird nicht gespeichert). Der Besitzer sieht Titel und Bezeichnung in seiner Liste über ein nur für ihn versiegeltes Feld (`ownerMeta`, eigene AAD-Art `send_owner_meta`). Der private Schlüssel einer Anfrage ist mit dem User Data Key des Anfragenden versiegelt, nicht mit dem Ziel-Vault-Key (6.7 oben; so übersteht er eine Rotation). Einreichungen belasten das Send-Kontingent des Anfragenden. IDs sind vom Client gewählte UUIDv4 (122 Bit). Automatisches Ablaufen und Löschen beim letzten Abruf steht nicht im Audit-Log.
- **Notfallzugriff:** Einladung an jede E-Mail-Adresse (kein Org-Zwang, keine Konten-Aufzählung, es antwortet immer gleich; nur das eingeladene Konto kann annehmen), höchstens 5 Kontakte, höchstens 10 Einladungen am Tag, ohne SMTP keine Einladung (`EM-MAIL`), weil die Mail die einzige Warnung während der Wartezeit ist. `view` deckt die privaten Eintrags-Vaults zum Zeitpunkt des Wrappens ab (neue erneuert der Client beim Entsperren), private Datenvaults nicht (Einträge eigener Typen erscheinen ohne Vorlage), im Lesen gibt es Anhänge-Download, keinen Verlauf. Der Sync markiert solche Vaults mit `via: 'emergency'`. Der Besitzer bestätigt den Fingerabdruck der Person einmal, der Schlüssel wird angeheftet (`EmergencyPin`, nur für ihn versiegelt); erst danach gehen Wraps hoch, bei geändertem Schlüssel stoppt es, damit ein getauschter Schlüssel nie den Account Key bekommt. Takeover wie die Recovery aus 2c, nur in der Web-App: der Server löscht die Membership-Key-Wraps des Besitzers und setzt jede Mitgliedschaft auf „Org-Recovery nötig“ (Org-Admins wrappen neu, Org- und Team-Daten bleiben durch die Org geschützt; ist der Besitzer alleiniger Org-Schlüssel-Halter, bleibt die Org unlesbar, die App warnt), alle anderen Kontakte und ihre Wraps entfallen, ebenso Einzelfreigaben, die andere dem Besitzer gegeben haben (die Teilenden geben bei Bedarf neu frei), das neue Passwort-Wrap wird vor dem Absenden geprüft. Mails: nur an die Seite, die handeln muss oder informiert wird (eingeladen → Person, angenommen → Besitzer, bereit → Person, beantragt → Besitzer mit Erinnerung zur Halbzeit, abgelehnt → Person, freigegeben und Takeover → beide, widerrufen → Person), also weniger als „beide bei jedem Schritt“. Die Wartezeit setzt der Server durch, nicht die Kryptografie. Ein Widerruf eines schon gewährten Takeovers kann den Account Key nicht zurückholen (Rotation empfohlen). Eine Testroute (`WIREVAULT_TEST_ROUTES=1`) beendet die Wartezeit nur in den E2E, der Server warnt beim Start.
- **Verschieben und Export-Richtlinie:** Ein Eintrag, der aus dem Vault einer Org in ein Vault außerhalb der Org verschoben wird, folgt der Export-Richtlinie (`exportAllowed` aus: Mitglieder dürfen nicht, Owner und Admins schon), serverseitig geprüft (`403 IT-EXP`); sonst würde ein Verschieben das Exportverbot umgehen.
- **Import:** 1PUX und KDBX 4 im Kern. KDF-Grenzen: Argon2 höchstens 1 GiB, 1000 Durchläufe, 64 Lanes, AES-KDF höchstens 100 Mio. Runden. Anhänge über den Grenzen werden im Bericht gezählt, nicht als Fehler gewertet; archivierte 1Password-Einträge landen im Papierkorb; Passkeys werden gezählt, nicht übernommen.
- **SSH-Zertifikate:** Das Zertifikat liegt im Feldwert des Typs `sshKey` und nicht in einem eigenen Vorlagenfeld; so gehört es fest zu seinem Schlüssel und das Zusammenführen hält beides zusammen. Folge: Clients vor dieser Änderung lehnen solche Einträge ab (nichts ist veröffentlicht). Vor dem ersten Release sind die Eintragsformate einzufrieren.
- **Erinnerungen nur im Client:** „Läuft bald ab“ und „Lange nicht bearbeitet“ rechnet der Client, der Server schickt keine Mails dazu. „Lange nicht bearbeitet“ stützt sich auf `editedAt` (zuletzt bearbeitet, jedes Feld), nicht auf das genaue Alter des Passworts; der Zeitraum je Vault liegt nur auf dem Gerät (`localStorage`). Die Desktop-App zeigt höchstens eine Benachrichtigung pro Tag, nur mit Zahlen. Die 2FA-Liste lädt der Server täglich (`TWOFACTOR_DIRECTORY=off` schaltet ab).
- **Security-Mails:** Neues Gerät heißt: Geräte-Familie (App, Browser, System, ohne Versionen) und Netz (IPv4 /24, IPv6 /64) beide in 90 Tagen unbekannt; die erste Anmeldung sendet nichts. Export meldet der Client vor der Ausgabe der Datei (`POST /api/v1/audit/export`, ohne Inhalt). Fünf fehlgeschlagene Schlüsselbeweise in 15 Minuten. Gleiche Mail höchstens einmal pro Stunde; (a) und (b) abschaltbar, (c) nie. Der Server speichert nur Hashes für 90 Tage.
- **SIEM-Webhook:** Ziel nur `https`, Port 443 oder 1024 bis 65535, jede aufgelöste Adresse muss öffentlich sein und die Anfrage geht genau an diese geprüfte Adresse (kein zweites DNS). `169.254/16` und `0/8` bleiben auch mit `WEBHOOK_ALLOW_PRIVATE=1` gesperrt. Umleitungen werden nicht verfolgt. Abschalten nach 3 Tagen Fehlschlag erst, wenn auch die Wiederholungen der aktuellen Zeile (24 Stunden) aufgebraucht sind. Das Geheimnis liegt mit `BETTER_AUTH_SECRET` verschlüsselt in der Datenbank; ein Wechsel dieses Geheimnisses macht es unlesbar.
- **Duplikate und Massenbearbeitung:** nur im Client, nur für schreibbare, nicht geteilte Einträge; Zusammenführen kopiert keine Anhänge (sie bleiben am Eintrag im Papierkorb).
- **Autofill für Karten und Adressen:** immer nach Klick, das Kürzel öffnet bei Karten und Adressen die Liste. Auf `http` keine Kartendaten und Adressen nur nach Rückfrage; Zahlungs-iframes fremder Anbieter (Stripe und ähnliche) bleiben unausgefüllt. Ein Größenwächter im Build hält das Content-Script klein.
- **Nicht in Phase 6:** die Mobile-App (Phase 8), die neue Oberfläche (Phase 7), Vier-Augen-Freigabe, Travel Mode, FIDO2-Entsperren, SSH-CA, weitere Import-Formate.

### Phase 7: Oberfläche nach dem Design (M bis L)

- Web, Desktop und Browser-Extension an das Design-Artifact angleichen (D44): Tokens hell und dunkel, Schrift eingebunden, Logo und App-Icons, Layout „AppShell mit Seitenleiste“, Schnellsuche als CommandPalette, Felder mit CopyButton und IconButton, DataTable, Switch, SegmentedControl, Alert mit Aktionen.
- Alle Boards der Seiten „Web und Desktop“, „Browser-Extension“ und „WireLayer-Grundlagen“ als Abnahmeliste, inklusive Leer-, Fehler- und Sonderzustände; Screens aus Phase 6 eingeschlossen.
- Keine neuen Funktionen; wo ein Board eine Funktion zeigt, die es noch nicht gibt, wird sie notiert statt gebaut.
- Lücken in WireLayer gehen in `WIRELAYER-LUECKEN.md`.

- **Stand:** umgesetzt (2026-12-24). Web, Desktop und Extension folgen den Boards (Zuordnung aller 110 Boards in `docs/design/boards.md`, dort die Merkliste und die Ansichten ohne Board). Fotos: `npm run design:shots -w @wirevault/web` (Web, Hell und Dunkel, Deutsch; nicht versioniert), Desktop über die Desktop-E2E, Extension mit `WIREVAULT_SHOTS=1` (`WIREVAULT_SHOTS_LOCALE=de` für Deutsch). Handtests stehen noch aus: Windows und macOS (Checkliste in `docs/releasing.md`). Desktop-Koppeln und Desktop-Update haben seit dem Aufräumen nach Phase 8 Fotos aus der Desktop-E2E.

Abweichungen und Entscheidungen beim Bau (gelten als gesetzt):

- **Keine neuen Funktionen:** Zeigt ein Board etwas, das die App nicht kann (Feld „Name“ beim Registrieren, Farbschema-Wahl, Konfliktlösung je Feld, Org-Plätze und Tarif-Verbrauch, Autor je Version, Abschnittsnavigation der Einstellungen, bei uns Reiter, u. a.), ist es weggelassen und steht auf der Merkliste in `docs/design/boards.md`. Dasselbe gilt für Ansichten ohne Board; sie bekamen die Gestaltung des nächstliegenden Boards.
- **Abhängigkeit:** `@lucide/vue` ist jetzt auch in `apps/desktop` und `apps/extension` eingetragen (im Web schon vorhanden, im Workspace hochgezogen); keine weitere neue Abhängigkeit.
- **Desktop:** Hinweise (offline, Update) und die Karte „Änderungen warten“ stehen über dem Rahmen statt unter der Kopfzeile. Die Entsperr-Zeile zeigt den Server statt eines Namens, weil die Desktop-App keinen Namen kennt. (Beides seit dem Aufräumen nach Phase 8 wie im Board: der Stapel steht unter der Kopfzeile, die Entsperr-Zeile zeigt den Kontonamen und darunter den Server.)
- **Extension:** Die Einstellungen liegen hinter dem Zahnrad im Popup; die Größenwächter des Builds sind unverändert grün.
- **Logo und Tokens:** ein Logo (`packages/ui`), nur WireLayer-Tokens; Lücken in WireLayer stehen in `WIRELAYER-LUECKEN.md` (lokal) für das WireLayer-Projekt.
- **Prüfung:** Gesamtlauf wie in Phase 6 (siehe Task 10 im Plan-Workspace); der Test „unlocking proves the key“ der Desktop-App ist unter Last zeitempfindlich (Standard-Timeout von `vi.waitFor`), einmal rot, bei Wiederholung grün.

### Phase 8: Mobile-App (L+)
- React Native mit Expo und WireLayer Native (D20), voller Umfang der Seite „Mobile App“ des Designs (D44) in einer Phase: Verbinden (Browser oder QR), Entsperren mit Biometrie, Tresor und Tresorwechsel, Suche, Eintrag ansehen und bearbeiten, Einmalpasswörter, Generator, Sicherheitsbericht, Send und Anfragen, Teilen, Notfallzugriff, Organisation, Einstellungen, Offline mit Zusammenführen, SSH, Karte, Verlauf, Papierkorb, Passkeys und Autofill, samt Leer- und Fehlerzuständen.
- Android zuerst (Build und Tests im WSL), iOS danach im selben Plan (Build über einen macOS-Runner, Prüfung von Hand).
- **Spike** am Anfang: Kern über die Rust-Hülle, gemeinsame Nutzung von `packages/client`, Autofill- und Passkey-Schnittstellen beider Systeme, Emulator im WSL.

- **Stand:** umgesetzt (v0.26, 2026-12-25), Android geprüft (Emulator, Maestro-Lauf über alle Boards, Kotlin- und vitest-Tests), iOS ungeprüft. Anleitung, Entscheidungen und Handtests in `docs/mobile.md`, Protokoll in `docs/CLIENT.md` („Mobile sessions (8)“), Spike in `docs/spikes/mobile.md`. Offen: alles zu iOS auf einem Mac (Liste „Auf einem Mac bauen und von Hand prüfen“ in `docs/mobile.md`), ein Release-Build mit Signatur und die Store-Veröffentlichung.

Abweichungen und Entscheidungen beim Bau (gelten als gesetzt):

- **React Native statt Tauri Mobile:** wie D20; der Kern läuft über `crates/core-native` (uniffi-bindgen-react-native, JSI), jede Antwort byte-gleich mit core-wasm, dieselben Testvektoren. Keine JS-Krypto.
- **Gebaut unter Windows:** Gradle, adb und der Emulator laufen unter Windows (aus dem WSL über `cmd.exe`, `scripts/mobile/android.sh`), nicht im WSL; Rust, Metro, vitest und Maestro im Mobile-Container. Kein EAS, kein OTA, keine Telemetrie.
- **iOS ungeprüft:** Ohne Mac und ohne macOS-Runner (das Repo ist privat, keine CI-Jobs) ist der iOS-Teil (Face ID, Credential-Provider-Extension für Passwörter und Passkeys, Übergabe über einen Schlüsselbund-Eintrag der App Group) nur geschrieben und per Typecheck, vitest und `expo prebuild` geprüft; `Rules.swift` lief einmal unter Linux.
- **Passkeys auf Android** erst ab Android 14 (Credential Manager), Browser mit Seiten-Origin nur Chrome und Chrome Beta; Apps bekommen nur Passkeys von Einträgen mit ihrem `androidapp://<package>`.
- **Merkliste:** Was die Boards zeigen, die App aber nicht bietet (u. a. Send löschen und Anfragen anlegen, der größte Teil von Notfallzugriff und Organisation, Inline-Vorschläge der Tastatur, Karten und Adressen im Autofill, Passkey-Schalter in der App, iOS-Texte), öffnet die Web-App oder fehlt; die Liste steht im Plan unter „Merkliste“ (`docs/superpowers/plans/2026-12-23-phase-8-mobile.md`).

### Aufräumen nach Phase 8

- Alle geparkten Kleinigkeiten aus dem ersten Aufräumen und den Phasen 4 bis 8 (Projektgedächtnis „parked-minors-after-…“) als eine Liste mit festen IDs abarbeiten; was nur von Hand, auf einem Mac, mit Schlüsseln oder im ersten Release-Lauf geht, als geordnete Checkliste bündeln.

- **Stand:** umgesetzt (v0.27, 2026-12-26). 189 IDs: 164 behoben (mit Test, wo es Verhalten ist), 6 waren schon erledigt, 6 akzeptiert und dokumentiert, 13 stehen in der Checkliste „Vor dem ersten Release“ in `docs/releasing.md` (Schlüssel und IDs, Workflow-Probelauf, Handtests je Plattform, Stores). Plan: `docs/superpowers/plans/2026-12-25-aufraeumen-2.md`.

Abweichungen und Entscheidungen beim Bau (gelten als gesetzt):

- **Release mit einer Freigabe:** `release.yml` legt den Release zuerst als Entwurf an; Image, Desktop-Builds und CLI laufen danach parallel, eine Freigabe der Umgebung `release` startet Image und Desktop. Das Image wird nur per Digest gepusht; erst der Job `publish` (Umgebung `registry`, ohne Freigabe, nur für Release-Tags) setzt die Tags und veröffentlicht den Entwurf.
- **Alte Server-Adresse bleibt im HTTP-Scope der Desktop-App** bis zum Beenden (D-C1, akzeptiert): Tauri 2.13 kann eine erteilte Capability nicht zurücknehmen; das Token wird beim Trennen gelöscht, `docs/desktop.md` nennt die Grenze.
- **Kontoname aus dem Verbinden:** Der Tausch beim Verbinden von Desktop, Mobile und Extension liefert Name und E-Mail des Kontos mit; die Desktop-Entsperr-Zeile zeigt den Namen, darunter den Server (nicht die E-Mail wie im Board, weil der Server Konten auf verschiedenen Servern unterscheidet).
- **Maestro-Phasen 9 und 10 auf Chrome 133:** Chrome 159 gibt der Bedienungshilfe keinen Seiteninhalt; für den Lauf wird Chrome auf die Werksversion zurückgesetzt und der Play Store pausiert (`apps/mobile/e2e/README.md`), Autofill und Passkeys mit neuem Chrome stehen als Handtest in der Checkliste.
- **Große Tresore auf Mobile:** nach dem Aufräumen eigens gemessen und beschleunigt, siehe Abschnitt „Mobile-Leistung bei großen Tresoren“.

### Mobile-Leistung bei großen Tresoren

- Die Mobile-App mit 10 000 Einträgen im Release-Build unter 30 s bis zur Liste und unter 300 MB (PSS) bringen; erst messen, dann die gemessene Ursache beheben.

- **Stand:** umgesetzt (v0.28, 2026-12-27). Median aus 5 Läufen im Release-Build auf dem seit Stunden laufenden Emulator: erstes Entsperren nach dem Verbinden 14,3 s und 290 MB, späterer Start 20,3 s und 280 MB (vorher 20,9 s und 341 MB bzw. 24,8 s und 327 MB); direkt nach einem Kaltstart des Emulators 7,2 s und 272 MB bzw. 9,4 s und 246 MB. Der Zustand des Emulators allein ändert die Zeiten etwa um den Faktor zwei; vergleichbar sind nur Messungen im selben Zustand (bei den früheren ist er nicht notiert). Die Zahlen 148 und 82 s aus dem Aufräumen waren Laufzeiten der Maestro-Flows (Start, Verbinden, Anmelden, Entsperren), nicht die Zeit bis zur Liste. Messung mit `apps/mobile/e2e/perf/large-vault.sh` (Marken der App in einem eigenen Release-Build mit `EXPO_PUBLIC_WV_PERF=1`), Tabelle in `docs/mobile.md` („Large vaults“). Plan: `docs/superpowers/plans/2026-12-26-mobile-leistung.md`.

Abweichungen und Entscheidungen beim Bau (gelten als gesetzt):

- **Ursache gemessen, nicht gelesen:** Die Liste wartet auf `items.load()`, das jeden Eintragsschlüssel und jeden Eintrag öffnet; jede dieser 20 000 Anfragen ging einzeln über die native Brücke (etwa 20 000 Übergänge, `load` 20 bis 21 s).
- **Bündeln über die Brücke:** `createNativeBackend` sammelt alle Kern-Anfragen einer Runde und schickt sie als eine Anfrage `batch`, die `crates/core-native` der Reihe nach beantwortet; etwa 46 Übergänge je Entsperren. Ein Bündel schließt, sobald ein Mikrotask-Sprung keine neue Anfrage mehr bringt („settled“), ohne Timer: unter React Native auf Android wartet ein Timer auf den nächsten Frame und hätte jeden einzeln abgewarteten Aufruf (Rotation, Wiederherstellung, Notfallzugriff) um etwa 16 ms verlängert.
- **Offline-Kopie nach der Antwort schreiben (T3) zurückgenommen:** Die Synchronisierung wartete nicht mehr auf das Schreiben (`sync` 4,4 auf 1,1 s), das Schreiben lief aber weiter auf demselben JS-Thread neben dem Laden; späterer Start 17,6 statt 16,1 s, also kein Gewinn, dafür mehr Komplexität im gemeinsamen Code von Desktop und Extension.
- **Geöffnete Einträge roh im Store (T4, `markRaw`) zurückgenommen:** PSS-Median 290 und 296 MB statt 270 und 288 MB nach dem Bündeln, also innerhalb der Streuung kein Gewinn; `load` etwa 1 s kürzer. Die Änderung hätte den Vertrag des gemeinsamen Stores verschärft (Einträge nie an Ort und Stelle ändern).
- **PSS streut:** Läufe desselben Builds liegen bis etwa 90 MB auseinander (nach dem Bündeln 258 bis 365 MB, am Ende 228 bis 312 MB); das Ziel gilt für den Median, einzelne Entsperrvorgänge können über 300 MB kommen. Die Zeile dazu steht in der Merkliste von `docs/mobile.md`.
- **Was bleibt:** `load` 7 bis 15 s je nach Zustand des Emulators (der Kern öffnet 20 000 Umschläge nacheinander auf seinem Thread), die Synchronisierung daneben, beim späteren Start das Schreiben der Offline-Kopie (1,4 bis 3,8 s) auf dem JS-Thread neben dem Laden.

### Später
SSH-CA, FIDO2-Entsperren, Vier-Augen-Freigabe, Auto-Type, Safari-Extension, Travel Mode, Post-Quantum-Grants, externes Sicherheits-Audit vor 1.0.

---

## 13. Teststrategie
- **Kern:** Testvektoren für jede Krypto-Operation, die nativ und im WASM-Build identisch laufen müssen. Property-Tests für Ver- und Entschlüsselung. Beispieldateien für jedes SSH- und Import-Format.
- **Server:** vitest mit gemockter Datenbank wie WireTerm. Rechte-Tests für jede Route: Darf ein User ohne Grant das Vault lesen?
- **Zero-Knowledge-Test:** Ein Integrationstest legt Einträge an und prüft, dass in der Datenbank kein Klartext steht (Suche nach Testwerten im Dump).
- **Web:** vitest mit @vue/test-utils; End-to-End mit Playwright für die Kernabläufe (Registrieren, Entsperren, Eintrag anlegen, teilen).
- **Desktop:** wie WireTerm, `cargo test --lib` und Klicktests über den WebView2-Debug-Port.
- **Mobile:** Jest mit React Native Testing Library für Komponenten und Abläufe, Testvektoren für die Kern-Hülle, Ende-zu-Ende auf dem Android-Emulator (Werkzeug im Spike, z. B. Maestro oder Detox); iOS von Hand.

---

## 14. Risiken
| Risiko | Folge | Gegenmaßnahme |
|---|---|---|
| Fehler im Kryptoschema | Totalschaden für das Produkt | Bekannte Bausteine (libsodium-Konstrukte), WireTerm-Schema als Basis, Testvektoren, externes Audit vor 1.0 |
| Verlust von Master-Passwort und Recovery-Codes | Daten unwiederbringlich weg | Recovery-Codes beim Onboarding erzwingen, optional Account-Recovery (F6) |
| XSS in der Web-App | Angreifer liest entschlüsselte Daten im Browser | Strikte CSP, keine `v-html`, Abhängigkeiten minimal halten, Subresource Integrity |
| Server liefert manipulierten Web-Code aus | Zero-Knowledge im Web gebrochen | Grundsätzliches Problem jeder Web-App eines Passwort-Managers; Desktop und CLI sind davon nicht betroffen. In der Doku offen benennen. |
| WASM-Bundle zu groß oder zu langsam | Schlechte Web-Erfahrung | Spike in Phase 0, Fallback TS-Kern |
| Umfang zu groß, weil alle Zielgruppen abgedeckt werden sollen | Kein Release oder alles halb fertig | Strenge MVP-Grenze (Phase 1), Phasen nacheinander abschließen, alles mit N/S wartet |
| Autofill-Fehler (falsche Seite, Phishing-Domain, unsichtbare Felder) | Passwort landet beim Angreifer | Nur eTLD+1-Matching, kein Autofill in iframes fremder Herkunft, kein Ausfüllen ohne Klick als Standard |
| Automatische Team-Bestätigung vertraut den öffentlichen Schlüsseln vom Server | Manipulierter Server verschafft sich Zugriff auf Team-Vaults | Fingerprints sichtbar, Audit-Log, Mail an Admins, später Key Transparency (6.4) |
| Vorlagen-Änderungen bei vielen Einträgen | Unübersichtliche Einträge mit vielen verwaisten Feldern | Entfernte Vorlagenfelder werden als „früher Teil der Vorlage“ markiert und lassen sich gesammelt aufräumen |
| Missbrauch der Account-Recovery durch Admins | Admin liest Org-Daten des Mitglieds | Pro Org abschaltbar, nur Daten dieser Org betroffen (D35), Hinweis an Mitglieder, Audit-Log und Mail bei jeder Nutzung |
| Rotation großer Vaults | Lange Laufzeit, Abbruch mitten in der Rotation | Rotation ist wiederaufnehmbar (jeder Eintrag einzeln mit neuer Key-Version), Fortschritt im Vault gespeichert |
| Abhängigkeit von HIBP | Leak-Check fällt aus | Offline-Modus, Ausfall wird angezeigt statt „kein Leak“ |

---

## 15. Fragen

### Geklärt am 2026-12-08
| # | Frage | Antwort |
|---|---|---|
| F1 | Hauptzielgruppe | Alle Bereiche gut abdecken (D18) |
| F2 | Weitere Clients | Browser-Extension ja, Mobile vorerst nein (D19, D20) |
| F4 | MCP-Umfang | Nur Referenzen und Injection, Klartext nur per Opt-in mit Freigabe (D17) |
| F6 | Account-Recovery durch Org-Admin | Ja, pro Organisation abschaltbar (D21) |
| F3 | Krypto-Kern | Rust-Kern, nativ für Desktop und CLI, als WASM für Web und Extension (D11) |
| F5 | Ein oder zwei Passwörter | Zwei, wie WireTerm (D22) |
| F10 | Extension oder Desktop zuerst | Extension zuerst (D23) |
| F7 | Lizenz | AGPL-3.0-only (D14) |
| F8 | Code-Signing | Vorerst ohne Kosten, später eingeplant (D24) |
| F9 | Name | „WireVault“ fest. Am 2026-12-08 geprüft: `wirecore/wirevault` auf Docker Hub und `WireCore/WireVault` auf GitHub sind frei (D25) |

### Feature-Runde 1, geklärt am 2026-12-09
| # | Frage | Antwort |
|---|---|---|
| – | Eigene Felder und Typen | Wunsch: wie 1Password, Einträge aus typisierten Feldern, eigene Typen (D26) |
| – | Teams aus WireCloud und standalone | Wunsch: Teamzuordnung gibt sofort die Team-Vaults frei, in beiden Modi (D28) |
| R1 | Wie kommen neue Teammitglieder an die Schlüssel? | Automatisch über geöffnete Clients, optional Provisioner (D28) |
| R2 | Vorlagen-Änderungen | Weich verbunden (D27) |
| R3 | Offline bearbeiten | Ja, schon mit der Desktop-App (D29) |
| R4 | Vorbereitete Funktionen | Notfallzugriff, Vier-Augen-Freigabe, FIDO2/Biometrie, Travel Mode, alle (D30) |

### Feature-Runde 2, geklärt am 2026-12-09
| # | Frage | Antwort |
|---|---|---|
| R5 | Eintrag in mehreren Vaults? | Nein, ein Eintrag liegt in einem Vault. Zum Gruppieren gibt es Collections (D31) |
| R6 | Wann Passkeys? | Direkt mit der Extension (D32) |
| R7 | Freigaben | Send, Reverse Send und Einzelfreigabe (D33) |
| R8 | Kern mobil-tauglich? | Ja (D34) |

### Fragen aus der Prüfung des Plans, geklärt am 2026-12-09
Eine unabhängige Prüfung aus Sicht eines Entwicklers hat neun Punkte gefunden. Fünf habe ich selbst gelöst (Rotation mit neuen Item Keys, AAD-Format, `ItemUserMeta`/`ItemOrgMeta`, Rotation des User Keys, Erzeugung der Schlüssel und Abarbeiten offener Aufträge), den Extension-Login in WireCloud als Aufgabe in 10.1 eingetragen. Diese vier waren deine Entscheidung:

| # | Frage | Antwort |
|---|---|---|
| P1 | Ein Konto in mehreren Orgs und Org-Recovery | Schlüssel pro Mitgliedschaft (D35) |
| P2 | Dürfen Admins alle Org-Vaults lesen? | Ja, pro Org abschaltbar (D36) |
| P3 | Provisioner erst in Phase 5? | Nein, schlanke Version schon in Phase 2 (D37) |
| P4 | Vertrauen in den Org Key vom Server | Hinnehmen und sichtbar machen (D38) |

### Geklärt am 2026-12-23
| # | Frage | Antwort |
|---|---|---|
| U1 | Gibt es eine Vorlage für die Oberfläche? | Ja, das Design-Artifact; alle Clients werden angeglichen (D44) |
| U2 | Wann wird angeglichen? | Nach Abschluss von Phase 6, als eigene Phase 7 |
| U3 | Mobile-Apps? | Ja, mit React Native (Expo), Phase 8 (D20) |
| U4 | Plattformen? | Android zuerst, iOS danach |
| U5 | Umfang der ersten Mobile-Version? | Der ganze Designumfang auf einmal |

### Offen

Keine.

---

## 16. Recherche-Zusammenfassung

### 16.1 Was der Markt bietet
- **Basis bei allen:** Logins, Karten, Identitäten, Notizen, eigene Felder, TOTP, Generator, Passwortverlauf, Vault-Health, Import/Export.
- **SSH-Agent:** 1Password, Bitwarden (seit 2025), Proton Pass, KeePassXC. Nicht bei Passbolt, Dashlane, NordPass.
- **Dev-Secrets:** 1Password (`op run`, `op inject`, `op://`), Bitwarden Secrets Manager (separates Produkt), Psono.
- **Einzigartig:** 1Password Travel Mode und Secret Key, Bitwarden Send und Notfallzugriff, Passbolt verschlüsselte Metadaten (erst seit v5).
- **Self-Hosting:** Bitwarden (schwer, MSSQL), Vaultwarden (inoffiziell, kein SCIM), Passbolt, Psono, KeePassXC (Datei). 1Password hat keine Self-Hosting-Option mehr.

### 16.2 Häufige, unerfüllte Wünsche (Auswahl)
Signal: V = Forum-Votes, R = GitHub-Reactions. Vollständige Liste mit Links liegt in der Recherche.

| Wunsch | Produkt | Signal | In diesem Plan |
|---|---|---|---|
| Auto-Type in Desktop-Apps | Bitwarden | 892 V (Platz 1) | Später |
| Offline bearbeiten | Proton, Bitwarden | 3.045 V / 274 V | Später |
| Eigenes Vault-Passwort getrennt vom Login | Proton | 2.787 V | Phase 1 (D22) |
| Verschachtelte Ordner | Proton | 2.028 V | Phase 1 |
| Vault mit FIDO2 entsperren | KeePassXC, Bitwarden, Proton | 210 R / 245 V / 1.935 V | Später |
| Duplikate finden und zusammenführen | Bitwarden, Proton, KeePassXC | 467 V / 1.873 V | Phase 6 |
| Weitere Eintragstypen (Server, DB, WLAN …) | Bitwarden, Passbolt | 679 V | Phase 1 und 6 |
| Sortieren nach Änderung, Nutzung | Bitwarden | 678 V | Phase 1 |
| Tags | Bitwarden, Proton | 491 V / 914 V | Phase 1 |
| Eigene Vorlagen | KeePassXC, Bitwarden | 95+86 R / 211 V | Phase 2 |
| Session- und Geräte-Übersicht | Bitwarden | 235 V | Phase 2 |
| Gemeinsames Entsperren Desktop und Extension | Bitwarden | 326 V | Phase 4 |
| Mehrseitige Logins | Proton | 1.890 V | Phase 3 |
| Einzelnen Eintrag teilen, Unshare | Bitwarden | 261 V / 282 V | Phase 6 (6.7) |
| PKCS#11 / Smartcard | KeePassXC | 140 R | nicht vorgesehen |
| CLI an entsperrte GUI hängen | KeePassXC, Bitwarden | 32 R / 31 R | Phase 4 und 5 |
| SSH-Zertifikate und SSH-CA | 1Password, KeePassXC, Bitwarden | wiederkehrend, ungelöst | Phase 6 und Später |
| SSH-Agent mit Freigabe pro Key, ohne 6-Key-Limit | 1Password, Bitwarden | mehrere Threads | Phase 4 |
| Headless-Agent für Server und WSL | Bitwarden, KeePassXC | mehrere Threads | Phase 5 |
| Begrenzte API-Keys | Bitwarden | mehrere Threads | Phase 5 |
| Reverse Send | Bitwarden | 69 V | Phase 6 |
| Ablauf- und Rotationserinnerungen | Bitwarden | schnell wachsend | Phase 6 |
| Vier-Augen- / Break-Glass-Freigabe | Bitwarden | wiederkehrend, sonst nur in PAM-Produkten | Später |
| Audit-Log an SIEM | Passbolt, Bitwarden | Backlog | Phase 6 |

**Mögliche Alleinstellung für WireVault:** Bei Privatnutzern und Teams muss WireVault vor allem gleichziehen (Autofill, Teilen, Recovery). Abheben kann es sich bei IT und Entwicklern, auch durch die Nähe zu WireTerm: vollständige SSH-Unterstützung (alle Formate, Agent mit Freigaben, Zertifikate, CA), Infra-Eintragstypen mit WireTerm-Anbindung, Scoped Service-Konten mit `run`/`inject`, sicheres MCP und einfacher Betrieb mit einem Image.

---

## 17. Verweise
- Vorlagen: `../WireTerm/WireTerm-Server` (README „Encryption“, `CLIENT.md`, `CLAUDE.md`), `C:\Projekte\Wirecore\WireTerm\WireTerm` (`src-tauri/src/cloud/`, `op.rs`, `sidecar/`), `../CustomerAccountCenter/Frontend`, `../WireLock/browser-extension`, `../WireLayer`
- WireCloud-Vertrag: `../WireCloud/backend/docs/VERTRAG.md` (v0.13), `clientAuth.ts`
- Bitwarden Security Whitepaper: https://bitwarden.com/help/bitwarden-security-white-paper/
- 1Password Security Design: https://agilebits.github.io/security-design/
- Proton Pass Sicherheitsmodell: https://proton.me/blog/proton-pass-security-model
- OPAQUE (RFC 9807): https://www.rfc-editor.org/rfc/rfc9807.html
- OWASP Password Storage: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- HIBP API: https://haveibeenpwned.com/API/v3
- 1Password SSH: https://www.1password.dev/ssh/manage-keys/
- Bitwarden SSH: https://bitwarden.com/help/about-ssh/, https://bitwarden.com/help/ssh-agent/
- Bitwarden MCP-Server: https://github.com/bitwarden/mcp-server
- 1Password zu MCP: https://1password.com/blog/where-mcp-fits-and-where-it-doesnt
- Feature-Wünsche: https://community.bitwarden.com/c/feature-requests/, https://github.com/keepassxreboot/keepassxc/issues/3560, https://github.com/keepassxreboot/keepassxc/issues/8228, https://protonmail.uservoice.com/forums/953584, https://1password.community/discussion/144545
