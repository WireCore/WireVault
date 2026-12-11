# WireVault Phase 2d (Eigene Typen, Collections, Sitzungen, Export) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nutzer und Orgs legen eigene Eintragstypen (Vorlagen) an (D26, 8.1). Einträge lassen sich über Vaults hinweg in persönlichen und Org-Collections gruppieren (D31, 8.2). Jeder Nutzer sieht seine Sitzungen und meldet einzelne ab (8.2 „Geräte- und Session-Übersicht“). Der Export bekommt eine Vault-Auswahl und eine Org-Richtlinie, die den Export von Org-Vaults sperrt.

**Architecture:**

- **Datenvault:** Vorlagen und Collection-Definitionen liegen als Einträge in einem versteckten **Datenvault**, eines pro Nutzer und eines pro Org.
    - Das Datenvault ist ein normales `Vault` mit `dataFor` (Nutzer- oder Org-ID). Sync, Konflikte (`If-Match`), Verlauf, Rotation und „Nach Austritt ändern“ funktionieren damit ohne neuen Code.
    - Das Org-Datenvault ist für das Team „Alle Mitglieder“ freigegeben (Rolle `manage`, damit jeder geöffnete Client es rotieren kann). Schreiben dürfen dort nur Owner und Admins; das prüft der Server.
    - Es gibt nie einen Org-Key-Grant (D36 spielt keine Rolle). Owner und Admins sind Mitglieder von „Alle Mitglieder“. Service-Konten sind es nicht (2c2), sehen also keine Vorlagen.
    - Der Client legt ein Datenvault erst an, wenn es gebraucht wird (erste Vorlage oder Collection).
- **Vorlagen (eigene Typen):** Eine Vorlage ist ein Datensatz `{ kind: "template", … }`. Ein Eintrag mit eigenem Typ hat `type = "t:<ID des Vorlagen-Eintrags>"` und `templateVersion`.
    - Weich verbunden (8.1): Beim Öffnen gleicht der Client mit der aktuellen Vorlage ab (`reconcile`, im Kern). Neue Vorlagenfelder erscheinen leer oder mit Standardwert. Entfernte bleiben als eigene Felder. Nichts wird gelöscht.
    - Labels werden beim Anlegen in die Felder des Eintrags kopiert. Wer die Vorlage nicht lesen kann, sieht trotzdem beschriftete Felder.
    - Typ wechseln (8.1) übernimmt passende Felder, der Rest bleibt als eigene Felder.
- **Collections:** Eine Collection ist ein Datensatz `{ kind: "collection", name }` im Datenvault.
    - **Persönliche** Zuordnung: `collections: string[]` in `ItemUserMeta` (mit dem `user_data_key` verschlüsselt, nur der Nutzer sieht sie). Gilt für jeden Eintrag, den der Nutzer lesen kann.
    - **Org-Zuordnung:** neue Tabelle `ItemOrgMeta`, eine Zeile pro Eintrag eines Org-Vaults, versiegelt mit dem **Item Key** (neue AAD-Domain). Lesen kann sie, wer den Eintrag lesen kann; ändern, wer Schreibrecht am Vault hat. Die Revision des Eintrags ändert sich nicht. Die Rotation versiegelt sie mit dem neuen Item Key neu.
    - Collections haben keine eigenen Rechte (D31): Eine Collection zeigt nur Einträge, die der Nutzer ohnehin lesen kann.
- **Sitzungen:** eigene Routen statt better-auths `list-sessions`, denn die würde Sitzungs-Tokens an den Browser geben. Liste, einzelne abmelden, alle anderen abmelden.
- **Export:** Der Export (verschlüsselt und CSV) bekommt eine Vault-Auswahl.
    - Neue Org-Richtlinie `exportAllowed` (Standard an). Ist sie aus, lässt der Client die Org-Vaults dieser Org für Mitglieder ohne Owner- oder Admin-Rolle weg.
    - Das ist eine Sperre im Client, keine kryptografische (wer lesen kann, kann kopieren). So steht es auch in der Doku.
    - Datenvaults werden nie exportiert.

**Tech Stack:** wie 2c2. Kern Rust (`crates/core`, `crates/core-wasm`), Server Fastify + Prisma 7 + better-auth 1.7.30, Web Vue 3 + Pinia + WireLayer.

**Spec:**

- [BAUPLAN.md](../../../BAUPLAN.md) v0.17, vor allem:
    - 2: D26, D27, D31, D36
    - 7 (Datenmodell: `ItemTemplate`, `Collection`, `ItemUserMeta`, `ItemOrgMeta`, `Device`)
    - 8.1, 8.2, 12 Phase 2
- [2a-Plan](2026-12-09-phase-2a-organisationen.md), [2b-Plan](2026-12-10-phase-2b-teams-rotation.md), [2c-Plan](2026-12-10-phase-2c-account-recovery.md), [2c2-Plan](2026-12-10-phase-2c2-provisioner.md) mit ihren Global Constraints. Das Protokoll steht in [docs/CLIENT.md](../../CLIENT.md).
- Deine Antworten vom 2026-12-11:
    - Alles in einen Plan 2d.
    - Org-Export: Vault-Auswahl plus Org-Richtlinie. Owner und Admins exportieren Org-Vaults immer.
    - Org-Vorlagen und Org-Collections liegen in einem versteckten Org-Datenvault statt in eigenen Tabellen. Das ist eine Abweichung vom BAUPLAN-Datenmodell (7): `ItemTemplate` und `Collection` entfallen, `ItemOrgMeta` wird mit dem Item Key statt mit dem Team Key versiegelt.

**Nicht in 2d:**

- Eine `Device`-Tabelle mit Geräteschlüsseln: erst mit Desktop (Phase 4). 2d zeigt Sitzungen.
- Ein Audit-Eintrag für Exporte: Der Server sieht den Export nicht, und ein Client-Meldeweg wäre fälschbar.
- Vorlagen und Collections im Export und Import. Exportierte Einträge eigener Typen behalten ihre Feld-Labels.
- Mitgelieferte Typen der Stufe N (Server/Host, Datenbank, WLAN …), Icons über eine feste Liste hinaus, Vorlagen teilen oder kopieren zwischen Nutzer und Org.
- Admins sehen Sitzungen anderer Nutzer: nicht verlangt.
- Die Merklisten aus 2c und 2c2 (am Ende des Plans): keine Tasks.

## Global Constraints

Alle Global Constraints aus Phase 0 bis 2c2 gelten weiter: [Phase 0](2026-12-09-phase-0.md), [1a](2026-12-09-phase-1a-fundament.md), [1b](2026-12-09-phase-1b-vault-eintraege.md), [1c](2026-12-09-phase-1c-sicherheit-datenaustausch.md), [1d](2026-12-09-phase-1d-release-selfhosting.md), [2a](2026-12-09-phase-2a-organisationen.md), [2b](2026-12-10-phase-2b-teams-rotation.md), [2c](2026-12-10-phase-2c-account-recovery.md) und [2c2](2026-12-10-phase-2c2-provisioner.md), jeweils der Abschnitt „Global Constraints“.

Dazu gehören:

- Docker-only, Node 26, Prettier, LF, englische Kommentare und englische Doku im Repo (Ausnahme: `BAUPLAN.md` ist deutsch)
- Zero-Knowledge, Fehlercodes, `git commit -s` ohne Attribution-Zeilen, wenig RAM (Agents nacheinander, `CARGO_BUILD_JOBS=4`, vitest `--maxWorkers=2`, Playwright `workers: 1`, schwere Schritte nie gleichzeitig)
- **nie `vitest … -w`**
- Playwright und `prisma migrate reset` nie gegen die Dev-Datenbank
- Nichts veröffentlichen, nichts an `.github/workflows` ändern
- `crates/core` bleibt plattformneutral. Kernänderungen brauchen Testvektoren (`crates/core/tests/vectors`).
- `npm run format:check`, `npm run lint` und `npm run typecheck -w @wirevault/server` sowie `-w @wirevault/web` müssen grün sein.

Neu:

- **Datenmodell** (Migration `data_vaults`):
    - `Vault.dataFor String? @unique @db.VarChar(64)`: Nutzer-ID (privates Datenvault) oder Org-ID (Org-Datenvault). `null` ist ein normales Vault.
    - `ItemOrgMeta { itemId String @id @db.Char(36) (Relation zu Item, onDelete: Cascade), data String @db.Text, itemKeyVersion Int, revision Int @default(1), updatedAt DateTime @updatedAt }`
    - `OrgKey.exportAllowed Boolean @default(true)`
- **AAD-Domain:** `wirevault/item-org-meta/v1` mit `item_id` und `item_key_version`, aufgebaut wie `aad_item_blob` (gleiche Längenkodierung). Funktion `aad_item_org_meta(item_id: &str, item_key_version: u32) -> Vec<u8>` im Kern und in `core-wasm`. Ein Testvektor dafür kommt nach `crates/core/tests/vectors`.
- **Datensätze im Datenvault** (Klartext-JSON im verschlüsselten Item-Blob, `schemaVersion` 1, wie Einträge versiegelt):

    ```json
    { "kind": "collection", "name": "Kunde Müller" }
    ```

    ```json
    {
    	"kind": "template",
    	"name": "Router",
    	"icon": "server",
    	"version": 3,
    	"sections": [
    		{
    			"id": "main",
    			"label": null,
    			"fields": [
    				{
    					"id": "f1",
    					"type": "text",
    					"label": "Host",
    					"role": null,
    					"required": true,
    					"default": null,
    					"options": null
    				}
    			]
    		}
    	]
    }
    ```

    - Grenzen: `name` 1–100 Zeichen, `icon` 1–32 Zeichen aus `[a-z0-9-]`, höchstens 20 Abschnitte und 100 Felder, `label` 1–200 Zeichen (Abschnitts-Label optional), `options` nur bei `select` (1–50 Einträge, je 1–200 Zeichen).
    - `type` aus `TEMPLATE_FIELD_TYPES` = die 15 Typen von `FIELD_TYPES` in `apps/web/src/components/vault/editorModel.ts` (`text`, `concealed`, `url`, `email`, `phone`, `number`, `multiline`, `totp`, `reference`, `date`, `monthYear`, `boolean`, `select`, `address`, `sshKey`).
    - `role` nur `username` (bei `text`, `email`) oder `password` (bei `concealed`).
    - `default` nur bei `text`, `url`, `email`, `phone`, `number`, `multiline`, `select` (String, bei `select` einer der `options`) und `boolean` (bool), sonst `null`.
    - Abschnitts- und Feld-IDs sind eindeutig, 1–64 Zeichen. `version` ≥ 1 und steigt bei jeder Änderung um 1.
    - Unbekannte Schlüssel späterer Clients bleiben erhalten (wie beim Eintrag, `extra`).

- **Eigener Typ eines Eintrags:** `type = "t:" + <Item-ID des Vorlagen-Datensatzes>`, `templateVersion = version`. Felder aus der Vorlage tragen die Feld-ID und das Label der Vorlage.
- **Fehlercodes:**

    | Code      | Status | Bedeutung                                                                                                        |
    | --------- | ------ | ---------------------------------------------------------------------------------------------------------------- |
    | `DV-EX`   | 409    | Für diesen Nutzer bzw. diese Org gibt es schon ein Datenvault.                                                   |
    | `DV-OP`   | 403    | Die Operation ist an einem Datenvault nicht erlaubt (löschen, Grant ändern außer dem Team-Grant, Org-Key-Grant). |
    | `DV-ROLE` | 403    | Nur Owner und Admins schreiben ins Org-Datenvault.                                                               |
    | `IOM-ORG` | 400    | Der Eintrag liegt nicht in einem Org-Vault.                                                                      |
    | `S-NF`    | 404    | Die Sitzung gibt es nicht oder sie gehört einem anderen Nutzer.                                                  |
    | `S-CUR`   | 400    | Die eigene aktuelle Sitzung wird über Abmelden beendet, nicht hier.                                              |

- **Routen** (alle unter `/api/v1`, Schlüsselbeweis `K-PR` wie die übrigen Vault-Routen):
    - `POST /vaults` nimmt zusätzlich `data: boolean` an (Standard `false`).
    - `PUT /items/:id/org-meta`: Body `{ data, itemKeyVersion }`, `If-Match` (ohne Header: noch keine Zeile, Revision 0, wie `PUT /items/:id/meta`).
    - `GET /sync` liefert `vaults[].data: boolean`, `orgMetas: [{ itemId, data, itemKeyVersion, revision }]` und `orgs[].policy.exportAllowed`.
    - `PATCH /orgs/:orgId/policy` nimmt `exportAllowed` an.
    - `GET /sessions`, `DELETE /sessions/:id`, `DELETE /sessions` (alle anderen).
- **Service-Konten** (2c2): Die neuen Routen kommen nicht auf ihre Allowlist.

## Review Focus

1. **Mitglied ohne Key für „Alle Mitglieder“ öffnet einen Org-Eintrag mit eigenem Typ:** Es wartet noch auf den Team Key oder ist der Provisioner. Der Eintrag zeigt seine Felder mit den gespeicherten Labels, ohne Fehler; nur die Vorlage fehlt. → T5-Test „item of an unreadable template shows its own labels“.
2. **Vorlage geändert, nachdem Einträge existieren:** Ein Feld entfernt, eins mit neuem Typ unter derselben ID, ein neues Pflichtfeld. Kein Wert geht verloren. Ein Feld mit gleicher ID und anderem Typ bleibt so, wie es im Eintrag steht. → T1-Tests `reconcile_*`, T5-Test.
3. **Zwei Admins bearbeiten dieselbe Vorlage gleichzeitig:** Der zweite Speichervorgang bekommt 409 und lädt neu. Nichts wird still überschrieben, die Version steigt um genau 1 pro gespeicherter Änderung. → T4-Test.
4. **Rotation eines Org-Vaults mit Einträgen in Org-Collections:** Nach der Rotation (neuer Item Key) ist die Zuordnung noch da und lesbar. Eine Rotation ohne neu versiegelte `ItemOrgMeta` wird abgelehnt, statt eine unlesbare Zeile zu hinterlassen. → T3-Test, T6-Test.
5. **Export bei gesperrter Org-Richtlinie:** Ein Mitglied kann die Org-Vaults dieser Org nicht auswählen, und sie stehen nicht in der Datei. Ein Admin derselben Org kann sie exportieren. Datenvaults stehen nie in der Datei. → T8-Tests.

---

## Dateiübersicht

| Datei                                                                                                                                        | Task       | Inhalt                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------- |
| `crates/core/src/item/custom.rs` (neu), `item/mod.rs`, `crypto` (AAD), `crates/core/tests/item.rs`, `tests/vectors*`                         | T1         | Vorlagen, Datensätze, Abgleich, Typwechsel, AAD |
| `crates/core-wasm/src/lib.rs`, `apps/web/src/crypto/*`                                                                                       | T1         | Bindings                                        |
| `apps/server/prisma/schema.prisma`, Migration `data_vaults`                                                                                  | T2         | `dataFor`, `ItemOrgMeta`, `exportAllowed`       |
| `apps/server/src/services/VaultService.ts`, `ItemService.ts`, `GrantService.ts`, `OrgService.ts`, `SyncService.ts`, `routes/vaults.route.ts` | T2         | Datenvault-Regeln                               |
| `apps/server/src/services/ItemOrgMetaService.ts` (neu), `routes/items.route.ts`, `RotationService.ts`                                        | T3         | Org-Zuordnung, Rotation                         |
| `apps/server/src/routes/sessions.route.ts` (neu), `src/config/routes.ts`                                                                     | T7         | Sitzungen                                       |
| `apps/server/src/utils/ErrorCodes.ts`, `test/integration/dataVault.int.test.ts` (neu), `sessions.int.test.ts` (neu)                          | T2, T3, T7 | Codes, Tests                                    |
| `apps/web/src/stores/data.ts` (neu), `lib/vaultApi.ts`, `stores/items.ts`                                                                    | T4         | Datenvault-Schicht                              |
| `apps/web/src/components/types/TemplateEditor.vue`, `TemplateList.vue` (neu), `views/SettingsView.vue`, `components/org/OrgSettings.vue`     | T4         | Vorlagen verwalten                              |
| `apps/web/src/views/VaultView.vue`, `components/vault/ItemEditor.vue`, `ItemDetail.vue`, `HistoryDialog.vue`, `Sidebar.vue`                  | T5, T6     | eigene Typen, Collections                       |
| `apps/web/src/components/vault/CollectionDialog.vue`, `CollectionAssign.vue` (neu), `stores/rotation.ts`, `lib/rotationApi.ts`               | T6         | Collections                                     |
| `apps/web/src/components/settings/SessionList.vue` (neu), `lib/sessionApi.ts` (neu)                                                          | T7         | Sitzungen                                       |
| `apps/web/src/components/transfer/ExportPanel.vue`, `lib/transfer.ts`, `components/org/OrgSettings.vue`, `lib/orgApi.ts`                     | T8         | Export-Auswahl, Richtlinie                      |
| `apps/web/src/locales/{en,de}.json`                                                                                                          | T4–T8      | Texte                                           |
| `apps/web/e2e/types.spec.ts`, `collections.spec.ts`, `sessions.spec.ts` (neu), `docs/CLIENT.md`, `BAUPLAN.md`, `CHANGELOG.md`, `README.md`   | T9         | E2E, Doku                                       |

Die Datei- und Komponentennamen im Web sind Vorschläge. Bestehende Muster (`FolderDialog.vue`, `ProvisionerSettings.vue`, `lib/orgApi.ts`) gehen vor.

---

### Task 1: Kern – Vorlagen, Datensätze, Abgleich, Typwechsel, AAD

**Files:**

- Create: `crates/core/src/item/custom.rs`
- Modify: `crates/core/src/item/mod.rs` (Exporte), das Modul mit `aad_item_blob` (neue AAD), `crates/core-wasm/src/lib.rs`, `apps/web/src/crypto/cryptoApi.ts` und `crypto.worker.ts` (neue Aufrufe)
- Test: `crates/core/tests/item.rs` (oder neu `tests/custom_type.rs`), `crates/core/tests/vectors.rs` und eine neue Vektordatei, `core-wasm`-Tests

**Interfaces:**

- **Produziert (Kern):**
    - `pub enum DataRecord { Template(TemplateDef), Collection(CollectionDef) }`, `pub fn parse_data_record(json: &[u8]) -> Result<DataRecord, CoreError>`, `pub fn data_record_to_json(r: &DataRecord) -> Result<Vec<u8>, CoreError>`. Beide validieren nach den Grenzen der Global Constraints, Fehler `CoreError::ItemInvalid` bzw. `ItemTooLarge` wie beim Eintrag.
    - `TemplateDef { name, icon, version: u32, sections: Vec<TemplateDefSection>, extra }`, `TemplateDefSection { id, label: Option<String>, fields: Vec<TemplateDefField>, extra }`, `TemplateDefField { id, r#type, label, role: Option<String>, required: bool, default: Option<Value>, options: Option<Vec<String>>, extra }`, `CollectionDef { name, extra }`. serde `camelCase`, `kind` als Tag.
    - `pub fn new_item_from_template(template_id: &str, t: &TemplateDef) -> Item`: `type = "t:" + template_id`, `template_version = t.version`, Felder mit ID, Typ, Rolle, Label (aus der Vorlage), Wert = `default` oder der leere Wert wie in `new_item`, `options` bei `select`.
    - `pub fn reconcile(item: &Item, t: &TemplateDef) -> Item`:
        - Für jedes Vorlagenfeld, dessen ID im Eintrag fehlt, wird ein Feld in den gleichnamigen Abschnitt eingefügt (der Abschnitt wird bei Bedarf angelegt), an der Position aus der Vorlage, mit `default` oder dem leeren Wert.
        - Felder des Eintrags werden nie entfernt oder umgetypt. Ein Feld mit gleicher ID, aber anderem Typ bleibt unverändert.
        - Label und `options` vorhandener Felder mit gleichem Typ kommen aus der Vorlage.
        - `template_version` wird auf `t.version` gesetzt. Hat der Eintrag einen anderen `type` als `"t:" + id`, kommt er unverändert zurück (der Aufrufer prüft das).
    - `pub fn change_type(item: &Item, target: Target) -> Item` mit `Target::Builtin(&str)` oder `Target::Custom { id: &str, def: &TemplateDef }`:
        - Startet mit dem neuen Eintrag des Ziels und übernimmt Titel und `extra`.
        - Felder ordnen sich in dieser Reihenfolge zu, jedes Quellfeld höchstens einmal: gleiche ID und gleicher Typ, dann gleiche Rolle und gleicher Typ, dann gleicher Typ und gleiches Label (ohne Groß- und Kleinschreibung; bei mitgelieferten Typen ist das Label die Feld-ID).
        - Übernommen wird der Wert.
        - Nicht zugeordnete Quellfelder kommen mit ihren IDs, Typen, Labels und Werten in einen Abschnitt `other` (Label `null`). Bei ID-Kollision bekommt das Feld eine neue ID (`<id>-2`, `-3` …).
    - `pub fn missing_required(item: &Item, t: &TemplateDef) -> Vec<String>`: IDs der Pflichtfelder, deren Wert leer ist (leerer String, `null`; `boolean` gilt nie als leer).
    - `pub fn aad_item_org_meta(item_id: &str, item_key_version: u32) -> Vec<u8>` (Domain `wirevault/item-org-meta/v1`).
- **Produziert (wasm/Web):** `parseDataRecord`, `dataRecordToJson`, `newItemFromTemplate`, `reconcileItem`, `changeItemType`, `missingRequired` und die Versiegelung einer `ItemOrgMeta` (`sealItemOrgMeta(itemKeyHandle, itemId, itemKeyVersion, json)` / `openItemOrgMeta(...)`) nach dem Muster der bestehenden `ItemUserMeta`- bzw. Item-Blob-Funktionen; der Item Key bleibt im Worker.

- [ ] **Step 1: Tests schreiben (RED)**, Rust:
    - `template_record_roundtrip`: Das JSON-Beispiel der Global Constraints parst, serialisiert gleich, ein unbekannter Schlüssel bleibt erhalten.
    - `template_limits`: 21 Abschnitte, 101 Felder, Label mit 201 Zeichen, `icon` „Server!“, `role: password` an `text`, `default` an `sshKey`, `select` ohne `options`, ein `default` außerhalb der `options`, doppelte Feld-ID, unbekannter Feldtyp `passkey` → jeweils Fehler.
    - `new_item_from_template_uses_ids_labels_defaults`
    - `reconcile_adds_new_fields_empty_or_default`
    - `reconcile_keeps_removed_fields_as_own_fields`
    - `reconcile_keeps_field_whose_type_changed`
    - `reconcile_updates_labels_and_options`
    - `change_type_maps_by_id_role_label_and_keeps_rest_in_other`: Login → eigene Vorlage mit Feld `Benutzer` (Rolle `username`) und `Kennwort` (Rolle `password`). Werte landen dort; `url` und `totp` landen in `other`.
    - `missing_required_lists_empty_required_fields`
    - Testvektor `item_org_meta_aad`: festes `item_id` und `item_key_version` → erwartete Bytes (Hex) in der Vektordatei, geprüft in `vectors.rs`.
- [ ] **Step 2: Laufen lassen, Fehlschlag sehen:** `cargo test -p wirevault-core` im Container.
- [ ] **Step 3: Umsetzen** in `item/custom.rs`, AAD neben `aad_item_blob`, Bindings in `core-wasm` (Muster der vorhandenen Item-Funktionen). Web-Worker und `cryptoApi` reichen die neuen Aufrufe durch.
- [ ] **Step 4: Tests grün:** `cargo test --workspace`, `cargo clippy --workspace -- -D warnings`, WASM-Build und `npm test -w @wirevault/core-wasm`, dazu ein `core-wasm`-Test für `reconcileItem` und Siegeln/Öffnen von `ItemOrgMeta`. Format und Lint.
- [ ] **Step 5: Commit** `add custom item templates, collections records and the item org meta aad to the core`

### Task 2: Datenvaults (Server)

**Files:**

- Modify: `apps/server/prisma/schema.prisma`, neue Migration `data_vaults` (alle drei Schemaänderungen der Global Constraints)
- Modify: `apps/server/src/services/VaultService.ts`, `ItemService.ts`, `GrantService.ts`, `OrgService.ts`, `SyncService.ts`, `src/routes/vaults.route.ts`, `src/utils/ErrorCodes.ts`, `src/utils` (Vault-DTO)
- Test: `apps/server/test/integration/dataVault.int.test.ts`

**Interfaces:**

- **Verbraucht:** `create`, `createRows`, `createOrgRows`, `requireAccess` in `VaultService.ts`; die Grant-Routen aus 2b für Team-Grants.
- **Produziert:**
    - `POST /api/v1/vaults` mit `data: true`:
        - Ohne `orgId`: `dataFor = userId`.
        - Mit `orgId`: Aufrufer ist Owner oder Admin (`403` wie bei anderen Org-Rechten), `orgGrant` ist verboten (`403 DV-OP`), `dataFor = orgId`.
        - Ein zweites Datenvault gibt `409 DV-EX`, auch bei parallelem Anlegen (Unique-Index, `P2002`).
    - Ein Team-Grant an ein Org-Datenvault ist nur für das Team `kind = 'all'` dieser Org und nur mit Rolle `manage` erlaubt. Jede andere Grant-Änderung (anlegen, Rolle ändern, entfernen) gibt `403 DV-OP`. Ausnahme: Den eigenen Mitglieds-Grant des Anlegers entfernen die bestehenden Abläufe beim Austritt weiter.
    - `DELETE /api/v1/vaults/:id` und die Exposure-Route geben für ein Datenvault `403 DV-OP`.
    - Einträge in einem Org-Datenvault anlegen, ändern, löschen, wiederherstellen und den Papierkorb leeren: nur Owner und Admins der Org (`403 DV-ROLE`), zusätzlich zur Grant-Rolle. Die Rotations-Routen sind davon ausgenommen (die Engine jedes Mitglieds darf rotieren).
    - Eine Org mit nur noch ihrem Datenvault lässt sich löschen. Das Datenvault wird dabei mit gelöscht (`O-VE` zählt es nicht).
    - `vaultDto` hat `data: boolean`. `GET /sync` liefert es, ebenso `orgs[].policy.exportAllowed`.

- [ ] **Step 1: Tests schreiben (RED)** in `dataVault.int.test.ts`:
    - `user creates one private data vault`: `201`, `data: true` im Sync; zweites `409 DV-EX`; zwei parallele Anlagen → genau eine `201`.
    - `org data vault: managers only, no org grant`: Admin `201`; Mitglied `403`; mit `orgGrant` `403 DV-OP`.
    - `org data vault accepts only the all-members team grant with manage`: Team-Grant an „Alle Mitglieder“ mit `manage` → ok; an ein anderes Team, mit Rolle `read` oder an ein Mitglied → `403 DV-OP`.
    - `only managers write org data records`: Mitglied mit Team-Grant liest den Eintrag im Sync, `POST /vaults/:id/items` gibt `403 DV-ROLE`; Admin `201`; Update und Löschen ebenso.
    - `data vault cannot be deleted or exposed`.
    - `deleting an org removes its data vault`.
    - `service account does not see the org data vault` (Provisioner aus 2c2 ist nicht in „Alle Mitglieder“).
    - `vault rotation of an org data vault works for a plain member` (die bestehenden Rotations-Routen mit dem Team-Grant; ein Durchlauf wie in den 2b-Tests).
- [ ] **Step 2: Fehlschlag sehen** (gezielter Int-Lauf).
- [ ] **Step 3: Umsetzen:** Schema und Migration im Container (`npx prisma migrate dev --name data_vaults`), Fehlercodes, Regeln in den Services, DTO.
- [ ] **Step 4: Tests grün**, dazu Server-Unit- und Int-Suite, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `add hidden data vaults for templates and collections`

### Task 3: Org-Zuordnung von Einträgen (`ItemOrgMeta`, Server)

**Files:**

- Create: `apps/server/src/services/ItemOrgMetaService.ts`
- Modify: `apps/server/src/routes/items.route.ts`, `src/services/SyncService.ts`, `src/services/RotationService.ts` (und die Rotations-Route), `src/services/ItemService.ts` (Purge), `src/utils/ErrorCodes.ts`
- Test: `apps/server/test/integration/dataVault.int.test.ts` (oder neu `itemOrgMeta.int.test.ts`)

**Interfaces:**

- **Produziert:**
    - `PUT /api/v1/items/:id/org-meta`:
        - Body `{ data: sealed(4096), itemKeyVersion: integer }`.
        - Schreibrecht am Vault des Eintrags (`requireAccess(…, 'write')`). Liegt der Eintrag nicht in einem Org-Vault oder in einem Datenvault: `400 IOM-ORG`.
        - `itemKeyVersion` muss die des Eintrags sein (`409 RO-VER`, bestehender Code).
        - `If-Match` wie `PUT /items/:id/meta`. Antwort `{ revision }` mit ETag.
    - `GET /api/v1/sync`: `orgMetas` für alle Einträge, die der Nutzer lesen kann.
    - Rotation (`GET/POST /vaults/:id/rotation/items`):
        - Ein ausstehender Eintrag nennt seine `orgMeta: { data, itemKeyVersion } | null`.
        - Ein Eintrag mit neuem `itemKey` muss eine vorhandene `orgMeta` mit `itemKeyVersion` = neue Version neu versiegelt mitschicken, sonst `400 V-IP` (wie fehlender Verlauf).
        - Ohne neuen Item Key bleibt sie unverändert.
    - Purge (Papierkorb leeren) und das Löschen eines Eintrags entfernen seine `ItemOrgMeta`.

- [ ] **Step 1: Tests schreiben (RED):**
    - `writer sets org meta, reader sees it in sync`
    - `reader without write gets 403`
    - `private vault item gets IOM-ORG`
    - `stale revision gets 409`
    - `rotation with a new item key must reseal org meta`: ohne `orgMeta` → `400 V-IP`; mit → danach hat die Zeile die neue `itemKeyVersion` und dieselbe `revision` (eine Rotation ist keine inhaltliche Änderung, wie beim Eintrag).
    - `purge removes org meta`
    - `org meta does not change the item revision`
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen** nach dem Muster von `putMeta`.
- [ ] **Step 4: Tests grün**, Suite, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `add org collection assignments sealed with the item key`

### Task 4: Datenvault-Schicht und Vorlagen verwalten (Web)

**Files:**

- Create: `apps/web/src/stores/data.ts`, `apps/web/src/components/types/TemplateList.vue`, `TemplateEditor.vue`, `templateIcons.ts`
- Modify: `apps/web/src/stores/items.ts` (Datenvaults aus Listen, Suche, Health, Typfiltern und Zielauswahl heraushalten), `lib/vaultApi.ts`, `views/SettingsView.vue`, `components/org/OrgSettings.vue`, `views/HealthView.vue` bzw. `stores/health.ts` falls nötig, `locales/{en,de}.json`
- Test: neue Unit-Tests `apps/web/src/stores/data.test.ts`, `components/types/types.test.ts`

**Interfaces:**

- **Verbraucht:** T1-Bindings, T2-Routen, `uuidv7`, das Anlegen eines Vaults und eines Team-Grants wie in 2a/2b (`lib/vaultApi.ts`, `lib/teamApi.ts`), der geöffnete Team Key „Alle Mitglieder“ aus `stores/teams.ts`.
- **Produziert:**
    - `useDataStore()` mit `templates(scope)`, `collections(scope)` für `scope = { kind: 'user' } | { kind: 'org', orgId }`, `ensureDataVault(scope): Promise<string>` (legt das Vault an; im Org-Fall danach den Team-Grant an „Alle Mitglieder“ mit `manage`; fehlt der Grant bei einem bestehenden Datenvault, ergänzt ihn der nächste Manager-Client), `saveTemplate(scope, id | null, def)`, `deleteTemplate`, `saveCollection`, `deleteCollection`. Speichern erhöht `version` und schickt `If-Match`; bei 409 lädt der Store neu und meldet `CONFLICT`.
    - `templateFor(itemType, vaultId): TemplateDef | null` (sucht persönliche Vorlagen und die der Org des Vaults).
    - Settings: Abschnitt „Eigene Typen“ (persönlich). Org-Einstellungen: Abschnitt „Vorlagen“, nur für Owner und Admins bearbeitbar, für Mitglieder lesbar.
    - `TemplateEditor`: Name, Icon (feste Liste aus `templateIcons.ts`, 12 Einträge auf Icons, die die App schon nutzt), Abschnitte, Felder mit Typ (`FIELD_TYPES`), Label, Pflichtfeld, Standardwert, Optionen bei `select`, Rolle bei passenden Typen. Validierung über `dataRecordToJson`; Fehler zeigt der Editor am Feld.

- [ ] **Step 1: Tests schreiben (RED):**
    - `ensureDataVault creates once and adds the all-members grant`
    - `data vaults are hidden from vault list, search, health and move targets`
    - `saving a template bumps version and sends If-Match`
    - `a 409 reloads and reports CONFLICT` (Review Focus 3)
    - `members see org templates read-only`
    - `editor rejects an invalid template with the field error`
- [ ] **Step 2: Fehlschlag sehen:** `npm test -w @wirevault/web -- --maxWorkers=2 <Dateien>`.
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests grün**, Web-Suite, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `manage personal and organisation item types in data vaults`

### Task 5: Einträge mit eigenen Typen (Web)

**Files:**

- Modify: `apps/web/src/views/VaultView.vue` (Typauswahl beim Anlegen), `components/vault/ItemEditor.vue`, `ItemDetail.vue`, `HistoryDialog.vue`, `Sidebar.vue` (Typfilter), `stores/items.ts` (`create` mit Vorlage), `locales/{en,de}.json`
- Test: `apps/web/src/components/vault/editor.test.ts`, `vaultView.test.ts` oder neu `customTypes.test.ts`

**Interfaces:**

- **Verbraucht:** `useDataStore().templateFor`, `newItemFromTemplate`, `reconcileItem`, `changeItemType`, `missingRequired`.
- **Produziert:**
    - Typauswahl beim Anlegen: mitgelieferte Typen, dann persönliche Vorlagen, dann Vorlagen der Org des Ziel-Vaults (nur bei einem Org-Vault). Jeweils mit Icon und Name.
    - Anzeigen und Bearbeiten: Ist die Vorlage lesbar, wird der Eintrag vor dem Anzeigen mit `reconcileItem` abgeglichen. Labels: Vorlage, sonst `field.label`, sonst bei mitgelieferten Typen die Übersetzung wie heute.
    - Speichern prüft `missingRequired`. Fehlen Pflichtfelder, speichert der Editor nicht und markiert die Felder.
    - Aktion „Typ ändern“ im Editor: Ziel wählen, `changeItemType`, Vorschau im Editor, erst Speichern schreibt.
    - Typfilter in der Sidebar listet eigene Typen, die in sichtbaren Einträgen vorkommen, mit dem Namen der Vorlage (sonst „Unbekannter Typ“).

- [ ] **Step 1: Tests schreiben (RED):**
    - `new item from a personal template`
    - `org templates are offered only for that org's vaults`
    - `item of an unreadable template shows its own labels` (Review Focus 1)
    - `reconciled item shows a new template field and keeps a removed one` (Review Focus 2)
    - `save is refused while a required field is empty`
    - `change type keeps unmatched fields under other`
    - `history dialog labels custom fields`
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests grün**, Web-Suite, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `create, show and change items of custom types`

### Task 6: Collections (Web)

**Files:**

- Create: `apps/web/src/components/vault/CollectionDialog.vue` (anlegen, umbenennen, löschen), `CollectionAssign.vue` (Zuordnung am Eintrag)
- Modify: `apps/web/src/stores/items.ts` (Typ `Meta` um `collections: string[]` erweitern, Default `[]`; `orgMetas` laden, öffnen, schreiben), `components/vault/model.ts` (Filter `{ kind: 'collection', scope, id }`), `Sidebar.vue`, `ItemDetail.vue`, `stores/rotation.ts`, `lib/rotationApi.ts`, `lib/vaultApi.ts`, `locales/{en,de}.json`
- Test: `apps/web/src/components/vault/organize.test.ts` oder neu `collections.test.ts`, `components/vault/RotationStatus.test.ts` bzw. die Tests von `stores/rotation.ts`

**Interfaces:**

- **Verbraucht:** `useDataStore` (T4), `PUT /items/:id/org-meta` (T3), `sealItemOrgMeta`/`openItemOrgMeta` (T1).
- **Produziert:**
    - Sidebar-Abschnitt „Collections“: persönliche, darunter pro Org deren Collections. Klick filtert die Liste. Eine Collection zeigt nur Einträge, die der Nutzer im Store hat (D31).
    - Persönliche Collections: anlegen, umbenennen, löschen durch den Nutzer. Org-Collections nur durch Owner und Admins.
    - Löschen einer Collection: Der Datensatz geht in den Papierkorb des Datenvaults. Zuordnungen auf die ID bleiben liegen und werden ignoriert; der nächste Schreibvorgang der jeweiligen Meta lässt unbekannte IDs weg.
    - Zuordnung am Eintrag:
        - Persönliche Collections immer.
        - Org-Collections nur bei Einträgen eines Org-Vaults dieser Org und nur mit Schreibrecht. Ohne Schreibrecht werden sie nur angezeigt.
    - Rotations-Engine: Beim Neuversiegeln eines Eintrags mit neuem Item Key wird eine vorhandene `ItemOrgMeta` mit `resealItemBlob`-Muster und der neuen AAD mitgeschickt (Review Focus 4).

- [ ] **Step 1: Tests schreiben (RED):**
    - `personal collection groups items across vaults`
    - `org collection assignment needs write`
    - `collection filter never shows items outside the store`
    - `deleted collection ids are ignored and dropped on next write`
    - `rotation reseals org meta with the new item key` (Review Focus 4)
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests grün**, Web-Suite, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `group items in personal and organisation collections`

### Task 7: Sitzungsübersicht (Server und Web)

**Files:**

- Create: `apps/server/src/routes/sessions.route.ts`, `apps/server/test/integration/sessions.int.test.ts`, `apps/web/src/lib/sessionApi.ts`, `apps/web/src/components/settings/SessionList.vue`
- Modify: `apps/server/src/config/routes.ts`, `src/utils/ErrorCodes.ts`, `apps/web/src/views/SettingsView.vue`, `locales/{en,de}.json`
- Test: `sessions.int.test.ts`, ein Web-Unit-Test für `SessionList`

**Interfaces:**

- **Verbraucht:** `session(request)` in `AuthService.ts` (liefert die aktuelle Sitzung), Prisma `Session`.
- **Produziert:**
    - `GET /api/v1/sessions` → `[{ id, createdAt, lastActiveAt (= updatedAt), ipAddress, userAgent, current }]`, neueste zuerst. Nie `token`.
    - `DELETE /api/v1/sessions/:id` → `204`. Fremde oder unbekannte ID `404 S-NF`, die eigene aktuelle `400 S-CUR`.
    - `DELETE /api/v1/sessions` → `204`, löscht alle anderen Sitzungen des Nutzers.
    - Alle drei mit `requireUnlockedUser`. Audit `session.revoke` mit der Anzahl.
    - Web: Abschnitt „Sitzungen“ in den Einstellungen. Browser und Betriebssystem grob aus dem User-Agent (kleine eigene Funktion, keine neue Abhängigkeit), IP, angemeldet am, zuletzt aktiv als Datum. Der Hinweis, dass „zuletzt aktiv“ bis zu einem Tag ungenau ist, steht im Hilfetext. Knopf pro Sitzung und „Alle anderen abmelden“.

- [ ] **Step 1: Tests schreiben (RED):**
    - `lists own sessions without tokens and marks the current one`
    - `revokes another own session, the revoked cookie gets 401`
    - `cannot revoke a foreign session (S-NF) or the current one (S-CUR)`
    - `revoke all others keeps the current session`
    - `service session gets 403 PV-SVC` (Allowlist aus 2c2)
    - Web: `session list renders and revokes`
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests grün**, Server- und Web-Suite, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `show and revoke own sessions`

### Task 8: Export mit Vault-Auswahl und Org-Richtlinie (Server und Web)

**Files:**

- Modify: `apps/server/src/routes/orgs.route.ts` (`exportAllowed` im Policy-Schema), `src/services/OrgService.ts` (`setPolicy`), `src/services/SyncService.ts`
- Modify: `apps/web/src/components/transfer/ExportPanel.vue`, `lib/transfer.ts` (`buildPayload` mit `vaultIds`), `components/org/OrgSettings.vue`, `lib/orgApi.ts`, `locales/{en,de}.json`
- Test: Server-Int-Test in der bestehenden Org-Policy-Testdatei, `apps/web/src/components/transfer/transfer.test.ts`, `lib/transfer.test.ts`

**Interfaces:**

- **Produziert:**
    - `PATCH /api/v1/orgs/:orgId/policy` mit `exportAllowed: boolean` (Owner und Admins, frische Sitzung wie heute). Der bestehende Audit-Eintrag für Richtlinien nennt die Änderung.
    - `buildPayload(options, signal)` bekommt `vaultIds: string[]`. Exportiert werden nur Einträge dieser Vaults. Ordner nur, wenn ein exportierter Eintrag sie nutzt, samt Elternordnern. Datenvaults nie.
    - `ExportPanel`: Liste der lesbaren Vaults mit Checkboxen, alle vorausgewählt außer gesperrten. Ein Org-Vault einer Org mit `exportAllowed = false` ist für Mitglieder ohne Owner- oder Admin-Rolle deaktiviert, mit Hinweis. Gilt für den verschlüsselten Export und CSV.
    - Org-Einstellungen: Schalter „Mitglieder dürfen Org-Vaults exportieren“ mit dem Hinweis, dass die Sperre im Client wirkt.

- [ ] **Step 1: Tests schreiben (RED):**
    - Server: `policy accepts exportAllowed and sync reports it`, `member cannot change it`.
    - Web: `export contains only the chosen vaults and their folders`, `member cannot choose org vaults when export is blocked` (Review Focus 5), `admin can export them`, `data vaults are never exported`.
- [ ] **Step 2: Fehlschlag sehen.**
- [ ] **Step 3: Umsetzen.**
- [ ] **Step 4: Tests grün**, Suiten, Typecheck, Format und Lint.
- [ ] **Step 5: Commit** `choose vaults for export and let an org block exporting its vaults`

### Task 9: E2E, Doku, Gesamtlauf

**Files:**

- Create: `apps/web/e2e/types.spec.ts`, `collections.spec.ts`, `sessions.spec.ts`
- Modify: `docs/CLIENT.md` (neuer Abschnitt „Types, collections, sessions and export (2d)“: Datenvault-Regeln, Datensatz-Formate, `t:`-Typen, Abgleich, `ItemOrgMeta` mit AAD und Rotation, Sitzungs-Routen, Richtlinie `exportAllowed`, neue Fehlercodes), `BAUPLAN.md` (v0.18: Status, Abschnitt 7 zur Abweichung `ItemTemplate`/`Collection` → Datenvault und `ItemOrgMeta` mit Item Key, Phase-2-Stand), `CHANGELOG.md`, `README.md` (Funktionsliste)

**Schritte:**

- [ ] **Step 1: E2E schreiben**, je eigener Kontext und DB-Reset wie die bestehenden Specs:
    - `types.spec.ts`:
        - Ein Admin legt eine Org-Vorlage mit Pflichtfeld an.
        - Ein Mitglied legt im Org-Vault einen Eintrag dieses Typs an. Speichern ohne Pflichtfeld scheitert, mit gelingt es.
        - Der Admin fügt der Vorlage ein Feld hinzu. Das Mitglied sieht es nach dem Neuladen leer, der alte Wert ist da.
        - Ein persönlicher Typ funktioniert im privaten Vault.
    - `collections.spec.ts`:
        - Ein Admin legt die Org-Collection „Kunde Müller“ an.
        - Ein Mitglied ordnet einen Eintrag zu, ein zweites Mitglied mit Lesezugriff sieht ihn in der Collection.
        - Nach einer Vault-Rotation ist die Zuordnung noch da.
        - Eine persönliche Collection mischt Einträge aus privatem Vault und Org-Vault.
    - `sessions.spec.ts`:
        - Zwei Browserkontexte melden sich mit demselben Konto an. Kontext A meldet B ab, B landet nach dem Neuladen auf `/login`.
        - „Alle anderen abmelden“.
    - Export bei gesperrter Richtlinie als Mitglied, falls es nicht schon im Web-Unit-Test reicht: im bestehenden `transfer.spec.ts` ergänzen.
- [ ] **Step 2: Doku schreiben** (nur, was der Code tut).
- [ ] **Step 3: Gesamtlauf, strikt nacheinander** (vor schweren Schritten `free -h`):
    - `cargo test --workspace`, `cargo clippy --workspace -- -D warnings`, WASM-Build und -Tests
    - Server Unit und Int, Web und Extension
    - Builds von Server, Web und CLI (`cargo build --release -p wirevault-cli` für `provisioner.spec`)
    - Ganze Web-E2E (beide Browser) über `docker compose --profile e2e run --rm wirevault_e2e …`
    - `scripts/smoke-image.sh` mit dem Prod-Image, Format, Lint, Typecheck
- [ ] **Step 4: Commit** `check types, collections and sessions end to end and document them`

---

## Merkliste: offene Kleinigkeiten (keine Tasks)

Erledigt werden sie, wenn ein Task die Stelle ohnehin anfasst. Die Liste aus 2c steht im [2c2-Plan](2026-12-10-phase-2c2-provisioner.md) unter „Merkliste“. Aus 2c2:

- „Zuletzt gesehen“ (`lastSeenAt`) hinkt bis zu einem Tag hinterher, weil better-auth die Sitzung nur täglich auffrischt. Das betrifft auch T7, der es dokumentiert.
- Ein abgelaufenes Setup-Token ist in der UI nicht sichtbar.
- Die CLI akzeptiert `http://` ohne Warnung.
- Der `/api/auth`-Hook liest die Sitzung bei jeder Anfrage aus der Datenbank.
- Aufräumen verwaister Einträge gegen paralleles Anlegen eines Provisioners ergibt 400 oder 500 statt 409.
- Der Server beantwortet 415 als 500.
- Die PV-EX-Meldung bleibt neben dem aktualisierten Status stehen. Das Setup-Token geht bei einem Tab-Wechsel verloren.
- `ureq` nutzt das interne Feature `_aws-lc-rs`. Der unterstützte Weg wäre `rustls-no-provider` plus `rustls` mit aws-lc-rs.
- Das Rate-Limit auf `/service/session` (10 pro Minute) ist nicht getestet.
- `docs/releasing.md`: Architekturen des CLI-Images (buildx), die Annahme eines x86_64-Binaries, eine Zeile in der Checkliste fürs erste Release.
- Die T-LK-Zeile in `self-hosting.md` ist enger als der Code.
- Ein CLI-Binärtest wartet fest 1 s vor SIGTERM.
- Die Schlüsseldatei-Meldung nennt nur 0600, obwohl 0400 auch erlaubt ist.
- Ein Bearer-Header auf `/api/auth` ergibt 403 für jedes Konto. Ein Proxy, der Bearer setzt, sperrt Nutzer aus (als nicht unterstützt dokumentiert).
- **Vor der Veröffentlichung des Repos:** Der CI-E2E-Job braucht `cargo build --release --locked -p wirevault-cli` (siehe `docs/releasing.md`).
