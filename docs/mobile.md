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
