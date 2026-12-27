# CI optimieren Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `ci.yml` erreicht dasselbe Ergebnis in deutlich kürzerer Zeit: keine unnötigen Ketten, die E2E auf parallele Jobs verteilt, je Änderung nur die betroffenen Jobs. Dazu kommen die Prüfungen, die heute fehlen: WireCloud-E2E und Mobile-Typecheck/vitest.

**Architecture:** Der kritische Pfad heute ist `rust` → `wasm` → `e2e`, und darin laufen Builds, Web-E2E (19 Dateien × 2 Browser, ein Worker) und Extension-E2E nacheinander. Neu:

- `wasm` startet sofort.
- Ein `e2e-build`-Job baut Web, Server, CLI und Extension einmal und gibt sie als Artefakt weiter.
- Die Web-E2E laufen in 4 Shards mit je eigener MariaDB.
- Extension- und WireCloud-E2E laufen als eigene Jobs.
- Der `node`-Job wird aufgeteilt.
- Ein getestetes Skript `scripts/ci-changes.mjs` entscheidet je Bereich, ob seine Jobs laufen.

**Tech Stack:** GitHub Actions, Playwright (`--shard`), Node 26 (`node --test`), actionlint (nur als Docker-Image zum Prüfen, keine Projekt-Abhängigkeit).

**Spec:** Wunsch des Nutzers vom 2026-12-27: „die CI vernünftig optimieren ohne Mobile-Build; E2E und anderes auf mehrere Jobs aufteilen, damit es schneller geht“. Dazu die Antworten:

- nur lokal prüfen, `if: !private` bleibt;
- Mobile-Typecheck und vitest ja, aber ohne Build;
- autonom umsetzen, danach mergen und pushen.

## Global Constraints

- Jeder Job behält `if: ${{ !github.event.repository.private }}` (zusätzliche Bedingungen werden mit `&&` angehängt). Das Repo bleibt privat, auf GitHub läuft nichts.
- `release.yml` ruft `ci.yml` per `workflow_call` als `checks` auf. Bei einem Tag läuft **jeder** Job, nichts wird gefiltert oder abgebrochen. `release.yml` selbst wird nicht geändert, außer ein Job-Name in `needs` zwingt dazu.
- Actions bleiben per Commit-SHA mit Versionskommentar gepinnt wie bisher. Neue Actions nur, wenn eine vorhandene es nicht kann.
- `permissions: contents: read` bleibt.
- Keine neuen npm- oder Cargo-Abhängigkeiten. actionlint läuft nur lokal als `rhysd/actionlint:1.7.7` per `docker run`.
- Lokal bleibt `workers: 1` in allen Playwright-Configs. Parallelität in der CI kommt nur über Shards und Jobs, jeder mit eigener Datenbank.
- Die E2E-Datenbank heißt weiter `wirevault_e2e` (`assertE2eDatabase` verlangt `_e2e`).
- Docker-only. Schwere Schritte (Playwright, Cargo, voller Lint) laufen über `/home/wiifree/Projects/WireCore/Intern/WireVault/WireVault/.superpowers/sdd/heavy`, strikt nacheinander.
- Prettier, LF, englische Kommentare und Doku, `git commit -s` mit kurzen englischen Sätzen ohne Attribution.
- Gearbeitet wird auf dem Branch `ci-optimieren` im Haupt-Checkout, weil `wirevault_dev` und `wirevault_e2e` ihn als `/workspace` mounten.

## Review Focus

1. **Zustand über Dateigrenzen:** Eine Web-Spec, die Daten einer früheren Datei braucht, startet im Shard auf leerer Datenbank und scheitert. T2 lässt alle 4 Shards lokal nacheinander laufen, jeden auf frischer Datenbank.
2. **Filter überspringt Betroffenes:** Eine Änderung in `packages/` oder `crates/core*` muss alle Clients prüfen, eine an `.github/workflows/` oder an den Lockfiles alles. Das sichern Tests in `scripts/ci-changes.test.mjs` (T3).
3. **Artefakt unvollständig:** Das CLI-Binary verliert beim Upload das Ausführungsrecht, oder ein Ausgabeordner fehlt (z. B. das Send-Bundle aus `vite build --mode send`). T2 listet die Ordner aus einem echten Build und setzt `chmod +x`.
4. **Abbruch trifft den Release:** `concurrency` darf den CI-Lauf innerhalb eines Releases nie abbrechen und nicht mit der Gruppe `release` kollidieren (T1).
5. **Tag prüft alles:** Bei `GITHUB_REF_TYPE=tag` oder unbekannter Basis sind alle Bereiche `true` (Test in T3).

---

### Task 1: Ketten lösen, `node`-Job teilen, Mobile-Job, `concurrency`

**Files:**

- Modify: `.github/workflows/ci.yml`

**Interfaces:**

- Produces: die Job-IDs `lint`, `server`, `audit`, `rust`, `wasm`, `mobile` (T2 und T3 hängen Bedingungen daran). `wasm` lädt weiter das Artefakt `core-wasm-pkg` hoch.

- [ ] **Step 1: Baseline prüfen.** `docker run --rm -v "$PWD":/repo -w /repo rhysd/actionlint:1.7.7` auf dem unveränderten Stand. Expected: Exit 0. Findet actionlint schon vorher etwas, dann im Bericht notieren und mit beheben.
- [ ] **Step 2: `wasm` ohne `needs: rust`.** `wasm` baut core-wasm selbst (eigener `rust-cache`) und hängt nicht an Clippy, Tests und Audit des `rust`-Jobs.
- [ ] **Step 3: `node` in drei Jobs teilen:**
    - `lint`: `npm ci`, `npm run lint`, `npm run format:check`.
    - `server`: MariaDB-Service wie bisher, `npm ci`, `typecheck` und `test` von `@wirevault/server`, dazu `test:int` mit `TEST_DATABASE_URL` wie bisher.
    - `audit`: ohne `npm ci`, nur `npm audit --omit=dev --audit-level=high`. npm prüft dabei `package-lock.json`, die Workspace-`package.json`s liegen im Checkout. Lokal gegenprüfen in einer frischen Kopie ohne `node_modules` (`git worktree add` in den Scratchpad, dort `npm audit …` im Container). Verlangt npm dort doch installierte Pakete, bleibt `npm ci` davor; das steht dann im Bericht.

    Die Schritte und Werte übernimmst du unverändert aus dem alten `node`-Job.

- [ ] **Step 4: Job `mobile`.** `needs: wasm`, lädt `core-wasm-pkg` nach `packages/core-wasm/pkg` (`nativeLoad.test.ts` lädt `core_bg.wasm`), dann `npm ci`, `npm run typecheck -w @wirevault/mobile` und `npm test -w @wirevault/mobile`. Kein `expo export`, kein Gradle.
- [ ] **Step 5: `concurrency` auf Workflow-Ebene in `ci.yml`:**
    ```yaml
    concurrency:
        group: ci-${{ github.event_name }}-${{ github.ref }}
        cancel-in-progress: ${{ github.ref_type != 'tag' }}
    ```
    Ein Kommentar erklärt den Grund in einer Zeile: Ein neuer Push bricht den alten Lauf desselben Branches ab, ein Release (Tag, Aufruf aus `release.yml` mit der Gruppe `release`) wird nie abgebrochen. Prüfe gegen die GitHub-Doku zu `concurrency` in Reusable Workflows, dass sich die Gruppe nicht mit der des Aufrufers verklemmt. Falls doch, gilt die `concurrency` nur für `push` und `pull_request`: Die Gruppe bekommt bei `workflow_call` einen eindeutigen Wert wie `github.run_id`.
- [ ] **Step 6: Prüfen.**
    - `docker run --rm -v "$PWD":/repo -w /repo rhysd/actionlint:1.7.7` → Exit 0.
    - `npx prettier --check .github/workflows/ci.yml` im Container → ok.
    - Mobile-Job lokal nachstellen: `heavy docker compose exec -T wirevault_mobile_dev sh -c 'cd /workspace && npm run typecheck -w @wirevault/mobile && npm test -w @wirevault/mobile'` → grün. Läuft der Container nicht, nimmst du `wirevault_dev`.
- [ ] **Step 7: Commit.** `git commit -s -m "start the wasm job at once, split the node job and check the mobile app in ci"`

### Task 2: E2E auf Build-Job, 4 Web-Shards und eigene Suite-Jobs verteilen

**Files:**

- Modify: `.github/workflows/ci.yml`
- Modify: `docs/releasing.md` (Abschnitt um Zeile 130, „The web E2E job in `ci.yml` builds the CLI itself“)

**Interfaces:**

- Consumes: `wasm` mit dem Artefakt `core-wasm-pkg` (T1).
- Produces: die Job-IDs `e2e-build` (Artefakt `e2e-build`), `e2e-web` (Matrix `shard: [1, 2, 3, 4]`), `e2e-extension`, `e2e-wirecloud`. T3 hängt Bedingungen daran.

- [ ] **Step 1: Shards lokal prüfen (failing first).** Im Container `wirevault_e2e`:
    - `npx -w @wirevault/web playwright test --list` einmal ohne Shard;
    - dann `--list --shard=N/4` für N = 1 bis 4.

    Expected: Jeder Test der vollen Liste steht in genau einem Shard. Alle 4 Shards nacheinander laufen lassen (`playwright test --shard=N/4`, jeder Lauf leert die Datenbank über `suiteServer.ts`). Expected: alle grün. Scheitert ein Shard nur im Shard, liegt Zustand über Dateigrenzen vor (Review Focus 1). Dann die betroffene Spec so ändern, dass sie ihre Daten selbst anlegt, mit eigenem Commit.

- [ ] **Step 2: Job `e2e-build`.** `needs: wasm`. Er baut:
    - `npm run build -w @wirevault/web`;
    - `npm run build -w @wirevault/server`;
    - `cargo build --release --locked -p wirevault-cli` mit `rust-cache`;
    - `npm run build:e2e -w @wirevault/extension`. Heute steht hier `build`: Das ist ein Fehler, denn die Extension-Specs verlangen das e2e-Build (`apps/extension/e2e/connect.spec.ts`).

    Er lädt ein Artefakt `e2e-build` hoch (`retention-days: 1`) mit jedem Ordner, den diese Builds schreiben. Ermittle sie nach einem echten Build mit `git status --ignored --short`. Erwartet sind mindestens `apps/web/dist`, die Ausgabe von `--mode send`, `apps/server/dist`, `target/release/wirevault` und `apps/extension/.output/chrome-mv3`. Die Liste kommt in einen Kommentar über dem Upload.

- [ ] **Step 3: Job `e2e-web`.**
    - `needs: [wasm, e2e-build]`, Matrix `shard: [1, 2, 3, 4]` mit `fail-fast: false`.
    - Pro Shard ein eigener MariaDB-Service wie heute.
    - Er lädt `core-wasm-pkg` und `e2e-build` herunter, dann `chmod +x target/release/wirevault` (Review Focus 3) und `npm ci`.
    - Browser: `actions/cache` auf `~/.cache/ms-playwright` mit Schlüssel aus `hashFiles('package-lock.json')`. `npx playwright install chromium firefox` nur bei Cache-Miss, `npx playwright install-deps chromium firefox` immer.
    - Dann `npx -w @wirevault/web playwright test --shard=${{ matrix.shard }}/4` mit `DATABASE_URL` wie heute.
    - Bei Fehler das Ergebnis als Artefakt `playwright-web-${{ matrix.shard }}`.
- [ ] **Step 4: Job `e2e-extension`.**
    - Gleicher Aufbau, nur Chromium.
    - Ausführung: `npx -w @wirevault/extension playwright test`, danach `npx -w @wirevault/extension playwright test -c playwright.wirecloud.config.ts`.
    - Bei Fehler das Ergebnis als Artefakt `playwright-extension`.
- [ ] **Step 5: Job `e2e-wirecloud`.**
    - Gleicher Aufbau, nur Chromium.
    - Ausführung: `npx -w @wirevault/web playwright test -c playwright.wirecloud.config.ts`. Der Fake-WireCloud startet die Config selbst.
- [ ] **Step 6: Alten Job `e2e` entfernen.** Die Doku in `docs/releasing.md` um Zeile 130 so ändern, dass `e2e-build` das CLI baut und die Web-Shards es nutzen.
- [ ] **Step 7: Prüfen.**
    - actionlint → Exit 0; Prettier auf den geänderten Dateien → ok.
    - Mit dem Heavy-Wrapper nacheinander, wie in `docs/releasing.md` bzw. im lokalen Prüfskript beschrieben:
        - `npm run build:e2e -w @wirevault/extension`, danach Extension-E2E und Extension-WireCloud-E2E;
        - Web-WireCloud-E2E.

        Expected: alle grün.
- [ ] **Step 8: Commit.** `git commit -s -m "build the e2e inputs once and run the web e2e in four shards next to the extension and wirecloud suites"`

### Task 3: Nur betroffene Jobs laufen lassen, Doku und Version

**Files:**

- Create: `scripts/ci-changes.mjs`
- Test: `scripts/ci-changes.test.mjs`
- Modify: `.github/workflows/ci.yml` (Job `changes` und die Bedingungen der Jobs; die `shortcut:`-Zeile 3 entfällt)
- Modify: `BAUPLAN.md` (11.2, Statuszeile v0.29), `CHANGELOG.md`

**Interfaces:**

- Consumes: die Job-IDs aus T1 und T2.
- Produces:
    - `export function areas(files: string[], { all }: { all: boolean }): { rust: boolean, server: boolean, web: boolean, extension: boolean, desktop: boolean, mobile: boolean, image: boolean }`.
    - Aufgerufen als Skript (`node scripts/ci-changes.mjs`): liest `BASE` und `GITHUB_REF_TYPE` aus der Umgebung, macht `git diff --name-only "$BASE" HEAD` und schreibt je Bereich `name=true|false` nach `$GITHUB_OUTPUT` und auf stdout. `all` ist wahr bei einem Tag, bei leerer `BASE` und wenn `git cat-file -e "$BASE^{commit}"` scheitert.

- [ ] **Step 1: Failing test.** In `scripts/ci-changes.test.mjs` (läuft im Job `version` über `node --test scripts/*.test.mjs` mit):
    ```js
    test('docs only touches no area', () => {
    	assert.deepEqual(
    		Object.values(
    			areas(['docs/mobile.md', 'README.md'], { all: false })
    		),
    		Array(7).fill(false)
    	);
    });
    test('all, a workflow or a lockfile turns on every area', () => {
    	for (const [files, all] of [
    		[[], true],
    		[['.github/workflows/ci.yml'], false],
    		[['package-lock.json'], false],
    		[['Cargo.lock'], false],
    		[['rust-toolchain.toml'], false],
    		[['scripts/ci-changes.mjs'], false],
    	])
    		assert.ok(Object.values(areas(files, { all })).every(Boolean));
    });
    test('the core reaches every client', () => {
    	const a = areas(['crates/core/src/lib.rs'], { all: false });
    	assert.ok(
    		a.rust && a.web && a.extension && a.desktop && a.mobile && a.image
    	);
    });
    test('shared packages reach every client but not rust', () => {
    	const a = areas(['packages/client/src/stores/items.ts'], {
    		all: false,
    	});
    	assert.ok(
    		a.web &&
    			a.extension &&
    			a.desktop &&
    			a.mobile &&
    			a.image &&
    			a.server &&
    			!a.rust
    	);
    });
    test('the mobile app alone', () => {
    	assert.deepEqual(
    		areas(['apps/mobile/src/lib/perf.ts'], { all: false }),
    		{
    			rust: false,
    			server: false,
    			web: false,
    			extension: false,
    			desktop: false,
    			mobile: true,
    			image: false,
    		}
    	);
    });
    test('the server reaches its e2e users and the image', () => {
    	const a = areas(['apps/server/src/app.ts'], { all: false });
    	assert.ok(
    		a.server &&
    			a.web &&
    			a.extension &&
    			a.image &&
    			!a.mobile &&
    			!a.desktop &&
    			!a.rust
    	);
    });
    ```
    Run: `docker compose exec -T wirevault_dev sh -c 'cd /workspace && node --test scripts/ci-changes.test.mjs'` → FAIL (Modul fehlt).
- [ ] **Step 2: `scripts/ci-changes.mjs` implementieren.** Je Bereich eine Liste von Pfad-Präfixen bzw. Mustern:

    | Bereich       | Muster                                                                                                                                                                                                   |
    | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | alle Bereiche | `.github/workflows/`, `package.json`, `package-lock.json`, `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, `scripts/ci-changes.mjs`                                                                   |
    | `rust`        | `crates/`, `scripts/cli-tls-check.sh`                                                                                                                                                                    |
    | `server`      | `apps/server/`, `packages/`                                                                                                                                                                              |
    | `web`         | `apps/web/`, `apps/server/`, `packages/`, `crates/core/`, `crates/core-wasm/`, `crates/cli/`, `scripts/build-wasm.sh`                                                                                    |
    | `extension`   | `apps/extension/`, `apps/web/`, `apps/server/`, `packages/`, `crates/core/`, `crates/core-wasm/`, `scripts/build-wasm.sh`                                                                                |
    | `desktop`     | das heutige Muster aus `changes`                                                                                                                                                                         |
    | `mobile`      | `apps/mobile/`, `packages/`, `crates/core/`, `crates/core-wasm/`, `crates/core-native/`, `scripts/build-wasm.sh`                                                                                         |
    | `image`       | `apps/server/`, `apps/web/`, `packages/`, `crates/core/`, `crates/core-wasm/`, `.docker/`, `.dockerignore`, `scripts/smoke-image.sh` und jede Datei, die `smoke-image.sh` liest (z. B. ein Compose-File) |

    Ein Kommentar sagt, dass im Zweifel ein Bereich mehr läuft.

- [ ] **Step 3: Test grün.** Gleicher Befehl → PASS.
- [ ] **Step 4: Job `changes` auf das Skript umstellen und Bedingungen setzen.** `changes` gibt die 7 Bereiche als Outputs aus. Danach:

    | Job                          | Läuft wenn                                          |
    | ---------------------------- | --------------------------------------------------- |
    | `version`, `lint`, `audit`   | immer                                               |
    | `rust`, `cli-windows`        | `rust`                                              |
    | `server`                     | `server`                                            |
    | `wasm`                       | `web` \|\| `extension` \|\| `desktop` \|\| `mobile` |
    | `e2e-build`                  | `web` \|\| `extension`                              |
    | `e2e-web`, `e2e-wirecloud`   | `web`                                               |
    | `e2e-extension`, `extension` | `extension`                                         |
    | `desktop`, `desktop-build`   | `desktop`                                           |
    | `mobile`                     | `mobile`                                            |
    | `image`                      | `image`                                             |

    Jede dieser Bedingungen steht mit `&&` hinter `!github.event.repository.private`. Jobs, die von einem übersprungenen Job abhängen, bekommen keine `always()`-Tricks: Sie laufen nur, wenn ihr Bereich aktiv ist, und der ist dann auch für ihre Vorgänger aktiv.

    Die `shortcut:`-Zeile oben in `ci.yml` entfällt; der Kopfkommentar beschreibt die Filter in einem Satz.

- [ ] **Step 5: Doku und Version.**
    - In `BAUPLAN.md` 11.2 kommt die neue Job-Aufteilung mit Shards, Build-Job, Filtern und Mobile-Job kurz in die `ci.yml`-Liste.
    - Die Statuszeile steigt auf v0.29 mit einem Satz zum Stand.
    - In `CHANGELOG.md` ein Abschnitt im Stil der vorherigen Einträge.
    - In `docs/releasing.md` den Satz um Zeile 507 („Desktop and CI jobs that never ran“) um die neuen Jobs ergänzen: Sie liefen nie auf GitHub, nur lokal nachgestellt.
- [ ] **Step 6: Prüfen.**
    - actionlint → Exit 0.
    - `node --test scripts/*.test.mjs` → PASS.
    - `npm run format:check` → ok.
    - Voller Lint in `wirevault_dev` (über `heavy`, `NODE_OPTIONS=--max-old-space-size=4096`) → 0 Fehler.
    - `node scripts/ci-changes.mjs` lokal mit `BASE=$(git rev-parse main)` auf dem Branch. Expected: die Bereiche der Branch-Änderungen, also alles wegen `.github/workflows/`.
- [ ] **Step 7: Commit.** `git commit -s -m "run only the ci jobs a change can affect and document the new jobs"`
