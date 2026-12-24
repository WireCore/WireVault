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

## Hand tests (not automated)

- **Attachment to a share target:** "Anhang laden", then save it to Files or
  Drive, and attach it in a mail app and send the mail later. The app deletes
  its copy when the share sheet returns (and on lock), so check that each
  target received the whole file; a target that reads the file only later
  may find it gone. Repeat with "Sperren beim Verlassen" on.
