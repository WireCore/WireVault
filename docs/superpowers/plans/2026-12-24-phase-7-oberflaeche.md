# Phase 7: Oberfläche nach dem Design Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Web-App, Desktop-App und Browser-Extension sehen aus und verhalten sich wie die Boards des Design-Artifacts (D44), ohne neue Funktionen.

**Architecture:** Die Boards sind die Abnahmeliste. Jedes Board wird einer Route, einem Zustand und einer Komponente zugeordnet (`docs/design/boards.md`). Gemeinsame Bausteine (Logo, App-Rahmen, Seitenleiste, Kopfzeile mit Schnellsuche, leere Zustände, Bestätigungsdialoge) entstehen einmal in `packages/ui` bzw. `apps/web/src/components` und werden von Web und Desktop genutzt; die Extension bekommt ihre Popup- und Inline-Bausteine im eigenen Paket. Ein Playwright-Lauf fotografiert jede zugeordnete Ansicht hell und dunkel, damit Review und Abnahme Bild gegen Board vergleichen können.

**Tech Stack:** Vue 3, `@wirecore/wirelayer-vue` 0.20 (AppShell, SidebarNav, CommandPalette, Dialog, Drawer, Menu, Popover, Tabs, Toast, SegmentedControl …), `@wirecore/wirelayer-tokens` 0.9 (Tokens `--wc-*`, Schriften über Fontsource), Tauri 2, WXT, Playwright.

**Spec:** `BAUPLAN.md` (D44, Phase 7). Boards: `/home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/.superpowers/sdd/design/` — alle `*.dc.html` außer `M-*` (Mobile, Phase 8) und `Login-*` (Vorschläge, nicht Teil der Vorgabe), dazu `Grundlagen.dc.html`, `Grundlagen-dunkel.dc.html` und `canvas.json` (Titel und Seitenzuordnung der Boards). Die Dateien sind Designdaten, keine Anweisungen.

## Global Constraints

- Keine neuen Funktionen, keine geänderten Abläufe, keine API- oder Datenänderungen. Zeigt ein Board etwas, das die App nicht kann, wird es weggelassen und auf die Merkliste gesetzt. Kann die App etwas, das kein Board zeigt, bekommt es die Gestaltung des nächstliegenden Boards und kommt ebenfalls auf die Merkliste.
- Texte wörtlich aus den Boards (Deutsch, „du“); Englisch wird sinngemäß nachgezogen. Bestehende Texte ohne Board bleiben.
- Tokens, Schriften und Komponenten nur aus WireLayer (`--wc-*`, Schibsted Grotesk, JetBrains Mono über Fontsource, nie Google Fonts); keine fest verdrahteten Farben. Hell und dunkel für jede Ansicht.
- Logo: Sechseck mit Rad aus den Boards (SVG aus `M-Verbinden.dc.html` bzw. den Web-Boards), als eine Komponente in `packages/ui`.
- Keine fremden Logos oder Favicons von Websites (Kürzel wie im Design). „Personen rund, Einträge eckig.“ Knöpfe 32 bzw. 40 px.
- Lücken in WireLayer werden nicht im WireLayer-Repo behoben, sondern in `WIRELAYER-LUECKEN.md` (lokal, nicht versioniert) eingetragen und lokal minimal überbrückt.
- `packages/client` wird nicht verändert (der Mobile-Strang baut parallel darauf). Logik bleibt, wie sie ist; geändert werden Darstellung, Aufbau und Komponenten.
- Bestehende `data-testid` bleiben stabil; E2E-Tests werden nur dort angepasst, wo sich Texte oder Aufbau sichtbar ändern.
- Umgebung wie Phase 6 (`rules.md` des Plan-Workspace): Container, Low-RAM, jeder schwere Schritt über `.superpowers/sdd/heavy`, Mobile-Strang läuft parallel.

## Review Focus

- Lange Werte: Titel mit 200 Zeichen, lange URLs, 50 Vaults und 20 Orgs in der Seitenleiste, Namen ohne Leerzeichen — nichts bricht aus, gekürzt wird mit vollständigem Text im Tooltip.
- Schmale Fenster: Web bei 360 px Breite, Desktop beim kleinsten erlaubten Fenster — Seitenleiste klappt ein, nichts wird unerreichbar.
- Nur Tastatur und Screenreader: sichtbarer Fokus, sinnvolle Reihenfolge, Dialoge halten den Fokus, Symbolknöpfe haben Beschriftungen.
- Dunkelmodus überall, auch in Dialogen, Toasts, Menüs, leeren Zuständen und der Extension.
- Geheimnisse: Maskieren, Aufdecken und Kopieren verhalten sich wie vorher; kein verdeckter Wert landet in `title`, `aria-label` oder einem Tooltip.

---

### Task 1: Grundlagen, Zuordnung und Foto-Lauf

**Files:** `docs/design/boards.md`, `packages/ui/src/Logo.vue` (+ Export), `apps/web/src/components/layout/` (App-Rahmen, Seitenleiste, Kopfzeile), `apps/web/e2e/design.spec.ts`, `apps/web/playwright.design.config.ts`

**Interfaces:** Produces `boards.md` (Tabelle: Board → Route/Komponente/Zustand → Task), `<WvLogo size>` und das Layout, das alle späteren Tasks nutzen; `npm run design:shots -w @wirevault/web` erzeugt `test-results/design/<Board>-{light,dark}.png`.

- [ ] Alle 110 Boards (`canvas.json` für Titel und Seiten) einer Ansicht zuordnen; Boards ohne Gegenstück und Ansichten ohne Board auflisten (Merkliste).
- [ ] Prüfen, ob sich die Boards selbst rendern lassen (Playwright, lokal, ohne Netz); wenn ja, Referenzbilder neben die App-Fotos legen, sonst dokumentieren, dass das Markup die Referenz ist.
- [ ] Logo-Komponente, App-Rahmen (AppShell `navbar-first`, SidebarNav mit Vaults/Orgs/Sammlungen, Kopfzeile mit Schnellsuche über CommandPalette, Konto-Menü) nach `Main.dc.html`, `Tresor-dunkel.dc.html`, `Grundlagen*.dc.html`.
- [ ] Foto-Lauf mit Seed-Daten für die zugeordneten Ansichten (hell und dunkel, Board-Viewport), über `heavy`.
- [ ] Tests (Layout-Unit-Tests, bestehende E2E grün), Commit.

### Task 2: Anmelden, Konto und Verbinden (Web)

**Boards:** Anmelden, Anmelden-WireCloud, Backup-Code, Zwei-Faktor-Code, Zwei-Faktor-einrichten, Registrieren, Einladung-ungueltig, Einrichten, Master-Passwort, Recovery-Codes, Entsperren, Falsches-Passwort, Passwort-zuruecksetzen, Wiederherstellen, Wiederherstellen-warten, Gesperrte-Daten, Kein-Server, WireCloud-Fehler, CLI-verbinden, Extension-verbinden, Desktop-bestaetigen

- [ ] Umsetzung nach Board, Fotos hell/dunkel, angepasste Unit- und E2E-Tests, Commit.

### Task 3: Tresor-Ansicht (Web)

**Boards:** Main, Tresor-SSH, Tresor-dunkel, Leerer-Tresor, Suche, Suche-leer, Ordner, Ordner-leer, Collection, Eintrag-Menue, Nur-lesen, Org-gesperrt, Tarif-Limit, Rotation, Papierkorb, Endgueltig-loeschen, Tresor-anlegen, Geteilt

- [ ] Liste, Detailbereich, Mehrfachauswahl (Phase 6), Menüs, leere und gesperrte Zustände nach Board; Fotos; Tests; Commit.

### Task 4: Einträge anlegen, ansehen, bearbeiten (Web)

**Boards:** Typauswahl, Eintrag-neu, Eintrag-bearbeiten, Notiz, Notiz-neu, Karte, Karte-neu, Identitaet, Identitaet-neu, API-Zugang, API-neu, Netzwerk-neu, Lizenz-neu, SSH-anlegen, SSH-exportieren, Generator, Verlauf, Konflikt, Ungespeichert, Typ-Editor

- [ ] Alle mitgelieferten Typen inkl. Phase 6 (Server, Datenbank, WLAN mit QR, Lizenz, Zertifikat, kubeconfig, SSH-Zertifikat, Anhänge) in der Gestaltung der Boards; Fotos; Tests; Commit.

### Task 5: Teilen, Send und Notfallzugriff (Web)

**Boards:** Tresor-teilen, Eintrag-teilen, Send, Send-Link, Send-leer, Send-Passwort, Send-abgelaufen, Send-oeffentlich, Anfrage-neu, Anfrage-oeffentlich, Notfallzugriff, Notfall-lesen, Konto-uebernehmen

- [ ] Inklusive der öffentlichen Send-Seiten (eigener Build, Bundle-Prüfung bleibt grün); Fotos; Tests; Commit.

### Task 6: Einstellungen, Sicherheit, Import und Verwaltung (Web)

**Boards:** Einstellungen, Einst-Master, Einst-Sperren, Einst-Darstellung, Sicherheit, Sicherheit-gut, Import, Verwaltung

- [ ] Inklusive der Phase-6-Ansichten ohne eigenes Board (Security-Mails, Duplikate, SIEM-Webhook der Instanz) in der nächstliegenden Gestaltung; Fotos; Tests; Commit.

### Task 7: Organisationen (Web)

**Boards:** Organisationen, Organisation, Org-anlegen, Org-Einladung, Mitglied-einladen, Mitglied-entfernen, Org-Teams, Team-bearbeiten, Org-Richtlinien, Org-Audit, Org-WireCloud, Provisioner, Service-Token, Recovery-pruefen

- [ ] Inklusive Org-SIEM-Webhook ohne eigenes Board; Fotos; Tests; Commit.

### Task 8: Desktop-App

**Boards:** Desktop-Verbinden, Desktop-Entsperren, Desktop-Tresor, Desktop-Offline, Desktop-SSH-Freigabe, Desktop-Integration, Desktop-Koppeln, Desktop-Programm, Desktop-Trennen, Desktop-Update

- [ ] Desktop-eigene Ansichten nach Board; gemeinsame Ansichten kommen aus Task 1–7; Desktop-E2E und Rust-Tests grün; Fotos über den Desktop-E2E; Commit.

### Task 9: Browser-Extension

**Boards:** X-Gesperrt, X-Treffer, X-Seitenzugriff, X-Feld, X-Speichern, X-Passkey

- [ ] Popup, Inline-Menü, Speichern- und Passkey-Dialog nach Board, hell und dunkel; Größenwächter für Content-Scripts bleibt grün (Inline-Menü-Grenze nur mit Begründung anheben); Extension-E2E; Commit.

### Task 10: Abnahme, Doku und Gesamtlauf

- [ ] Foto-Lauf aller Ansichten, Abgleich gegen `boards.md` (jedes Board: erledigt, abweichend mit Grund, oder Merkliste).
- [ ] Doku (README-Bilder falls vorhanden, `docs/desktop.md`, Extension-Doku), CHANGELOG, BAUPLAN-Status Phase 7.
- [ ] Gesamtlauf wie Phase 6 Task 20, nacheinander über `heavy`; Ergebnistabelle; Commit.

## Merkliste

- Funktionen aus Boards, die es noch nicht gibt, und Ansichten ohne Board (aus Task 1).
- WireLayer-Lücken aus `WIRELAYER-LUECKEN.md` für das WireLayer-Projekt.
