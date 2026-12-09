# Passkey spike results

The spike extension (`apps/extension`, WXT 0.20, MV3) overrides `navigator.credentials.create/get` in the page's MAIN world (`passkey-main.content.ts`), relays to the background (`passkey-relay.content.ts`, `background.ts`) and keeps ES256 credentials in `storage.local`. Attestation is `none`, flags are UP|UV(|AT), transports `['internal']`.

## Result per browser

| Browser                             | Result                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------- |
| Chromium 159 (Playwright, headless) | works: register and sign in against a real relying party, `signCount` grows |
| Firefox 128+ (MV3 build)            | pending, manual test (see checklist)                                        |
| Edge                                | pending, manual test (see checklist)                                        |

### Chromium

Test: `apps/extension/e2e/passkey.spec.ts`, relying party `apps/extension/e2e/rp/` (`@simplewebauthn/server` 14, `@simplewebauthn/browser` 14, `rpID: 'localhost'`, origin `http://localhost:5174`, `requireUserVerification: true`, in-memory store). No virtual authenticator is attached, so only the extension can answer.

- Without the extension the page stays at `idle`: the browser opens its own passkey UI, which nobody answers in headless mode, so there is neither a result nor an error (red run).
- With the extension: `registered`, then `signed in`; the RP verifies the attestation (`none`), the ES256 signature and the counter. A second sign-in is verified with `newCounter` one higher (the RP rejects counters that do not grow).
- The extension loads in headless Chromium without a display: `chromium.launchPersistentContext('', { channel: 'chromium', args: ['--disable-extensions-except=…', '--load-extension=…'] })` (new headless mode). No `xvfb-run` is needed in the `wirevault_e2e` image.
- The test runs in about 2 s. It uses an empty profile directory, so a run never sees another run's stored passkeys.

### What the Chromium result implies for Edge

Edge is Chromium-based and shares the extension API and `navigator.credentials`, so the same override should work. Still to check by hand: Edge's own passkey UI (Windows Hello, Microsoft account passkeys) may open in addition to or before the extension answers, and Edge's autofill for passkeys (conditional UI) is its own code path.

## Manual test checklist (Firefox and Edge)

Both are marked "pending, manual test": the agent has no GUI.

Use a fresh or throwaway browser profile, never your everyday one: the spike registers passkeys on webauthn.io and stores their private keys unencrypted in the extension's `storage.local`, so they are lost with the extension. It only runs on `http://localhost/*` and `https://webauthn.io/*`.

Build and load:

1. `npm run build -w @wirevault/extension` (Chromium/Edge: `apps/extension/.output/chrome-mv3`) and `npm run build:firefox -w @wirevault/extension` (Firefox: `apps/extension/.output/firefox-mv3`).
2. Edge: `edge://extensions`, switch on developer mode, "Load unpacked", pick `.output/chrome-mv3`.
3. Firefox (128 or newer): `about:debugging#/runtime/this-firefox`, "Load Temporary Add-on…", pick `.output/firefox-mv3/manifest.json`. The add-on is gone after a restart. If the page was open before loading, reload it so the content scripts are injected.

Pages:

- Local RP: `cd apps/extension && node e2e/rp/server.ts`, open `http://localhost:5174/`. Press "Register", then "Sign in" twice. Stop the server afterwards.
- `https://webauthn.io`: register a username, sign out, sign in again. It uses a different `rpId` and discoverable credentials.

Observe and write down, per browser and page:

1. Does the browser's own passkey dialog (Windows Hello, Firefox/Edge sheet) appear anyway, before, after or instead of the extension's answer? Does the call resolve without any dialog?
2. `mediation: 'conditional'`: on webauthn.io, focus the username field and see whether a passkey suggestion appears in the autofill list and whether the extension is asked. (Expected: the spike does not handle it and falls through to the browser.)
3. `allowCredentials` with foreign IDs: in the page console run `navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), rpId: location.hostname, allowCredentials: [{ type: 'public-key', id: new Uint8Array(16) }] } })`. Expected: the call goes to the browser (prompt for a security key or "no passkeys"), not to the extension; check it does not hang and that no extension credential is offered.
4. Does the extension's stored credential survive a browser restart (Edge: yes, `storage.local`; Firefox: only if installed permanently or signed)?
5. Console errors of the extension (background service worker in `edge://extensions`, "Inspect"; Firefox: "Inspect" in `about:debugging`).

## Known limits of the spike (Phase 3 must-fixes)

- The background trusts `origin` and `rpId` from the page's `postMessage`. Any page can ask for an assertion for another `rpId`. Phase 3 must take the origin from `sender.origin`/`sender.url` and check that `rpId` is a registrable suffix of it.
- The relay's `runtime.sendMessage` has no `catch`: an error in the background leaves the page's promise pending forever.
- Errors are a generic `DOMException`; the spec wants `NotAllowedError`, `InvalidStateError`, `NotSupportedError` as appropriate.
- Not handled: `pubKeyCredParams` (ES256 is assumed), `excludeCredentials`, `signal` (abort), `mediation: 'conditional'`, iframes (cross-origin `crossOrigin`/`topOrigin`), `toJSON()` on the credential, `getClientExtensionResults`.
- The private key is stored unencrypted in `storage.local` (Phase 3 puts it in the vault).
- `host_permissions: <all_urls>` is for the spike only.
- The Firefox build warns about `data_collection_permissions`.

## Risks for Phase 3

- Conflict with the built-in passkey managers: the page may see two prompts, or the browser's prompt may win. The extension must decide per request whether to answer or to fall back, and the fallback to the original API must stay intact.
- Sites with a strict CSP: the MAIN-world script is injected by the extension, so page CSP does not block it in Chromium or Firefox MV3, but this was only tested against a page without CSP.
- Timing: `document_start` in the MAIN world must run before the site's own scripts, otherwise sites that cache `navigator.credentials.create` first bypass the extension.
- Iframes and origin checks (embedded login forms, `all_frames`).
- Firefox needs 128+ for MAIN-world content scripts; older versions are out.

## Recommendation for Phase 3

Passkeys through an extension are feasible in Chromium as planned. Build Phase 3 on this approach, but fix the must-fixes above first, then test Firefox and Edge by hand (checklist above) before any promise is made about them. Treat the conditional-UI case as optional until its behaviour is known.
