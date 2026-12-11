# WireVault Phase 2e2 (Abo-Ende nur lesend, Funde aus dem echten WireCloud-Lauf) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Endet die Buchung einer Firma in WireCloud, bleibt deren Org in WireVault **nur lesbar** (deine Wahl aus 2e), auch mit dem echten WireCloud, und ohne Änderung an WireCloud. Dazu kommen die zwei WireVault-Funde aus dem echten Lauf vom 2026-12-11.

**Architecture:**

- **Was WireCloud beim Buchungsende schickt** (`../WireCloud/backend/src/services/SubscriptionService.ts` `unbook()`, `OutboxService.ts` `emitAccessDiff()`/`emitBooking()`, nur gelesen):
    1. erst je Person, die dadurch den Zugang verliert, einzeln `membership.revoked` (`company`, `account`);
    2. danach `org.suspended` (`company`).

    Die Ereignisse entstehen nacheinander, nicht in einer Transaktion. Bei der nächsten Anmeldung fehlt die Firma im Token, `wc.error` ist `no_grant`. Endet nur der private Zugang, kommt allein `org.suspended` (`account`), ohne Entzug.

- **Paar erkennen:**
    - `membership.revoked` merkt sich an der Mitgliedschaft den Zeitpunkt `at` des Ereignisses (`Member.revokedAt`) und welche Teams die Person dabei verlassen hat.
    - Kommt danach `org.suspended` für dieselbe Firma, weckt WireVault jede Mitgliedschaft dieser Org wieder auf, die durch ein Ereignis ruhend wurde, dessen `at` höchstens **60 Sekunden** vor dem `at` der Sperre liegt.
    - Die Person bekommt ihre Teams zurück, die Org ist gesperrt, also nur lesbar.
    - Ändert WireCloud später Reihenfolge oder Abstand, bleibt es beim Entzug: kein Zugang. Das ist die sichere Richtung.
- **Anmeldung zum Lesen:** Lehnt WireCloud mit `no_grant` oder `subscription_required` ab, oder ist der Vertrag leer, lässt WireVault die Anmeldung trotzdem zu, wenn die Person eine aktive Mitgliedschaft in einer gesperrten Org hat oder ihr privater Bereich gesperrt ist. Echte Entzüge sind ruhend und zählen nicht. Alle anderen Gründe bleiben eine Ablehnung (`account_suspended`, `mfa_required`, `app_not_available`, `unknown_audience`, `invalid_contract`, `unknown_role`, `email_conflict`).
- **Link zur WireCloud-Oberfläche:** Neue Einstellung `WIRECLOUD_APP_URL` (Standard: `WIRECLOUD_URL`). Die Web-App verlinkt sie statt der API-Adresse.

**Tech Stack:** wie 2e.

**Spec:**

- [2e-Plan](2026-12-11-phase-2e-wirecloud.md) mit seinen Global Constraints. Die Sperre „nur lesen“ bleibt wie dort beschrieben (`409 WC-SUS`, Lesen, Export und Rotation gehen weiter).
- Der echte Lauf gegen das lokale WireCloud vom 2026-12-11: Fund F2 (Buchungsende), F1 (Link) und L1 (OIDC-Client lokal `native`). Skripte und Belege liegen nur im Scratchpad der Sitzung (`/tmp/claude-1000/s/073239711547/scratchpad/wc-real/`).
- Deine Antworten vom 2026-12-11: keine Änderung an WireCloud; Abo-Ende nur lesend über die Paar-Erkennung.

**Nicht in 2e2:** Änderungen an WireCloud, Bearer-Tool-Tokens, die Merkliste aus 2e (Projektgedächtnis) außer BAUPLAN Zeile 352.

## Global Constraints

Alle Global Constraints aus Phase 0 bis 2e gelten weiter (siehe [2e-Plan](2026-12-11-phase-2e-wirecloud.md), Abschnitt „Global Constraints“), vor allem: Docker-only, wenig RAM (alles nacheinander und im Vordergrund), `AUTH_MODE=local` unverändert, `git commit -s` ohne Attribution, nichts veröffentlichen, nichts an `.github/workflows`.

Neu:

- **Datenmodell** (Migration `wirecloud_revoked`): `Member.revokedAt DateTime?` (Zeitpunkt `at` des Ereignisses, das die Mitgliedschaft ruhend gemacht hat; `null`, wenn sie anders ruhend wurde) und `Member.revokedTeams Json?` (die IDs der Teams, die sie dabei verlassen hat). Beides wird beim Aufwecken auf `null` gesetzt.
- **Fenster:** 60 Sekunden, gemessen zwischen den `at`-Werten der beiden Ereignisse (nicht der Zustellzeit). `membership.revoked` mit späterem `at` als die Sperre wird nie aufgeweckt.
- **Audit:** Aufwecken schreibt `member.wake` mit `actorUserId: null`, `data.source: 'wirecloud'`, `data.eventId` (das Sperr-Ereignis) und `data.revokedBy` (das Entzugs-Ereignis, falls bekannt).
- **`WIRECLOUD_APP_URL`:** optional, ohne Schrägstrich am Ende, Standard `WIRECLOUD_URL`. `GET /api/v1/instance` liefert sie als `wirecloudAppUrl`.

## Review Focus

1. **Echter Entzug kurz vor dem Abo-Ende:** Ein Admin entfernt jemanden, 30 s später endet die Buchung → die Person wird mit aufgeweckt (Lesezugriff). Das ist die bewusste Kosten-Seite; ein Entzug mehr als 60 s vorher bleibt bestehen. → T1-Tests.
2. **Sperre ohne vorherigen Entzug** (nur privat, oder WireCloud schickt keine Entzüge) ändert keine Mitgliedschaft. → T1-Test.
3. **Wiederaufnahme danach:** `org.resumed` hebt die Sperre auf, die aufgeweckten Mitglieder schreiben wieder, ohne neue Schlüssel, falls keine Rotation lief. → T1-Test.
4. **Anmeldung nach dem Abo-Ende** mit `no_grant`: nur lesend zugelassen, solange eine aktive Mitgliedschaft in einer gesperrten Org besteht; ein echt Entzogener bleibt abgelehnt. → T2-Tests.
5. **Doppelt zugestellte Ereignisse** (gleiche `id`) wecken nicht zweimal und schreiben kein zweites Audit. → T1-Test.

---

### Task 1: Abo-Ende erkennen (Server)

**Files:** `apps/server/prisma/schema.prisma` + Migration `wirecloud_revoked`; `src/services/WireCloudEventService.ts`, `WireCloudSyncService.ts` (`revokeMembership`, Aufwecken); Test `test/integration/wirecloudEvents.int.test.ts`.

**Interfaces:**

- `revokeMembership(tx, member, source: { eventId?: string; at?: Date })`: setzt zusätzlich `revokedAt = source.at` und `revokedTeams` = die verlassenen Teams, wenn `at` gesetzt ist (nur beim Ereignis `membership.revoked`).
- `wakeMembership(tx, member, source: { eventId: string; revokedBy?: string })`: weckt auf (wie das Aufwecken in `applyContract`, ohne Grenze `members`, denn die Person war schon Mitglied), stellt die Teams aus `revokedTeams` wieder her, soweit sie nicht ruhend sind, löscht `revokedAt`/`revokedTeams`, schreibt `member.wake`.
- `org.suspended` (`company`): nach dem Setzen von `suspendedAt` alle Mitgliedschaften der Org mit `dormantAt` gesetzt und `revokedAt` in `[at − 60 s, at]` aufwecken, unter `lockOrg`.

- [ ] **Step 1: Tests (RED)** in `wirecloudEvents.int.test.ts`:
    - `booking end: revoked then suspended within 60 s keeps members read-only`: zwei Mitglieder mit Org- und Team-Key; Ereignisse wie WireCloud (`membership.revoked` je Person, dann `org.suspended`, `at` wenige ms auseinander); danach Sync liefert die Org, Teams und Kopien wieder; Schreiben `409 WC-SUS`; Lesen geht.
    - `a revocation more than 60 s before the suspension stays`
    - `a revocation with a later at than the suspension stays`
    - `suspension without revocations changes no membership`
    - `resume after booking end restores writing without new keys`
    - `duplicate suspended event wakes once` (ein `member.wake` je Person)
    - `a membership made dormant by a sign-in contract is never woken by a suspension` (`revokedAt` ist `null`)
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen** (Migration im Container: `npx prisma migrate dev --name wirecloud_revoked`).
- [ ] **Step 4: Tests grün**, dazu die ganze Server-Int-Suite, Unit, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `keep members of a company whose booking ended read-only`

### Task 2: Anmeldung zum Lesen und Link zur Oberfläche (Server und Web)

**Files:** `apps/server/src/services/WireCloudAuthService.ts`, `globals.ts`, `services/InstanceService.ts`; `apps/web/src/views/OrgView.vue`, `OrgsView.vue` (Link), Session-Store/Typ; Tests `test/integration/wirecloudLogin.int.test.ts`, `test/config.test.ts`, Web-Tests der betroffenen Views.

**Interfaces:**

- `provisionUser`: `no_grant`, `subscription_required` und der leere Vertrag führen nur dann zur Ablehnung, wenn `hasSuspended(userId)` falsch ist. Die übrigen Gründe lehnen immer ab.
- `WIRECLOUD_APP_URL` in `globals.ts` (wie die übrigen `WIRECLOUD_*`); `GET /api/v1/instance` liefert `wirecloudAppUrl` im WireCloud-Modus; die Web-App verlinkt `wirecloudAppUrl`.

- [ ] **Step 1: Tests (RED):**
    - `no_grant with a suspended org signs in read-only`
    - `no_grant after a real revocation is refused` (Mitgliedschaft ruhend, Org nicht gesperrt bzw. gesperrt, aber die Person ruhend)
    - `account_suspended is refused even with a suspended org`
    - Einstellungen: `WIRECLOUD_APP_URL` fehlt → `wirecloudAppUrl` = `WIRECLOUD_URL`; gesetzt mit `/` am Ende → ohne.
    - Web: der Link „WireCloud öffnen“ zeigt auf `wirecloudAppUrl`.
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests grün**, dazu Server-Int, Unit, die ganze Web-Suite (Exit 0), Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `let members of a suspended company sign in to read and link the wirecloud app`

### Task 3: Doku, echter WireCloud-Lauf, Gesamtlauf

**Files:** `docs/wirecloud.md` (Einstellung `WIRECLOUD_APP_URL`; „Setting up WireCloud“: lokal unter http braucht der OIDC-Client `applicationType: 'native'`; „Suspension“: was WireCloud beim Buchungsende schickt, das 60-s-Fenster und seine Kosten), `docs/CLIENT.md` (`wirecloudAppUrl`), `.env.example`, `docker-compose.prod.yml` (die neue Einstellung durchreichen), `BAUPLAN.md` (Zeile 352 einschränken: „ohne zwischenzeitliche Rotation gelten die alten Wraps wieder“; Abschnitt 10.1 zum Abo-Ende), `CHANGELOG.md`; E2E `apps/web/e2e-wirecloud/wirecloud.spec.ts` (Sperre wie WireCloud: erst `membership.revoked`, dann `org.suspended`).

- [ ] **Step 1: E2E anpassen** und laufen lassen (WireCloud-Konfiguration, nie gleichzeitig mit der Haupt-Suite).
- [ ] **Step 2: Doku schreiben** (nur, was der Code tut).
- [ ] **Step 3: Echter Lauf gegen das lokale WireCloud**, Schritt „Buchungsende“ und „Link“ mit den Skripten aus dem Scratchpad (`wc-real/seed.sh`, `server.sh`, `run.mjs`; dieselben Regeln wie dort: keine Änderung an WireCloud, Testdaten mit Präfix `wv-` und danach entfernt, WireCloud danach wieder gestoppt). Erwartet: nach `unbookToolInstance` bleibt die Org beim Admin und beim Mitglied lesbar mit Banner, die nächste Anmeldung klappt zum Lesen, Speichern gibt die Sperr-Meldung; der Link führt auf die WireCloud-Oberfläche.
- [ ] **Step 4: Gesamtlauf** wie in 2e (Rust, WASM, Server, Web, Extension, Builds, beide E2E-Suiten nacheinander, Smoke-Image, Format, Lint, Typecheck).
- [ ] **Step 5: Commit** `document the booking end and check it against wirecloud`

---

## Merkliste

Die offenen Kleinigkeiten aus 2e stehen im Projektgedächtnis (`parked-minors-after-2e`) und kommen in den nächsten großen Plan. Aus dem echten Lauf kommen dazu:

- Abmelden in WireVault beendet die WireCloud-Sitzung nicht (WireCloud hätte einen `end_session_endpoint`).
- Ein Mitglied mit Rolle `member` sieht in einer verwalteten Org „Vault anlegen“ – prüfen, ob die Richtlinie das so will.
- Org-Keys und Team-Keys werden vom Client doppelt und gleichzeitig angelegt; der zweite Aufruf bekommt 409 (nur in der Konsole sichtbar).
