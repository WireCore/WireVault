# Mobile E2E (Maestro)

The flows run in the container `wirevault_mobile_dev` against the Windows
emulator (`maestro --host host.docker.internal`); `run.sh` runs the
folder in the order of `config.yaml`, reboots the emulator for `restart/`,
prepares `switch/`, and keeps touching the emulator's fingerprint sensor
over adb whenever the system prompt has the focus. Screens behind the lock are FLAG_SECURE, so
screenshots of them are black: the flows check the view hierarchy.

Once per emulator (test values only):

```bash
adb.exe shell locksettings set-pin 1111
adb.exe shell am start -a android.settings.FINGERPRINT_ENROLL
# PIN 1111, "I agree", then touch the sensor until "Fingerprint added":
adb.exe -e emu finger touch 1; adb.exe -e emu finger remove 1
adb.exe shell svc power stayon true
```

Phases 9 and 10 need Chrome 133, the emulator image's own: Chrome 159
shows Maestro and uiautomator no page content in a normal tab (only a node
"Web View"). If the Play Store has updated Chrome, pause it and go back for
the run, then let it update again:

```bash
adb.exe shell pm disable-user --user 0 com.android.vending
adb.exe shell cmd package uninstall-system-updates com.android.chrome
# afterwards
adb.exe shell pm enable com.android.vending
```

The rollback resets Chrome: open it once by hand and pass its first-run
screens ("Use without an account", "No thanks", "Got it") before the run.

For the autofill flows (`run.sh 9`), `run.sh` switches on Chrome 133's
feature `AutofillVirtualViewStructureAndroid` for the phase only (Chrome's
command-line file `/data/local/tmp/chrome-command-line`, Chrome as the
debug app; the flag `#enable-autofill-virtual-view-structure` itself left
the connect flows' custom tabs without accessibility tree), and
`autofill/chrome.yaml` picks "Autofill using another service" in Chrome's
settings (Chrome 159 offers it without the feature, under "Autofill and
passwords"; the flow takes either path, the feature stays for Chrome 133).
A Google "Set up Quick Share" sheet that Android may lay over the app after
a copy is closed by `vault/steps/quick-share.yaml`. The suggestion "WireVault" under a field is tapped by its place on
the screen (`autofill/steps/suggestion.yaml`, 23 % and 57 % of the
1280 × 2856 emulator): the system's list is not in the view hierarchy
Maestro reads, so another screen size needs new numbers (accepted).
`run.sh` turns WireVault's service off before the flows (they choose it
themselves) and afterwards, also when cut off, puts back what was
there before: the autofill service, the credential providers, Chrome's own
command-line file (kept aside meanwhile) and debug app. WSL's interop drops
adb calls at times (`UtilAcceptVsock … accept4 failed`), so these calls are
tried up to five times and each setting is read back; every step of the
restore runs even when one before failed, and a failed one fails the run.
These helpers live in `settings.sh`; `restore.test.sh` checks them without an
emulator (a fake adb, and `adb=false` for one that never answers):

```bash
docker exec -w /workspace wirevault_mobile_dev sh apps/mobile/e2e/restore.test.sh
```

Once per database: the mobile dev server on port 8088 (database
`wirevault_mobile`, migrated with `npx prisma migrate deploy` in
`apps/server`, web app built into `apps/web/dist`), then the account:

```bash
docker exec -d -w /workspace/apps/server -e BETTER_AUTH_SECRET=<dev value> \
  -e WEB_ROOT=../web/dist -e HIBP_MODE=offline -e HIBP_DATA_DIR=../web/e2e/fixtures/hibp \
  -e RATE_LIMIT_MAX=6000 -e PUBLIC_URL=http://localhost:8088 -e SERVER_PORT=8088 \
  -e REGISTRATION=open wirevault_mobile_dev sh -c 'exec npx tsx src/server.ts > /workspace/tmp/server.log 2>&1'
docker exec -w /workspace wirevault_mobile_dev node apps/mobile/e2e/seed.mjs mobile@example.com
docker exec -w /workspace wirevault_mobile_dev node apps/mobile/e2e/seed.mjs mobile2@example.com 'Mira Sommer'
```

Then Metro on 8087, `scripts/mobile/android.sh install` (also forwards 8087
and 8088) and, through the heavy lock, `apps/mobile/e2e/run.sh`.

The vault flows (`vault/`) need items: `run.sh` writes them with
`npx tsx apps/mobile/e2e/items.mjs mobile@example.com` (the client's stores
in Node, core-wasm in process; it adds only what is missing and removes what
a failed run of `vault/folders.yaml` left). Before that,
`items.mjs mobile2@example.com org mobile@example.com Lese-Org` and
`items.mjs mobile2@example.com reader mobile@example.com` give the account a
vault "Lese-Tresor" of another organisation that it may only read. For the list
speed, `items.mjs <email> bulk 10000` adds 10 000 logins to a vault "Masse".
Phase 5 restarts the dev server in `wirecloud` mode (placeholder WireCloud
settings) with the account's private area suspended, and back afterwards.
Phases 6 and 7 (Task 8) first run `items.mjs mobile@example.com extras` (a
custom type "Netzwerkgerät", a note "Anhänge" with a small and a 25 MB
attachment, the login "Offline-Test"). Phase 8 (Task 9) first runs
`items.mjs mobile@example.com org mobile2@example.com`: an org of both
accounts and the logins "Teilen-Test" (private) and "Org-Teilen-Test" (org
vault) shared with nobody; it prints the second account's account and
membership key fingerprints, which the share flows expect in full. Phase 7 removes the 8088 forward for
`offline/edit.yaml`, changes the password of "Offline-Test" at the server
(`items.mjs … change`), restores the forward and runs `offline/sync.yaml`.
Phase 9 (Task 10) first runs `items.mjs mobile@example.com autofill` (the
login "Autofill-Test" for `http://localhost:8088`, with a code; a login
"localhost" of an earlier save flow goes) and ends Chrome's web sessions, so
the dev server's sign-in page shows its form.
Phase 10 (Task 11) first runs `items.mjs mobile@example.com autofill` (the
login "localhost" of an earlier passkey run goes), copies the test page
`passkeys/rp/` into the dev server's web root (`apps/web/dist/e2e-passkeys`)
and makes WireVault the enabled credential provider (`credential_service`,
`credential_service_primary`); afterwards, also when cut off, both settings
are back and the page is gone. Phase 9 puts both back too: choosing the
autofill service on Android 14+ also makes WireVault the credential
provider. The page is its own relying party: it keeps
the registered public key in its local storage and checks a sign-in's
signature with WebCrypto; it also writes its result into its address
(`?status=registered|signed-in|error-<name>`), which the flows read from the
address bar, as Chrome leaves the page out of the accessibility tree at times.

**Speed of a large vault** (`perf/`, docs/mobile.md "Large vaults"):
`perf/large-vault.sh` unlocks a vault of 10 000 logins in a release build
and prints, per run, the app's `WV-PERF` line (marks since the tap on
"Entsperren", spans, the core requests by type, the native bridge's
crossings), `to-list` (tap to list in ms, without the time on M-Biometrie's
offer) and `PSS` (kB, 10 s after the list), then the median of each value.
Only a build with `EXPO_PUBLIC_WV_PERF=1` writes the line, and only to the
device log. It needs the dev server on 8088 and the emulator (with the
fingerprint enrolled as above, so the offer comes and is declined), no
Metro. The account is `mobile3@example.com` ("Bo Masse", once
`seed.mjs mobile3@example.com 'Bo Masse'`), kept apart from the E2E
accounts; the script adds what is missing to its vault "Masse" with
`items.mjs … bulk`. `android.sh release` bundles in the container with
the timings on (the Windows folder has no workspace packages) and builds a
debug-signed release APK that allows plain http, for measuring only; it
replaces the debug build, so `android.sh install` comes again before
`run.sh`. `first` clears the app's data and connects before unlocking,
`later` restarts the connected app (run `first` before it). The emulator's
state alone changes the times by about a factor of two (an emulator running
for hours against one right after a cold boot, PIN 1111 on the keyguard), so
compare only runs made in the same state:

```bash
# each through the heavy lock
scripts/mobile/android.sh release
scripts/mobile/android.sh install-release  # also forwards 8088
apps/mobile/e2e/perf/large-vault.sh first 3
apps/mobile/e2e/perf/large-vault.sh later 3
```

| Flow                      | Checks                                                                                                                                                                                                                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `errors.yaml`             | no WireVault at the address, a forbidden http address, camera refused (M-Verbinden-Fehler, M-Kamera-aus)                                                                                                                                                                                  |
| `connect.yaml`            | connect in the browser: web sign-in in a Chrome custom tab, "Connect mobile app", back to the app's unlock screen                                                                                                                                                                         |
| `unlock.yaml`             | wrong master password, the right one, M-Biometrie turns the fingerprint on                                                                                                                                                                                                                |
| `lock.yaml`               | the tabs, "Lock now", unlock with the fingerprint                                                                                                                                                                                                                                         |
| `appearance/*.yaml`       | M-14 (run.sh phase 1, after `background.yaml`): the running app's unlock screen with "Appearance" at System, photographed in the system's light mode and again after run.sh switched the system to dark mode (`cmd uimode night yes`); the mode is put back afterwards, also when cut off |
| `background.yaml`         | "Lock when leaving" locks in the background, a restart and a deep link land on the unlock screen                                                                                                                                                                                          |
| `restart/reboot.yaml`     | after `adb reboot` (run.sh, PIN 1111): no fingerprint, the master password once, then the fingerprint again                                                                                                                                                                               |
| `switch/switch.yaml`      | run.sh puts one waiting change into the app's database and ends the account's sessions; another account connects: M-Trennen asks, "Stay connected" keeps the old account, "Discard and disconnect" takes the new one                                                                      |
| `switch/disconnect.yaml`  | disconnect: back to connecting, also after a restart                                                                                                                                                                                                                                      |
| `vault/open.yaml`         | a fresh connect, the master password, no fingerprint                                                                                                                                                                                                                                      |
| `vault/list.yaml`         | M-Tresor: "Recently used" first, then all others with the line below the title                                                                                                                                                                                                            |
| `vault/switch.yaml`       | M-Tresor-wechseln: a vault, favorites, a folder and a collection with their sublevels, all items                                                                                                                                                                                          |
| `vault/folders.yaml`      | folders and collections made, assigned, renamed, moved and deleted, from the vault sheet, the editor and the entry; no actions in a vault with read right                                                                                                                                 |
| `vault/search.yaml`       | M-Suche and M-Suche-leer: hits with their vault, by folder and collection, the type chips, nothing found, no concealed value found                                                                                                                                                        |
| `vault/security.yaml`     | M-Sicherheit: the check on this device, leaked, weak, reused, expiring                                                                                                                                                                                                                    |
| `vault/items.yaml`        | every type: labels and values, leak and expiry notes, hidden values shown and hidden, TOTP, SSH key with certificate and linked server, the Wi-Fi QR code                                                                                                                                 |
| `vault/copy.yaml`         | a copied password pastes; copied again, 31 s later (app in the background) it no longer pastes                                                                                                                                                                                            |
| `vault/codes.yaml`        | M-Codes: codes, time left, copy                                                                                                                                                                                                                                                           |
| `vault/generator.yaml`    | M-Generator: entropy, a new value, options, passphrase, copy                                                                                                                                                                                                                              |
| `edit/create.yaml`        | M-Typauswahl and M-Neu: a login with a generated password and its strength note, then its view                                                                                                                                                                                            |
| `edit/edit.yaml`          | M-Bearbeiten: a changed value, an added field; Cancel with changes asks, "Discard" keeps the saved item                                                                                                                                                                                   |
| `edit/history.yaml`       | M-Verlauf: current and older versions, what the older one has different, restoring it                                                                                                                                                                                                     |
| `edit/types.yaml`         | a custom type in M-Typauswahl: its fields, the required one refused when empty, a choice field                                                                                                                                                                                            |
| `edit/trash.yaml`         | M-Papierkorb: trash from the editor, restore, trash again, empty the trash                                                                                                                                                                                                                |
| `edit/attachment.yaml`    | "Anhang laden": a small and a 25 MB attachment reach the share sheet; run.sh checks no decrypted file is left in the cache                                                                                                                                                                |
| `offline/open.yaml`       | online once before the cut, so the offline copy holds the current values (a blank dev start is retried once)                                                                                                                                                                              |
| `offline/edit.yaml`       | M-Offline: unlock and edit without the server, "1 change is waiting", the app ended and started again offline, the change still there                                                                                                                                                     |
| `offline/sync.yaml`       | back online, the running app notices the server within 30 s: the change goes out and is merged; the password changed on both sides shows M-Konflikt, the other version in the history, the own one kept                                                                                   |
| `suspended/readonly.yaml` | M-Nur-lesen (run.sh phase 5): a suspended area reads and copies, no favorite                                                                                                                                                                                                              |
| `autofill/enable.yaml`    | M-Einstellungen "Autofill" off, M-Autofill-an, the system's choice of the service, back to the vault, then "on"                                                                                                                                                                           |
| `autofill/chrome.yaml`    | Chrome's "Autofill using another service", Chrome restarted                                                                                                                                                                                                                               |
| `autofill/fill.yaml`      | Chrome on `localhost:8088/login`: the suggestion "WireVault", the sheet (unlocking first if locked) with "Autofill-Test", its code note; a tap fills the form                                                                                                                             |
| `autofill/other.yaml`     | the same page on `127.0.0.1`: "0 matching items", the search finds nothing, closing fills nothing                                                                                                                                                                                         |
| `autofill/save.yaml`      | a sign-in typed by hand: the system's save dialog, M-Neu with the site and the user name, saved                                                                                                                                                                                           |
| `passkeys/create.yaml`    | the test page on `localhost:8088` registers: the system's sheet ("Save another way" and WireVault, or WireVault alone after a cold boot), the app's sheet (user, site, the site's logins), "New entry", saved; the page checks the answer                                                 |
| `passkeys/cancel.yaml`    | the page registers again, the app's sheet (now with the login "localhost") left with "Not with WireVault": the page gets NotAllowedError, nothing saved                                                                                                                                   |
| `passkeys/signin.yaml`    | the page signs in: WireVault's passkey in the system's list, the fingerprint (touched by run.sh); the page verifies the signature                                                                                                                                                         |
| `passkeys/locked.yaml`    | the app's process stopped: the system's "WireVault" to unlock, the master password in the app's sheet, then the list and the sign-in                                                                                                                                                      |
| `passkeys/other.yaml`     | `rp.localhost`: WireVault answers with nothing ("No passkeys available"), the page gets NotAllowedError                                                                                                                                                                                   |
| `share/more.yaml`         | M-Mehr: account and server, the org's members (M-Organisation), emergency access without anyone (M-Notfall), M-Einstellungen's rows                                                                                                                                                       |
| `share/send.yaml`         | M-Send and M-Send-Link: a text Send with at most 3 views, the link shown once and handed to the share sheet, then listed in M-Sends                                                                                                                                                       |
| `share/file.yaml`         | a file Send: `send-test.txt` (run.sh puts it into Download) through the document picker, its link shown                                                                                                                                                                                   |
| `share/org-item.yaml`     | an org vault item: the all-members team offered, Mira as member with her membership key's fingerprint in full, shared and taken back                                                                                                                                                      |
| `share/item.yaml`         | M-Eintrag-teilen: "Teilen-Test" to the second account after its key fingerprint shows in full, access to write, taken back                                                                                                                                                                |
