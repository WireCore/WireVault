# Extension runtime spike (Phase 3, Task 1)

What works under Manifest V3, measured before the extension is built. The spike ran on a throwaway state of `apps/extension` (WXT 0.20.27, Vite 8, `@wxt-dev/module-vue`, WireLayer 0.20, `core-wasm` built by wasm-bindgen 0.2.130); only this document is kept.

Setup:

- Chromium: Playwright 1.65.2 in the `wirevault_e2e` container, headless, the extension loaded with `launchPersistentContext` + `--load-extension` (as in `e2e/passkey.spec.ts`).
- Test pages: a throwaway Node server on `http://localhost:5175` (hostile pages, connect page, cross-origin iframe on `http://127.0.0.1:5175`).
- Question 5: the real server from `apps/server/dist` in the E2E container against the E2E database (`prisma migrate reset` first, as `apps/web/playwright.config.ts` does). No stub server.
- Firefox: `npm run build:firefox` and `web-ext lint` (10.10.0) only; Playwright cannot load extensions into Firefox. Everything that needs a real Firefox is in the checklist at the end.

Nothing found blocks the plan. Several details change how Tasks 4 to 11 must build things; they are listed per question and collected in [Changes for later tasks](#changes-for-later-tasks).

## Summary

| #   | Question                                | Chromium result                                                                                                                                                                                                                    | Firefox                  |
| --- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| 1   | WireLayer dialog in a shadow DOM        | works on `* { all: unset }` + `html { font-size: 2px }` and on `default-src 'none'`, light and dark, fonts load, typing and Escape work; needs rem → px, `:host` reset, an inner `<html>`, document-level `@property`/`@font-face` | manual                   |
| 2   | WireLayer in the popup                  | works under `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`, no CSP errors; the body font must be set explicitly                                                                                                         | manual                   |
| 3   | `core-wasm` in the background, Argon2id | decrypts in the service worker (init 33 ms, `openItem` 3 ms); needs `'wasm-unsafe-eval'` explicitly; Argon2id unlock 180 ms in a popup worker                                                                                      | build ok, runtime manual |
| 4   | `storage.session`                       | survives a stopped service worker, gone after the browser ends; content scripts denied by default                                                                                                                                  | no `setAccessLevel`      |
| 5   | Bearer from the background              | no CORS needed with a host permission; without it `Failed to fetch`; `permissions.request` cannot be answered in headless tests                                                                                                    | manual                   |
| 6   | Public suffix library                   | `tldts` 7.6.7 (MIT, 50 KB gzip, list current) with `allowPrivateDomains: true`; supplied by JS, not embedded in `core-wasm`                                                                                                        | same code                |
| 7   | `postMessage` to a content script       | works with a content script registered at runtime; a cross-origin iframe is rejected                                                                                                                                               | manual                   |

## 1. WireLayer dialog in a shadow DOM

**Answer:** WireLayer works inside a shadow root on hostile pages in Chromium, in light and dark mode, with its own fonts, once the CSS is adapted. Without the adaptation the aggressive page shrinks the whole UI to 1/8.

**What was tested:** a content script mounts a Vue app with WireLayer `Dialog` + `DialogContent` (`portal-target` = an element inside the shadow root), `Input`, `Listbox` and `Button` on two pages:

- aggressive: `html { font-size: 2px !important } * { all: unset !important } body { font-family: serif !important; color: red !important }`
- strict: response header `Content-Security-Policy: default-src 'none'`

Three ways of injecting the CSS, each in light and dark mode (12 runs):

- `wxt`: WXT's `createShadowRootUi` with `cssInjectionMode: 'ui'` unchanged. It fetches the entry CSS, replaces `:root` with `:host`, prepends `:host { all: initial !important }`, puts the CSS into a `<style>` inside the shadow root under an inner `<html>` element, and moves `@property` and `@font-face` rules into a `<style>` in the document head.
- `adopted`: the same CSS, but through constructed style sheets (`shadowRoot.adoptedStyleSheets` and `document.adoptedStyleSheets` for `@property`/`@font-face`), and rem converted to px in the CSSOM.
- `adopted` + Ark's `EnvironmentProvider` pointing at the shadow root.

**Evidence** (computed styles of the `Button`, read by Playwright through the open shadow root):

| Page       | Injection | Font                       | Font size | Button height | Dialog background (light / dark)     | Typing, Escape | CSP violations |
| ---------- | --------- | -------------------------- | --------- | ------------- | ------------------------------------ | -------------- | -------------- |
| aggressive | `wxt`     | Schibsted Grotesk Variable | 1.75 px   | 5 px          | rgb(255, 255, 255) / rgb(12, 12, 12) | yes, yes       | none           |
| aggressive | `adopted` | Schibsted Grotesk Variable | 14 px     | 40 px         | rgb(255, 255, 255) / rgb(12, 12, 12) | yes, yes       | none           |
| strict     | `wxt`     | Schibsted Grotesk Variable | 14 px     | 40 px         | rgb(255, 255, 255) / rgb(12, 12, 12) | yes, yes       | none           |
| strict     | `adopted` | Schibsted Grotesk Variable | 14 px     | 40 px         | rgb(255, 255, 255) / rgb(12, 12, 12) | yes, yes       | none           |

`document.fonts` reported the Latin face of Schibsted Grotesk as `loaded` in every run; the dialog shadow (`0 24px 48px -20px`, needs the `--tw-*` `@property` defaults) and `border-style: solid` (`--tw-border-style`) were correct, so the document-level `@property` rules work from both a `<style>` and an adopted sheet. The `EnvironmentProvider` changed nothing: focus, typing and Escape already worked without it.

What went wrong on the way, and why:

- **rem follows the page.** `html { font-size: 2px }` makes every `rem` in Tailwind and WireLayer 2 px: text 1.75 px, buttons 5 px (`wxt` on the aggressive page). The UI must not use `rem`; converting `rem` to `px` (×16) fixes it.
- **Only values, never selectors.** A first attempt replaced `…rem` in the CSS text. It also rewrote the escaped class name `.h-\[var\(--wc-control-h-md\,2\.5rem\)\]` (WireLayer's button height), so buttons lost their height (20 px instead of 40 px). The conversion must work on declaration values only (PostCSS at build time, or the CSSOM as the spike did).
- **The `:host` reset needs an inner `<html>`.** `:host { all: initial !important }` is necessary (it beats the page's `* { all: unset !important }` on the host element), but it also wins over Tailwind preflight's `html, :host { font-family: … }`, so the text fell back to Times New Roman. With an inner `<html>` element as root (WXT does this) the preflight rules apply there.
- **Fonts:** `@font-face` inside a shadow root is ignored, so it has to go to the document. WXT builds content scripts as a library and inlines the fonts as `data:` URLs into the content-script CSS (even with `assetsInlineLimit: 0`): 242 KB CSS for eight font faces. These loaded on the `default-src 'none'` page in Chromium, so `web_accessible_resources` for fonts was not needed. WXT adds the content-script CSS to `web_accessible_resources` itself (`use_dynamic_url: true`).
- **Light and dark:** `data-mode="light|dark"` on a wrapper inside the shadow root switches the theme. Following the system setting without `data-mode` was not tested: the theme's `:root:not([data-mode])` selectors become `:host:not([data-mode])` after the `:root` → `:host` rewrite, and whether that still matches is doubtful, so the content script should set `data-mode` itself (from `prefers-color-scheme`).
- **zag warning:** with the host appended to `document.documentElement` (the spike's `adopted` runs), zag's `ariaHidden` logged `target … not contained inside …` and did not hide the page from assistive technology behind the modal. Appended to `<body>` (WXT's default) there was no warning.
- **404 in the console:** the aggressive page and the connect page each logged one `Failed to load resource … 404`: the browser's request for `/favicon.ico`, which the throwaway test server did not serve. It is not from the extension.
- **Size:** the spike content script was 413 KB JS (Vue + Dialog, Input, Listbox, Button) + 242 KB CSS.

**Decision for T7, T8, T9, T10:**

- Use WXT's `createShadowRootUi` (`cssInjectionMode: 'ui'`, anchored to `<body>`), with a build-time PostCSS step that converts `rem` to `px` in the content-script CSS only (values only). The popup keeps `rem`.
- Set `data-mode` on the root wrapper from `matchMedia('(prefers-color-scheme: dark)')` and follow its `change` event.
- Use `mode: 'closed'` for production so page scripts cannot read suggestions (usernames) from the shadow tree; E2E builds need `open` because Playwright only pierces open shadow roots.
- Keep the `adopted` variant as the fallback if Firefox applies the page CSP to the injected `<style>` elements (see checklist): constructed style sheets are not subject to `style-src`. It renders identically in Chromium. Its host must hang on `<body>` as well, not on `document.documentElement` as in the spike (zag warning above).
- Ship only the Latin and Latin Extended font subsets in content scripts if the CSS size matters.

**Limits:** Chromium only; no page that removes foreign nodes or uses `MutationObserver` against injected elements; no right-to-left page; no page with its own `@property` rules of the same names (`--tw-*`), which would collide at document level.

## 2. WireLayer in the popup

**Answer:** works. The popup (opened as `chrome-extension://<id>/popup.html`) rendered the same WireLayer dialog, input, list and buttons with the WireLayer fonts, Escape closed the dialog, and the console had no errors or CSP violations under `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`. The popup CSS was 36.7 KB, fonts as separate files (`assetsInlineLimit: 0`).

**Evidence:** first run: button font `"DejaVu Sans", Arial, sans-serif`, `document.fonts.check(… Schibsted Grotesk …)` false. That font is in none of our CSS: Chrome sets its own `body` font on extension pages, and the element inherits from `body`, not from preflight's `html`. A rule inside `@layer base` lost against it (layered rules lose to unlayered ones); an unlayered `body { font-family: var(--font-sans); }` fixed it (font Schibsted Grotesk, check true).

**Decision for T5 and T6:** the popup CSS is `@import 'tailwindcss'; @import '@wirecore/wirelayer-vue/theme.css'; @import '@wirecore/wirelayer-vue/fonts.css';` with the `wirelayer()` Vite plugin before `tailwindcss()` (as in the web app) plus an unlayered `body` font rule. Tailwind stays: WireLayer's `theme.css` is built on it.

**Limits:** the real toolbar popup (size limits, closing on blur) was not opened; headless Chromium has no toolbar.

## 3. `core-wasm` in the background, Argon2id in the popup worker

**Answer:** `core-wasm` runs in the Chrome service worker and decrypts an item. The manifest must list `'wasm-unsafe-eval'` explicitly. Argon2id in a Web Worker of the popup takes about 0.2 s for an unlock.

**Evidence:**

- A login item sealed in Node with `core-wasm` (`sealItem`, fixed 32-byte key via `unsafeKeyHandle`) was opened in the service worker with `openItem`: title `Spike login` back. `init` 33 ms, `openItem` 3 ms.
- Without `'wasm-unsafe-eval'` (`script-src 'self'; object-src 'self'`) and also with no `content_security_policy` key at all (Chrome's MV3 default), both the service worker and the popup worker fail: `CompileError: WebAssembly.instantiateStreaming(): … neither 'wasm-eval' nor 'unsafe-eval' is an allowed source of script …`.
- Bundling: WXT builds the background and content scripts as a library, and Vite inlines assets there. Importing `core_bg.wasm?url` like the web app inlined the wasm as base64, and the glue's fallback `new URL('core_bg.wasm', import.meta.url)` inlined it a second time: `background.js` 7.87 MB, `init` 185–212 ms. With the wasm as a plain file (`public/core_bg.wasm`, loaded from `new URL('/core_bg.wasm', self.location.href)`) and the glue fallback replaced by `undefined` in a small Vite `transform` plugin, `background.js` was 25.7 KB and `init` 38 ms. The popup worker (normal Vite build) still emitted its own hashed copy of the wasm.
- Argon2id in a module Web Worker started from the popup, parameters from `setupAccount`: `m = 65536` KiB, `t = 3`, `p = 1`. `unlockAccount` (one Argon2id plus unwrapping): 180 ms; `setupAccount` (password plus recovery codes): 1.66 s. These are the kept runs; earlier runs, whose raw files were overwritten, gave 175–194 ms and 1.6–2.0 s. Headless Chromium in the container, so a desktop browser will differ.
- Firefox: the build has `background.scripts` (event page, not a service worker) and the same CSP; `web-ext lint`: 0 errors.

**Decision for T2 and T6:**

- Manifest: `content_security_policy.extension_pages = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"`.
- One `core_bg.wasm` file in the extension root, loaded by URL in the background and in workers (`browser.runtime.getURL('/core_bg.wasm')` or `new URL('/core_bg.wasm', self.location.href)` where `browser` is missing); `packages/client` must let the caller pass the wasm URL instead of importing `?url` itself. Keep the glue's `import.meta.url` fallback out of library builds (plugin as above, or an explicit `module_or_path` everywhere plus a check that no `data:application/wasm` ends up in `background.js`).
- Unlock (Argon2id) runs in a popup worker as planned; decrypting for autofill runs in the background.

**Limits:** the Firefox background (event page) was not run; service-worker cold start with wasm was measured only after the extension had started once.

## 4. `storage.session`

**Answer:** the state survives a stopped service worker and is gone after the browser ends. Content scripts cannot read it in Chrome unless the access level is widened.

**Evidence:**

- Stopping the service worker: `ServiceWorker.stopAllWorkers` over CDP from an extension page. CDP reported `running → stopping → stopped`, then `starting → running` when an extension page sent a message. The new worker had a new `startedAt`, its in-memory counter was back to 0, and `storage.session` still held `probe: 'session-value'` and the connect token from question 7.
- Browser end: closing the persistent context and starting it again on the same profile directory: `storage.session.get(null)` returned `{}`, `storage.local` still had `probe: 'local-value'`.
- Content script on a page: default `Error: Access to storage is not allowed from this context.`; after `setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' })` allowed; after `setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })` denied again.
- Firefox (MDN compat data shipped with `web-ext`): `storage.session` since 115, `setAccessLevel` not supported.
- Testing note: Playwright's `Worker` handle dies with the stopped worker and Playwright did not report the restarted one (`waitForEvent('serviceworker')` timed out). Talking to the background through an extension page (`popup.html` + `runtime.sendMessage`) worked throughout.

**Decision for T6:**

- Keep the unlocked state in `storage.session`; call `browser.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })` at background start (feature-detected for Firefox) and never let content scripts read keys; they ask the background for what they need.
- If Firefox lets content scripts read `storage.session` (checklist step 18), do not store key material there in plain form on Firefox: wrap it with a non-extractable AES-GCM `CryptoKey` that is created on `runtime.onStartup` and kept in the extension origin's IndexedDB, which content scripts (running with the page's origin) cannot open. `storage.session` then holds only ciphertext that still disappears when the browser ends.
- E2E tests reach the background through an extension page, not through Playwright's `Worker` handle.

**Limits:** Chrome's own idle stop (about 30 s) was not waited for: with a debugger attached Chrome does not stop the worker, so the stop was forced. Whether Firefox exposes `storage.session` to content scripts is in the checklist.

## 5. Bearer from the background

**Answer:** with a host permission for the server, `fetch` from the service worker with an `Authorization: Bearer` header needs no CORS headers on the server, also for non-simple requests. Without the permission the request fails.

**Evidence** (real server, `cors: { origin: false }`, Helmet as in production; user signed up through `POST /api/auth/sign-up/email`, the signed session cookie value used as bearer token; the extension has `host_permissions: ['http://localhost/*']`):

| Request from the service worker                                              | Result                                                                                |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /api/v1/sync`, bearer token                                             | `403 {"code":"K-PR"}` (session recognised, key proof missing, as for any new session) |
| `GET /api/v1/sync`, no token / token `x.y`                                   | `401 {"code":"A-NA"}`                                                                 |
| `DELETE /api/v1/keys/me/pending`, bearer (would need a preflight under CORS) | `403 {"code":"K-PR"}`                                                                 |
| `GET http://127.0.0.1:8080/api/v1/sync` (no permission)                      | `TypeError: Failed to fetch`                                                          |
| `GET /api/auth/get-session`, bearer                                          | `403 {"code":"PV-SVC"}` (bearer refused on `/api/auth`, as designed)                  |

No response carried `Access-Control-Allow-Origin`, all bodies were readable, and the server did not object to the `chrome-extension://` origin.

`permissions.request({ origins: ['http://127.0.0.1/*'] })` from the popup, both through `evaluate` and through a click on a button, stayed pending: headless Chromium shows the permission prompt and nobody can answer it.

**Decision for T5 and T6:**

- The server needs no CORS change. Request the server origin through `optional_host_permissions` from a click in the popup or options page, then use bearer `fetch` from the background only.
- E2E builds put the test server origin into `host_permissions` (for example through an environment variable read in `wxt.config.ts`); the real grant dialog is a manual test.
- The extension never calls `/api/auth/*` (PV-SVC); it ends its session with `DELETE /api/v1/sessions/:id` as planned.

**Limits:** the token came from a cookie sign-up, not from the planned `POST /api/v1/extension/sessions`; the key proof with the bearer session was not done (T6). Firefox MV3 treats host permissions as user-revocable; see the checklist.

## 6. Public suffix library

**Answer:** use `tldts` with `allowPrivateDomains: true`, called from JavaScript and passed into the core.

**Evidence** (esbuild, minified ESM bundle of `getDomain` only, in the dev container):

| Library              | Version, last publish | Licence        | Minified | gzip  | Notes                                                                                          |
| -------------------- | --------------------- | -------------- | -------- | ----- | ---------------------------------------------------------------------------------------------- |
| `tldts`              | 7.6.7, 2026-12-11     | MIT            | 141 KB   | 50 KB | list built in from publicsuffix/list, new release every few days; IPs and `localhost` → `null` |
| `tldts-experimental` | 7.6.7, 2026-12-11     | MIT            | 117 KB   | 53 KB | probabilistic lookup, larger after gzip                                                        |
| `psl`                | 1.15.0, 2024-12-02    | MIT            | 161 KB   | 45 KB | list two years old; returns `0.1` for `192.168.0.1`                                            |
| `parse-domain`       | 8.4.2, 2026-11-13     | MIT            | 93 KB    | 38 KB | different API (labels), not tried further                                                      |
| Rust `psl` crate     | 2.1.276, 2026-12-09   | MIT/Apache-2.0 | –        | –     | compiled list for embedding in `core-wasm`; wasm size not measured                             |

`tldts` results (with `allowPrivateDomains: true` / default):

- `a.github.io` → `a.github.io` / `github.io`, `b.github.io` → `b.github.io` / `github.io`: the default treats both as the same site. T4's test `domain_does_not_cross_public_suffix` needs `allowPrivateDomains: true`.
- `bank.example.co.uk` → `example.co.uk`; `foo.bar.s3.amazonaws.com` → `bar.s3.amazonaws.com`; `foo.appspot.com`, `host.vercel.app`, `x.pages.dev` stay separate sites.
- `localhost`, `192.168.0.1`, `[::1]` → `null`.
- Punycode in, punycode out (`xn--bcher-kva.example`); browsers hand over hosts in punycode (`URL.hostname`).
- 100,000 calls in 45 ms (Node).

**Decision for T4 and T7:**

- `crates/core` keeps the `PublicSuffix` trait supplied by the caller; `core-wasm` does not embed a list. The web app, which does no matching, does not grow, and list updates come with `npm update` instead of a Rust release.
- The wasm export takes the lookup as a JS function: `urlMatches(value, mode, pageUrl, registrableDomain: (host: string) => string | null)`, implemented in Rust as a `PublicSuffix` over `js_sys::Function`. The plan's `urlMatches(value, mode, pageUrl)` gains this fourth argument. The extension passes `(host) => getDomain(host, { allowPrivateDomains: true })`.
- `null` (IP address, `localhost`, unknown suffix) means: compare the exact host. Rust tests use a small fixed test implementation of the trait.
- `tldts` becomes a dependency of the extension only (it is already in the lockfile through `better-auth` and `jsdom`, 7.6.6).

## 7. `window.postMessage` to a content script on the server origin

**Answer:** works in Chromium with a content script registered at runtime for the server origin.

**Evidence:**

- The content script was registered from the background with `scripting.registerContentScripts([{ id: 'connect', matches: ['http://localhost/*'], js: ['content-scripts/spike-connect.js'], runAt: 'document_start' }])` (WXT `registration: 'runtime'`); Chrome reported `persistAcrossSessions: true`, `world: 'ISOLATED'`.
- The page (`Content-Security-Policy: default-src 'self'`, as the server sends) posted `{ type: 'wirevault:connect', token, sessionId, server }` to `location.origin`. A cross-origin iframe (`http://127.0.0.1:5175`) posted the same type to its parent with `'*'`.
- The content script saw both: `[http://127.0.0.1:5175 accepted=false][http://localhost:5175 accepted=true]` (check: `event.origin === location.origin && event.source === window`).
- It relayed the accepted message with `runtime.sendMessage`; the background stored `{ connectToken: 'tok-123', connectFrom: 'http://localhost:5175' }` (from `sender.origin`) in `storage.session` and answered; the content script posted `{ type: 'wirevault:connected' }` back and the page showed "connected".

**Decision for T5:**

- Register the connect script at runtime for the entered server's host, after the host permission is granted; unregister it when the server changes. Match patterns and host permissions ignore the port: the spike registered `http://localhost/*` and it ran on `localhost:5175`. The script therefore runs on every port of that host, and the registration cannot make the origin exact.
- The content script's `event.origin` check is only a pre-filter. The exact check is in the background: `sender.origin` (Firefox 126+, Chrome 80+) must equal the stored server origin in full (scheme, host and port), and the message's `server` field must equal it too. Anything else is dropped.
- Reply only with `targetOrigin = location.origin`, never `'*'`.

**Limits:** `event.source === window` under Firefox's Xray wrappers is untested (checklist).

## Changes for later tasks

- **T2 (`packages/client`):** the caller passes the URL of `core_bg.wasm`; no `?url` import inside the package.
- **T4:** `urlMatches` in wasm takes a fourth argument, the registrable-domain lookup from JS; `null` falls back to exact-host matching; tests need `allowPrivateDomains` semantics (`a.github.io` ≠ `b.github.io`).
- **T5:** connect script registered at runtime (the match pattern ignores the port); the background compares `sender.origin` with the full server origin including the port; E2E builds put the test server into `host_permissions` because the permission prompt cannot be answered in headless Chromium.
- **T5/T6 manifest:** `'wasm-unsafe-eval'` in `content_security_policy.extension_pages`; wasm as one plain file; popup `body` font set unlayered.
- **T6:** `storage.session.setAccessLevel?.(…)` feature-detected; if Firefox exposes `storage.session` to content scripts, key material there is wrapped with a non-extractable key from the extension's IndexedDB; E2E talks to the background through an extension page.
- **T7–T10:** `createShadowRootUi` + build-time rem → px for content-script CSS; `data-mode` from `prefers-color-scheme`; host on `<body>`; closed shadow root in production, open in E2E builds; adopted style sheets as fallback for Firefox.
- **T12:** `web-ext lint` warns about the missing `data_collection_permissions` (required for new Firefox add-ons) and about Vue's `innerHTML` assignments (`UNSAFE_VAR_ASSIGNMENT`, warnings, not errors); the store package should set `browser_specific_settings.gecko.data_collection_permissions`.

## Manual test checklist (Firefox and Edge)

Playwright loads the extension into Chromium only, so the automatic tests
(`apps/extension/e2e/`) do not cover Firefox and Edge. This checklist is for
the extension as built in Phase 3 (not the spike above); do it before a store
upload. The person testing fills in the result fields (`ok`, or what
happened instead), with the browser version and the date.

| Browser | Version | Date | Tester |
| ------- | ------- | ---- | ------ |
| Firefox |         |      |        |
| Edge    |         |      |        |

### Setup

- Use a throwaway browser profile and a throwaway WireVault account.
- Build in the dev container: `npm run build -w @wirevault/extension`
  (Edge: `apps/extension/.output/chrome-mv3`) and
  `npm run build:firefox -w @wirevault/extension` (Firefox:
  `apps/extension/.output/firefox-mv3`). These are the store builds: no
  host permission is granted up front, unlike the e2e build.
- Load it. Edge: `edge://extensions`, developer mode, "Load unpacked",
  `.output/chrome-mv3`. Firefox 140 or newer (Android 142):
  `about:debugging#/runtime/this-firefox`, "Load Temporary Add-on…",
  `.output/firefox-mv3/manifest.json`. A temporary add-on is gone after a
  restart; for the restart steps install a signed (unlisted) build or skip
  them and say so.
- A server the browser can reach, for example the dev container's
  `http://localhost:8080` (built web app and server). Test pages: serve
  `apps/extension/test/fixtures/` on another port of `localhost` (any static
  file server) and run the test relying party `node apps/extension/e2e/rp/server.ts`
  (`http://localhost:5174/`, binds to `localhost`) where the browser can
  reach them.
- In the web app create logins for the fixture pages (`url` like
  `http://localhost:<port>`), one with a TOTP secret.
- Consoles: Edge, the service worker's "Inspect" in `edge://extensions`;
  Firefox, "Inspect" in `about:debugging` (the background page). Watch them
  and the page's console for errors throughout.

### Connect and unlock

1. Popup: enter the server address, "Connect". Expected: the browser asks
   for access to that server; the web app's `/connect-extension` page opens;
   after signing in and confirming, the page shows success and the popup
   "Connected to …". In Firefox this needs `sender.origin` in the background
   (Firefox 126+) and `event.source === window` under Xray wrappers; if the
   page stays at "waiting", write down what the background console says.
   Result — Firefox: … Edge: …
2. The web app's session list shows "WireVault extension". Unlock in the
   popup with the master password. Expected: the popup renders with
   WireLayer's styles and fonts, no CSP errors in the popup's console (the
   core runs as WebAssembly in the background and in the popup's worker);
   write down how long the unlock takes. Result — Firefox: … Edge: …
3. Page access. Expected: while access to all sites (`<all_urls>`,
   optional) is missing, the connected popup shows "Allow on all sites".
   Click it: the browser asks; accept. The action disappears, and right
   after granting, without a reload of the extension, a newly loaded fixture
   page shows the extension's icon in its sign-in field (the background
   registers the autofill and passkey scripts on `permissions.onAdded`).
   Declining keeps the action and breaks nothing else (Firefox may close the
   popup for its prompt: open it again and check the state). Revoking access
   in the browser (Firefox: `about:addons`, the add-on, "Permissions"; Edge:
   the extension's details, "Site access") removes the scripts again (new
   page loads show no icon) and brings the action back. Result — Firefox: …
   Edge: …
    - **Firefox closes the popup for the prompt:** Firefox may close the
      popup while it shows the permission prompt. Check that granting still
      registers the autofill script (a newly loaded fixture page shows the
      icon) and that the connect tab of step 1 still opens. If either fails,
      write down which. Result — Firefox, autofill script: … connect tab: …

### Fill (shadow DOM)

4. `login.html`: click the user field, the icon, the entry. Expected: user
   name and password filled; the list shows title and user name only.
   Result — Firefox: … Edge: …
5. The list's look: WireLayer styles and fonts, 14 px text, light and dark
   (`prefers-color-scheme`), also on `hostile.html` (`* { all: unset }`,
   `html { font-size: 2px }`) and `strict.html` (`default-src 'none'`), the
   spike's hostile pages rebuilt as fixtures. Watch for `style-src` CSP errors
   from the injected styles.
   Result — Firefox: … Edge: …
6. **Closed shadow root:** in the page console,
   `document.querySelector('wirevault-menu').shadowRoot` is `null` while the
   list is open. Result — Firefox: … Edge: …
7. Click gate: a click within 300 ms after the list appears does nothing;
   a later one works (in Firefox this also shows that the page's closed
   shadow roots are seen through `openOrClosedShadowRoot`: without it every
   click is refused). Arrow down in the user field opens the list on its
   first entry, Escape closes it. Result — Firefox: … Edge: …
8. Shortcut Ctrl+Shift+L in the user field fills (or opens the list when
   several entries fit). The entry with TOTP: after filling, the code is in
   the clipboard; `code.html` gets the code filled. Result — Firefox: …
   Edge: …
9. Not filled: `honeypot.html` (the hidden field stays empty), `fold.html`
   (the form below the fold), `iframe.html` with a login only for the top
   page (its frame is `ads.test` on the same port: map `ads.test` and the
   page's host name to `127.0.0.1` in the hosts file). Edge only: does Edge's own password autofill put its
   suggestions over the extension's list? Result — Firefox: … Edge: …
10. **Sandboxed frame:** on the fixture `login.html` (an entry for its
    origin exists), run in the page console
    `const f = document.createElement('iframe'); f.sandbox = 'allow-scripts allow-forms'; f.src = 'login.html'; f.width = 400; f.height = 300; document.body.append(f);`
    and focus the frame's user field. Expected: no entry is offered or
    filled in the sandboxed frame (its origin is opaque). The background
    skips this check when the browser gives no `sender.origin`; if Firefox
    offers the entry here, that is the defect. Result — Firefox: … Edge: …

### Save and generator

11. `login.html` with a new user and password typed by hand, sent with
    Enter. Expected: the question "Save this login?" with host and user, no
    password; "Save" writes the entry (the web app shows it), "Never on
    this site" lists the host in the popup's settings, where it can be
    removed. Result — Firefox: … Edge: …
12. `register.html`: the icon in the password field, "Generate". Expected:
    20 characters in both fields; after sending, the question saves exactly
    that password. `change.html` updates the entry. Result — Firefox: …
    Edge: …
13. Stop the background between typing and sending (Edge:
    `edge://serviceworker-internals`, "Stop"; Firefox: "Terminate background
    script" in `about:debugging`). Expected: the question still comes.
    Result — Firefox: … Edge: …

### Passkeys

14. Registration: the script is registered with `world: 'MAIN'` at
    `document_start`. On `http://localhost:5174/`, "Register". Expected: the
    extension's question "Save the passkey in WireVault?"; after "Save" the
    page shows `registered`; "Sign in" twice shows `signed in`, both times
    with counter 0. Result — Firefox: … Edge: …
15. Declined ("Not with WireVault") and locked: the browser's own passkey
    dialog answers. Write down whether the browser's dialog (Firefox's
    sheet; Edge's Windows Hello or Microsoft account passkeys) appears
    before, after or instead of the extension's question, and whether the
    call ever resolves twice or hangs. Result — Firefox: … Edge: …
16. `https://webauthn.io`: register and sign in with the extension (a
    different relying party, discoverable credentials). Focusing the user
    name field (`mediation: 'conditional'`) goes to the browser only.
    Result — Firefox: … Edge: …
17. Sandboxed frame: as in step 10 on `http://localhost:5174/` after
    registering, switch the console to the frame and run
    `navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), rpId: 'localhost' } }).then(() => console.log('signed'), (e) => console.log(e.name))`.
    Expected: no WireVault question and never `signed` (the browser refuses
    in an opaque origin). If the question appears, the sandbox check was
    skipped (missing `sender.origin`). Result — Firefox: … Edge: …

### Storage, locking, clipboard

18. **Session storage:** unlocked, after a generated password and a typed
    but unsaved sign-in, run `await browser.storage.session.get(null)` in
    the background console. Expected in Firefox (no access levels): the
    `unlocked`, `generated:*` and `capture:*` values are sealed
    `{ iv, data }`, never `{ key }` or plain text; the wrapping key is in
    the extension's IndexedDB (`wirevault` database, store `keys`). In Edge
    they are plain and content scripts are kept out
    (`TRUSTED_CONTEXTS`). If the browser lets you run code in the
    extension's content-script context on a page, write down what
    `browser.storage.session.get(null)` does there. Result — Firefox: …
    Edge: …
19. `await browser.storage.local.get(null)` holds no token, no key, no
    vault data (server address and settings only). Result — Firefox: …
    Edge: …
20. Background stopped (as in step 13): the popup is still unlocked and
    filling works; after a browser restart the extension is locked and
    still connected. Result — Firefox: … Edge: …
21. **Clipboard:** copy a password in the popup, close it, wait 35 s, paste
    somewhere. Expected: empty. Firefox does this from its background (event)
    page, which it stops after about 30 s without events, so the alarm must
    wake it; Edge from the offscreen document. Result — Firefox: … Edge: …
22. **Idle "locked":** with auto-lock on (not 0), lock the screen of the
    operating system and unlock it. Expected: the extension is locked. Write
    down whether the browser reports the `locked` idle state at all.
    Result — Firefox: … Edge: …
23. Auto-lock after the set minutes without use (set 1 minute in the popup).
    Result — Firefox: … Edge: …
24. **Session ended:** unlocked, end the extension's session in the web
    app's session list, then open the popup; again after letting the
    5-minute background sync run first. Expected: the extension is locked,
    the popup says the session ended and offers "Reconnect", which opens
    the connect page; the extension's IndexedDB (`wirevault-local`) keeps no
    `connection` and no `cache`. Result — Firefox: … Edge: …

### Rebuild of the Firefox package from the sources zip

25. As a reviewer at Mozilla would: unpack `wirevault-extension-X.Y.Z-sources.zip`
    (from `scripts/extension-sources.sh`) into an empty directory in a
    container with Node 26, the Rust toolchain of `rust-toolchain.toml`
    (target `wasm32-unknown-unknown`) and `wasm-bindgen-cli` 0.2.130, then
    run the steps of "Building from the sources zip" in `docs/releasing.md`
    in their order (`npm ci --ignore-scripts`, `scripts/build-wasm.sh`, the
    extension's `postinstall`, `npm run build:firefox -w @wirevault/extension`;
    a plain `npm ci` fails before the wasm package exists). Expected: every
    step succeeds, and
    `apps/extension/.output/firefox-mv3` has the same files and content as
    the uploaded `-firefox.zip` (`diff -r` against the unpacked zip).
    Result: …

## Evidence files

The spike's raw results (JSON per run, screenshots of every Q1 run and the popup, `web-ext lint` output, the spike code) were kept outside the repository in the agent's scratch directory; the numbers above are copied from them.
