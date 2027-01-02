# WireVault for Android and iOS

The mobile app (`apps/mobile`, Phase 8): React Native with Expo (SDK 58,
development builds, no Expo Go) and WireLayer Native, after the 39 boards of
the design's page "Mobile App". Crypto runs only in the Rust core
(`crates/core` through `crates/core-native`, uniffi-bindgen-react-native);
the stores and API calls come from `packages/client`. Android is built and
tested on the emulator; iOS is written but unchecked (see "iOS
(unchecked)"). The spike and its decisions are in
[spikes/mobile.md](spikes/mobile.md); the E2E flows in
[apps/mobile/e2e/README.md](../apps/mobile/e2e/README.md).

## Development

Nothing runs on the host. Rust, Metro, the dev server, vitest and Maestro run
in the mobile container `wirevault_mobile_dev` (`.docker/mobile/Dockerfile`
on top of the dev image: Android NDK, the Rust Android targets, cargo-ndk,
Java and Maestro; its Compose service is in
[spikes/mobile.md](spikes/mobile.md), section 1). Gradle, adb and the
emulator run on Windows in `C:\Projekte\Wirecore\WireVault-mobile`, started
from WSL through `cmd.exe` by `scripts/mobile/android.sh` (it takes other
paths from `WV_ANDROID_SDK`, `WV_JAVA_HOME`, `WV_WIN_DIR` and the device from
`ANDROID_SERIAL`). Ports: Metro 8087, the dev server for the emulator 8088
(its own database `wirevault_mobile`).

```bash
# Native libraries and TypeScript bindings (container): arm64-v8a and x86_64
docker compose exec -T wirevault_mobile_dev sh -c 'cd /workspace && scripts/mobile/build-native.sh'

# Dev server on 8088 (web app built into apps/web/dist, database migrated):
# the command and the test accounts are in apps/mobile/e2e/README.md

# Metro on 8087 (container)
docker exec -d wirevault_mobile_dev sh -c 'cd /workspace/apps/mobile && exec npx expo start --port 8087 > /workspace/tmp/metro.log 2>&1'

# Windows, from WSL
scripts/mobile/android.sh emulator   # the AVD WireVault_Test, else Pixel_9_Pro
scripts/mobile/android.sh build      # sync, npm install, expo prebuild, gradlew assembleDebug (x86_64), deps check
scripts/mobile/android.sh install    # adb install, adb reverse 8087 and 8088
```

`android.sh build` copies the app to the Windows folder
(`scripts/mobile/sync-windows.sh`, without `node_modules`, `android/`, `ios/`
and Rust sources), keeps the Windows lockfile, bakes Metro's port into the
debug build and never lets Gradle download SDK parts. `android.sh deps`
(also run by `build`) fails if ML Kit, Firebase or Google's datatransport is
in the runtime classpath (no telemetry). There is no release build yet: no
signing key, no store upload, no EAS (the store accounts stay with the
owner).

Tests:

```bash
# vitest and TypeScript (container)
docker compose exec -T wirevault_mobile_dev sh -c 'cd /workspace/apps/mobile && npx vitest run --maxWorkers=2 && npx tsc --noEmit'

# Kotlin unit tests of modules/autofill (fill rules, passkey answers against
# crates/core/tests/vectors/passkey.json), on Windows after android.sh build
cmd.exe /c 'cd /d C:\Projekte\Wirecore\WireVault-mobile\android && set ANDROID_HOME=<sdk>&& set JAVA_HOME=<jbr>&& set WIREVAULT_PASSKEY_VECTORS=<path of passkey.json>&& gradlew.bat :autofill:testDebugUnitTest -Pandroid.builder.sdkDownload=false'

# Maestro on the emulator (WSL; reboots the emulator in phase 2)
apps/mobile/e2e/run.sh            # phases 1 to 10; run.sh 9 10 only autofill and passkeys
```

The core's native side is tested with `cargo test -p wirevault-core-native`
(every answer byte-equal to core-wasm's for the same request, the shared
vectors). The emulator needs a PIN and a fingerprint once (README of the
E2E). Screens behind the lock are `FLAG_SECURE`: `adb exec-out screencap`
gives black images there, the emulator console's
`adb emu screenrecord screenshot <file>` does not.

## Copied values

Everything the app copies (passwords, usernames, codes, generated values)
goes to the clipboard marked as sensitive and is cleared after 30 seconds.

- **Android:** the clip carries `ClipDescription.EXTRA_IS_SENSITIVE`, so
  Android 13 and later show no preview and keyboards keep it out of their
  clipboard history. With the copy the app starts a short foreground service
  (`shortService` on Android 14 and later, a plain foreground service before).
  It keeps the app running while it is in the background, so the clear comes
  on time even when the user has switched to another app to paste. The
  service then stops. Only one clear is pending: a new copy restarts the 30
  seconds.
- **The notification:** while the service runs, Android shows a quiet
  notification "Zwischenablage wird in 30 s geleert" ("Clipboard will be
  cleared in 30 s") in the channel "Zwischenablage". It never contains the
  copied value. On Android 13 and later without the notification permission
  (the app does not ask for it) it appears only in the system's list of
  running apps.
- **Whose clip is cleared:** the clip carries a token. In the foreground the
  app sees the clipboard and clears only its own clip. In the background
  Android hides the clipboard from the app, so it clears whatever is there: a
  value the user copied in another app within those 30 seconds goes too.
- **iOS** (not built or tested here, see "iOS (unchecked)"): `UIPasteboard` with `localOnly` (no
  Handoff to other devices) and an expiration date 30 seconds ahead.

## Offline and editing

- **Folders and collections** (M-Tresor-wechseln): each vault is followed by
  its folders, then the collections, the own ones and those of each
  organisation. A row is indented by its level, counts the entries of its
  sublevels too, and its accessible name is its kind, the whole path
  and, for a collection of an organisation, that organisation; choosing it shows
  those entries. A folder that is gone falls back to its vault, a collection
  to all items. The search finds an entry by the name of its folder and of
  its collections. The former personal folders are converted by the web and
  desktop app only; until then the app shows their entries just in the vault.
  The plus at "Tresore" and "Collections" makes a new one, "⋯" at a row one
  below it, renames, moves or deletes it (with its sublevels; the entries
  stay). The actions of folders need the right to edit the vault, those of an
  organisation's collections the right to edit there. M-Bearbeiten and M-Neu
  choose the folder in the vault, M-Eintrag shows the place under the title
  and puts the entry into collections. Entries shared one by one have
  neither. All of this needs the server: offline the actions are off and
  say so, an entry made offline goes to the top level of its vault. A folder
  chosen for an existing entry just before is not sent; saving says so.
- **Offline copy:** as in the desktop app, the server's sync answer and the
  own keys (`/api/v1/sync`, `/api/v1/keys/me`, exactly as sent, so sealed)
  are kept per account in the app's SQLite database. Without the server the
  vault unlocks with the master password (or the fingerprint) from that copy
  and reads from it. The keys answer contains the account key wrapped by the
  master password, the same wrap the server holds. Disconnecting, another
  account and an ended session delete the copy. A server that has not begun
  to answer a request within 30 seconds counts as unreachable as well ("Der
  Server ist gerade nicht erreichbar."). Uploads (an attachment, a file
  Send) have no such limit, as on a slow line sending them takes longer.
- **Waiting changes:** an edit, a new item, a trash or a restore made
  offline waits in the client's queue (`packages/client`, sealed) in the same
  database; it survives the app being ended. The vault list says "Offline,
  Stand … Uhr. N Änderungen warten auf den Server." While offline the app
  asks the server again every 30 seconds and when it comes to the front; the
  first answer sends the queue.
- **Merging:** a change made elsewhere meanwhile is merged field by field
  (the client's three-way merge, as on the desktop). Where both sides
  changed the same field, the own version is kept and the other one stays in
  the item's history; the vault list then names the item, and M-Konflikt
  lists the fields with a way to the history. The note lives in memory
  only (as on the desktop): a lock or the end of the app drops it, the merge
  and the history stay.
- **"Nur lesen"** (M-Update): the app neither shows nor sends the queue; it
  waits for the update. Nothing can be edited.
- **A save at the session's end:** a save the server refuses with 401 (the
  session ended, WireCloud's 12 hours) cannot wait in the queue, because the
  vault locks at once. The editor's draft stays in the app's memory (never
  on disk, at most 10 minutes); once the same account has connected again
  and unlocked, M-Bearbeiten (or M-Neu) opens with it and the user saves
  again. Disconnecting, another account, the end of the app or more than 10
  minutes drop it.
- **Locking:** the auto-lock counts 5 minutes without a touch and, on the
  way back to the front, the time spent in the background (no timer runs
  there); the passkey provider's questions, which come while the app is in
  the background, check that time first and lock if it has passed (if the
  check itself fails, the app locks and gives no answer). "Sperren
  beim Verlassen" locks as soon as the app goes to the background, except
  while an in-app picker covers it (the document and photo picker of a
  Send, "Aus Fotos" in the QR scanner): Android reports those as the
  background too. The time in the background still counts there.
- **Attachments:** "Anhang laden" streams the file, opens it block by block
  in the Rust core and writes each opened block straight to
  `cache/attachments` inside the app's own storage, so the app holds about
  one block (1 MiB) at a time. Only when the core has seen the whole file
  intact and the size matches is it handed to the system's share sheet;
  otherwise it is deleted. The file is deleted when the sheet returns, at the
  next start and when the vault locks.
  Nothing plain goes to shared storage. With "Sperren beim Verlassen" the
  vault locks as soon as the share sheet covers the app, which also deletes
  the file: the receiving app may then find it gone.
- **Large vaults:** at 10 000 items the debug build on the emulator took
  about 800 MB (PSS) and about 168 seconds from the unlock to the list
  (Task 7). Cleanup 2 noted 305 to 311 MB and 148 seconds (first unlock after
  connecting) or 82 seconds (later start) for a local release build; those
  seconds were Maestro's flow durations (launch, connecting, signing in and
  the unlock), not the time to the list. Measured with the app's own marks
  (table below), the release build took 21 seconds (first) and 25 seconds
  (later) from the tap on "Entsperren" to the list, at 341 and 327 MB; at
  the end of this work it takes 14 and 20 seconds at 290 and 280 MB on the
  same long-running emulator, and 7 and 9 seconds at 272 and 246 MB right
  after a cold boot of it (medians).
  The measured cause: the list waits for the client's `items.load()`, which
  opens every item key and item, and each of those 20 000 requests crossed
  the native bridge on its own (about 20 000 crossings, `load` 20 to 21 s).
  Since "send the core requests of one turn as one batch over the native
  bridge", `createNativeBackend` collects every core request started in one
  turn and sends them as one `batch` request, which `crates/core-native`
  answers in order: about 46 crossings per unlock. The batch closes once a
  microtask hop adds no new request ("settled"), not on a timer, because on
  React Native Android a timer waits for the next frame and would add a
  frame to every lone awaited call. What remains, at the end of this work:
  `load`, about 7 seconds after a cold boot and 13 to 15 on a long-running
  emulator (the core opens 20 000 envelopes one after another on its
  thread); the sync alongside it (2 to 6 seconds); on a later start the
  write of the offline copy (1.4 to 3.8 seconds) on the same JS thread as
  the load; and a PSS that spreads by up to about 90 MB between runs of the
  same build. Writing the copy after the answer (T3) and keeping opened
  items raw in the store (T4) were tried and taken back: neither saved
  measurable time or memory. See the Merkliste. The screens watch each list
  of the store for itself (`useStoreVersion` with a list of selectors): a load
  replaces them one by one, and one watcher over all walked every entry again
  each time.

    **Messung** (`apps/mobile/e2e/perf/large-vault.sh`, see the E2E README):
    release build with `EXPO_PUBLIC_WV_PERF=1` (Hermes bytecode,
    debug-signed), emulator Pixel_9_Pro (Android 16, x86_64, 4 GB); the
    account `mobile3@example.com`, 10 000 logins. The detailed rows are
    the starting point ("Ausgang", median of 3 each, 2026-12-26, built from
    9bbb953 with the commit "measure the time and memory of a large vault in
    a release build"). Times in ms; marks count from the tap on "Entsperren";
    `to-list` leaves out the time on M-Biometrie's offer. The `ms` of `calls`
    and `bridge` add up each request's whole wait: the core answers the
    concurrent requests one after another on its own thread, so they overlap
    and only the counts compare directly.

    | Value (first: `pm clear`, connect; later: restart)                                                         | first                                        | later                                          |
    | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------- |
    | `to-list`                                                                                                  | 20 922                                       | 24 799                                         |
    | PSS (kB, 10 s after the list)                                                                              | 340 965                                      | 326 810                                        |
    | `marks.list`                                                                                               | 23 040                                       | 24 799                                         |
    | `marks.offer-open` / `offer-close`                                                                         | 656 / 2 764                                  | –                                              |
    | `spans.load` (`items.load()`)                                                                              | 20 158                                       | 21 165                                         |
    | `spans.sync` (`/api/v1/sync` through the copy)                                                             | 3 993                                        | 4 398                                          |
    | `spans.copy-write` (the copy's `setValue`)                                                                 | 532                                          | 2 896                                          |
    | `calls.openItemKey` (n / ms)                                                                               | 10 000 / 47.1 M                              | 10 000 / 48.0 M                                |
    | `calls.openItem` (n / ms)                                                                                  | 10 000 / 38.1 M                              | 10 000 / 36.8 M                                |
    | `calls.unlockAccount` (n / ms)                                                                             | 1 / 307                                      | 1 / 316                                        |
    | `calls.deriveUserDataKey` (n / ms)                                                                         | 1 / 10                                       | 1 / 2                                          |
    | `calls.proveKeyPossession` (n / ms)                                                                        | 1 / 3                                        | 1 / 1                                          |
    | `calls.publicKeyOf` (n / ms)                                                                               | 1 / 4                                        | 1 / 8                                          |
    | `calls.sha256` (n / ms)                                                                                    | 1 / 2                                        | –                                              |
    | `calls.unwrapVaultKey` (n / ms)                                                                            | 2 / 2                                        | 2 / 2                                          |
    | `calls.openVaultName` (n / ms)                                                                             | 2 / 2                                        | 2 / 1                                          |
    | `bridge` (n / ms)                                                                                          | 20 009 / 82.1 M                              | 20 008 / 87.8 M                                |
    | nach T2 (batch): `to-list` / PSS / load / bridge n                                                         | 12 728 / 269 843 / 11 859 / 47               | 16 128 / 288 077 / 11 785 / 46                 |
    | nach T3, taken back (copy after the answer): `to-list` / PSS / load / sync / copy-write                    | 12 997 / 279 210 / 11 982 / 694 / 277        | 17 588 / 271 782 / 12 710 / 1 059 / 3 502      |
    | nach T4, taken back (raw items): `to-list` / PSS / load / bridge n                                         | 12 055 / 289 903 / 10 572 / 47               | 16 138 / 296 383 / 10 799 / 46                 |
    | Ende, emulator up for hours: `to-list` / PSS / load / sync / copy-write / bridge n                         | 14 341 / 290 065 / 13 159 / 4 357 / 778 / 47 | 20 325 / 280 063 / 15 201 / 5 644 / 3 810 / 46 |
    | Ende, after a cold boot: `to-list` / PSS / load / sync / copy-write / bridge n                             | 7 157 / 271 625 / 6 623 / 2 071 / 300 / 47   | 9 399 / 246 400 / 6 972 / 2 573 / 1 354 / 46   |
    | with folders and collections, emulator up for hours: `to-list` / PSS / load / sync / copy-write / bridge n | 7 973 / 277 273 / 7 396 / 2 841 / 396 / 47   | 10 464 / 304 959 / 7 548 / 3 105 / 1 684 / 46  |

    The row "nach T2": built with the commit "flush batched core requests on
    settled microtasks instead of a timer" (median of 3 each, 2026-12-26);
    the call counts stay at 10 000 each. The row "nach T3": built with the
    commit "write the offline copy after the answer, in order" (median of 3
    each, 2026-12-27); the sync no longer waited for the write, but the write
    still ran on the JS thread during the load, so the later start was not
    faster; taken back. The row "nach T4": built with the commit "keep opened
    items raw in the store, they are replaced, never changed" on the state
    after T2 (median of 5 each, 2026-12-27); `load` about one second
    shorter, PSS not lower; taken back. The rows "Ende": built with the commit
    "check that the timings stay off for any value but 1, the bridge count
    included" (6ef9836), the final state, whose code is that of T2
    (581999d) (median of 5 each, 2026-12-27), once on the emulator that had
    run all the earlier measurements for hours and once right after a cold
    boot of it. The emulator's state alone changes every time by about a
    factor of two, so only rows measured in the same state compare; the
    earlier rows were measured without noting it, on an emulator that kept
    running between the measurements.

    The row "with folders and collections": built with the commit "line up
    the headings and boxes in the folder and collection sheets" (median of 3
    each, 2026-12-28); that vault has no folders. From the tap to the open
    search it took about 2.3 seconds (median of 3).

    PSS per run, min–max in kB (the medians alone hide the spread):

    | State              | first           | later           |
    | ------------------ | --------------- | --------------- |
    | Ausgang            | 313 285–373 170 | 323 359–331 273 |
    | nach T2            | 257 849–296 003 | 278 022–365 006 |
    | nach T3            | 259 533–299 620 | 254 707–341 166 |
    | nach T4            | 267 639–305 181 | 252 914–329 133 |
    | Ende, up for hours | 259 567–305 561 | 252 999–312 316 |
    | Ende, cold boot    | 232 984–275 267 | 227 908–288 368 |

## Send, sharing, emergency access and organisations

- **Send** (M-Send): text, a file (the system's document picker) or a
  photo (the photo picker), sealed in the Rust core and uploaded by the
  client's `createSend`, as in the web app. React Native's `Blob` holds no
  bytes, so the app replaces the global `Blob` with a small in-memory one
  (`src/lib/bytesBlob.ts`); the sealed Send is held in memory until it is
  uploaded. The pickers copy the file into the app's cache; the copy is
  deleted when the screen closes. The link is shown once in a sheet:
  "Kopieren" clears the clipboard after 30 seconds; "Link teilen" hands it
  to the system share sheet, and what the receiving app (or the sheet's own
  "Copy") does with it is outside the app.
- **Requests** (M-Sends, "Anfragen"): listed; "Ansehen" opens the waiting
  submissions in a sheet: a text is shown, a file goes to the share sheet
  from the app's cache. Each is taken into the vault as a note (the client's
  intake) or discarded there. New requests and deleting Sends and requests
  open the web app.
- **Sharing an item** (M-Eintrag-teilen): only for who manages the vault.
  The recipient's key fingerprint is shown in full before the item key is
  wrapped to it, and again on each existing share.
- **Emergency access** (M-Notfall): a request can be rejected or approved
  (approving asks first). Everything else opens the web app; a takeover is
  not possible from the phone at all, because the server wants a fresh
  sign-in (A-RA) and an app session never is one.
- **Organisations** (M-Organisation): members with role and key state; the
  rest of the administration opens the web app.
- **Darstellung and Sprache** (M-Einstellungen) are settings of the device;
  they survive disconnecting. "System" follows the phone's dark mode while
  the app runs (`expo-system-ui`), and a choice applies at once.

## Autofill (Android)

- **Turning it on** ("Automatisch ausfüllen" in M-Mehr and M-Einstellungen,
  M-Autofill-an): "Einstellungen öffnen" opens the system's choice of the
  autofill service (`ACTION_REQUEST_SET_AUTOFILL_SERVICE`); once WireVault is
  chosen, the same button opens the system's settings page to change it.
  Whether it is on is read from `Settings.Secure autofill_service`
  (`AutofillManager.hasEnabledAutofillServices()` answers false on Android 16).
- **Filling** (M-Autofill): the service (`modules/autofill`, Kotlin) reads
  nothing of the vault. A sign-in form gets one suggestion, "WireVault",
  without any value; tapping it opens the fill sheet, a React Native activity
  of the app over the requesting app (same JS runtime, so an unlocked vault is
  used as is; a locked one unlocks there with the master password or the
  fingerprint). The sheet lists the matching logins, the last used marked
  "zuletzt"; a tap fills user name and password and copies the login's TOTP
  code (sensitive, cleared after 30 seconds). The sheet's window is secure (no
  screenshots).
- **Which logins** (`src/lib/autofill.ts` and `Matching.kt`, the same cases in
  `modules/autofill/match-cases.json` for vitest and Gradle): a request that
  reports a web domain (a browser, or an app that sets one) gets only logins
  with a URL of that site: eTLD+1 with private suffixes (tldts in the app,
  OkHttp's list in Kotlin), exact host and port for `host`, `never` keeps a
  login off its host whatever the port, an https login never fills an http page, a `regex` URL
  fills nothing on the phone. An app without a domain gets only logins that
  store `androidapp://<package>`; otherwise the sheet shows none and "Suchen"
  lets the user pick any login without a `never` URL for that app (asking
  instead of filling). A browser without
  a domain gets nothing. Only fields of the reported domain's frame are
  filled, never hidden ones. The Kotlin side checks the chosen login's URLs
  again before it fills.
- **Saving**: after a sign-in the system's dialog offers to save to WireVault;
  the typed login stays in the app's memory (never in an intent or on disk,
  at most 10 minutes) until M-Neu opens with title, user name, password and
  URL (after unlocking), where the vault is chosen; it is saved like any new
  item (offline it waits in the queue). Chrome reports the host without its
  port, so the saved URL has none (`domain` matching ignores ports), and a
  `host` URL with a port other than the default never fills in Chrome.
  Unicode (IDN) hosts compare in Unicode in the app (tldts) but in punycode
  in Kotlin (OkHttp), so a Unicode entry URL can be listed and then refused
  at the fill; Chrome reports ASCII domains. "Neu
  anlegen" in the sheet opens M-Neu with the site only.
- **Trust in the reported domain**: Android lets any app report any web
  domain. The app fills only logins of the reported site, and the sheet's
  title names it ("Ausfüllen auf bank.example"). Only a browser on the
  passkeys' privileged list (Chrome, Chrome Beta), checked by its package
  and signing key, is taken at its word. Any other app that reports a
  domain (one with a WebView, another browser, or an app that claims, say,
  `bank.example`) gets the line "Anfrage von <App>" under the title: the
  app's name from the system together with its package name ("Anfrage von
  Chrome (com.evil.app)", as any app may call itself "Chrome"), the package
  name alone without a name, so the user sees who asks; filling stays
  possible (the user's decision). The name is the app's own choice, so it
  loses control and format characters (line breaks, bidi overrides,
  zero-width characters), white space runs become one space and it is cut
  at 40 characters: the package always follows on the same line. The title
  of an app without a web domain uses the same "name (package)".

## Passkeys (Android 14+)

- **Provider**: `WirevaultCredentialService` (`modules/autofill`, Kotlin,
  androidx.credentials 1.5.0) is a Credential Manager provider for passkeys
  only; below Android 14 it and its sheet are disabled
  (`@bool/wirevault_passkeys`) and the app registers no listener. There is no
  switch in the app (no board shows one): WireVault is turned on in the
  system's "Passwords, passkeys & accounts".
- **Format**: the extension's `passkey` field (docs/CLIENT.md): ES256, PKCS#8
  key, attestation `none`, flags UP UV BE BS (AT on creation), counter 0 and
  never written back. Keys are made and used by the Rust core
  (`passkeyCreate`, `passkeySign` in `crates/core-native`, `crates/core/src/passkey.rs`,
  RFC 6979 signatures); the vectors `crates/core/tests/vectors/passkey.json`
  (written by `scripts/vectors/passkey.mjs` with Node's crypto, its RFC 6979
  signatures computed there apart from the core) are checked by the core, core-native, the extension's WebCrypto code and
  the Kotlin answers, so a passkey made on the phone signs in the extension
  and the other way round.
- **Who may ask**: a browser only if it is on the bundled privileged list
  (`res/raw/wirevault_privileged_browsers.json`: Chrome and Chrome Beta,
  Google's fingerprints) and then only for an rpId that is its page's host or
  a registrable suffix of it (never a public suffix; https, or http on
  localhost). Any other app gets only passkeys of logins that store its
  `androidapp://<package>` and cannot create one. The Kotlin side reads the
  call again in the sheet and checks every answer (rpId hash in the
  authenticator data, the app's login) before it goes back.
- **Sign-in** (M-Passkey): while the app runs unlocked, the service asks the
  app's JS for the call's passkeys (no key leaves JS) and the system lists
  them (user name, login title); otherwise it offers "WireVault" to unlock,
  and after the unlock the list comes back. The chosen passkey opens the
  sheet "Als … anmelden?", confirmed with the fingerprint (if the phone has
  one and the vault was not just unlocked there; otherwise the tap
  confirms); "Anderen Passkey verwenden" lists the others of the call. The
  answer always sets UV (user verified), as the extension does: the
  unlocked vault and the tap count as the verification, so a relying party
  asking for `userVerification: "required"` gets UV also when no
  fingerprint was asked in that moment.
- **Saving**: "Passkey anlegen" (no mobile board: the extension's X-Passkey
  texts in M-Passkey's sheet) into one of the site's writable logins with
  room (at most 8 passkeys) or a new login in the default vault, through the
  normal save (offline it waits in the queue), before the page gets the
  answer. If the system then refuses the answer or handing it over fails
  (the request is gone), the passkey is taken out again (a new login goes
  to the trash). A passkey of the call's exclude list shows the extension's note,
  then the page gets InvalidStateError.

## iOS (unchecked)

Everything iOS is written but has never been built, signed or run: there is
no Mac here. What runs without one is checked (TypeScript, vitest on the
config plugin and the hand-over, `expo prebuild --platform ios` on Linux);
of the Swift code only `Rules.swift` was compiled once (Swift 6.0 on Linux)
and run against the shared fill cases. The steps below are for the first build on a
Mac.

- **Info.plist texts** (German, "du"): Face ID (`expo-secure-store`
  `faceIDPermission`; the same text in the extension), camera (the QR
  scanner), photo library (a photo for a Send, a QR code from an image) and
  microphone (expo-image-picker links the video recorder; the app never
  records). The plugins' English defaults are gone. English comes from
  `InfoPlist.strings`: Expo's `locales` in `app.json` (`locales/de.json`,
  `locales/en.json`, both with all four texts) writes the app's
  `de.lproj` and `en.lproj`; `withCredentialProvider` writes the extension's
  Face ID text the same way (`Localized/<lang>.lproj/InfoPlist.strings`).
  A phone in another language gets iOS's fallback (the development region,
  English in Expo's template; unchecked), while the app's own texts fall back
  to German.
- **Face ID** unlocks the app through the same JS path as the fingerprint
  on Android (expo-secure-store `requireAuthentication`, a device secret in
  the Keychain behind biometry of the current enrolment; the Rust core seals
  the account key under it). On iOS the app's texts say "Face ID" where
  Android's say "Fingerabdruck" (`src/i18n/biometry.ios.ts`, which Metro
  takes on iOS), also on an iPhone with Touch ID.
- **App Group and Keychain**: `plugins/withCredentialProvider.js` gives the
  app and the extension the App Group `group.<bundle id>`
  (`group.net.wirecore.wirevault`); both use it as their shared Keychain
  access group, which needs no team id in the code. The team id for signing
  comes from `ios.appleTeamId` in `app.json` (not set in the repo) or the
  environment variable `WIREVAULT_APPLE_TEAM_ID` at prebuild; both targets
  get it.
- **Credential provider extension** (`WireVaultCredentials`,
  `net.wirecore.wirevault.credentials`, iOS 17; Swift in
  `modules/autofill/ios-extension`, added by the plugin on every prebuild,
  like `ios/` itself never committed): passwords and passkeys. It shows a
  small SwiftUI sheet after M-Autofill and M-Passkey (texts as the app's;
  React Native does not fit an AutoFill extension's memory limit and has no
  vault there anyway). It links the Rust core's xcframework (embedded by the
  app through CocoaPods) and calls it through uniffi's Swift bindings
  (`dispatch`, the same `passkeyCreate`/`passkeySign` requests as the app).
- **The hand-over** (the decision): the extension cannot reach the vault, so
  while "Mit Fingerabdruck entsperren" (Face ID) is on, the unlocked app
  writes a small list into one Keychain item of the App Group: logins with a
  password (title, user name, password, URL fields with their match mode)
  and every item's passkeys (credential id, rpId, user, private key), nothing
  else (no notes, no TOTP secrets, no other fields), and the phone's boot
  time. The item is `WhenPasscodeSetThisDeviceOnly` with the access control
  `biometryCurrentSet`: only Face ID of the current enrolment opens it, in
  the extension through LocalAuthentication, never in a backup or on another
  device. The app rewrites it after every change while unlocked and deletes
  it when Face ID unlock goes off (also when the app finds the master
  password or the enrolment changed) and when the account goes. Locking the
  app does not delete it: the extension asks Face ID on every use.
- **Threat model**: whoever can pass Face ID on this phone could already
  open the vault through the biometric unlock; the hand-over gives no more
  than that. It is less than the sealed offline copy in two ways: it is
  readable plaintext for the app and the extension once Face ID passed, and
  a master password changed on another device takes effect only when the
  app notices (until then the extension offers the old list). After a
  restart of the phone the extension refuses until the app was unlocked
  with the master password (the boot time in the hand-over, as M-Biometrie
  promises). Nothing of it is logged. Swift cannot wipe its strings; the
  extension's process ends with the request.
- **Filling**: the extension offers only logins the app's fill rules allow
  for the requesting page (`Rules.swift`, the rules of
  `src/lib/autofill.ts`: eTLD+1 with private suffixes, exact host and port
  for `host`, `never` vetoes, no https login on an http page, `regex` never).
  The registrable domain comes from the public suffix list of the app's
  tldts, written into the extension by the plugin and looked up the way
  tldts does (vitest compares every rule with tldts). A host that is not
  ASCII (an entry stored with a Unicode domain) gets no registrable domain
  there, so it matches a page only by its exact host; Safari reports
  punycode. Only a service identifier of type URL (Safari) or domain (an
  app's verified associated domain) names a site; any other type (newer
  SDKs add an app's bundle id, which nobody verified) names none. A request
  without a site, like an app without an associated domain, gets no match
  and "Suchen" lists every login (asked instead of filled, as on Android).
  The system's
  identity store gets no passwords: iOS would match them by its own rules
  (no `never`, no https-only), so passwords come from the sheet only.
- **Passkeys**: iOS lets a page or app ask only for an rpId it may claim
  (WebKit, associated domains); the extension still offers only passkeys of
  that exact rpId, in the call's allow list, and in the list path only for
  a request that names a site, checked against its host (`rpFits`, as on
  Android); a suggested or new passkey needs an identity of type URL or
  domain. The app keeps the
  system's identity store in step with the vault's passkeys (credential id,
  rpId, user name, item id), so QuickType suggests them; picking one asks
  Face ID, then the core signs. A new passkey: Face ID, then "Passkey
  anlegen"; the core makes it and the page gets the answer. Only once the
  system has completed the registration (`completeRegistrationRequest`, not
  expired) does it wait in a Keychain item of its own in the App Group (one
  per passkey, so app and extension never rewrite each other's; this device,
  while unlocked, without Face ID so the app reads it without a prompt); if
  that write fails, the page has the passkey and the vault never gets it
  (the extension logs only the Keychain's code, `credentials pending`). At
  the next unlock the app
  saves it into the site's first writable login with room, else a new login
  in the default vault (not while "Nur lesen"; a passkey already in the vault
  is skipped), also when Face ID unlock was turned off meanwhile, and only
  then deletes it. Until then the extension can sign with it; disconnecting
  before that loses it. A failed sync writes only its error code to the
  log (`credentials sync`). On iOS 18 a passkey of the call's exclude list shows
  the extension's note.

- **Rules.swift on Linux**: `modules/autofill/ios-extension-tests` (not
  part of the app) runs `Rules.swift` against the shared fill cases,
  tldts' registrable domain for every suffix rule, `rpFits` and the
  identifier types. From the repository root: first `node
apps/mobile/modules/autofill/ios-extension-tests/gen.mjs tmp/swiftcheck`
  in the mobile container, then
  `docker run --rm -v "$PWD":/w -w /w swift:6.0-noble sh -c "swiftc -swift-version 5 -o tmp/swiftcheck/check apps/mobile/modules/autofill/ios-extension/Rules.swift apps/mobile/modules/autofill/ios-extension-tests/main.swift && tmp/swiftcheck/check tmp/swiftcheck apps/mobile/modules/autofill/match-cases.json"`
  (on a Mac `swiftc` works the same without Docker). Run it after every
  change to `Rules.swift`; the vitest only checks a JavaScript copy of the
  suffix lookup.
- **The plugin's test project** (`plugins/fixtures/project.pbxproj`) is a
  frozen copy of Expo's SDK 58 template: a later SDK's template is checked
  only by a real prebuild (step 2 below).

### Auf einem Mac bauen und von Hand prüfen

1. Xcode 16 or later, CocoaPods, Node as in the dev image, rustup. In
   `apps/mobile`: `npm install`, then `scripts/mobile/build-native.sh ios`
   from the repository root (Rust targets, xcframework, Swift bindings;
   check that `apps/mobile/modules/core/ios/wirevault_core_native.xcframework`
   and `apps/mobile/modules/core/ios/swift/` exist).
2. `WIREVAULT_APPLE_TEAM_ID=<team id> npx expo prebuild --platform ios`
   (or `ios.appleTeamId` in `app.json`), then `cd ios && pod install`. Check
   in Xcode: target `WireVaultCredentials` exists, is embedded in the app
   (PlugIns), both targets sign with the team, both have the App Group
   `group.net.wirecore.wirevault` and the AutoFill Credential Provider
   capability (register the App Group and both bundle ids in the developer
   account if automatic signing does not). Build once and read the
   warnings: linking the core's framework into the extension
   (`APPLICATION_EXTENSION_API_ONLY = YES`, the framework is not built as
   extension-safe) may warn; it must not fail, and the extension must load
   the framework from the app's `Frameworks` at run time.
3. Build and run on an iPhone with iOS 17 or later (the simulator lacks
   Safari's AutoFill for third-party providers in parts). Connect, unlock,
   turn on Face ID unlock in M-Einstellungen; Face ID asks with the German
   text.
4. Settings → General → AutoFill & Passwords (Settings → Passwords →
   Password Options before iOS 18): turn on WireVault.
5. Safari, a sign-in page of a stored login: the key in the QuickType bar →
   WireVault → Face ID → the sheet "Ausfüllen auf …" with the matching
   logins only → tap → user name and password filled. A page of another site:
   no match. An http page of an https login: no match. A native app's login
   form (an app without associated domain, and on an iOS 26 device an app
   whose bundle id looks like a stored site, e.g. `com.github.*` against a
   github.com login): no match, "Suchen" only.
6. A WebAuthn test page (e.g. webauthn.io): register → WireVault → Face ID
   → "Passkey anlegen" → "Speichern" → the page reports success. Open the
   app: the passkey is now in a login of the site. The extension takes only
   an identity whose service identifier is of type URL or domain (`isSite`);
   if Safari's registration or sign-in ends in "failed" at once, check which
   type it sends (checklist). Sign in on the page: the
   passkey is suggested; pick it → Face ID → signed in. The same passkey
   signs in from the browser extension (shared format).
7. Lock behaviour: lock the app, fill again (Face ID asks, works); turn
   Face ID unlock off in the app (the extension says to turn it on);
   restart the phone (the extension says to unlock with the master password
   once; after that it works); add a new face (the extension says to turn
   it on again).
8. The camera permission text when scanning a QR code; the overview cover
   while the app is unlocked; a copied password leaves the clipboard after
   30 seconds.
9. Decide on the hand-over before a release: on iOS every password and
   every passkey's private key of the vault stay in the Face-ID Keychain
   item while the app is locked (only Face ID guards them, not the app's
   lock or auto-lock), and passkeys made in the extension wait without Face
   ID until the app's next unlock. That is weaker than Android, where
   nothing of the vault exists outside the unlocked app.

**Unchecked** (all of it): the Swift code of the extension and of the app
modules (`modules/autofill/ios`, `modules/device/ios`), the Xcode target the
plugin adds (only its structure is tested), the xcframework script, signing,
the App Group as Keychain access group, Face ID in app and extension, the
identity store, the sheet's layout, iOS 17 and 18 behaviour, memory use of
the extension, and the Rust core on iOS. Changed in the second cleanup, each
ungeprüft auf Gerät: the extension keeps a new passkey only after the
completed registration (M-16; the Swift file only parsed with `swiftc
-parse`), the Face ID texts of the app (M-18; vitest), the English
`InfoPlist.strings` of app and extension (M-19; plugin test and a prebuild on
Linux).

## Hand tests (not automated)

The Maestro run (`apps/mobile/e2e/run.sh`) covers connecting, unlocking,
the fingerprint, locking, a phone restart, switching accounts, reading,
searching, editing, offline edits with merging, a suspended WireCloud area,
Send and sharing, autofill and passkeys in Chrome on Android 16 (debug
build, x86_64 emulator). Everything below needs a person; all of iOS is in
"Auf einem Mac bauen und von Hand prüfen" above.

- **Release build on a real phone:** no release build exists yet; before a
  store release, build one (signing, R8), check that it starts, connects and
  unlocks, and that no ML Kit, Firebase or datatransport is in it
  (`android.sh deps`).
- **Locking after the fill sheet:** unlock in the autofill or passkey sheet,
  fill, then switch apps or wait out the auto-lock: the app must come back
  locked (the sheet shares the React host with the app).
- **Rotation and large fonts:** M-Tresor, M-Eintrag and M-Bearbeiten turned
  and with the system's largest font; the emulator run keeps portrait and
  the default size.
- **Pickers with "Sperren beim Verlassen" on:** a Send with a file and one
  with a photo, and a TOTP secret from "Aus Fotos" in M-Bearbeiten: the
  vault stays unlocked while the picker is open, the form keeps what was
  typed, and the picked file or code arrives. Then leave the app from the
  picker and wait 5 minutes: back in the app, the vault is locked.
- **Large vault in a release build:** unlock a vault of 10 000 items
  (`items.mjs <email> bulk 10000`) on a real phone with the release build
  and note the time to the list and the memory (PSS); the debug build took
  about 168 seconds and 800 MB, the release build on the emulator 7 to 14
  seconds (first unlock) and 9 to 20 seconds (later start) at medians of
  246 to 290 MB (see "Large vaults").
- **A save at the session's end:** edit an item, end the app's session in
  the web app's session list, save: the app goes to connecting; connect the
  same account and unlock: the editor opens with the edit, saving works.
- **Server too old:** connect to a server without `version` in
  `/api/v1/instance` (any server before Phase 8): the error under the
  address, no browser.

- **Attachment to a share target:** "Anhang laden", then save it to Files or
  Drive, and attach it in a mail app and send the mail later. The app deletes
  its copy when the share sheet returns (and on lock), so check that each
  target received the whole file; a target that reads the file only later
  may find it gone. Repeat with "Sperren beim Verlassen" on.
- **Send of a file or photo:** pick a large file (near the server's limit)
  and a photo, create the Send and open the link in a browser. The file is
  picked through the system picker (a `content://` address); the emulator
  run covers text Sends only.
- **Autofill in other apps and browsers:** a native app with a login stored
  as `androidapp://<package>` (filled), the same app without it (none listed,
  "Suchen" fills the picked login), Firefox or another browser with its own
  autofill support, and a form inside a frame of another site (only the
  frame's fields of the reported domain fill). The emulator run covers Chrome
  only.
- **Passkeys outside the emulator run:** a native app (Digital Asset Links)
  with a login storing its `androidapp://<package>`, Chrome Beta, a real
  relying party over https (e.g. a site with a registrable-suffix rpId), and
  a phone below Android 14 (no WireVault in the provider list). The emulator
  run covers Chrome on localhost only.
- **Autofill and passkeys in Chrome 159 by hand:** the emulator run needs
  Chrome 133 (Chrome 159 gives Maestro no page content, see the E2E README),
  so fill, save and a passkey's creation and sign-in in a current Chrome are
  checked by hand.

## Merkliste

Open points and texts without a board, in German like the boards.

- **Große Tresore, Speicher:** Mit 10 000 Einträgen liegt der Median im
  Release-Build unter 300 MB (erstes Entsperren 272 bis 290 MB, späteres
  246 bis 280 MB), einzelne Läufe kommen aber bis 306 MB (erstes) und
  312 MB (späteres); Läufe desselben Builds liegen bis etwa 90 MB
  auseinander. Die Zeit ist erledigt (7 bis 20 s bis zur Liste). Zahlen und
  Messung siehe „Large vaults“.
- **Maestro Phase 7 (`sync.yaml`):** Lief im vollen Lauf von Task 5 einmal
  fehl und bestand beim Wiederholen; Ursache: der Wert liegt unterhalb des
  sichtbaren Bereichs der Versionsliste, siehe
  `.superpowers/sdd/2026-12-26-mobile-leistung/task-5-report.md`.
- **Face ID auf iOS:** Die Texte von M-Biometrie, M-Entsperren,
  M-Einstellungen und M-Passkey sagen auf iOS „Face ID“ statt
  „Fingerabdruck“ (kein iOS-Board; `src/i18n/biometry.ios.ts`).
- **Info.plist auf Englisch:** Die vier Erklärungen für Face ID, Kamera,
  Fotos und Mikrofon gibt es auf iOS auch englisch (kein Board;
  `locales/en.json`).
