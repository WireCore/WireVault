# WireVault Mobile-Leistung bei großen Tresoren – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ein Tresor mit 10 000 Einträgen ist in der Mobile-App (Release-Build, x86_64-Emulator) in unter 30 s vom Tipp auf „Entsperren“ bis zur Liste da und braucht dabei unter 300 MB PSS, beim ersten Entsperren nach dem Verbinden und bei einem späteren Start.

**Architecture:**

- **Erst messen, dann ändern:** Heute sind es 305 bis 311 MB und 82 s (späterer Start) bzw. 148 s (erstes Entsperren). Die Ursachen in `docs/mobile.md` („Large vaults“) sind aus dem Code gelesen, nicht gemessen. T1 baut eine wiederholbare Messung mit Aufschlüsselung nach Phasen; jeder spätere Task misst damit erneut.
- **Hauptursache vermutlich die Brücke:** `items.load()` in `packages/client/src/stores/items.ts` ruft für jeden Eintrag einzeln `openItemKey` und `openItem` auf, dazu `openUserData` für jede Meta, also über 20 000 Aufrufe. Jeder Aufruf geht in `apps/mobile/src/lib/nativeCrypto.ts` als eigenes JSON über uniffi in den Rust-Thread (`crates/core-native`). T2 bündelt alle Aufrufe, die im selben Durchlauf der Event-Loop entstehen, zu einem Aufruf `batch`. `packages/client` ändert sich dafür nicht, Web, Desktop und Extension bleiben unberührt.
- **Offline-Kopie nicht im kritischen Pfad:** `createOfflineCache` (`packages/client/src/lib/offlineCache.ts`) liest bei jeder Sync die ganze Kopie und schreibt sie neu, bevor die Antwort an den Client geht. T3 schreibt danach, in fester Reihenfolge.
- **Weniger reaktive Last:** Alle 10 000 entschlüsselten Einträge liegen tief reaktiv im Pinia-Store, und `useStoreVersion` durchläuft sie bei jeder Änderung drei Ebenen tief. T4 legt die Einträge als `markRaw` ab; der Store ersetzt einen Eintrag ohnehin, statt ihn zu ändern.
- **Arbeitsort:** Worktree `WireVault-mobile`, neuer Branch `mobile-leistung` von main `8014f17`. Mobile-Container, Dev-Server auf 8088, Metro und der Windows-Emulator laufen wie in Phase 8 und Aufräumen 2.

**Tech Stack:** unverändert (Expo/React Native auf Hermes, uniffi/ubrn, Rust `crates/core-native`, Pinia/Vue-Reaktivität in `packages/client`, Maestro, Gradle unter Windows).

**Spec:**

- `docs/mobile.md`, Abschnitt „Large vaults“ und Merkliste „Große Tresore“: Ziel unter 300 MB und 30 s, gemessene Ausgangswerte.
- BAUPLAN, „Aufräumen nach Phase 8“, Punkt „Große Tresore auf Mobile“.
- Deine Bitte vom 2026-12-26: „schreib den Plan für die Mobile-Leistung bei großen Tresoren“.

**Nicht in diesem Plan:** Die Liste schon während des Ladens zeigen, Seitenweise laden vom Server, Änderungen an `crates/core`, Messung auf einem echten Telefon (bleibt in der Release-Checkliste), iOS-Messung (kein Mac).

## Global Constraints

Alle Global Constraints aus Phase 8 und Aufräumen 2 gelten weiter (siehe [Phase-8-Plan](2026-12-23-phase-8-mobile.md) und [Aufräumen 2](2026-12-25-aufraeumen-2.md), jeweils „Global Constraints“): Docker-only, Node 26, Prettier, LF, englische Kommentare und Doku, deutsche UI mit „du“, `git commit -s`, kurze englische Commit-Sätze ohne Attribution, keine Telemetrie, keine EAS-Cloud-Builds, keine neuen Abhängigkeiten.

Wenig RAM (bindend): jeder schwere Schritt (Cargo, Gradle, vitest-Suite, Playwright, Maestro, voller Lint/Typecheck) läuft über `/home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/.superpowers/sdd/heavy`, strikt nacheinander. vitest läuft mit `--maxWorkers=2`, Playwright mit `workers: 1`, Cargo mit `CARGO_BUILD_JOBS=2`.

Neu:

- **Messwerte nur lokal:** Die Messung aus T1 ist nur in einem Build mit `EXPO_PUBLIC_WV_PERF=1` aktiv und schreibt dann Zeilen mit dem Präfix `WV-PERF ` per `console.log` in logcat. Ohne die Variable gibt es keine Zeile und keinen Zähler. Nichts verlässt das Gerät.
- **Wire-Format dokumentiert:** `batch` steht im Kopfkommentar von `nativeCrypto.ts` und in der Crate-Doku von `crates/core-native/src/lib.rs`.
- **Keine sichtbare Verhaltensänderung:** Alle bestehenden Suiten bleiben grün: core-native, Client, Mobile-vitest, Web-Unit, Desktop-Unit, Haupt-E2E (wenn T3 oder T4 `packages/client` ändern), Desktop-E2E (wenn T3 läuft) und Maestro 1 bis 10.
- **Messprotokoll:** Jede Messung läuft je Szenario dreimal. Im Bericht steht der Median jeder Zeile der Aufschlüsselung, dazu Commit und Datum.

## Review Focus

1. **Reihenfolge bleibt erhalten:** Ein Aufruf überholt nie einen früheren. Das gilt auch, wenn ein `fileWriterPush` oder `fileReaderPush` (eigener Weg über `dispatchStream`) zwischen gebündelten Aufrufen liegt, etwa beim Laden eines Anhangs während der Liste. → T2-Test.
2. **Ein kaputter Eintrag trifft nur sich selbst:** Ein `DECRYPT_FAILED` mitten in einem Bündel lehnt nur diesen Aufruf ab. Der Eintrag landet wie heute in `unreadable`, alle anderen öffnen sich. → T2-Tests (Rust und JS).
3. **Sperren während des Ladens:** Werden Aufrufe gebündelt, während `epoch` wechselt, gibt `load()` alle Handles frei, und nichts bleibt im Store. → T2-Test mit dem echten Items-Store über das Mobile-Backend (gemockte Brücke).
4. **Sitzungsende während einer wartenden Kopie:** Eine 401 oder `drop()`, während noch eine Kopie geschrieben werden soll, lässt die Kopie gelöscht. Es wird nichts mehr zurückgeschrieben. → T3-Test.
5. **Rohe Einträge aktualisieren trotzdem die Anzeige:** Speichern, Löschen, Wiederherstellen, Rotation und Konfliktauflösung zeigen den neuen Stand in der Liste und auf der Eintragsseite, in Web und Mobile. → T4-Tests.

---

### Task 1: Messung mit Aufschlüsselung und Ausgangswerte

**Files:**

- Create: `apps/mobile/src/lib/perf.ts`, `apps/mobile/src/lib/perf.test.ts`
- Create: `apps/mobile/e2e/perf/large-vault.sh`, `apps/mobile/e2e/perf/unlock.yaml`, `apps/mobile/e2e/perf/connect-unlock.yaml`
- Modify: `scripts/mobile/android.sh` (Schritte `release` und `install-release`)
- Modify: `apps/mobile/src/lib/nativeCrypto.ts`, `apps/mobile/src/lib/vaultData.ts`, `apps/mobile/src/lib/offline.ts`, `apps/mobile/src/app/(unlocked)/(tabs)/vault.tsx`, der Entsperr-Knopf (`UnlockSheet` bzw. Entsperr-Screen) und das Biometrie-Angebot: nur `perf`-Aufrufe
- Modify: `apps/mobile/e2e/README.md`, `docs/mobile.md` („Large vaults“)

**Interfaces:**

- Produces: `perf.on: boolean` (aus `process.env.EXPO_PUBLIC_WV_PERF === '1'`), `perf.mark(name: string): void`, `perf.span<T>(name: string, run: () => Promise<T>): Promise<T>`, `perf.call(type: string, ms: number): void`, `perf.report(): void`. `report` schreibt genau eine Zeile `WV-PERF {"marks":{…},"spans":{…},"calls":{"<type>":{"n":…,"ms":…}},"bridge":{"n":…,"ms":…}}` und setzt alles zurück. Ist `perf.on` falsch, tut jede Funktion nichts (außer `span`, das `run()` aufruft).
- Produces: `apps/mobile/e2e/perf/large-vault.sh <first|later> [runs=3]` gibt pro Lauf die `WV-PERF`-Zeile und `PSS <kB>` aus, am Ende den Median.

- [ ] **Step 1: Tests für `perf` schreiben.** `perf.test.ts`: mit `EXPO_PUBLIC_WV_PERF` ungesetzt loggt `report()` nichts, und `span` gibt das Ergebnis von `run` zurück. Mit `'1'`: zwei `call('openItem', 2)` und ein `call('openItemKey', 1)` ergeben `calls.openItem = { n: 2, ms: 4 }`. `mark` speichert ms seit dem ersten `mark` nach dem letzten `report`. Nach `report` ist alles leer.
- [ ] **Step 2: Rot prüfen.** `npx vitest run src/lib/perf.test.ts --maxWorkers=2` im Mobile-Container über heavy → FAIL (Modul fehlt).
- [ ] **Step 3: `perf.ts` umsetzen und die Messpunkte setzen:**
    - `mark('unlock-tap')` beim Tipp auf „Entsperren“ (Passwort und Biometrie);
    - `mark('offer-open')` und `mark('offer-close')` um M-Biometries Angebot;
    - `span('load', …)` um `useItemsStore().load()` in `loadVault`;
    - `span('sync', …)` um den Abruf von `/api/v1/sync` bis zum gelesenen Body (in `offline.ts`, wo `SYNC` schon steht);
    - `span('copy-write', …)` um das Schreiben der Offline-Kopie (der `KeptStore.setValue` in `offline.ts`);
    - in `createNativeBackend` je Aufruf `perf.call(type, ms)` und `bridge.n`/`bridge.ms` je `dispatch` (gemessen von vor `dispatch` bis nach `JSON.parse`);
    - `mark('list')` und danach `perf.report()` beim ersten Rendern der Tresorliste mit `vaultData.state === 'done'` und mindestens einem Eintrag.
- [ ] **Step 4: Grün prüfen** wie Step 2 → PASS.
- [ ] **Step 5: Release-Build und Messskript.**
    - `android.sh release` macht wie `build` Sync, `npm install` und `prebuild`, dann `gradlew.bat assembleRelease -PreactNativeArchitectures=x86_64 -Pandroid.builder.sdkDownload=false` mit `EXPO_PUBLIC_WV_PERF=1` in der Umgebung von Gradle (das JS-Bundle entsteht dort), danach `deps`. Signiert wird mit dem Debug-Schlüssel der Vorlage.
    - `install-release` installiert `app-release.apk` und richtet die Weiterleitung auf 8088 ein.
    - `large-vault.sh` legt bei Bedarf den Tresor an (`items.mjs mobile@example.com bulk 10000`, fügt nur Fehlendes hinzu). Je Lauf:
        - `later`: `am force-stop`, App starten, `perf/unlock.yaml` (Master-Passwort, „Entsperren“, warten auf die Liste, Timeout 300 s).
        - `first`: `pm clear`, dann `perf/connect-unlock.yaml` (Verbinden wie `connect.yaml`, dann Entsperren; beim Biometrie-Angebot sofort „Nicht jetzt“).
        - Danach liest das Skript die `WV-PERF`-Zeile aus `logcat -d -s ReactNativeJS`, wartet 10 s und nimmt `TOTAL PSS` aus `dumpsys meminfo net.wirecore.wirevault`.
        - Zeit bis zur Liste = `marks.list − marks.unlock-tap − (offer-close − offer-open)`.
- [ ] **Step 6: Ausgangswerte messen.** Release bauen, installieren, `large-vault.sh first 3` und `large-vault.sh later 3` über heavy. Die Mediane mit allen Zeilen der Aufschlüsselung kommen als Tabelle „Messung“ in `docs/mobile.md` unter „Large vaults“, mit Commit, Datum und Emulator. Liegen sie mehr als 20 % neben 305 MB bzw. 82 s und 148 s, steht das im Bericht.
- [ ] **Step 7: Doku und Commit.** Ein Absatz „Speed of a large vault“ in `apps/mobile/e2e/README.md` (Voraussetzungen, Befehle). Format und Lint für die geänderten Dateien. Commit: `measure the time and memory of a large vault in a release build`.

### Task 2: Aufrufe über die Brücke bündeln

**Files:**

- Modify: `crates/core-native/src/dispatch.rs` (`answer`), `crates/core-native/src/lib.rs` (Doku)
- Test: `crates/core-native/tests/dispatch.rs`
- Modify: `apps/mobile/src/lib/nativeCrypto.ts`
- Test: `apps/mobile/src/lib/nativeCrypto.test.ts`, neu `apps/mobile/src/lib/nativeLoad.test.ts`

**Interfaces:**

- Consumes: `perf.call`, Bridge-Zähler aus T1 (bleiben, ein `batch` zählt als ein `bridge.n`, jeder Teilaufruf als ein `calls[type]`).
- Produces (Wire): Anfrage `{"type":"batch","args":[[{"type":"<t>","args":[…]}, …]]}`. Antwort `{"result":[<Teilantwort>, …]}` in derselben Reihenfolge. Jede Teilantwort hat genau die Form einer Einzelantwort: `{}`, `{"result":…}`, `{"bytes":…}` oder `{"error":"<code>"}`. Ein `batch` in einem `batch` ergibt die Teilantwort `{"error":"INVALID_REQUEST"}`. Fehlt die Liste oder ist sie keine Liste, lautet die Antwort `{"error":"INVALID_REQUEST"}`.
- Produces (JS): `createNativeBackend()` behält seine Signatur. `export const BATCH_MAX = 500`.

- [ ] **Step 1: Rust-Tests schreiben** in `tests/dispatch.rs`:
    - `batch_answers_each_request_in_order`: Ein Bündel aus `generateVaultKey`, `sealItemKey`/`openItemKey` und `sealItem`/`openItem` (mit Handles aus vorherigen Einzelaufrufen) ergibt dieselben Teilantworten wie die Einzelaufrufe; Handles werden je Aufruf neu vergeben.
    - `a_failing_request_in_a_batch_fails_alone`: Das mittlere von drei `openItem` hat einen kaputten Umschlag. Ergebnis: `[{"result":…}, {"error":"DECRYPT_FAILED"}, {"result":…}]`.
    - `a_batch_inside_a_batch_is_refused`
    - `a_batch_without_a_list_is_invalid`
- [ ] **Step 2: Rot prüfen.** `cargo test -p wirevault-core-native --test dispatch` über heavy → FAIL.
- [ ] **Step 3: `batch` in `answer` umsetzen.** Jede Teilanfrage geht durch dasselbe `handle(ty, args)` wie eine Einzelanfrage. Ihre Argumente und ihre Antwortbäume werden wie heute mit `wipe` überschrieben. Die Teilantworten entstehen über dieselbe Zuordnung `Out` → Map, die `answer` heute nutzt; dafür wird diese Zuordnung in eine kleine Funktion gezogen, kein zweiter Weg.
- [ ] **Step 4: Grün prüfen** wie Step 2 → PASS, dazu die ganze core-native-Suite.
- [ ] **Step 5: JS-Tests schreiben** in `nativeCrypto.test.ts`, mit gemocktem `dispatch`:
    - `requests of one turn go as one batch`: 3 Aufrufe ohne `await` dazwischen ergeben genau einen `dispatch` mit `type: 'batch'` und 3 Teilanfragen; jede Promise bekommt ihre Teilantwort, eine `bytes`-Teilantwort wieder als `Uint8Array`.
    - `a lone request goes as it is`: Ein einzelner Aufruf geht ohne `batch`.
    - `one error rejects only its request`: Die Teilantwort `{"error":"DECRYPT_FAILED"}` lehnt nur diese Promise mit `Error('DECRYPT_FAILED')` ab.
    - `a failed batch rejects all of it`: Die Antwort `{"error":"INTERNAL"}` lehnt alle Promises des Bündels ab.
    - `more than BATCH_MAX go in several batches, in order`: 1 201 Aufrufe ergeben 3 `dispatch`-Aufrufe mit 500, 500 und 201 Teilanfragen in Aufrufreihenfolge.
    - `a stream push waits for what was asked before it`: `openItem`, dann `fileWriterPush`. Der `dispatch` mit dem Bündel wird vor `dispatchStream` aufgerufen (Aufrufreihenfolge der Mocks).
- [ ] **Step 6: Lade-Test schreiben** in `nativeLoad.test.ts`. Der echte Items-Store aus `@wirevault/client` läuft mit dem Mobile-Backend, und die gemockte Brücke beantwortet die Anfragen über core-wasm im Prozess, so wie `nativeParity.test.ts` die Anfragen beantwortet. Bei 1 000 Einträgen (einer mit kaputtem Umschlag) gilt:
    - Alle bis auf einen sind in `items`, einer ist in `unreadable`.
    - Die Zahl der `dispatch`-Aufrufe liegt unter 30.
    - Wird während des Ladens gesperrt (`epoch`), ist danach `items` leer, und jedes vergebene Handle wurde mit `release` freigegeben (Zähler im Mock).
- [ ] **Step 7: Rot prüfen.** `npx vitest run src/lib/nativeCrypto.test.ts src/lib/nativeLoad.test.ts --maxWorkers=2` über heavy → FAIL.
- [ ] **Step 8: Bündeln in `createNativeBackend` umsetzen.**
    - Ein JSON-Aufruf kommt in eine Warteschlange. Der erste in einer leeren Warteschlange plant das Leeren mit `setTimeout(flush, 0)`, nicht mit einer Microtask: Die Fortsetzungen eines beantworteten Bündels laufen durch mehrere `await`-Stufen und sollen alle im nächsten Bündel landen.
    - `flush` schickt die Warteschlange in Stücken von höchstens `BATCH_MAX`. Ein Stück mit nur einem Aufruf geht als Einzelanfrage.
    - Ein Stream-Push leert die Warteschlange zuerst synchron und ruft danach `dispatchStream` auf.
    - Die Teilantworten gehen einzeln durch dieselbe Auswertung wie heute (`result`, `bytes` mit `decode`, `error`).
- [ ] **Step 9: Grün prüfen** wie Step 7 → PASS, dazu die ganze Mobile-vitest-Suite und `nativeParity.test.ts`.
- [ ] **Step 10: Messen** wie T1 Step 6. Die Mediane kommen in den Bericht, die Tabelle in `docs/mobile.md` bekommt eine Zeile „nach T2“.
- [ ] **Step 11: Doku und Commit.** Kopfkommentar von `nativeCrypto.ts` und Crate-Doku um `batch` ergänzen. Commit: `send the core requests of one turn as one batch over the native bridge`.

### Task 3: Offline-Kopie nach der Antwort schreiben

**Skip-Bedingung:** Zeigt die Messung nach T2 für `copy-write` plus den Teil von `sync`, der auf die Kopie wartet, in beiden Szenarien zusammen unter 1 s, entfällt T3. Das kommt als Ruling ins Ledger, mit den Zahlen.

**Files:**

- Modify: `packages/client/src/lib/offlineCache.ts`
- Test: `packages/client/src/lib/offlineCache.test.ts`

**Interfaces:**

- Consumes: `KeptStore` unverändert.
- Produces: `createOfflineCache(...)` mit unveränderter Signatur und Rückgabe; zusätzlich `settled(): Promise<void>`, das wartet, bis alle angestoßenen Schreibvorgänge der Kopie fertig sind (für Tests und für `drop`).

- [ ] **Step 1: Tests schreiben:**
    - `a read answers before its copy is written`: `setValue` hängt an einer offenen Promise, und `cachedFetch` für `/api/v1/sync` löst trotzdem auf. Nach `settled()` enthält die Kopie den Body.
    - `copies are written in the order of their answers`: zwei Syncs nacheinander mit verschiedenen Bodies; am Ende steht der zweite in der Kopie.
    - `a write after an ended session writes nothing`: `drop()`, während der Schreibvorgang einer Sync wartet; nach `settled()` ist die Kopie leer. Für eine 401 gilt dasselbe.
    - `a write marks the copy stale before the next read`: POST, dann sofort GET `/api/v1/sync` mit erreichbarem Server. Der GET fragt den Server, auch wenn das Schreiben noch läuft.
    - Ein Fehler in `setValue` erscheint nicht als unbehandelte Ablehnung und blockiert spätere Schreibvorgänge nicht.
- [ ] **Step 2: Rot prüfen.** `npx vitest run packages/client/src/lib/offlineCache.test.ts --maxWorkers=2` über heavy → FAIL.
- [ ] **Step 3: Umsetzen.** Alle Schreibvorgänge der Kopie laufen über eine Kette (`let writing = Promise.resolve()`). Jeder Schritt liest den aktuellen Wert, prüft `began === ended` erst beim Ausführen, schreibt und fängt seinen Fehler selbst. `viaCopy` hängt den Schreibvorgang eines erfolgreichen GET an die Kette und gibt die Antwort sofort zurück. Ein Schreiben vor einem POST (Kopie veraltet) wird weiter abgewartet, weil der nächste Lesevorgang es sehen muss. `drop` wartet nicht auf die Kette; es erhöht `ended` und löscht die Kopie, und spätere Schritte schreiben dann nichts mehr.
- [ ] **Step 4: Grün prüfen** wie Step 2 → PASS, dazu die Client-Suite, die Mobile-Suite (`offline.test.ts`) und die Desktop-Unit-Tests (`apps/desktop/src/offline*`).
- [ ] **Step 5: Messen** wie T1 Step 6, als Zeile „nach T3“.
- [ ] **Step 6: Commit:** `write the offline copy after the answer, in order`.

### Task 4: Entschlüsselte Einträge nicht tief reaktiv

**Skip-Bedingung:** Liegt nach T2 und T3 der PSS-Median in beiden Szenarien unter 280 MB, entfällt T4. Das kommt als Ruling ins Ledger, mit den Zahlen.

**Files:**

- Modify: `packages/client/src/stores/items.ts` (jede Stelle, die einen `DecryptedItem` in `items` oder `next.items` legt)
- Test: `packages/client/src/stores/items.test.ts`, `apps/mobile/src/lib/storeBridge.test.ts`
- Modify: `apps/mobile/src/lib/storeBridge.ts` (nur Kommentar zu `useStoreVersion`, wenn er nicht mehr stimmt)

**Interfaces:**

- Produces: Jeder Wert in `useItemsStore().items` ist `markRaw` (`isReactive(v) === false`, `isProxy(v) === false`). Die Map selbst bleibt reaktiv. Einträge werden nur ersetzt, nie verändert.

- [ ] **Step 1: Tests schreiben** in `items.test.ts`: nach `load()`, nach dem Speichern eines Eintrags, nach Löschen und Wiederherstellen, nach einem Konflikt-Merge und nach einer Rotation (`rekey` mit wartender Änderung) ist der betroffene Wert in `items` nicht reaktiv. Ein `watch(() => store.items.get(id))` feuert bei jeder dieser Änderungen. In `storeBridge.test.ts`: `useStoreVersion(store, selectLists)` erhöht sich beim Speichern eines Eintrags genau einmal pro Änderung und durchläuft keinen Eintrag mehr (Zähler über einen Getter auf einem Testeintrag, der beim Durchlauf nicht gelesen wird).
- [ ] **Step 2: Rot prüfen.** `npx vitest run packages/client/src/stores/items.test.ts apps/mobile/src/lib/storeBridge.test.ts --maxWorkers=2` über heavy → FAIL.
- [ ] **Step 3: Umsetzen.** `toDecrypted` gibt `markRaw(...)` zurück. Jede andere Stelle, die einen Eintrag als Kopie neu baut (z. B. `{ ...shown, item }` in `rekey`), geht ebenfalls über `markRaw`, denn eine Kopie mit Spread übernimmt das Flag nicht. Vorher prüfen, dass keine Stelle in `apps/web`, `apps/desktop`, `apps/extension`, `apps/mobile` und `packages/ui` einen Eintrag aus dem Store direkt als Formularzustand bindet oder verändert. Gibt es eine, kopiert sie zuerst (`structuredClone`), und ein Test zeigt die Bearbeitung.
- [ ] **Step 4: Grün prüfen** wie Step 2 → PASS, dazu die Suiten von Client, UI, Web, Desktop, Extension und Mobile.
- [ ] **Step 5: Messen** wie T1 Step 6, als Zeile „nach T4“.
- [ ] **Step 6: Commit:** `keep opened items raw in the store, they are replaced, never changed`.

### Task 5: Abschluss, Doku und Gesamtlauf

**Files:**

- Modify: `docs/mobile.md` („Large vaults“, Merkliste, „Before a release“), `BAUPLAN.md` („Aufräumen nach Phase 8“ → neuer Abschnitt „Mobile-Leistung“ mit Stand, Version 0.28), `CHANGELOG.md`, `docs/releasing.md` (Handtest „Large vault in a release build“ bleibt, mit den neuen Zahlen)

- [ ] **Step 1: Endmessung.** Release-Build vom Branch-Stand, `large-vault.sh first 3` und `later 3`.
- [ ] **Step 2: Doku.**
    - „Large vaults“ in `docs/mobile.md` mit Messtabelle (Ausgang, nach T2, T3, T4, Ende) und den gemessenen statt gelesenen Ursachen.
    - Ist das Ziel erreicht, fliegt die Zeile „Große Tresore“ aus der Merkliste. Sonst bleibt sie mit den neuen Zahlen und der größten verbleibenden Zeile der Aufschlüsselung.
    - BAUPLAN und CHANGELOG nachziehen.
- [ ] **Step 3: Ziel verfehlt:** keine weiteren Optimierungen über diesen Plan hinaus. Im Bericht stehen die Zahlen, die größte verbleibende Zeile der Aufschlüsselung und ein Vorschlag für den nächsten Schritt; Ruling im Ledger.
- [ ] **Step 4: Gesamtlauf über heavy, nacheinander:**
    1. core-native-Tests;
    2. Root `npm test`;
    3. Typecheck, Format und Lint (der Root-Lint im großen Container);
    4. Mobile-vitest;
    5. falls T3 oder T4 gelaufen sind: Haupt-E2E (Chromium und Firefox);
    6. falls T3 gelaufen ist: Desktop-E2E;
    7. Debug-Build und Maestro 1 bis 10 auf dem Emulator (mit Kaltstart wie in Aufräumen 2).
- [ ] **Step 5: Commit:** `document the speed of a large vault after the native batching`.
