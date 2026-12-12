# Passkeys in the browser extension

Phase 0 showed in a spike that an extension can answer a page's WebAuthn calls in Chromium (results below). Phase 3 built it into the extension. This page records the shipped state and what is still open; the protocol (the `passkey` field) is in [CLIENT.md](../CLIENT.md#field-type-passkey).

## State after Phase 3

The extension wraps `navigator.credentials.create/get` in the page's own world (`passkey-main.content.ts`, registered at runtime with `world: 'MAIN'` at `document_start` in every frame) and relays the call through its isolated world (`passkey-relay.content.ts`) to the background (`utils/passkeys.ts`, `utils/webauthn.ts`), which makes and uses ES256 keys. Both scripts are registered only while the optional `<all_urls>` permission is granted; the popup asks for it ("Allow on all sites"). The private key is a `passkey` field of an encrypted vault item; keys are created and used in the background only, never in the page or in `storage.local`.

| Browser                                 | Result                                                                                                                                                                                                                        |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chromium (Playwright, headless)         | works: `apps/extension/e2e/passkey.spec.ts` and `flow.spec.ts` save, sign in (counter 0, the entry unchanged), fall back to the browser, hand a foreign `rpId` to the browser, ask before `excludeCredentials`, honour aborts |
| Firefox 140 or newer (Android 142), MV3 | pending, manual test                                                                                                                                                                                                          |
| Edge                                    | pending, manual test                                                                                                                                                                                                          |

The manual steps for Firefox and Edge are in [extension.md](extension.md#manual-test-checklist-firefox-and-edge) (steps 14 to 17, and 10 and 18 for the sandbox and storage checks).

### How a call is answered

- **Origin and relying party** come from the browser's `sender` (the frame's URL and the top page's), never from the page's message. The `rpId` must be the frame's host or a registrable suffix of it (by the public suffix list, never a public suffix itself). A foreign `rpId` goes to the browser without a question (it applies its own `rpId` and Related Origin Requests checks); WireVault signs nothing for it.
- **Frames:** every frame from the calling one up to the top page must be of one origin (WireVault's answer says `crossOrigin: false`). The background compares the frame with the top page (from `sender`); the relay checks the frames between them, which its isolated world reads and page scripts cannot change (a frame of another origin cannot be read at all).
- **Cross-origin frames**, requests over the relay's bounds (more than 64 credential ids, names over 256 characters and the like), `mediation: 'conditional'`, `pubKeyCredParams` without ES256 (`-7`), a locked vault, no matching passkey, passkeys switched off (globally or for the site, in the popup) and a declined question all go to the browser's own implementation, unchanged.
- **The question** is shown in a closed shadow root. Nothing is created or signed before the user's trusted click there, through the same click gate as the autofill list (at least 300 ms visible and unstyled by the page).
- **Create:** into an entry that fits the page (writable, fewer than 8 passkeys, not an `https` entry from an `http` page) or a new login entry in the default vault. "Never on this site" lets the browser answer there from then on.
- **`excludeCredentials`:** if the vault holds one of them, the user is asked first; after the click the page gets `InvalidStateError`. Declined, the browser answers, as for any declined question, so a page cannot probe without the user.
- **Abort and timeout:** an aborted `signal` gives `AbortError`, also while the question is open (it closes). The page's `publicKey.timeout` (5 minutes without one) gives `NotAllowedError` and closes the question too, so an ignored question does not block the frame's next call. Aborted after the user's click, a passkey whose save has not begun is not saved.
- **The answer:** attestation `none`; flags UP, UV, BE and BS (backup eligible and backed up, as the passkey syncs with the vault) and AT on creation; `authenticatorAttachment: 'platform'`, transports `['internal']`; `clientDataJSON` with `crossOrigin: false`; `toJSON()` and `getClientExtensionResults()` (`credProps` on request). The signature counter is always 0 and never written back, so a sign-in adds no version to the item's history.

### What the spike listed as must-fixes

| Spike limit                                                  | Now                                                                          |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Origin and `rpId` trusted from the page's `postMessage`      | from `sender`, `rpId` checked against the frame's host                       |
| The relay's `runtime.sendMessage` without `catch`            | any failure goes to the browser's implementation                             |
| Generic `DOMException`                                       | `NotAllowedError`, `InvalidStateError`, `AbortError` as in the specification |
| `pubKeyCredParams`, `excludeCredentials`, `signal` unhandled | handled as above                                                             |
| `mediation: 'conditional'`, iframes                          | go to the browser (conditional UI is not offered)                            |
| `toJSON()`, `getClientExtensionResults()` missing            | present                                                                      |
| Private key unencrypted in `storage.local`                   | in the encrypted vault item; the spike's key is removed at start             |
| `host_permissions: <all_urls>`                               | optional `<all_urls>`, no `host_permissions` in a store build                |
| Firefox warning about `data_collection_permissions`          | declared (`authenticationInfo`), `strict_min_version` 140                    |

### Still open

- Firefox and Edge are untested at runtime (checklist above): how the browser's own passkey UI (Firefox's sheet; Windows Hello and Microsoft account passkeys in Edge) interacts with the extension's question, and whether Firefox reports `sender.origin` for sandboxed frames (without it the background skips its sandbox check).

Accepted, as they are:

- The page gets a plain object, not a real `PublicKeyCredential` (`instanceof` is false).
- The UV flag is always set, also for `userVerification: 'required'`, although the extension asks for no PIN or biometric at that moment: unlocking the vault with the master password counts as the verification.
- A page can see the overlay's host element appear (not its closed shadow root), so a question on `get` tells it that the vault holds a passkey for its `rpId`; the browser's own sheet shows the same. The overlay is one host per frame, shared by the autofill script and the passkey relay.
- Without a writable vault to save into, a `create` without an excluded credential goes to the browser at once, while one with an excluded credential in the vault shows the question first: the time to the answer differs. The question still needs the user's click before the page learns anything.
- Passkeys saved with builds from before the Phase 3 final fixes may be refused by strict relying parties; only development data has them.
- The signature counter is always 0 (as synced passkeys send), so a relying party cannot spot a cloned passkey by its counter.
- No conditional UI (passkeys in the autofill list of a user name field).

## Phase 0 spike

The spike extension (WXT 0.20, MV3) overrode `navigator.credentials.create/get` in the page's MAIN world, relayed to the background and kept ES256 credentials in `storage.local`, with host permissions for `http://localhost/*` and `https://webauthn.io/*` only. Attestation was `none`, flags UP|UV(|AT), transports `['internal']`.

### Chromium

Test: `apps/extension/e2e/passkey.spec.ts` (since rewritten for Phase 3), relying party `apps/extension/e2e/rp/` (`@simplewebauthn/server` 14, `@simplewebauthn/browser` 14, `rpID: 'localhost'`, origin `http://localhost:5174`, `requireUserVerification: true`, in-memory store). No virtual authenticator was attached, so only the extension could answer.

- Without the extension the page stays at `idle`: the browser opens its own passkey UI, which nobody answers in headless mode, so there is neither a result nor an error (red run).
- With the extension: `registered`, then `signed in`; the RP verifies the attestation (`none`), the ES256 signature and the counter. A second sign-in is verified with `newCounter` one higher (the RP rejects counters that do not grow).
- The extension loads in headless Chromium without a display: `chromium.launchPersistentContext('', { channel: 'chromium', args: ['--disable-extensions-except=…', '--load-extension=…'] })` (new headless mode). No `xvfb-run` is needed in the `wirevault_e2e` image.

### What the Chromium result implies for Edge

Edge is Chromium-based and shares the extension API and `navigator.credentials`, so the same override should work. Still to check by hand: Edge's own passkey UI (Windows Hello, Microsoft account passkeys) may open in addition to or before the extension answers, and Edge's autofill for passkeys (conditional UI) is its own code path.

### Risks the spike named

- Conflict with the built-in passkey managers: the page may see two prompts, or the browser's prompt may win. The extension decides per request whether to answer or to fall back, and the fallback to the original API stays intact (manual check for Firefox and Edge).
- Sites with a strict CSP: the MAIN-world script is injected by the extension, so page CSP does not block it in Chromium or Firefox MV3; tested only against pages without a CSP.
- Timing: the MAIN-world script must run before the site's own scripts, otherwise sites that keep `navigator.credentials.create` first bypass the extension (`document_start`).
- MAIN-world content scripts registered at runtime need Firefox 128 or newer; the extension requires 140 anyway (for `data_collection_permissions`).
