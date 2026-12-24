# WireVault for Android and iOS

The mobile app (`apps/mobile`). This document grows with Phase 8; the full
version comes with Task 13.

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
- **iOS** (not built or tested here): `UIPasteboard` with `localOnly` (no
  Handoff to other devices) and an expiration date 30 seconds ahead.

## Offline and editing

- **Offline copy:** as in the desktop app, the server's sync answer and the
  own keys (`/api/v1/sync`, `/api/v1/keys/me`, exactly as sent, so sealed)
  are kept per account in the app's SQLite database. Without the server the
  vault unlocks with the master password (or the fingerprint) from that copy
  and reads from it. The keys answer contains the account key wrapped by the
  master password, the same wrap the server holds. Disconnecting, another
  account and an ended session delete the copy.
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
- **Requests** (M-Sends, "Anfragen"): listed; "Ansehen" takes the waiting
  submissions into their vault as notes (the client's intake). New
  requests, deleting Sends and requests and discarding a failed submission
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
  they survive disconnecting.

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
  domain. The app fills only logins of the reported site, but cannot tell a
  real browser from an app that claims, say, `bank.example`; the user sees
  the reported site in the sheet's title ("Ausfüllen auf bank.example").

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
  are checked by the core, core-native, the extension's WebCrypto code and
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
  answer. If the system then refuses the answer (the request is gone),
  the passkey is taken out again (a new login goes to the trash). A passkey of the call's exclude list shows the extension's note,
  then the page gets InvalidStateError.

## Hand tests (not automated)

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
