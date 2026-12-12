# WireVault Aufräumen (geparkte Punkte aus 2c bis 3) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jeder geparkte Punkt aus 2c, 2c2, 2d, 2e, 2e2 und Phase 3 ist am Ende entweder behoben (mit Test, wo es Verhalten ist), nachweislich schon erledigt, überholt oder – nur wo dieser Plan es erlaubt – als akzeptiert dokumentiert. Dazu kommt deine Entscheidung aus 2e: **Höchstdauer 30 Tage** für „nur lesen“ nach einem Abo-Ende.

**Architecture:**

- **Inventar statt Einzelspezifikation:** Jeder Task bekommt eine Liste von Punkten mit fester ID. Die ID zeigt die Herkunft: `C` = 2c, `P` = 2c2, `D` = 2d, `W` = 2e/2e2/echter WireCloud-Lauf, `X<n>` = Phase 3 Task n.
- **Ablauf pro Punkt:**
    1. Gegen den heutigen Code prüfen. Viele Punkte sind durch spätere Phasen schon erledigt oder überholt (z. B. alle Passkey-Zähler-Punkte, seit `signCount` immer 0 ist).
    2. Ist der Punkt Verhalten: erst ein Test, der den Fehler zeigt (rot), dann der Fix (grün). Ist er Kommentar, Name, Doku oder Struktur: direkt ändern.
    3. Im Bericht eine Zeile pro ID mit genau einem Status:
        - `behoben` + Test oder Stelle,
        - `war erledigt` + Beleg (Commit oder Datei:Zeile),
        - `überholt` + Grund,
        - `akzeptiert` + Doku-Stelle – **nur** bei Punkten, die hier mit „(akzeptieren)“ markiert sind.
    4. Hält der Implementierer einen Fix für falsch oder unverhältnismäßig, fragt er nach (`NEEDS_CONTEXT`), statt still zu akzeptieren.
- **Was der Plan vorgibt:** Nur dort, wo ein Punkt eine Entscheidung braucht, steht sie beim Punkt („→ …“). Sonst entscheidet der Implementierer den kleinsten sauberen Fix.
- **30-Tage-Grenze (T6):** Kein neuer Zeitplaner im engeren Sinn: ein Prüfschritt läuft bei jedem Soll-Zustand von WireCloud, beim Serverstart und alle 24 Stunden. Er macht alle aktiven Mitglieder einer Org ruhend, deren `WcPlan.suspendedAt` mehr als 30 Tage zurückliegt. Ruhend ist ein bestehender Zustand, den alle Zugriffswege schon kennen. Eine neue Buchung weckt sie über die normalen `membership.granted`-Ereignisse von WireCloud wieder auf.

**Tech Stack:** unverändert (Rust-Kern, Fastify + Prisma + better-auth, Vue 3 + Pinia + WireLayer, WXT-Extension, Playwright).

**Spec:**

- Die Merklisten in [2c2-Plan](2026-12-10-phase-2c2-provisioner.md) (Punkte aus 2c), [2d-Plan](2026-12-11-phase-2d-typen-collections.md) (aus 2c2), [2e-Plan](2026-12-11-phase-2e-wirecloud.md) (aus 2d), [2e2-Plan](2026-12-11-phase-2e2-abo-ende.md) (echter Lauf) und die Projektgedächtnis-Einträge `parked-minors-after-2e` und `parked-minors-after-3`. Dieser Plan übernimmt sie vollständig; die IDs unten sind die verbindliche Liste.
- Deine Antworten vom 2026-12-12: „Alles abarbeiten“ und „Höchstdauer 30 Tage“.

**Nicht in diesem Plan:** neue Funktionen außer der 30-Tage-Grenze, Änderungen an WireCloud (`../WireCloud` nur lesen), Store-Upload, echte Icons, Veröffentlichung des Repos.

## Global Constraints

Alle Global Constraints aus Phase 0 bis 3 gelten weiter (siehe [Phase-3-Plan](2026-12-11-phase-3-browser-extension.md), Abschnitt „Global Constraints“): Docker-only, Node 26, Prettier, LF, englische Kommentare und Doku (BAUPLAN deutsch), deutsche UI-Texte in Du-Form, Zero-Knowledge, `git commit -s` ohne Attribution-Zeilen, wenig RAM (alles nacheinander und im Vordergrund, nie `vitest -w`, `--maxWorkers=2`, Playwright `workers: 1`), nie Playwright oder `prisma migrate reset` gegen die Dev-Datenbank, Integrationstests nur gegen `wirevault_test`, E2E-Suiten nie gleichzeitig, nichts veröffentlichen, `crates/core` plattformneutral mit Testvektoren für Kernänderungen, wasm-bindgen `=0.2.130`.

Abweichend:

- **`.github/workflows` darf in T13 geändert werden**, aber jeder Job behält `if: ${{ !github.event.repository.private }}`. Kein neuer Job ohne diese Bedingung, kein `dependabot.yml`.

Neu:

- **Keine sichtbare Verhaltensänderung außer den Punkten:** Jede bestehende Suite (Rust, WASM, Server Unit + Integration, Client, UI, Web, Extension, Haupt-E2E in Chromium und Firefox, WireCloud-E2E, Extension-E2E normal und im WireCloud-Modus) bleibt grün. Tests werden nur geändert, wo ein Punkt es verlangt.
- **Fehlercodes:** Ändert ein Punkt einen Fehlercode, ziehen `docs/CLIENT.md`, die Fehlertexte der Web-App (`errorText`/Locales) und die Extension mit. Neue Codes: nur `WC-END` (403, Org nach 30 Tagen nur lesen abgelaufen, siehe T6).
- **30 Tage:** Konstante `READ_ONLY_DAYS = 30` im Server (keine Einstellung). Grenze: ruhend wird, wessen Org `suspendedAt <= now - 30 Tage` hat (genau 30 Tage zählt als abgelaufen). Audit `member.dormant` mit `actorUserId: null`, `data.source: 'wirecloud'`, `data.reason: 'read-only-expired'`. `revokedAt` bleibt `null`, damit die Paar-Erkennung aus 2e2 sie nie aufweckt. Sync liefert pro gesperrter Org zusätzlich `readOnlyUntil` (ISO-Zeit, `suspendedAt + 30 Tage`).
- **Bericht pro Task:** Tabelle aller IDs des Tasks mit Status wie oben. Ein Task ist nur fertig, wenn jede ID eine Zeile hat.

## Review Focus

1. **30-Tage-Grenze an den Rändern:** genau 30 Tage, 29 Tage 23 h, eine Org, deren Sperre vor Ablauf durch `org.resumed` aufgehoben wurde, und ein Mitglied, das durch das Abo-Ende-Paar geweckt wurde – nur die erste wird ruhend, die zweite nicht, die dritte nicht. Nach Ablauf und neuer Buchung ist der Zugriff über die normalen Grants wieder da. → T6-Tests.
2. **Sperr-Reihenfolge nach den Umbauten in T4:** Ereignisse, Soll-Zustand und Anmeldung gleichzeitig dürfen keine neue Verklemmung erzeugen; ein Test lässt Soll-Zustand und Ereignis parallel laufen. → T4-Test.
3. **Umbauten ohne sichtbare Wirkung** (Session nur einmal laden, `background.ts` aufteilen, Testhelfer zusammenlegen) ändern nichts am Verhalten: alle bestehenden Suiten grün, insbesondere die beiden Extension-E2E-Suiten. → T2, T10, T14.
4. **Herkunftsprüfungen der Extension werden nicht schwächer:** die ganze Frame-Kette bei Passkeys, der Eingabe-Rekorder auf `window` statt `document`, keine Vorschläge in fremden iframes. → T10, T11, T12-Tests.
5. **Geänderte Fehlercodes** kommen in Web-App und Extension als verständlicher Text an, nicht als roher Code. → Unit-Tests der Fehlertexte in T7, T8.

---

### Task 1: Kern, WASM und CLI

**Files:** `crates/core/src/item/*`, `crates/core/src/matching*`, `crates/core-wasm/src/lib.rs`, `crates/cli/src/*`, `crates/cli/Cargo.toml`, Tests und Testvektoren daneben.

Punkte:

- **D-K1** wasm `template()` und das Ziel von „Typ ändern“ prüfen JS-Vorlagen nicht → im Kern validieren, Fehler wie bei Rust-Aufrufern.
- **D-K2** String-Standardwerte nur durch 192 KiB begrenzt; ab 65 536 Zeichen wird jeder neue Eintrag `ItemTooLarge` → Standardwert auf dieselbe Grenze wie ein Feldwert begrenzen, Fehler beim Speichern der Vorlage.
- **D-K3** Vorlagenfeld mit derselben ID wie ein Feld des Eintrags wird still übergangen; `missing_required` nennt dann ein nicht ausfüllbares Feld → kein `missing_required` für übergangene Felder, Test.
- **D-K4** `template_limits` prüft nur `is_err`; über 192 KiB und `other-2` ungetestet → konkrete Fehler prüfen.
- **D-K5** `change_type` mit unbekanntem eingebautem Typ gibt den Eintrag still zurück und verliert unbekannte Schlüssel zugeordneter Felder → Fehler statt stiller Rückgabe; unbekannte Schlüssel bleiben erhalten.
- **D-K6** Labels und feste Felder passen nur über die ID, nicht über den Typ → beim Typwechsel ID und Typ vergleichen.
- **X4-1** `is_http_downgrade` ist für `regex` bedeutungslos → Doc-Kommentar.
- **X4-2** wasm +0,77 MB durch ICU4X → `idna_adapter` (~1.1, ohne ICU4X) versuchen; übernehmen, wenn alle Tests inkl. Homograph-Fälle grün sind, sonst `akzeptiert` mit Messwert im Bericht.
- **X4-3** `match: null` wird verworfen → als fehlend (= `domain`) behandeln und so serialisieren, Test.
- **X4-4** `change_type` verliert `match` an URL-Feldern der Vorlage → erhalten, Test.
- **X4-5** Passkey-DER wird nach der Prüfung nicht genullt → `zeroize`.
- **X4-6** Falscher Doc-Kommentar „no crypto“ → korrigieren.
- **X4-7** Testfälle kyrillischer Doppelgänger und `bankexample.test` fehlen → ergänzen.
- **X4-8** Kompilierte Regex werden nicht gecacht (in T7 übernommen) → prüfen.
- **X7-1** Regex-Cache 256 Einträge × bis 2 MiB im WASM-Heap, schrumpft nie (`matching.rs:13`) → Grenze nach Gesamtgröße der Muster (z. B. 2 MiB gesamt), älteste fliegen raus, Test.
- **P-CLI1** CLI akzeptiert `http://` ohne Warnung → Warnung auf stderr außer für `localhost`/`127.0.0.1`/`::1`, Test.
- **P-CLI2** `ureq` nutzt das interne Feature `_aws-lc-rs` → unterstützter Weg `rustls-no-provider` plus `rustls` mit aws-lc-rs.
- **P-CLI3** CLI-Binärtest wartet fest 1 s vor SIGTERM → auf eine Ausgabezeile warten.
- **P-CLI4** Schlüsseldatei-Meldung nennt nur 0600, obwohl 0400 erlaubt ist → „0600 oder 0400“.

- [ ] Punkte prüfen und abarbeiten (rot → grün bei Verhalten), Testvektoren für Kernänderungen.
- [ ] `cargo test --workspace`, `cargo clippy --workspace -- -D warnings`, wasm-Build und `npm test -w @wirevault/core-wasm`, Format und Lint grün.
- [ ] Commit(s), Bericht mit Tabelle.

### Task 2: Server – Anmeldung, Sitzungen, Provisioner, Recovery

**Files:** `apps/server/src/lib/auth.ts`, `src/services/{Auth,Session,Provisioner,Recovery,Org}Service.ts`, `src/routes/*`, `packages/client/src/sessionApi*`, Tests.

Punkte:

- **P-S1** „Zuletzt gesehen“ hinkt bis zu einem Tag (better-auth frischt täglich auf) (akzeptieren, wenn UI und Doku den Tag nennen; Web-Teil in T8).
- **P-S2** Der `/api/auth`-Hook liest die Sitzung bei jeder Anfrage aus der Datenbank → nur wo nötig.
- **P-S3** Aufräumen verwaister Einträge gegen paralleles Anlegen eines Provisioners ergibt 400/500 statt 409 → 409, Test.
- **P-S4** Der Server beantwortet 415 als 500 → 415 mit Fehlercode, Test.
- **P-S5** Rate-Limit auf `/service/session` (10/min) ungetestet → Test.
- **P-S6** Bearer auf `/api/auth` → 403 für jedes Konto (akzeptieren; Doku-Stelle in `docs/self-hosting.md` prüfen).
- **D-S1** Die Sitzung wird pro Anfrage zweimal geladen → einmal.
- **D-S2** Audit von „alle abmelden“ zählt abgelaufene Sitzungen mit und meldet 0 → nur beendete aktive Sitzungen zählen, Test.
- **D-S3** Den Sitzungs-Tests fehlen `orgId` und `targetId` im Audit → ergänzen.
- **C-S1** `setPolicy` erkennt Änderungen ungenau → nur echte Änderungen schreiben ein Audit, Test.
- **C-S2** `RC-GONE` und `RC-NF` verraten, ob eine Anfrage-ID existiert → für Fremde immer `RC-NF`.
- **C-S3** Beim Bestätigen einer Recovery wird die Sitzung dreimal aufgelöst → einmal.
- **C-S4** `provenKeyId` liest zweimal → einmal.
- **C-S5** `requireUnlocked` liefert eine ungenutzte `sessionId` → entfernen.
- **X5-1** String `WireVault extension` doppelt in `packages/client` und Server → eine Konstante je Seite mit Test, dass beide gleich sind, oder eine geteilte Stelle.
- **X5-2** Verwaiste Extension-Sitzungen (Sitzung vor Fehler der Transaktion angelegt; Klick ohne installierte Extension) → Sitzung in derselben Transaktion bzw. beim Fehler löschen; `/connect-extension` legt die Sitzung erst an, wenn die Extension sich gemeldet hat.
- **X5-3** 2FA-Pflicht ohne eingerichteten Faktor blockiert das Trennen der Extension serverseitig → `DELETE /api/v1/sessions/:id` für die eigene Sitzung immer erlauben, Test.

- [ ] Punkte abarbeiten, Server Unit + Integration, Client-Tests, Typecheck, Format, Lint grün.
- [ ] Commit(s), Bericht.

### Task 3: Server – Schlüssel, Rotation, Datenvaults, Org-Metas

**Files:** `apps/server/src/services/{Rotation,Key,Vault,DataVault,OrgMeta,Sync,Recovery}Service.ts`, Routen, `docs/CLIENT.md`, Tests.

Punkte:

- **C-K1** Merge (Zurückholen) überschreibt Ordner und Metadaten ohne Revisionsprüfung → mit `If-Match`; bei Konflikt einmal neu laden und erneut zusammenführen, sonst den Fall melden.
- **C-K2** Den Rekey-Grants fehlt die `keyId`-Prüfung pro Grant → prüfen, Test.
- **C-K3** Über 5000 Vault-Grants pro Mitglied blockieren die Rotation (shortcut) → seitenweise.
- **C-K4** `getEnvelopes` ist kein Snapshot (K-SET fängt es ab) → in einer Lese-Transaktion.
- **C-K5** Verwaister Manager ohne Membership Key bekommt beim Rekey `RO-ORD` statt `M-NK` → `M-NK`, Test.
- **D-V1** Beim Anlegen eines Datenvaults kommt `A-NATR`, bei der Rotation `DV-ROLE` → einheitlich `DV-ROLE` für fehlende Rolle.
- **D-V2** Eigenes Team ohne Key gibt `T-NK` bzw. `RO-ORD` statt `DV-OP` → `DV-OP`.
- **D-V3** Veralteter Org Key beim Erfüllen gibt `RO-ORD` statt `DV-OP` → `DV-OP`.
- **D-V4** Test für paralleles Anlegen trifft `P2002` nicht zuverlässig → deterministisch (z. B. zweite Transaktion zwischen Lesen und Schreiben).
- **D-V5** `assertNoVaults` löscht inzwischen → umbenennen.
- **D-V6** Kein Sync-Test für Org-Metas über den Team- bzw. Org-Key-Weg → Tests.
- **D-V7** Kein Test, dass das Löschen eines Vaults die Org-Metas entfernt → Test.
- **D-V8** Der `IOM-ORG`-Fall für Datenvaults wird im Test über Prisma gesetzt → über die API.
- **D-V9** Dev-Datenvault von vor dem Fix ohne Team-Grant ist über die API nicht reparierbar (akzeptieren: nichts veröffentlicht).

- [ ] Punkte abarbeiten, Fehlercodes in `docs/CLIENT.md`, Server Unit + Integration grün.
- [ ] Commit(s), Bericht.

### Task 4: WireCloud – Ereignisse, Soll-Zustand, Sperren

**Files:** `apps/server/src/services/WireCloud{Event,Sync,Plan}Service.ts`, `prisma/schema.prisma` + Migration, `test/integration/wirecloud*.int.test.ts`.

Punkte:

- **W-E1** `WcPlan` „genau eins von `orgId`/`userId`“ nicht in der DB erzwungen → `CHECK`-Constraint per Migration.
- **W-E2** `alignRole` vor `alignTeams` markiert ein Team unnötig als veraltet bei gleichzeitiger Herabstufung und Team-Aufnahme → Reihenfolge so, dass nur echte Verluste veralten, Test.
- **W-E3** Ein älterer Anmelde-Vertrag kann eine Team-Mitgliedschaft entfernen, die ein späteres `team.member_added` angelegt hat → `TeamMember.createdAt` gegen `iat` des Tokens, Test.
- **W-E4** Gleichzeitige erneute Zustellung derselben Ereignis-ID gibt 500 statt „ignoriert“ → `P2002` auf der Ereignis-ID als ignoriert werten, Test.
- **W-E5** `sequence` wird ohne Sperre gelesen → unter Sperre.
- **W-E6** `account.*`-Ereignisse lesen Mitglieder vor den Sperren → erst sperren.
- **W-E7** Scopes `account:` und Soll-Zustand ungetestet → Tests.
- **W-E8** Zeitmessung des Soll-Zustands wird in jedem Integrationslauf ausgegeben → nur bei `DEBUG`/hinter einer Variable.
- **W-E9** `org.*`-Ereignisse schreiben `WcPlan` ohne `lockOrg` → mit `lockOrg`.
- **W-E10** `ensureOrg` ändert `Organization` vor `lockOrg` (enge FK-Verklemmung) → erst sperren.
- **W-E11** Soll-Zustand ignoriert `event.at` (wer zwischen Erstellung und Zustellung beitritt oder geweckt wird, wird ruhend/herabgestuft) → Änderungen jünger als `event.at` nicht anfassen, Test.
- **W-E12** Großer Soll-Zustand läuft in einer Transaktion und sperrt alle verwalteten Orgs → eine Transaktion pro Org, Test mit zwei Orgs.
- **W-E13** Seltene Verklemmung: Platzzählung der Anmeldung gegen gleichzeitigen Soll-Zustand → `applyContract` bei Deadlock einmal wiederholen, Test mit gleichzeitigem Ablauf (Review Focus 2).
- **W-E14** Grenze des privaten Bereichs kann pro parallelem Aufruf um eins überschritten werden → `lockUserKey`, Test.
- **W-E15** Kommentar `WireCloudSyncService.ts` ~365 übertreibt die `WcPlan`-Sperre des Soll-Zustands → korrigieren.

- [ ] Punkte abarbeiten, Server Unit + Integration, WireCloud-E2E grün.
- [ ] Commit(s), Bericht.

### Task 5: WireCloud – Anmeldung, Grenzen, Aufräumen, Tests

**Files:** `apps/server/src/lib/auth.ts`, `src/services/WireCloud{Auth,Plan,Sync}Service.ts`, `src/server.ts` (SPA-Fallback), `test/helpers/*`, `test/integration/wirecloud*.int.test.ts`, `docs/wirecloud.md`, `apps/server/package.json`.

Punkte:

- **W-A1** Integrationstests laden App und Pool pro Test neu (`wirecloudTool.int.test`); der Anmeldehelfer steht dreifach → gemeinsamer Helfer unter `test/helpers`, App einmal pro Datei.
- **W-A2** SPA-Fallback überspringt ganz `/.well-known/` → nur die tatsächlich bedienten Pfade, Test.
- **W-A3** Kein Test, dass ein ruhendes Mitglied die Schlüsselanfrage eines Dritten nicht erfüllen kann → Test.
- **W-A4** Ruhende Wrap-Zeilen verwaisen beim späteren harten Löschen eines Mitglieds → beim Löschen mit entfernen, Test.
- **W-A5** Kein Audit für `WcSeatRefusal` anlegen/löschen und das Verwerfen einer veralteten `ExternalRef` → Audit.
- **W-A6** Manager-Wraps von Teams, in denen jemand nicht Mitglied ist, bleiben nach Rückkehr eines Admins ruhend bis Beitritt/Rotation (akzeptieren, in `docs/wirecloud.md`).
- **W-A7** Kommentar zu `trustedOrigins` falsch (sso lädt jeden öffentlichen Host); WireCloud-Herkunft für CSRF/Callback vertraut → Kommentar korrigieren, Vertrauen auf das Nötige begrenzen.
- **W-A8** Unerwarteter Fehler in `provisionUser` lässt Sitzung, frisches Konto oder Ref zurück → aufräumen, Test.
- **W-A9** `jwtPayload` dupliziert `jose.decodeJwt` → `decodeJwt`.
- **W-A10** Tests fehlen: ID-Token ohne `wc`, aber Userinfo mit; Passkey/2FA nur über die `A-OFF`-Präfixe getestet → Tests.
- **W-A11** `/get-session` und andere `/api/auth`-Pfade akzeptieren Sitzungen über 12 h bis zum nächsten `/api/v1`-Aufruf → Grenze auch dort, Test.
- **W-A12** `/send-verification-email` nicht `A-OFF` → `A-OFF`, Test.
- **W-A13** SAML-Abhängigkeiten werden mitgeliefert → prüfen, ob `@better-auth/sso` sie optional zieht; ausschließen, wenn möglich, sonst `akzeptiert` mit Begründung.
- **W-A14** Nach „Admins sehen alle Org-Vaults“ aus und nur ruhenden Inhabern bleibt ein Team Key, den niemand Aktives neu verschlüsseln kann (akzeptieren, steht in `docs/wirecloud.md`; Stelle prüfen).
- **W-A15** `createOrgRows` wirft `WC-LIM`/`WC-SUS` vor dem `orgGrant`-400 → Validierung zuerst.
- **W-A16** Der Test für die gesperrte Org feuert Schreibaufrufe parallel → nacheinander.
- **W-A17** `POST /orgs/:orgId/teams` liefert kein `managed` → liefern.
- **W-A18** Fall `managed: false` ungetestet → Test.

- [ ] Punkte abarbeiten, Server Unit + Integration, WireCloud-E2E grün.
- [ ] Commit(s), Bericht.

### Task 6: WireCloud – 30 Tage „nur lesen“, Abo-Ende, Abmelden

**Files:** `apps/server/src/services/WireCloud{Event,Sync,Auth}Service.ts`, neuer Prüfschritt (z. B. `src/services/WireCloudExpiryService.ts`) mit Start in `src/server.ts` nur bei `AUTH_MODE=wirecloud`, `SyncService.ts`, `src/lib/errors*` (`WC-END`), Web: Sperr-Banner, Abmelden; `docs/wirecloud.md`, `docs/CLIENT.md`, BAUPLAN; Tests, WireCloud-E2E.

**Interfaces:**

- `expireReadOnly(now = new Date()): Promise<number>` – macht die Mitglieder aller Orgs mit `suspendedAt <= now - READ_ONLY_DAYS` ruhend (bestehende Ruhend-Logik, Teams als veraltet wie beim Entzug), schreibt pro Person `member.dormant` (siehe Global Constraints) und gibt die Anzahl zurück. Läuft am Ende jedes Soll-Zustands, beim Serverstart und per `setInterval` alle 24 h (`unref()`).
- Sync: `orgs[].readOnlyUntil?: string` bei gesperrten Orgs.
- `WC-END` (403): Ein Zugriff auf eine Org, deren Grenze abgelaufen ist, aber deren Mitglieder der Prüfschritt noch nicht erreicht hat, wird abgelehnt. Die Anmeldeausnahme „nur lesen“ aus 2e2 zählt solche Orgs nicht mit.

Punkte:

- **W-R1** 30-Tage-Grenze wie oben. Tests: genau 30 Tage, 29 Tage 23 h, Sperre vorher aufgehoben, geweckte Mitglieder, Idempotenz (zweiter Lauf schreibt kein Audit), danach neue Buchung über `membership.granted` → Zugriff wieder da. Vorher in `../WireCloud` (nur lesen) prüfen, dass `emitAccessDiff` bei einer neuen Buchung Grants schickt; wenn nicht, `NEEDS_CONTEXT`.
- **W-R2** Web: Sperr-Banner nennt „Nur lesbar bis {Datum}“ aus `readOnlyUntil`; `WC-END` hat einen Fehlertext.
- **W-R3** Ein Mitglied, das nach dem Entzug per `account.suspended` gesperrt wurde, kann trotzdem durch das Abo-Ende-Paar geweckt werden → `revokedAt`/`revokedTeams` bei `account.*` und `org.deleted` leeren, Test.
- **W-R4** Ungetestet: Überspringen ruhender Teams beim Wecken, kein zusätzliches Team beim Wecken, exakte 60 000-ms-Grenze, wiederholte Abo-Ende-Transaktion, gesperrter `WcPlan` einer fremden Org, Team-Prüfung im `no_grant`-Lese-Test → Tests.
- **W-R5** Wecken schreibt `member.join`/`team.member.add`-Audits zusätzlich zu `member.wake` → nur `member.wake`.
- **W-R6** Durch den Entzug gelöschte Recovery-Anfragen werden beim Wecken nicht wiederhergestellt (akzeptieren: die Person stellt sie neu; in `docs/wirecloud.md`).
- **W-R7** Zu langer Kommentar über `hasSuspended` (`WireCloudAuthService.ts` ~84) → kürzen.
- **W-R8** WireCloud-E2E deckt Anmeldung und Team-Rückkehr eines geweckten Mitglieds nicht ab → E2E-Schritt.
- **W-R9** Abmelden in WireVault beendet die WireCloud-Sitzung nicht → nach dem lokalen Abmelden zum `end_session_endpoint` aus der Discovery weiterleiten (`id_token_hint` bzw. `client_id`; `post_logout_redirect_uri` nur, wenn WireCloud sie ohne Konfigurationsänderung annimmt – in `../WireCloud` nachlesen). Nur im WireCloud-Modus; lokal unverändert. Test im WireCloud-E2E.

- [ ] Punkte abarbeiten, Server Unit + Integration, Web-Unit, WireCloud-E2E grün; Doku und BAUPLAN-Status.
- [ ] Commit(s), Bericht.

### Task 7: Web – Recovery, Schlüssel, Orgs und Teams, WireCloud-Ansichten, Provisioner

**Files:** `apps/web/src/views/*`, `src/components/{org,team,recovery,provisioner}/*`, `packages/client/src/stores/*`, Locales, Tests.

Punkte:

- **C-W1** Hinweis bleibt auf „wird eingerichtet“, solange der Org Key veraltet ist → eigener Text „wird erneuert“.
- **C-W2** Warte-Ansicht vergisst den eigenen Schlüssel bei einem vorübergehenden `getMyKeys()`-Fehler → letzten Wert behalten, Fehler anzeigen.
- **C-W3** Wirft `localStorage.setItem` nach `PUT pending`, bleiben die Codes ungezeigt → Codes zuerst anzeigen, Speichern danach mit Fehlerhinweis.
- **C-W4** Text `ROTATE_UNKNOWN` widerspricht nach gescheitertem Neu-Beweis den gerade gezeigten Codes → Text anpassen.
- **C-W5** Veralteter Kommentar `vault.ts:759-760` (heute in `packages/client`) → korrigieren.
- **C-W6** Redundanter `toB64`-Import in `vault.ts` → entfernen.
- **C-W7** `restoreSealed` hat keine Größenbegrenzung → gleiche Grenze wie der Server, Test.
- **P-W1** Abgelaufenes Setup-Token des Provisioners ist in der UI nicht sichtbar → Status „abgelaufen“ mit Hinweis „entfernen und neu anlegen“.
- **P-W2** PV-EX-Meldung bleibt neben dem aktualisierten Status stehen → beim Aktualisieren leeren.
- **P-W3** Setup-Token geht bei einem Tab-Wechsel verloren → bis zum Schließen des Dialogs behalten (nur im Speicher, nie persistiert).
- **W-W1** Erneute Anmeldung kehrt immer über `/unlock` zurück, auch aus Recover-/RecoveryWait-Ansichten (dort gibt es kein Master-Passwort) → zur Ausgangsansicht.
- **W-W2** Tests fehlen: Ableitung `VaultInfo.suspended`, `data.canEdit` bei Sperre, Hinweis in `OrgsView` → Tests.
- **W-W3** Anmeldeknopf ohne Ladezustand (doppelter sso-Aufruf) → `busy`.
- **W-W4** `session.load` ruft im WireCloud-Modus `listUserPasskeys` auf (403) → nur lokal.
- **W-W5** Leeres `WireCloudNotices`-div mit Abstand → nicht rendern.
- **W-W6** Kein Sperr-Banner in `OrgView` → wie in der Vault-Ansicht (mit T6-Datum).
- **W-W7** Hinweis zum Team Key wird nur beim Mounten geladen → bei Sync neu.
- **W-W8** Nicht lesbare Einträge im Papierkorb eines gesperrten Vaults werden trotzdem zum Leeren geschickt (409 als Fehler gezählt) → bei gesperrtem Vault nicht senden.
- **W-W9** Ein `member` sieht in einer verwalteten Org „Vault anlegen“ → Knopf genau dann zeigen, wenn der Server es erlaubt; Test.
- **W-W10** Org- und Team-Keys werden doppelt und gleichzeitig angelegt (zweiter Aufruf 409) → je Org/Team nur ein laufendes Anlegen, Test.
- **D-W1** `granted` und die Caches werden beim Sperren und Abmelden nicht geleert (nach dem Umbau in F1 prüfen) → leeren, Test.
- **D-W2** Teilen-Dialog: Entfernen einer Freigabe löst keinen Sync aus → Sync danach.

- [ ] Punkte abarbeiten, Web- und Client-Unit, Typecheck, Format, Lint grün.
- [ ] Commit(s), Bericht.

### Task 8: Web – Typen, Collections, Export, Sitzungen

**Files:** `apps/web/src/components/{types,vault,transfer}/*`, `src/views/Sessions*`, `packages/client/src/{customTypes,dataVault,export}*`, Locales, Tests, `WIRELAYER-LUECKEN.md` (lokal).

Punkte:

- **D-T1** Der Papierkorb des Datenvaults wird nie geleert → Vorlagen und Collections werden beim Löschen endgültig gelöscht (kein Papierkorb im Datenvault); vorhandene gelöschte leert der nächste Owner-/Admin-Client beim Sync.
- **D-T2** `deleteTemplate`/`deleteCollection` prüfen die Art des Datensatzes nicht → prüfen.
- **D-T3** Speichern in einen gelöschten Datensatz ist erlaubt → ablehnen mit Text.
- **D-T4** Optionen-Feld normalisiert bei jedem Tastendruck → beim Verlassen.
- **D-T5** „Zu groß“ erscheint auch bei anderen Ursachen → nach Fehlercode unterscheiden.
- **D-T6** Fokus springt nicht zum fehlerhaften Feld → springen.
- **D-T7** Feldnamen wiederholen sich → Hinweis bei doppeltem Namen.
- **D-T8** Pflicht-Markierung nicht mit dem Eingabefeld verbunden → `aria-invalid`/`aria-describedby`.
- **D-T9** Fehlendes Pflichtfeld nennt die rohe UUID → Feldname.
- **D-T10** Labels im Verlauf folgen dem aktuellen Typ → Labels der Revision verwenden, wenn ihre Vorlage noch existiert, sonst die gespeicherten Feldnamen.
- **D-T11** Gleichnamige persönliche und Org-Vorlagen bzw. Collections sehen gleich aus → Zusatz mit Org-Name.
- **D-T12** Nicht zu öffnende Org-Meta wird beim nächsten Umschalten überschrieben → Umschalten ablehnen mit Text.
- **D-T13** Kaputte Org-Meta blockiert den Abschluss einer Rotation → überspringen und entfernen (ist ohnehin unlesbar), Audit über die bestehende Route.
- **D-T14** Nach einer Account-Recovery irreführende `DV-EX`-Meldung bei eigenen Typen → passender Text oder kein Fehler, Test.
- **D-T15** `buildPayload` prüft die Export-Richtlinie nicht selbst → prüfen.
- **D-T16** Ordner mit fehlendem Eltern-Ordner wird mit hängender `parentId` exportiert → `parentId` leeren.
- **D-T17** Leere Auswahl verhindert nur der deaktivierte Knopf → auch in der Funktion.
- **D-T18** Sitzungen: kein Ladezustand; „zuletzt aktiv“ zeigt Uhrzeit, obwohl nur der Tag genau ist → Ladezustand, nur Datum.
- **D-T19** Typauswahl ohne Icons (WireLayer hat kein `optgroup`) (akzeptieren als WireLayer-Lücke; Eintrag in `WIRELAYER-LUECKEN.md`).
- **D-T20** Testlücken `customTypes`: „Ausgefüllt“, `missingRequired` nach Typwechsel, Rückfall beim Abgleich, Anlegen einer Org-Vorlage → Tests.
- **D-T21** Testlücken Export: gesperrter CSV-Fall, Richtlinie ändert sich bei offenem Dialog → Tests.
- **D-T22** Testlücke: Fehlerpfad der Sitzungen → Test.
- **D-T23** Testlücke: Health und Suche mit Datenvaults → Tests.
- **X4-9** `FieldView` zeigt für `match: regex` einen Link → kein Link, Test.

- [ ] Punkte abarbeiten, Web- und Client-Unit, Typecheck, Format, Lint grün.
- [ ] Commit(s), Bericht.

### Task 9: Extension – Verbindung, Sitzung, Offline, Vault; gemeinsame Pakete

**Files:** `apps/extension/utils/{session,offline,vault,unlocked,idb,clipboard}.ts`, `entrypoints/background.ts`, `entrypoints/popup/*`, `packages/client/*`, `packages/ui/*`, Root-`package.json`, Tests.

Punkte:

- **X2-1** `cryptoApi.test` „lockAll startet den Worker nicht“: der Worker-Spy kann nicht mehr feuern → Test so umbauen, dass er wieder greift.
- **X2-2** `http.ts`-Zweig bearer/baseUrl ungetestet (sollte T5 nachziehen) → prüfen, sonst Test.
- **X2-3** Handler-Tabelle des Krypto-Workers nicht exportiert (T6 brauchte sie) → prüfen.
- **X2-4** `document`/`localStorage` in `vault.ts`/`recovery.ts` und `getSession` unter Bearer (T5/T6) → prüfen.
- **X3-1** Kein Root-Typecheck-Skript → `npm run typecheck` im Root über alle Workspaces.
- **X3-2** Schleife für schreibgeschützte Abschnitte noch in Web-`ItemDetail` (sollte geteiltes `ItemFields` nutzen) → prüfen, sonst umstellen.
- **X3-3** Locale-Merge ohne Test gegen Überschneidungen → Test.
- **X5-4** `receiveConnect` nimmt `wirevault:connect` auch ohne laufendes Verbinden an → nur während des Verbindens (in T6 übernommen; prüfen).
- **X5-5** Bearer-Token in `storage.local` lesbar für Content-Scripts (in T7 nach IndexedDB; prüfen).
- **X5-6** Spike-`host_permissions` (localhost, webauthn.io) im Store-Manifest (in T11; prüfen).
- **X6-1** `status()` kommt aus der 30-s-Offline-Kopie (widerrufene Sitzung wirkt bis 30 s verbunden) → bei Netz den Server fragen.
- **X6-2** Nur Netzwerkfehler gelten als offline, 502/503/504 nicht → mitzählen, Test.
- **X6-3** Abgelaufene Sitzung (401) behält die Offline-Kopie mit dem Passwort-Wrap → bei 401 löschen, Test.
- **X6-4** `open()` nullt importierte Schlüsselbytes nicht → nullen.
- **X6-5** E2E löst Clipboard- und Sperr-Alarme selbst aus, prüft nie, dass Kopieren den Alarm plant → Unit-Test.
- **X6-6** Popup und Hintergrund laufen beide `afterSync` beim Entsperren → nur der Hintergrund.
- **X6-7** `background.js` 3,1 MB, zxcvbn eingebettet, bei jedem SW-Start geparst → zxcvbn nicht im Hintergrund-Bundle (nur Popup bzw. dynamisch), Größe im Bericht.
- **X6-8** Lokales `open` in `utils/vault.ts` verdeckt `open` aus `unlocked.ts` und das globale `open` → umbenennen.
- **X6-9** Firefox-Laufzeit (setAccessLevel, IndexedDB-Wrap, Clipboard in Event-Page, idle locked) und Popup „neu verbinden“ nach Ablauf bzw. 401 im Sync ungetestet → Popup-Fall als Test; Firefox-Teile (akzeptieren, Handtest-Checkliste in `docs/spikes/extension.md`).
- **X6-10** Flacher `watch` in `VaultView` ignoriert Änderungen in der `items`-Map (heute unerreichbar) → `deep` oder Zähler.
- **X7-2** `idbItem`-Promise hängt, wenn der Object Store fehlt; `vault.spec` öffnet die DB ohne Version/Upgrade → ablehnen statt hängen; Spec mit Version.
- **X7-3** Alte Verbindungs-/Cache-Werte bleiben in `storage.local` bei Profilen vor `8d337c1` → beim Start entfernen.

- [ ] Punkte abarbeiten, Extension-Unit, Client/UI-Unit, Typecheck, Builds (Chrome, Firefox), Extension-E2E grün.
- [ ] Commit(s), Bericht.

### Task 10: Extension – Formulare erkennen, Ausfüllen, Menü

**Files:** `apps/extension/entrypoints/{autofill,inline-menu}.content*`, `utils/{forms,candidates,clickGate}*`, `utils/fill*` (neu, aus `background.ts`), `components/InlineMenu.vue`, Locales, Tests.

Punkte:

- **X4-10** Test mit echtem `tldts.getDomain(…, { allowPrivateDomains: true })` inkl. `a.github.io` gegen `b.github.io` und `co.uk`; `isHttpDowngrade` vor dem Füllen aufrufen (in T7/T8 übernommen; prüfen).
- **X7-4** Content-Script cached die Antwort pro URL (in T8 übernommen; prüfen).
- **X7-5** Sichtbarkeit prüft nur linke/obere Kante (in T8 übernommen; prüfen, rechts/`clip-path` mit Test).
- **X7-6** Regex-Einträge setzen nie `downgrade` (in T8 geregelt; prüfen).
- **X7-7** Spike `local:passkeys` und ungetyptes `handle()` (in T11 entfernt; prüfen).
- **X7-8** Debounce kann auf ständig mutierenden Seiten verhungern; Shadow-Root-Mutationen nicht beobachtet; voller `querySelectorAll('*')` pro Scan → Höchstwartezeit, offene Shadow-Roots beobachten, gezielte Selektoren.
- **X7-9** Eingaben außerhalb von `<form>` pro Root gruppiert → SPA mit Login und Registrierung gilt als Änderung → nach Nähe gruppieren, Test.
- **X7-10** Testlücken: `pagesOf` ohne `sender.origin`, Abmelden von `registerAutofill` beim Entzug der Berechtigung, „nie“ auf anderem Port/Subdomain, Honeypot rechts/`clip-path` → Tests.
- **X8-1** Geteilte Formulare: Benutzer ausgefüllt, Passwort unterhalb des sichtbaren Bereichs still verworfen; TOTP kopiert, obwohl nichts ausgefüllt → Passwort beim Sichtbarwerden nachfüllen bzw. Hinweis; TOTP nur nach einer Füllung.
- **X8-2** DOM-Clobbering von `globalThis.wirevaultMenu` → `typeof === 'function'`.
- **X8-3** `send()` wirft synchron nach Extension-Update („context invalidated“) → abfangen, Menü entfernen.
- **X8-4** Wiederholte Fallback-Fenster bei jedem Klick auf das gesperrte Icon → ein Fenster, fokussieren.
- **X8-5** Gleichzeitige `copyText`-Aufrufe konkurrieren um das eine Offscreen-Dokument → serialisieren.
- **X8-6** Text `menu.downgrade` („gehört zu https“) falsch bei Regex-Downgrade → eigener Text.
- **X8-7** Tastaturzugang zur Liste schwach (keine Pfeiltaste in die Liste, Icon zuletzt in der Tab-Reihenfolge, Escape nur in der Liste) → Pfeil runter öffnet und betritt die Liste, Escape aus dem Feld schließt, Test.
- **X8-8** Testlücken: Tastenkürzel im gesperrten Zustand, `fillable()`-Unit, geschlossener Root nur per grep (Store-Smoke: `host.shadowRoot === null`) → Tests.
- **X8-9** `background.ts` wächst um ~150 Zeilen Füll-/Inject-/Entsperr-Code → nach `utils/` verschieben, Verhalten unverändert.
- **X8-10** localhost-Regressionstest mit Eintrag, der vor dem Verbinden angelegt wurde → Test.
- **X8-11** `plain()` lehnt jeden `filter`/`opacity<1` auf `html`/`body` ab (Dark Reader, Graustufen, Einblenden) ohne Rückmeldung → `filter` ohne Deckkraftänderung zulassen; bei Ablehnung Hinweis im Menü.
- **X8-12** Unbekannte Nachrichtentypen fielen in `handle(msg)` des Spikes (in T11 ersetzt; prüfen).
- **X8-13** `shadowOf` öffnet, wenn weder `openOrClosedShadowRoot` noch die Alternative existiert; Firefox-Zweig ungetestet → im Zweifel ablehnen, Unit-Test mit Stub.
- **X8-14** Pro Frame `getComputedStyle`/Rechteck-Kosten bei fokussiertem Login-Feld; jede Rechteck-Änderung startet die 300 ms still neu; Tastaturzweig akzeptiert Fokus irgendwo im Overlay; `plain()` ignoriert `transform` → `activeElement === currentTarget`, `transform`-Skalierung unter 1 ablehnen, Kosten im Bericht.

- [ ] Punkte abarbeiten, Extension-Unit, Builds, Extension-E2E (normal und WireCloud-Modus) grün.
- [ ] Commit(s), Bericht.

### Task 11: Extension – Speichern und Generator

**Files:** `apps/extension/utils/{saving,generator,tabSecrets,never}.ts`, `utils/forms/submit.ts`, `components/{SaveDialog,InlineMenu}.vue`, `entrypoints/popup/VaultView.vue`, Locales, Tests.

Punkte:

- **X9-1** Doppelklick auf „Speichern“ (in der Korrekturwelle behoben; prüfen).
- **X9-2** Fremdes iframe kann den Capture-Slot des Tabs löschen → Frame-Regel auch beim Erfassen.
- **X9-3** Erfassen im gesperrten Zustand und für „nie“-Hosts → verwerfen.
- **X9-4** Fehlgeschlagene Anmeldung mit Neu-Rendern/Navigation bietet Speichern mit falschem Passwort an → nur anbieten, wenn die Seite danach kein Login-Formular mit demselben Benutzer mehr zeigt; Test.
- **X9-5** 409-Rückfrage kann zu einem Speichern-Angebot mit „geändert“-Hinweis werden → Hinweis nur beim Aktualisieren.
- **X9-6** Benutzernamen werden mit Groß-/Kleinschreibung verglichen → Duplikate → ohne.
- **X9-7** Ausschluss beim Auto-Import ungetypt/gecastet, Regex trifft jeden Vorfahren `packages` → typisieren, genauer Pfad, Prüfung der Build-Ausgabe.
- **X9-8** Zu lange Doc-Kommentarzeile in `inline-menu.content/index.ts` → kürzen.
- **X9-9** Restliches Orakel: ein `input`-Listener der Seite auf `window` (capture) läuft vor dem Rekorder auf `document` → Rekorder auf `window` (capture) bei `document_start`, Kommentar richtigstellen, Test.
- **X9-10** Größe des Speichern- vs. Aktualisieren-Dialogs verrät, ob ein Eintrag existiert → gleich große Dialoge.
- **X9-11** Regex-Einträge auf http-Seiten immer Downgrade → „Speichern?“ bei jeder Anmeldung, dort nie aktualisierbar → bei Regex-Treffer auf http kein Speichern-Angebot, Aktualisieren mit Rückfrage.
- **X9-12** Von http mit https-Eintrag erzeugt „Speichern?“ eine http-Kopie → kein Angebot, wenn ein https-Eintrag mit gleichem Benutzer existiert.
- **X9-13** Positive `submit.test`-Fälle umgehen Propagation per Proxy; `isTrusted`/`composedPath` nur im Chromium-E2E → Test mit echten Events, wo jsdom es erlaubt.
- **X10-1** Generator-Panel `role=dialog` mit Label `menu.title` → eigenes Label.
- **X10-2** Generator-Standardwerte aus `GeneratorDialog` kopiert → gemeinsame Konstante.
- **X10-3** Mehrere Einträge + leeres Benutzerfeld nimmt den Einzelkandidaten-Pfad, ungetestet; doppelter Eintrag ohne Benutzer → richtiger Pfad, Tests.
- **X10-4** `allow()`/`neverHosts()` in `VaultView` ohne Fehlerbehandlung → Fehlertext.
- **X10-5** Testlücken: unvertrauter/zu früher Klick auf „Generieren“; Popup importiert `saving.ts` (zieht Generator/Kandidaten) → `utils/never.ts`, Tests.
- **X10-6** Vergessen beim Schließen/Sperren nicht mit laufenden Capture-/Generate-Schreibvorgängen geordnet → serialisieren.
- **X10-7** Ein Speichern löscht den aktuellen statt den benutzten Generatorwert → nur löschen, wenn gleich.
- **X10-8** Nutzloses Icon in fremden Frames; gesperrter Klick entsperrt und bietet dann nichts → kein Icon in fremden Frames; nach dem Entsperren das Menü öffnen.
- **X10-9** Keine Tests für Route `generatorFrame`, „nicht angeboten → ausblenden“, versiegelter Firefox-Pfad für Generatorwerte → Tests (Firefox-Pfad mit Stub).
- **X10-10** Firefox `storage.session` hält `site`/`at` im Klartext → mitversiegeln.
- **X10-11** Speichern kann einen neueren Capture schreiben als der Dialog zeigte → `at`/Nonce im Angebot mitführen, Schreiben nur bei Gleichheit.
- **X10-12** Schnelle Tipper (kein 300-ms-Päckchen + Enter) mit gestopptem Worker verlieren den Capture; Teilpräfix nach Leerlauf kann ein Update kürzen → Throttle mit vorderer Flanke, Test.
- **X10-13** Ein Capture-Slot pro Tab über Formulare/Frames; Schreiben/Verwerfen entfernt einen neueren Capture → Slot pro Frame+Formular, nur den eigenen entfernen.
- **X10-14** Abgelaufene versiegelte Captures bleiben bis Tab-Schließen/Sperren; Firefox-Pfad `tabSecrets` ungetestet → beim Lesen aufräumen, Test mit Stub.
- **X-F1** Ein hängendes Speichern hält das `writing`-Flag des Tabs → Zeitlimit, danach freigeben, Test.

- [ ] Punkte abarbeiten, Extension-Unit, Builds, Extension-E2E grün.
- [ ] Commit(s), Bericht.

### Task 12: Extension – Passkeys

**Files:** `apps/extension/utils/{passkeys,webauthn,cbor}.ts`, `entrypoints/passkey-*.content*`, `components/PasskeyDialog.vue`, Tests.

Punkte:

- **X11-1** Ausstehende `signCounts` gehen beim Browser-Neustart verloren (überholt seit `signCount` 0; prüfen).
- **X11-2** Zähler kollidieren über Geräte (überholt seit `signCount` 0; prüfen).
- **X11-3** Fremde `rpId` wird auch bei ausgeschalteten Passkeys abgelehnt (in der Korrekturwelle: an den Browser; prüfen).
- **X11-4** Abbruch während der Bestätigung speichert trotzdem einen verwaisten Passkey → nach `abort` nicht speichern, Test.
- **X11-5** Zu große, aber gültige Anfragen (>64 IDs, Name >256) bekommen `NotAllowedError` statt den Browser → an den Browser.
- **X11-6** Frame-übergreifende `ArrayBuffer`-Challenge wird leer → `ArrayBuffer.isView`, Test.
- **X11-7** Kein Zeitlimit in der Main-World, `publicKey.timeout` ignoriert; eine ignorierte Frage blockiert spätere Aufrufe → Zeitlimit wie angefragt (Standard 5 min), danach `NotAllowedError`, Frage schließen, Test.
- **X11-8** UV immer gesetzt, auch bei `userVerification: 'required'` (akzeptieren: das Entsperren mit Master-Passwort gilt als Verifikation; in `docs/spikes/passkeys.md` bzw. Extension-Doku).
- **X11-9** Erscheinender Overlay-Host verrät einen passenden Passkey; zwei Overlay-Hosts pro Frame; kein echtes `PublicKeyCredential` (akzeptieren für den ersten und dritten Teil, dokumentiert; zwei Hosts → einer).
- **X11-10** Nur die oberste Herkunft wird verglichen, nicht die ganze Frame-Kette → jede Herkunft der Kette muss zur `rpId` passen, sonst Browser; Test (Review Focus 4).
- **X11-11** Zähler für schreibgeschützte geteilte Vaults (überholt seit `signCount` 0; prüfen).
- **X11-12** Schwebende Promise `void writeCounts(store)` (überholt, `writeCounts` entfernt; prüfen).
- **X11-13** 10,5-s-`afterAll` in `passkey.spec` (in T13 durch `pace()` ersetzt; prüfen).
- **X11-14** `PasskeyDialog` nimmt keinen Fokus → Fokus auf die erste Aktion.
- **X11-15** 5 Lint-Warnungen im früheren Spike-Code (`cbor.ts`, `rawToDerSignature`) → beheben; danach hat Lint keine Warnungen mehr aus diesem Code.
- **X11-16** Ohne beschreibbares Ziel-Vault kommt „kein Treffer“ sofort zum Browser, ein Treffer zeigt einen Dialog (Zeitunterschied) (akzeptieren, dokumentiert wie X11-9).
- **X4-11** Merge kann mehr als 8 Passkeys in einen Eintrag bringen (in T11 geregelt: Eintrag mit 8 ist kein Ziel, Merge schlägt sicher mit `ITEM_INVALID` fehl; prüfen).
- **X-F2** `PasskeyDialog` ohne Schutz vor Doppelklick → `busy`, Test.
- **X-F3** Passkeys aus Vor-Fix-Builds von Phase 3 werden von strengen RPs evtl. abgelehnt (akzeptieren: nur Dev-Daten).

- [ ] Punkte abarbeiten, Extension-Unit, Builds, Extension-E2E grün.
- [ ] Commit(s), Bericht.

### Task 13: Pakete, Release, CI

**Files:** `scripts/extension-zip.mjs`, `scripts/extension-sources.sh`, `docs/releasing.md`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`, BAUPLAN.

Punkte:

- **X12-1** RC- und finale Builds teilen die Manifest-Version 0.1.0 (Stores lehnen Neu-Upload ab) → in `releasing.md` dokumentieren (akzeptieren als Doku).
- **X12-2** Manifest-Prüfung von Hand → `extension-zip.mjs` prüft: keine `host_permissions`, kein `localhost`, keine Testroute, Test.
- **X12-3** Build-Reihenfolge des Quellen-Zips (`npm ci`/`wxt prepare` vor dem wasm-Paket, prisma-postinstall mit Netz, Rust-Ziel wasm32) ungetestet → einmal im Dev-Container aus dem Zip bauen, Schritte in `releasing.md`.
- **X12-4** Checkliste sagt, der Icon-Hash müsse nach dem Austausch aktualisiert werden (falsch) → korrigieren.
- **X12-5** Version in `extension-sources.sh` per tab-verankertem `sed` → robust lesen (z. B. `node -p`).
- **X12-6** `docs/spikes/{passkeys,extension}.md` nennen Firefox 128+ (in T13 übernommen; prüfen).
- **P-R1** `releasing.md`: Architekturen des CLI-Images (buildx), Annahme eines x86_64-Binaries, Zeile in der Checkliste fürs erste Release → ergänzen.
- **P-R2 / W-C1** CI-E2E-Job braucht `cargo build --release --locked -p wirevault-cli` → in `ci.yml` (Job bleibt mit `if:`-Bedingung).
- **X-C1** CI baut die Extension-Pakete (Zip) → Schritt im bestehenden Extension-Job (mit `WIREVAULT_ALLOW_PLACEHOLDER_ICONS=1`, solange Platzhalter), Job bleibt mit `if:`-Bedingung.
- **D-B1** BAUPLAN-Statuszeile wächst immer weiter; „Geräte-Übersicht“ in Phase 2 ist nur die Sitzungsliste → Statuszeile kürzen (Verweis auf CHANGELOG), Wortlaut korrigieren.

- [ ] Punkte abarbeiten; `node scripts/extension-zip.mjs` für Chrome und Firefox, `extension-sources.sh` auf dem Host, YAML-Prüfung (`npx prettier --check .github`), Format, Lint.
- [ ] Commit(s), Bericht.

### Task 14: Doku, E2E-Lücken, Testhelfer, Gesamtlauf

**Files:** `apps/web/e2e/*`, `apps/extension/e2e/*`, `apps/server/test/*`, `docs/*`, BAUPLAN, CHANGELOG.

Punkte:

- **C-T1** Ketten-Test in `recoveryWrap.test.ts` ohne `publicKeyOf(again) == membership.publicKey` → ergänzen.
- **C-T2** Parallele Race-Tests für Recovery fehlen → Integrationstest mit zwei gleichzeitigen Bestätigungen.
- **C-T3** Kein E2E für die Mail „account recovered“, die Rotation privater Vaults und das Aufgeben des alten Schlüssels → E2E (maildev).
- **C-T4** Der Zwillings-Server der E2E startet bei jedem Lauf → nur für die Specs, die ihn brauchen.
- **C-D1** Der 2c-Plan beschreibt den Datenschlüssel noch als X25519-Wrap → Hinweiszeile im 2c-Plan, dass `docs/CLIENT.md` gilt.
- **P-D1** T-LK-Zeile in `self-hosting.md` enger als der Code → angleichen.
- **D-E1** `collections.spec.ts:426` wartet schwach → auf einen Zustand warten.
- **D-E2** Org-Helfer über mehrere Specs dupliziert → in `e2e/helpers.ts`.
- **W-D1** BAUPLAN Zeile 352 „keine neuen Schlüssel“ stimmt nur ohne Rotation dazwischen → korrigieren (prüfen, ob schon geschehen).
- **W-D2** WireCloud-E2E ohne positive Prüfung von Bearbeiten/Papierkorb vor der Sperre → ergänzen.
- **W-D3** Nichts verhindert, dass beide E2E-Suiten gleichzeitig laufen (gemeinsame DB) → Sperrdatei in der E2E-DB (z. B. `GET_LOCK` im globalen Setup), zweite Suite bricht mit klarer Meldung ab.
- **X1-1** Zahlen in Q3 des Spike-Dokuments weichen von den Rohdateien ab → angleichen.
- **X1-2** Checklistenpunkte 2–3 hängen von T7/T8 bzw. nachgebauten Seiten ab → aktualisieren.
- **X1-3** Übernommener Fallback sollte an `<body>` hängen → Doku oder Code prüfen.
- **X1-4** Favicon-404 nicht erwähnt → Satz.
- **X1-5** XSS auf der Server-Herkunft könnte die Verbindungsnachricht auslösen → ein Satz in der Sicherheitsbeschreibung.
- **X13-1** `pace()`-Zustand geht bei Neustart eines Playwright-Workers verloren → Zustand in einer Datei.
- **X13-2** `flow.spec` 500-ms-Pause vor einer negativen Prüfung → auf ein Ereignis warten.
- **X13-3** `flow.spec` baut den Fixture-Server nach, Verbindungsablauf dupliziert → gemeinsamer Helfer.
- **X13-4** Extension-Specs ohne anfängliches ruhiges Fenster → `pace()` am Spec-Anfang wie in der Web-Suite.
- **X13-5** Veralteter Kommentar `autofill.spec.ts:34` (in der Korrekturwelle; prüfen).

- [ ] Punkte abarbeiten.
- [ ] **Gesamtlauf**, strikt nacheinander, jeweils `free -h` davor: `cargo test --workspace`, Clippy, `npm test` (alle Workspaces), Server-Integration, Typecheck aller Workspaces, Format, Lint, Builds (Server, Web, CLI, Extension Chrome/Firefox, `web-ext lint`), Haupt-E2E (Chromium + Firefox), WireCloud-E2E, Extension-E2E normal und im WireCloud-Modus. Jeder Schritt endet mit 0.
- [ ] BAUPLAN-Status und CHANGELOG („Aufräumen nach Phase 3“).
- [ ] Commit(s), Bericht mit Gesamttabelle aller IDs des Plans (Status aus den Task-Berichten zusammengeführt).
