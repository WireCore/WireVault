# WireVault Phase 6 (Ausbau) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Anhänge an Einträgen, Einzelfreigaben von Einträgen, Send und Reverse Send mit Dateien, Notfallzugriff (Ansehen oder Übernehmen), weitere mitgelieferte Typen, Import aus 1Password (1PUX) und KeePass (KDBX 4), SSH-Zertifikate im Agent, Ablauf- und Rotationserinnerungen, 2FA-Hinweise, Security-Mails, ein SIEM-Webhook, Duplikate und Massenbearbeitung sowie Karten und Adressen im Autofill (BAUPLAN Phase 6, D30, D33, 6.5, 6.7, 8.1).

**Architecture:** Neue Krypto (Send, Reverse Send, Item-Grants, Notfall-Wraps, SSH-Zertifikate) kommt zuerst in `crates/core` mit Testvektoren und wird über `core-wasm` und `packages/client` genutzt. Der Server bekommt einen Dateispeicher mit zwei Treibern (Dateisystem und S3), öffentliche Send-Routen mit eigenen Grenzen und Zeitgeber für Ablauf, Notfall-Wartezeiten und Webhook-Wiederholungen. Alles Inhaltliche (Erinnerungen, Duplikate, 2FA-Hinweise) rechnet der Client, weil der Server nichts lesen kann.

**Tech Stack:** Rust (`crates/core`, `core-wasm`, `crates/cli`, Desktop-Agent), Fastify + Prisma 7 (MariaDB), Vue 3 + WireLayer (`apps/web`, `packages/client`, `packages/ui`), Extension (WXT), Playwright.

**Spec:** `BAUPLAN.md` (Phase 6 in Abschnitt 12; 6.5, 6.7, 7, 8.1, Funktionsliste in Abschnitt 8) und die Entscheidungen des Nutzers vom 2026-12-15: ein großer Plan; Send mit Dateien in einem eigenen Speicher (Dateisystem oder S3); Anhänge an Einträgen gleich in Phase 6; Notfallzugriff mit „Ansehen“ und „Übernehmen“ pro Kontakt wählbar; SIEM als HTTPS-Webhook.

## Global Constraints

- Docker-only im WSL, Node 26, Prettier, LF, englische Kommentare und Doku (BAUPLAN deutsch, UI mit „du“, Texte in `de` und `en`).
- Zero-Knowledge: Der Server sieht nie einen Klartext-Wert, einen Send-Schlüssel oder eine Datei im Klartext. Fehlercodes nach dem bestehenden Schema (`XX-YYY`), neue Codes in `docs/CLIENT.md`.
- `git commit -s`, kurze englische Sätze in Kleinbuchstaben, keine Attribution-Zeilen.
- Wenig RAM: Agents einzeln, schwere Schritte nacheinander, `CARGO_BUILD_JOBS=4`, `--maxWorkers=2`, Playwright `workers: 1`, Dev-Container-Cargo ohne `--workspace`. Nie gegen die Dev-Datenbank testen; Integration nur über `npm run test:int -w @wirevault/server`.
- Nichts veröffentlichen, nichts pushen ohne Freigabe. CI-Jobs behalten `if: ${{ !github.event.repository.private }}`.
- `crates/core` bleibt plattformneutral. Jede neue Krypto bekommt Testvektoren aus einem unabhängigen Skript (`scripts/vectors/`, wie bei Phase 5).
- Keine Änderung an `../WireCloud` und am WireTerm-Repo.
- Bestehende Suiten bleiben grün. Extension, Desktop und CLI ändern sich nur, wo dieser Plan es sagt.

Neu:

- **Dateispeicher (Server):**
    - `STORAGE_DRIVER=fs|s3` (Standard `fs`). `fs`: `STORAGE_PATH` (Standard `/data/files`, Volume in `docker-compose.prod.yml`). `s3`: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (oder `_FILE`), `S3_FORCE_PATH_STYLE`.
    - Gespeichert werden nur Ciphertexts unter zufälligen Namen (UUIDv4), nie Dateinamen im Klartext.
    - Grenzen als Instanz-Einstellung (Admin): Send-Dateien höchstens 100 MB je Send (Standard 25 MB), Speicher je Konto höchstens 1 GB (Standard 500 MB). Überschritten: `413 SN-SIZE` bzw. `409 SN-QUOTA`.
    - Neue Abhängigkeit für S3: `@aws-sdk/client-s3`. Der S3-Treiber wird in den Integrationstests gegen einen MinIO-Container im Compose-Profil `s3` geprüft.
- **Anhänge an Einträgen:**
    - Jeder Anhang hat einen eigenen zufälligen Dateischlüssel. Die Datei wird in 1-MiB-Blöcken versiegelt wie bei Send; Dateischlüssel, Name, Größe und Typ liegen versiegelt mit dem Item Key im Anhang-Datensatz (AAD `attachment(itemId, attachmentId)`).
    - Der Ciphertext liegt im Dateispeicher (T2). Höchstens 100 MB je Datei (Instanz-Einstellung, Standard 25 MB), Speicher zählt gegen das Konto des Vault-Besitzers bzw. der Org (Standard 1 GB je Org, einstellbar).
    - Lesen und Schreiben folgen den Rechten am Eintrag (Vault-Grant oder Item-Grant). Eine Rotation des Item Keys wrappt nur die Dateischlüssel neu, die Dateien bleiben unverändert. Papierkorb behält Anhänge, endgültiges Löschen und `purge` löschen sie im Speicher mit.
    - Der Sync liefert nur die Anhang-Datensätze (versiegelte Metadaten); Dateien werden bei Bedarf geladen. Web und Desktop zeigen, laden hoch und herunter; die Extension zeigt nur die Liste; die CLI lädt herunter (`wirevault item attachment get <ref> <name|id> -o <datei>`, Datei `0600`). Offline in der Desktop-App: Liste ja, Dateien nur online.
    - Export (WireVault-Format) nimmt Anhänge auf Wunsch mit (ZIP-Container), CSV-Export ohne. Verlauf (`ItemHistory`) speichert Anhänge nicht.
- **Einzelfreigaben (`ItemGrant`):**
    - Der Item Key wird für eine Person (Membership Key, bei Personen ohne gemeinsame Org der Account Key, D35) oder ein Team gewrappt, Rolle `read` oder `write`. Der Eintrag bleibt in seinem Vault.
    - Teilen darf, wer im Vault `manage` hat. Nie aus Datenvaults, nie an Service-Konten.
    - „Zurücknehmen“ löscht den Grant und markiert den Item Key zur Rotation. Die nächste berechtigte Client-Sitzung rotiert nur diesen Eintrag (BAUPLAN 6.3).
    - Empfänger sehen den Eintrag unter „Mit mir geteilt“. Er kommt über den normalen Sync. CLI, Extension und Desktop lesen ihn mit; nur die Web-App und die Desktop-App bieten Teilen an.
- **Send:**
    - Text bis 1 MB oder eine Datei, verschlüsselt mit einem zufälligen 32-Byte-Schlüssel im Client. Dateien in Blöcken zu 1 MiB, jeder Block mit eigener Nonce und Blocknummer in der AAD (kein Umordnen, kein Abschneiden).
    - Der Schlüssel steht nur im URL-Fragment: `/s/<id>#<key b64url>`. Optionales Passwort: zusätzlicher Schlüssel per Argon2id (Parameter wie beim Master-Passwort, im Send gespeichert); der Server prüft dann einen Nachweis daraus, bevor er Daten ausliefert.
    - Ablauf (Pflicht, höchstens 30 Tage, Standard 7), höchstens Abrufe (optional, 1–1000), „Absender verbergen“. Die Anzahl wird beim Ausliefern atomar hochgezählt; danach und nach Ablauf löscht der Server Datensatz und Datei.
    - Titel und Dateiname liegen verschlüsselt im Send.
- **Reverse Send (`SendRequest`):**
    - Der Anfragende wählt ein Ziel-Vault (`write`). Sein Client erzeugt ein X25519-Schlüsselpaar; der private Teil wird mit dem User Data Key des Anfragenden versiegelt auf dem Server abgelegt (übersteht eine Vault-Key-Rotation; die Übernahme braucht weiter `write` auf dem Ziel-Vault), der öffentliche steht im Fragment: `/r/<id>#<pub b64url>`.
    - Externe öffnen die Seite ohne Login und reichen Text oder eine Datei ein, verschlüsselt im Browser (anonym versiegelt an den öffentlichen Schlüssel, `core-wasm`).
    - Ablauf (höchstens 30 Tage), höchstens Einreichungen (Standard 1, höchstens 20). Der Client des Anfragenden legt aus jeder Einreichung einen Eintrag (Typ `note`, eine eingereichte Datei als Anhang) im Ziel-Vault an und löscht die Einreichung.
- **Öffentliche Routen:** `/api/v1/public/send/*` und `/api/v1/public/request/*` ohne Sitzung, Rate-Limit je IP 30/min lesend und 10/min schreibend, Größenprüfung vor dem Lesen des Bodys, IDs 128 Bit zufällig. Fehler für nicht vorhanden, abgelaufen und aufgebraucht sind gleich (`404 SN-GONE`).
- **Notfallzugriff:**
    - Ein Inhaber lädt eine Vertrauensperson mit WireVault-Konto ein, Art `view` oder `takeover`, Wartezeit 1–30 Tage.
    - Nach Annahme wrappt der Client des Inhabers für die Person: bei `view` die Vault Keys seiner privaten Vaults (`VaultGrant`, Zustand `sealed`, Rolle `read`), bei `takeover` seinen privaten Account Key (`UserKeyWrap` Typ `emergency`, Zustand `sealed`), jeweils an den Account Key der Person.
    - Die Person beantragt Zugriff. Der Inhaber bekommt eine Mail und kann ablehnen. Nach Ablauf der Wartezeit ohne Ablehnung (oder bei früher Freigabe) liefert der Server die versiegelten Wraps aus (`sealed` → `active`).
    - `view`: Die Person liest die privaten Vaults, bis der Inhaber widerruft. `takeover`: Die Person setzt ein neues Master-Passwort für das Konto des Inhabers, genau wie die Recovery aus Phase 2c (alle anderen Wraps und Sitzungen des Inhabers fallen weg, Mail an den Inhaber).
    - Neue private Vaults und eine Account-Key-Rotation des Inhabers erneuern die Wraps beim nächsten Entsperren des Inhabers.
    - Org-Daten sind nie Teil des Notfallzugriffs (dafür gibt es die Org-Recovery aus 2c).
    - Grenze, ehrlich dokumentiert: Die Wartezeit setzt der Server durch, nicht die Kryptografie.
- **Mitgelieferte Typen (neu):** `server` (Host, Port, Benutzer, Passwort, SSH-Key-Verweis, WireTerm-Profil-ID), `database` (Typ, Host, Port, Datenbank, Benutzer, Passwort, Verbindungs-URL), `wifi` (SSID, Passwort, Sicherheit), `license` (Produkt, Lizenzschlüssel, lizenziert für, gültig bis), `certificate` (Zertifikat PEM, privater Schlüssel, Kette, gültig bis), `kubeconfig` (Kontext, kubeconfig als mehrzeiliges Geheimnis). Als Vorlagen im Kern wie die bestehenden, mit Icons und Texten.
- **Import:** 1Password `.1pux` (ZIP mit `export.data` JSON) und KeePass KDBX 4 (AES-256 oder ChaCha20, KDF Argon2d/Argon2id oder AES-KDF, inneres ChaCha20, Schlüsseldatei optional). Parsen im Kern (neue Abhängigkeiten `zip` ohne Standard-Features plus Deflate, `quick-xml`). Anhänge werden als Anhänge übernommen (innerhalb der Grenzen, sonst im Bericht gezählt); Passkeys werden nicht übernommen und im Bericht gezählt. Grenzen: Datei höchstens 50 MB, entpackt höchstens 200 MB, höchstens 50 000 Einträge.
- **SSH-Zertifikate:** Der Typ `sshKey` bekommt ein optionales Feld `certificate` (OpenSSH-Zertifikat). Der Desktop-Agent und `wirevault ssh-agent` bieten bei einem passenden Schlüssel zusätzlich die Zertifikats-Identität an und signieren damit. Ein Zertifikat, das nicht zum Schlüssel passt oder abgelaufen ist, wird nicht angeboten (mit Hinweis in der App).
- **Erinnerungen (nur im Client):** Vault-Health bekommt „Läuft bald ab“ (Felder mit Ablaufdatum: Karte, Lizenz, Zertifikat, SSH-Zertifikat; Standard 30 Tage vorher) und „Lange nicht geändert“ (Passwort älter als ein pro Vault einstellbarer Zeitraum, Standard aus). Die Desktop-App zeigt eine Systembenachrichtigung einmal pro Tag. Keine Server-Mails dafür, weil der Server die Daten nicht kennt.
- **2FA-Hinweise:** Liste der Websites mit TOTP-Unterstützung (2fa.directory, öffentliche Liste). Der Server lädt sie täglich und liefert sie gecacht aus (`GET /api/v1/twofactor-directory`). Der Client lädt immer die ganze Liste (keine Abfrage je Website) und zeigt in Vault-Health „2FA möglich, aber kein TOTP gespeichert“. Ohne Internet auf dem Server bleibt die Liste leer.
- **Security-Mails:** an das Konto bei (a) Anmeldung von einem neuen Gerät (neuer User-Agent und neue IP-Familie innerhalb von 90 Tagen), (b) Export (der Client meldet einen Export mit `POST /api/v1/audit/export`, ohne Inhalt), (c) 5 fehlgeschlagenen Schlüsselbeweisen in 15 Minuten. Pro Konto abschaltbar (a und b), (c) immer. Gleiche Mail höchstens einmal pro Stunde.
- **SIEM-Webhook:**
    - Pro Org (Owner/Admin) und für die Instanz (Instanz-Admin): URL (nur `https`, keine privaten oder Loopback-Ziele, außer mit `WEBHOOK_ALLOW_PRIVATE=1`), Geheimnis für `X-WireVault-Signature: sha256=<hex HMAC über Zeitstempel.Body>`, Header `X-WireVault-Timestamp`.
    - Inhalt: Audit-Ereignisse als JSON (Art, Zeit, Akteur-ID, Ziel-IDs, IP), nie Eintragsdaten.
    - Zustellung aus einer Outbox in der Datenbank, Wiederholungen mit Backoff bis 24 Stunden, Abschalten nach 3 Tagen Fehlschlag mit Mail an die Admins. Letzte Zustellungen sichtbar in der UI.
- **Duplikate und Massenbearbeitung (Web):** Duplikate nach gleicher normalisierter Domain plus Benutzername, oder gleichem Passwort im selben Vault; Zusammenführen behält einen Eintrag, übernimmt fehlende Felder, URLs und TOTP, legt den anderen in den Papierkorb. Mehrfachauswahl mit Verschieben (in ein anderes Vault: Item Key neu wrappen), Ordner, Favorit, Collections, Papierkorb; Verschieben per Drag & Drop.
- **Karten und Adressen im Autofill (Extension):** Erkennung über `autocomplete`-Attribute (`cc-*`, `address-*`, `name`, `email`, `tel`) und Feldnamen. Ausfüllen nur nach Klick im Menü oder Tastenkürzel, nie in unsichtbare Felder oder fremde iframes; Kartennummer und Prüfnummer nie auf `http`-Seiten. Quellen sind Einträge der Typen `card` und `identity`.

## Review Focus

1. **Öffentliche Send-Routen:** gleichzeitige Abrufe beim letzten erlaubten Abruf, abgelaufene Sends, geratene IDs, riesige Uploads, ein Passwort-Send ohne Passwort. Erwartung: Höchstzahl hält auch bei Gleichzeitigkeit (atomar), Datei und Datensatz sind danach weg, alle Fehler sehen gleich aus (`404 SN-GONE`), Größe wird vor dem Lesen geprüft, der Schlüssel erreicht nie den Server. Tests in T5, T7 und T20.
2. **Zugriff endet wirklich:** Einzelfreigabe zurückgenommen, Notfallzugriff abgelehnt oder widerrufen, Reverse-Send-Anfrage abgelaufen. Erwartung: kein weiterer Abruf, Rotation des Item Keys markiert und durchgeführt, ein versiegelter Notfall-Wrap wird nie vor Ablauf der Wartezeit ausgeliefert, auch nicht über Sync oder eine andere Route. Gilt auch für Anhänge: Nach dem Zurücknehmen lädt der frühere Empfänger keine Datei mehr. Tests in T3, T6, T9 und T10.
3. **Feindliche Importdateien:** ZIP-Bomben, kaputtes XML, falsches KDBX-Passwort, abgeschnittene Datei, 100 000 Einträge. Erwartung: klare Fehlermeldung, Grenzen greifen, kein Absturz im Worker, nichts halb importiert. Tests in T12.
4. **Autofill mit Karten und Adressen:** Formular in einem fremden iframe, versteckte Felder, `http`-Seite, Seite mit nur einem Kartenfeld. Erwartung: nie automatisch, nie in unsichtbare Felder, nie Kartendaten auf `http` oder in fremde iframes. Tests in T15.
5. **SIEM-Webhook und Mails:** Webhook-URL auf eine private IP oder per Umleitung dorthin, ein Ziel, das hängt oder 500 liefert, ein Audit-Ereignis mit sensiblem Text. Erwartung: SSRF-Schutz auch nach DNS-Auflösung und bei Umleitungen, keine Blockade der Anfragen (Outbox), keine Eintragsdaten im Webhook, Signatur prüfbar. Tests in T18 und T19.

---

### Task 1: Kern: Anhänge, Send, Reverse Send, Item-Grants, Notfall-Wraps

**Files:** `crates/core/src/crypto/{send.rs,grant.rs,emergency.rs,aad.rs}`, `crates/core-wasm/src/lib.rs`, `scripts/vectors/{send,grant,emergency}.mjs`, `crates/core/tests/vectors/`

- [ ] Send: Schlüssel erzeugen, Text versiegeln, Datei in 1-MiB-Blöcken versiegeln und öffnen (AAD mit Send-ID, Blocknummer und „letzter Block“), optionaler Passwortschlüssel per Argon2id und daraus abgeleiteter Nachweis für den Server (HKDF-Info `wirevault/send/proof/v1`). Tests: vertauschte, fehlende oder angehängte Blöcke schlagen fehl.
- [ ] Anhänge: Dateischlüssel erzeugen, Datei in Blöcken versiegeln (gleiche Blockfunktion wie Send), Metadaten mit dem Item Key versiegeln (AAD `attachment(itemId, attachmentId)`), Dateischlüssel bei einer Item-Key-Rotation neu wrappen.
- [ ] Reverse Send: X25519-Schlüsselpaar, anonym versiegeln an den öffentlichen Schlüssel, privaten Schlüssel an einen Vault Key wrappen (AAD-Domäne `send_request(id)`).
- [ ] Item-Grant: Item Key an einen öffentlichen Schlüssel wrappen (AAD-Domäne `item_grant(itemId, keyVersion)`); Notfall: Vault Key und Account Key an den Account Key einer Vertrauensperson (AAD `emergency(contactId, kind)`).
- [ ] Vektoren aus einem unabhängigen Skript (@noble), Rust-Tests rechnen sie nach; `core-wasm`-Exporte mit Tests.

### Task 2: Server: Dateispeicher

**Files:** `apps/server/src/lib/storage/{index.ts,fs.ts,s3.ts}`, `apps/server/src/config/`, `docker-compose.yml` (Profil `s3` mit MinIO), `docker-compose.prod.yml`, `.env.example`

- [ ] Schnittstelle `BlobStore` mit `put(stream, maxBytes)`, `get(id)` (Stream), `delete(id)`, `size(id)`; Treiber `fs` (atomares Schreiben, Pfad nur aus der UUID) und `s3`.
- [ ] Instanz-Einstellungen für die Grenzen (Admin-Route und Web-Admin-Seite), Speicherverbrauch je Konto.
- [ ] Integrationstests für beide Treiber (S3 gegen MinIO, übersprungen ohne Profil mit klarer Meldung); Abbruch bei Größenüberschreitung hinterlässt keine Datei.

### Task 3: Server: Anhänge

**Files:** `schema.prisma` (`Attachment`), `apps/server/src/services/AttachmentService.ts`, `apps/server/src/routes/attachments.route.ts`, `SyncService.ts`, Rotations-Routen, Purge

- [ ] Hochladen (Blöcke, Größenprüfung vor dem Lesen), Herunterladen (Stream), Löschen; Rechte wie am Eintrag; Speicherzähler je Konto bzw. Org.
- [ ] Sync liefert die Anhang-Datensätze; Rotation nimmt neu gewrappte Dateischlüssel an; endgültiges Löschen und Purge entfernen die Dateien im Speicher; Audit.
- [ ] Integrationstests: fremdes Vault → `403`, Quota, Rotation ohne Datei-Neuschreiben, Purge löscht die Datei.

### Task 4: Client, Web, Desktop, CLI: Anhänge

**Files:** `packages/client/src/lib/attachmentApi.ts`, `packages/client/src/stores/{items,rotation}.ts`, Eintragsdetail und Editor in `apps/web`, Desktop (gleiche UI, Offline-Liste), Extension (Liste), `crates/cli` (Herunterladen), Export

- [ ] Versiegeln und Öffnen über `core-wasm` (T1), Hochladen per Klick und Drag & Drop, Herunterladen als Datei, Vorschau nur für Bilder und Text im Browser-Speicher.
- [ ] Rotation der Item Keys nimmt Anhänge mit; Teilen (T6) und Notfallzugriff (T9) gelten für Anhänge.
- [ ] CLI-Befehl zum Herunterladen mit Tests gegen den Stub-Server; WireVault-Export mit Anhängen; E2E: hochladen, in einem zweiten Browser herunterladen, Byte-Vergleich.

### Task 5: Server: Send und Reverse Send

**Files:** `apps/server/prisma/schema.prisma` (`Send`, `SendRequest`, `SendSubmission`), `apps/server/src/services/{SendService,SendRequestService}.ts`, `apps/server/src/routes/{send,publicSend}.route.ts`, Zeitgeber für Ablauf

- [ ] Angemeldete Routen: Send anlegen (Upload in Blöcken), auflisten, löschen; Anfrage anlegen, auflisten, Einreichungen abholen und quittieren.
- [ ] Öffentliche Routen mit Rate-Limits, Passwort-Nachweis, atomarem Abrufzähler und gleichem `404 SN-GONE`; Löschen nach Ablauf oder letztem Abruf (Zeitgeber wie die bestehenden).
- [ ] Audit (anlegen, abgerufen, gelöscht, eingereicht), Grenzen aus T2; Integrationstests für Review Focus 1.

### Task 6: Server und Client: Einzelfreigaben

**Files:** `schema.prisma` (`ItemGrant`), `apps/server/src/services/ItemGrantService.ts`, `SyncService.ts`, `packages/client/src/stores/{items,rotation}.ts`, `crates/cli` (Schlüsselkette liest geteilte Einträge)

- [ ] Routen: teilen (Grant je Empfänger, Rolle), ändern, zurücknehmen; Sync liefert geteilte Einträge samt Grant; Schreiben mit `write` über die normalen Item-Routen.
- [ ] Rotation nur des Eintrags nach dem Zurücknehmen in der Rotations-Engine; der Vault Key bleibt.
- [ ] CLI und Extension lesen geteilte Einträge (gleiche Feldregeln); Tests inklusive „Zugriff endet“ (Review Focus 2).

### Task 7: Web: Einzelfreigaben und „Mit mir geteilt“

**Files:** `apps/web/src/components/vault/ShareItemDialog.vue`, `apps/web/src/views/SharedWithMeView.vue`, Navigation, Locales

- [ ] Teilen-Dialog (Personen der Orgs und Teams, Rolle, bestehende Grants mit Zurücknehmen), Ansicht „Mit mir geteilt“ mit Herkunft.
- [ ] Unit-Tests und E2E: A teilt mit B, B liest und schreibt, A nimmt zurück, B sieht nichts mehr, Eintrag rotiert.

### Task 8: Web: Send und Reverse Send

**Files:** `apps/web/src/views/{SendsView,SendPublicView,RequestPublicView}.vue`, `apps/web/src/components/send/`, Router (öffentliche Routen ohne Login), `packages/client/src/lib/sendApi.ts`

- [ ] Send anlegen (Text oder Datei, Ablauf, Abrufe, Passwort), Liste mit Löschen, Link kopieren; öffentliche Seite `/s/:id` entschlüsselt im Browser und lädt Dateien als Datei herunter, ohne den Klartext an den Server zu geben.
- [ ] Reverse Send: Anfrage anlegen (Ziel-Vault, Ablauf, Einreichungen), öffentliche Seite `/r/:id`, Übernahme jeder Einreichung als Eintrag vom Typ `note` im Ziel-Vault, eine eingereichte Datei als Anhang (T4); die Übernahme löscht die Einreichung.
- [ ] Die öffentlichen Seiten laden nur das, was sie brauchen (kein Vault-Code), funktionieren ohne Cookies; E2E für Text, Datei, Passwort, Höchstzahl.

### Task 9: Server: Notfallzugriff

**Files:** `schema.prisma` (`EmergencyContact`), `apps/server/src/services/EmergencyService.ts`, Routen, Zeitgeber, Mails (`de`, `en`)

- [ ] Zustände `invited` → `accepted` → `ready` (Wraps abgelegt) → `requested` → `granted` oder `rejected`; Widerruf jederzeit durch den Inhaber, Ablehnen während der Wartezeit.
- [ ] Versiegelte `VaultGrant`/`UserKeyWrap` sind in keiner Route und keinem Sync sichtbar, bis `granted`; Zeitgeber setzt `granted` nach Ablauf.
- [ ] Mails an beide Seiten bei jedem Schritt; Audit; Integrationstests für Review Focus 2.

### Task 10: Web: Notfallzugriff

**Files:** `apps/web/src/views/EmergencyView.vue`, `packages/client/src/stores/emergency.ts`, Account-Key-Rotation (2c) um Notfall-Wraps erweitern

- [ ] Inhaber: einladen, Art und Wartezeit, Wraps nach Annahme ablegen und beim Entsperren erneuern (neue private Vaults, Rotation), ablehnen, früh freigeben, widerrufen.
- [ ] Vertrauensperson: annehmen, beantragen, bei `view` die Vaults lesen (nur lesen, eigener Bereich in der Navigation), bei `takeover` neues Master-Passwort setzen (Ablauf wie die 2c-Recovery).
- [ ] E2E: Ablehnen während der Wartezeit, Freigabe nach Ablauf (Zeit im Test vorspulen über eine nur in Tests aktive Route), Übernahme.

### Task 11: Kern und Web: weitere mitgelieferte Typen

**Files:** `crates/core/src/item/template.rs`, `apps/web/src/components/types/`, Locales, `docs/CLIENT.md`

- [ ] Vorlagen `server`, `database`, `wifi`, `license`, `certificate`, `kubeconfig` mit festen Feld-IDs; Validierung im Kern; Icons und Texte.
- [ ] WLAN: QR-Code zum Verbinden in der Detailansicht (lokal erzeugt). Server: Feld „WireTerm-Profil“ als einfacher Verweis.
- [ ] Tests im Kern (Vorlagen, Typwechsel) und im Web.

### Task 12: Kern: Import 1PUX und KDBX 4

**Files:** `crates/core/src/import/{onepux.rs,kdbx.rs}`, `crates/core/Cargo.toml`, Fixtures unter `crates/core/tests/fixtures/import/`, Erzeuger-Skript für die Fixtures

- [ ] 1PUX: ZIP lesen (Grenzen), `export.data` auf die WireVault-Typen abbilden (Login, Karte, Identität, Notiz, Server, Datenbank, WLAN, Lizenz, SSH-Key, API-Credential), Tresore als Ordner oder Vault-Vorschlag.
- [ ] KDBX 4: Header, KDF, HMAC-Blöcke, Entschlüsselung, inneres ChaCha20, XML; Gruppen als Ordner; eigene Felder; Schlüsseldatei. Ältere KDBX 3.1 → klare Meldung „nicht unterstützt“.
- [ ] Fixtures aus einem Skript in einem Wegwerf-Container (z. B. `pykeepass`), committed; Tests für Review Focus 3.

### Task 13: Web: Import-Assistent für 1PUX und KDBX

**Files:** `apps/web/src/components/transfer/ImportWizard.vue`, Import-Worker

- [ ] Erkennung der Formate, Passwort- und Schlüsseldatei-Eingabe für KDBX, Fortschritt, Importbericht (übernommen, übersprungen mit Grund).
- [ ] E2E je Format mit den Fixtures aus T12.

### Task 14: Web: Duplikate und Massenbearbeitung

**Files:** `packages/client/src/lib/duplicates.ts`, `apps/web/src/views/DuplicatesView.vue`, Mehrfachauswahl in der Eintragsliste

- [ ] Duplikate finden (Regeln aus den Global Constraints) und zusammenführen mit Vorschau.
- [ ] Mehrfachauswahl (Shift/Strg, Tastatur), Aktionen inklusive Verschieben in ein anderes Vault (Item Key neu wrappen, Rechte prüfen) und Drag & Drop.
- [ ] Unit-Tests und E2E.

### Task 15: Extension: Karten und Adressen ausfüllen

**Files:** `apps/extension/utils/forms/{detect.ts,fill.ts}`, Menü, Tastenkürzel, Tests

- [ ] Formulararten `card` und `address` mit Feldzuordnung; Vorschläge aus `card` und `identity`; Ablauf `MM/JJ` in allen üblichen Formen.
- [ ] Regeln aus Review Focus 4 mit Unit-Tests und Extension-E2E auf Testseiten.

### Task 16: SSH-Zertifikate im Agent

**Files:** `crates/core/src/ssh/certificate.rs`, `crates/ssh-agent-proto`, Desktop-Agent, `crates/cli/src/agent.rs`, Web-Editor für `sshKey`

- [ ] Zertifikat parsen und gegen den öffentlichen Schlüssel prüfen, Gültigkeit lesen; Feld im Typ `sshKey`.
- [ ] Beide Agenten bieten die Zertifikats-Identität zusätzlich an und signieren damit; abgelaufene oder fremde nicht.
- [ ] Tests mit echtem OpenSSH (`ssh-keygen -s` erzeugt ein Zertifikat, `ssh-add -L` zeigt es, `ssh-keygen -Y sign` mit dem Zertifikat).

### Task 17: Erinnerungen und 2FA-Hinweise

**Files:** `packages/client/src/lib/health.ts`, Vault-Health-Ansicht, Desktop-Benachrichtigung, `apps/server/src/services/TwoFactorDirectoryService.ts`

- [ ] „Läuft bald ab“ und „Lange nicht geändert“ in Vault-Health, Einstellung pro Vault; Desktop-Benachrichtigung einmal am Tag.
- [ ] Server lädt und cacht die 2FA-Liste (Abruf-Timeout, Größe begrenzt, Fehler bleiben still), Client zeigt Hinweise; Tests mit einer Fixture-Liste.

### Task 18: Server und Web: Security-Mails

**Files:** `apps/server/src/services/SecurityMailService.ts`, Mail-Vorlagen, Konto-Einstellungen, `POST /api/v1/audit/export`

- [ ] Die drei Auslöser aus den Global Constraints, Drosselung, Abschalten; Export-Meldung aus allen Export-Stellen des Clients.
- [ ] Integrationstests mit maildev; Mails ohne Eintragsdaten.

### Task 19: Server und Web: SIEM-Webhook

**Files:** `schema.prisma` (`Webhook`, `WebhookDelivery`), `apps/server/src/services/WebhookService.ts`, Zustellung, Org-Einstellungen und Instanz-Admin

- [ ] Anlegen mit Test-Ereignis, Geheimnis einmal anzeigen, Signatur, Outbox mit Backoff, Abschalten mit Mail, Liste der letzten Zustellungen.
- [ ] SSRF-Schutz: Auflösung prüfen und die geprüfte IP verbinden, keine Umleitungen; Tests für Review Focus 5 mit einem lokalen Testziel.

### Task 20: E2E, Doku, BAUPLAN und Gesamtlauf

**Files:** `apps/web/e2e/*.spec.ts`, `docs/CLIENT.md`, `docs/self-hosting.md` (Speicher, Grenzen, Webhooks, Mails), `docs/user.md` oder bestehende Nutzer-Doku, `BAUPLAN.md`, `CHANGELOG.md`

- [ ] Fehlende E2E aus den Tasks ergänzen (Send und Anhang mit Datei über den S3-Treiber einmal, sonst `fs`).
- [ ] Doku, BAUPLAN-Status Phase 6 und Abweichungen (Erinnerungen nur im Client), CHANGELOG.
- [ ] Gesamtlauf nacheinander wie Phase 5 T14 (alle Suiten, Desktop-E2E, CLI-E2E, Extension-E2E), Ergebnistabelle.

## Merkliste (nicht in Phase 6)

- Geparkte Punkte nach Phase 5 im Projektgedächtnis (`parked-minors-after-phase-5`); was Code berührt, den Phase 6 ohnehin ändert (z. B. Rate-Limit-Header der Token-Anmeldung), darf der jeweilige Task mitnehmen und im Bericht nennen.
- Vier-Augen-Freigabe, Travel Mode, FIDO2-Entsperren, SSH-CA, weitere Import-Formate (Proton Pass, Passbolt, LastPass, Dashlane).
