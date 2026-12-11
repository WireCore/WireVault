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
| 3   | `core-wasm` in the background, Argon2id | decrypts in the service worker (init 38 ms, `openItem` 3 ms); needs `'wasm-unsafe-eval'` explicitly; Argon2id unlock 175–194 ms in a popup worker                                                                                  | build ok, runtime manual |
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
- **zag warning:** with the host appended to `document.documentElement`, zag's `ariaHidden` logged `target … not contained inside …` and did not hide the page from assistive technology behind the modal. Appended to `<body>` (WXT's default) there was no warning.
- **Size:** the spike content script was 413 KB JS (Vue + Dialog, Input, Listbox, Button) + 242 KB CSS.

**Decision for T7, T8, T9, T10:**

- Use WXT's `createShadowRootUi` (`cssInjectionMode: 'ui'`, anchored to `<body>`), with a build-time PostCSS step that converts `rem` to `px` in the content-script CSS only (values only). The popup keeps `rem`.
- Set `data-mode` on the root wrapper from `matchMedia('(prefers-color-scheme: dark)')` and follow its `change` event.
- Use `mode: 'closed'` for production so page scripts cannot read suggestions (usernames) from the shadow tree; E2E builds need `open` because Playwright only pierces open shadow roots.
- Keep the `adopted` variant as the fallback if Firefox applies the page CSP to the injected `<style>` elements (see checklist): constructed style sheets are not subject to `style-src`. It renders identically in Chromium.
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

- A login item sealed in Node with `core-wasm` (`sealItem`, fixed 32-byte key via `unsafeKeyHandle`) was opened in the service worker with `openItem`: title `Spike login` back. `init` 38 ms, `openItem` 3 ms.
- Without `'wasm-unsafe-eval'` (`script-src 'self'; object-src 'self'`) and also with no `content_security_policy` key at all (Chrome's MV3 default), both the service worker and the popup worker fail: `CompileError: WebAssembly.instantiateStreaming(): … neither 'wasm-eval' nor 'unsafe-eval' is an allowed source of script …`.
- Bundling: WXT builds the background and content scripts as a library, and Vite inlines assets there. Importing `core_bg.wasm?url` like the web app inlined the wasm as base64, and the glue's fallback `new URL('core_bg.wasm', import.meta.url)` inlined it a second time: `background.js` 7.87 MB, `init` 185–212 ms. With the wasm as a plain file (`public/core_bg.wasm`, loaded from `new URL('/core_bg.wasm', self.location.href)`) and the glue fallback replaced by `undefined` in a small Vite `transform` plugin, `background.js` was 25.7 KB and `init` 38 ms. The popup worker (normal Vite build) still emitted its own hashed copy of the wasm.
- Argon2id in a module Web Worker started from the popup, parameters from `setupAccount`: `m = 65536` KiB, `t = 3`, `p = 1`. `unlockAccount` (one Argon2id plus unwrapping): 175, 178, 179, 194 ms over four runs; `setupAccount` (password plus recovery codes): 1.6–2.0 s. Headless Chromium in the container, so a desktop browser will differ.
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
- If Firefox lets content scripts read `storage.session` (checklist item 8), do not store key material there in plain form on Firefox: wrap it with a non-extractable AES-GCM `CryptoKey` that is created on `runtime.onStartup` and kept in the extension origin's IndexedDB, which content scripts (running with the page's origin) cannot open. `storage.session` then holds only ciphertext that still disappears when the browser ends.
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

The agent has no GUI. Use a throwaway browser profile. Rebuild the spike from this document (it is not in the repository) or test the real extension once T5–T8 exist; the expected results are the Chromium results above.

Load: Edge `edge://extensions` → developer mode → "Load unpacked" → `.output/chrome-mv3`. Firefox 128+ `about:debugging#/runtime/this-firefox` → "Load Temporary Add-on…" → `.output/firefox-mv3/manifest.json`.

Firefox:

1. **Host permissions:** after installing, check in `about:addons` → Permissions whether the server origin is granted or must be switched on; check that `permissions.request` from the popup shows a prompt and the grant survives a restart (temporary add-ons do not survive; use a signed build for that step).
2. **Shadow DOM on a strict-CSP page** (`default-src 'none'`): does the dialog have its styles and fonts, or does the console show `Content-Security-Policy: … style-src` violations for the injected `<style>` elements? If yes, try the adopted-style-sheet variant; watch for errors from assigning `adoptedStyleSheets` from the content script (Xray wrappers).
3. **Aggressive page:** dialog size and font as in Chromium (14 px text, 40 px buttons).
4. **Dark mode:** `data-mode` switch and following `prefers-color-scheme`.
5. **Popup:** WireLayer renders, fonts loaded, no CSP errors in the popup console.
6. **wasm in the background:** in the background console ("Inspect"), the item decrypts; with `'wasm-unsafe-eval'` removed it fails.
7. **Argon2id in the popup worker:** note the unlock time.
8. **`storage.session`:** values survive "Terminate background script" (`about:debugging`), are gone after a browser restart; a content script calling `browser.storage.session.get()` is denied (Firefox has no `setAccessLevel`; write down what it does).
9. **Bearer fetch** from the background to the server with and without the host permission.
10. **Connect page:** the page's `postMessage` is accepted (`event.source === window` true under Xray), the cross-origin iframe's message is rejected, `sender.origin` is set in the background.

Edge:

1. Popup, shadow-DOM dialog on both hostile pages, wasm in the service worker, `storage.session` after "Stop" in `edge://serviceworker-internals` and after a restart, bearer fetch, connect page: expected as in Chromium.
2. The permission prompt for the server origin from the popup.
3. Edge's own autofill or password manager: does it put its own suggestions over the extension's shadow-DOM dialog on login fields?

## Evidence files

The spike's raw results (JSON per run, screenshots of every Q1 run and the popup, `web-ext lint` output, the spike code) were kept outside the repository in the agent's scratch directory; the numbers above are copied from them.
