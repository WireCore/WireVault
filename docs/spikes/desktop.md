# Desktop app spike (Phase 4, Task 1)

Whether and how the Tauri 2 desktop app builds and is tested on Linux in a container, measured before the app is built. The spike was a throwaway Tauri app (`spikes/desktop`, deleted afterwards): a Vite page that starts the web app's crypto worker (`@wirevault/client/crypto/crypto.worker` with `core-wasm`, exactly as `apps/web/src/crypto/crypto.worker.ts`), calls `@tauri-apps/plugin-http` and `@tauri-apps/plugin-opener`, and a Rust side with a tray icon, `tauri-plugin-single-instance` and one `keyring` command. Only this document, `.docker/desktop/Dockerfile` and the `wirevault_desktop` service in `docker-compose.yml` are kept.

Setup:

- Image `.docker/desktop/Dockerfile` (`node:26-bookworm-slim`, Rust 1.96.0 from `rust-toolchain.toml`, WebKitGTK 4.1 **2.50.6** from bookworm-security, `webkit2gtk-driver` 2.50.6, `tauri-driver` 2.2.0), run as `docker compose --profile desktop run --rm wirevault_desktop …`, `mem_limit: 4g`, `CARGO_BUILD_JOBS=4`, own target volume `cargo_target_desktop` at `/workspace/target`.
- Versions resolved: `tauri` 2.13.1, `wry` 0.58.2, `webkit2gtk` (crate) 3.1.0, `tauri-plugin-http` 2.10.0, `tauri-plugin-opener` 2.7.3, `tauri-plugin-single-instance` 2.5.5, `keyring` 4.2.0, `zbus` 5.19.0; npm `@tauri-apps/cli` 2.13.1, `@tauri-apps/api` 2.13.0, `@tauri-apps/plugin-http` 2.10.0, `webdriverio` 10.2.0; Vite 8.4.2 from the monorepo.
- While building and testing, `wirevault_dev` (6 GiB limit, ~0.35–0.9 GiB used), `wirevault_db` and `wirevault_maildev` stayed up. `free -h` before each heavy step: 5.3–5.9 GiB available of 11 GiB.
- Server for question 3: the dev server (`apps/server/dist`) started in `wirevault_dev` on `0.0.0.0:8080` with `REGISTRATION=open`, one throwaway account on the dev DB (deleted afterwards). No E2E ran against the dev DB.

Nothing found blocks the plan. Four details change how later tasks must build things; they are in [Decisions for later tasks](#decisions-for-later-tasks).

## Summary

| #   | Question                    | Result                                                                                                                                                                                                       |
| --- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Build in the container      | yes: cold debug build 98–114 s, max 2.0 GB anonymous memory; cold release build (LTO, `codegen-units = 1`, `.deb`) 235 s, max 1.85 GB; fits `mem_limit: 4g` beside the dev stack                             |
| 2   | `core-wasm` in the worker   | yes: Argon2id (`m = 65536`, `t = 3`, `p = 1`) unlock 164–181 ms, setup 1.78–1.87 s; WebKitGTK does not enforce `wasm-unsafe-eval`, keep it for WebView2                                                      |
| 3   | HTTP plugin                 | bearer reaches the server through the Compose network, no CORS; network errors reject with a **plain string**, not a `TypeError`; rustls with `ring`, no aws-lc, no OpenSSL                                  |
| 4   | E2E                         | `tauri-driver` + WebKitWebDriver under Xvfb work; WebdriverIO `remote()` (standalone, no WDIO test runner) drives it; session in 0.25–0.5 s                                                                  |
| 5   | Keyring in the container    | works with `dbus-run-session` + `gnome-keyring-daemon --unlock`; without a session bus `NoDefaultStore`, with a locked keyring `NoStorageAccess`                                                             |
| 6   | Tray, single instance, Xvfb | tray builds without a tray host (no click possible); single instance works only with a session bus (second start exits in 97 ms, first gets its arguments)                                                   |
| 7   | Windows                     | the spike's Rust side builds under Windows (MSVC, Rust 1.98.1, about 5 min release); the full app build is blocked by Node 26 (Windows has Node 22.16), so T17 takes the Windows part with Node 26 installed |

## 1. Build in the container

**Answer:** a Tauri 2 app builds under Linux with WebKitGTK 4.1 in the container with `CARGO_BUILD_JOBS=4`. The largest build needed about 2 GB of anonymous memory, so `mem_limit: 4g` leaves room for the larger real app; the dev container and the database stayed up throughout.

**Evidence** (cgroup v2 of the run container; "anon" is the highest `anon` value of `memory.stat`, sampled every second; `memory.peak` also counts the page cache of the files read and written):

| Step                                                                                                | Time      | anon max | `memory.peak` |
| --------------------------------------------------------------------------------------------------- | --------- | -------- | ------------- |
| `docker compose --profile desktop build wirevault_desktop` (apt, rustup, `tauri-driver`)            | 3 min 3 s | –        | –             |
| `vite build` of the page and worker                                                                 | 0.3 s     | –        | –             |
| `tauri build --debug --no-bundle`, cold (first run)                                                 | 114 s     | –        | 3.56 GB       |
| `tauri build --debug --no-bundle`, cold (`target/debug` removed)                                    | 98 s      | 2.00 GB  | 3.51 GB       |
| `tauri build --bundles deb`, release, cold (LTO, `codegen-units = 1`, `opt-level = 3`, as WireTerm) | 235 s     | 1.85 GB  | 2.93 GB       |
| debug rebuild after a `tauri.conf.json` change                                                      | 7 s       | –        | –             |
| debug rebuild after changing the HTTP plugin's features                                             | 34 s      | –        | –             |
| E2E run (Xvfb, `tauri-driver`, app, all checks of questions 2–5)                                    | 3–6 s     | –        | 0.57 GB       |

- `docker stats --no-stream` during the first debug build: the build container at 1.39 GiB / 4 GiB, `wirevault_dev` 0.36 GiB, `wirevault_db` 0.30 GiB.
- Sizes: debug binary 297 MB, release binary 12.6 MB, `.deb` 5.9 MB, the `cargo_target_desktop` volume 4.2 GB after one debug and one release build. The image is 2.27 GB.
- The build needs no `libssl-dev`: nothing in the tree links OpenSSL (question 3).
- The spike was a separate Cargo workspace (`[workspace]` in its own `Cargo.toml`) with `CARGO_TARGET_DIR=/workspace/target` on the desktop volume, the same path the real crate in the repository's workspace will use; `wirevault_dev`'s `cargo_target` was not touched.

**Limits:** the real app adds `crates/core`, `tokio`, `zbus`, the updater and more; expect more crates and time, not a different order of memory. `memory.peak` includes page cache, so it overstates what the build needs.

## 2. `core-wasm` in the worker of the WebView, Argon2id

**Answer:** the web app's crypto worker runs unchanged in WebKitGTK: a module worker (`new Worker(new URL('./crypto.worker.ts', import.meta.url), { type: 'module' })`) loading `core_bg.wasm` by URL, as Vite builds it for the web app. Argon2id with the core's parameters takes under 0.2 s for an unlock.

**Evidence** (debug build, Xvfb, through WebDriver; user agent `AppleWebKit/605.1.15 … Version/60.5 Safari/605.1.15`):

- `setupAccount` through the worker: `kdfParams` `{ m: 65536, t: 3, p: 1 }`, 1.78–1.87 s over six runs.
- `unlockAccount` with the right password: 164–181 ms; with a wrong password the worker rejects with `Error: DECRYPT_FAILED`.
- Vite output: `crypto.worker-….js` 24.9 KB plus `core_bg-….wasm` 3.7 MB as a file (`build.target: 'safari16'`, `worker.format: 'es'`).
- CSP: Tauri sends `app.security.csp` as a header (no `<meta>` in the page) and appends hashes of its own scripts to `script-src`. `new Function('return 1')` is refused (`EvalError: … 'unsafe-eval' … is not an allowed source`).
- With `script-src 'self'` only (no `'wasm-unsafe-eval'`), WebKitGTK 2.50.6 still compiled wasm in the page (`WebAssembly.compile` of an empty module) and in the worker (`setupAccount`, `unlockAccount` as above). WebKitGTK does not enforce `wasm-unsafe-eval`. Chromium does (see [extension spike](extension.md#3-core-wasm-in-the-background-argon2id-in-the-popup-worker)), and WebView2 on Windows is Chromium.

**Decision for T4/T6:** see [WebView CSP](#webview-csp). The worker setup is copied from `apps/web/src/main.ts`; nothing in `packages/client` has to change for the WebView.

**Limits:** WebView2 (Windows) was not run; that `'wasm-unsafe-eval'` is enough there follows from Chromium's behaviour in the extension spike and is checked by hand in T17. `style-src 'self'` was checked only on the spike page, not with WireLayer's styles.

## 3. HTTP through `@tauri-apps/plugin-http`

**Answer:** the plugin's `fetch` reaches the server in the Compose network with a bearer token and needs no CORS (the request comes from Rust). Network errors behave differently from the browser's `fetch`: the promise rejects with a plain string, not a `TypeError`. The plugin pulls rustls with `ring`; aws-lc and OpenSSL are not in the tree for any target.

**Evidence** (from the WebView to `http://wirevault_dev:8080`, a throwaway account signed up through `POST /api/auth/sign-up/email`, its signed session cookie value as bearer token, as in the extension spike):

| Request                                                | Result                                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `GET /api/v1/sync`, bearer                             | `403 {"code":"K-PR"}` in 36 ms (session recognised, key proof missing, as expected) |
| `GET /api/v1/sync`, no token                           | `401 {"code":"A-NA"}`                                                               |
| port closed (`http://wirevault_dev:9`), server stopped | rejects after 4–34 ms with the string `error sending request for url (…)`           |
| unknown host (`http://unreachable.invalid`)            | rejects after 22–52 ms with the same string                                         |
| URL outside the capability's scope                     | rejects with the string `url not allowed on the configured scope: …`                |
| `https://crates.io/…` (native roots, see below)        | `404` with body: TLS handshake on rustls/ring with the system's CA store works      |

In every rejected case `e instanceof Error` and `e instanceof TypeError` were `false` (`Object.prototype.toString.call(e)` = `[object String]`).

TLS (`cargo tree -i … --target all` in the container, and `cargo tree` on Windows):

- Default features (`rustls-tls`, `http2`, `charset`, `system-proxy`, `cookies`): `reqwest` 0.12.28 with `__rustls-ring`, `rustls` 0.23.49, `ring` 0.17.14, roots from `webpki-roots`. No `aws-lc-rs`, `aws-lc-sys`, `openssl-sys` or `native-tls`. (`reqwest` 0.13.5 is in the lock file through `tauri` for other platforms only; it is not built for Linux or Windows.)
- With `default-features = false, features = ["rustls-tls-native-roots", "http2", "charset", "system-proxy"]`: `rustls-native-certs` 0.8.5 under `hyper-rustls`/`reqwest`, still `ring`; `webpki-roots` and `cookie_store` gone. Builds and runs (table above).

**Decision for T4/T7/T8:** see [TLS features of the HTTP plugin](#tls-features-of-the-http-plugin) and [Network errors of the HTTP plugin](#network-errors-of-the-http-plugin).

**Limits:** no TLS server in the Compose network; TLS was checked against a public host only. The bearer token came from a cookie sign-up, not from `POST /api/v1/desktop/sessions` (T2/T7).

## 4. E2E with `tauri-driver`

**Answer:** `tauri-driver` 2.2.0 with WebKitWebDriver 2.50.6 under Xvfb starts the app and drives it. WebdriverIO's standalone `remote()` is enough as client; the WDIO test runner is not needed.

**Evidence:**

- Start order in one shell: `dbus-run-session`, `gnome-keyring-daemon --unlock`, `Xvfb :99 -screen 0 1280x800x24 -nolisten tcp &`, `DISPLAY=:99`, `tauri-driver &`, then the test. `NO_AT_BRIDGE=1` keeps the accessibility bus quiet. No sandbox or compositing switches (`WEBKIT_DISABLE_*`) were needed.
- `remote({ hostname: '127.0.0.1', port: 4444, capabilities: { 'tauri:options': { application: '/workspace/target/debug/desktop-spike' } } })`: session in 252–490 ms; `$('#out').waitUntil(…)`, `execute()` with a returned promise (awaited by the driver), and `saveScreenshot()` work. It works with and without `'wdio:enforceWebDriverClassic': true` (WebdriverIO falls back to classic WebDriver itself).
- `webdriverio` 10.2.0 adds 167 npm packages (about 70 MB, including `@puppeteer/*`); `@tauri-apps/cli` 2.13.1 adds 21 MB (native binary).
- `tauri-driver` starts its own WebKitWebDriver on port **4445** (`--native-port`). A second WebKitWebDriver on 4445 makes one of them fail (`FATAL: Unable to listen for HTTP server at host 127.0.0.1 and port 4445`) and the test hangs.

**Decision for T17:** see [E2E driver and client library](#e2e-driver-and-client-library).

**Limits:** the spike ran plain Node scripts; running `remote()` inside vitest was not tried.

## 5. Keyring in the container

**Answer:** `keyring` 4.2 (Secret Service over `zbus`, as WireTerm) stores, reads and deletes a secret in the container when the app runs under a session bus with an unlocked GNOME Keyring. Without it, `keyring` reports errors that the app must treat as "no keystore".

**Evidence** (`Entry::new("com.wirecore.wirevault.spike", "session:http://spike")`, from a Tauri command):

| Environment                                                                              | `set_password`              | `get_password` after `set` / after `delete` |
| ---------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------- |
| `dbus-run-session` + `printf test \| gnome-keyring-daemon --unlock --components=secrets` | ok                          | the value / `NoEntry`                       |
| session bus, keyring not unlocked (started by D-Bus activation, no prompter)             | `NoStorageAccess(NoResult)` | `NoEntry`                                   |
| no session bus (`DBUS_SESSION_BUS_ADDRESS` unset)                                        | `NoDefaultStore`            | `NoDefaultStore`                            |

The same recipe as WireTerm's `scripts/keyring-linux`. Its `describe()` already maps `NoDefaultStore` and `NoStorageAccess`.

**Decision for T7:** see [Keyring in the container](#keyring-in-the-container-1).

## 6. Tray and single instance under Xvfb

**Answer:** the tray icon (`tray-icon` feature, libayatana-appindicator) builds without error under Xvfb, with or without a session bus, but nothing shows it: Xvfb has no tray host, so the tray menu cannot be clicked in E2E. Single instance works under a session bus and does not work without one.

**Evidence** (debug build under Xvfb: app started, 3 s later a second start with `--from-second`):

- With `dbus-run-session`: the second start exits with code 0 after 97 ms; the first logs `second instance ["/workspace/target/debug/desktop-spike", "--from-second"]` and keeps running.
- Without a session bus: the second start keeps running (killed by `timeout 20`, exit 124); both instances run. `TrayIconBuilder::build` returned `Ok` in both cases.

**Decision for T4/T17:** see [Tray and single instance under Xvfb](#tray-and-single-instance-under-xvfb).

## 7. Windows

**Answer:** the spike's Rust side builds under Windows. The full app build needs the monorepo's npm install and Vite build, which the project runs on Node 26; Windows has Node 22.16, and nothing may be installed there, so that part is **blocked by Node 26**. T17 does the Windows part once Node 26 is installed.

**Evidence:**

- Windows: 64 GB RAM (35 GB free), Rust 1.98.1 `stable-x86_64-pc-windows-msvc` (no 1.96.0 toolchain), Visual Studio 2019 build tools, git 2.45.1, Node 22.16.0, npm 8.5.5.
- `git clone -b phase-4 //wsl.localhost/Ubuntu-22.04/home/wiifree/Projects/WireCore/Intern/WireVault/WireVault C:\Projekte\Wirecore\WireVault` works (the distribution is `Ubuntu-22.04`, not `Ubuntu`; no `safe.directory` entry needed).
- The spike (the Rust crate plus the `dist` built in the container) copied into the checkout, then `set RUSTUP_TOOLCHAIN=stable && set CARGO_BUILD_JOBS=4 && cargo build --release --features tauri/custom-protocol`: `Finished release`, `desktop-spike.exe` 9.3 MB, about 5 minutes (145 s until the first error, 156 s for the rest).
- The first run failed: `icons/icon.ico not found; required for generating a Windows Resource file during tauri-build`. A `.ico` next to the `.png` fixed it.
- `cargo tree` on Windows: no `aws-lc-sys`; `ring` 0.17.14 under `rustls`; `keyring-core` with `windows-native-keyring-store` 1.1.0.
- `RUSTUP_TOOLCHAIN=stable` was needed, or rustup would install 1.96.0 from `rust-toolchain.toml`.
- The spike files were removed from the checkout afterwards; `C:\Projekte\Wirecore\WireVault` is a clean clone of `phase-4` at `496a7c3`.

**Limits:** the `.exe` was not started (no WebView2 check of the worker, wasm CSP, keyring or single instance on Windows); T17 does that by hand.

## Decisions for later tasks

### Desktop image contents

`.docker/desktop/Dockerfile` (provisional; T4 finalizes):

- Base `node:26-bookworm-slim`, Rust from `rust-toolchain.toml` as in `.docker/dev`, user `node`, `CARGO_BUILD_JOBS=4`.
- apt: `ca-certificates curl build-essential pkg-config file libwebkit2gtk-4.1-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev webkit2gtk-driver xvfb xauth dbus dbus-x11 gnome-keyring xdg-utils openssh-client`. No `libssl-dev`.
- `cargo install tauri-driver --version 2.2.0 --locked`.
- `wasm-bindgen-cli` is not in the image: `packages/core-wasm/pkg` is built in `wirevault_dev` and seen through the bind mount.
- MiniBrowser comes with `libwebkit2gtk-4.1-0` (`/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser`), see [the connect flow](#browser-part-of-the-connect-flow-in-desktop-e2e).

### Compose service, volumes and memory

- Service `wirevault_desktop`, profile `desktop`, `build: .docker/desktop/Dockerfile`, `user: node`, `mem_limit: 4g`, `CARGO_BUILD_JOBS: 4`.
- Volumes: `.:/workspace`, the shared `cargo_registry` (cargo locks it), and its own `cargo_target_desktop:/workspace/target`.
- Run it with `docker compose --profile desktop run --rm wirevault_desktop sh -c '…'`, never beside a Cargo build in `wirevault_dev`, a Docker build or an E2E run.
- The `mem_limit`s add up to more than the WSL's ~11 GiB (6g dev + 1g db + 4g desktop + maildev). Desktop builds and desktop E2E run only with phpMyAdmin stopped and nothing heavy in `wirevault_dev`; the 4g stay as measured.
- `apps/desktop/src-tauri` is a workspace member but not in `default-members` (T4): the dev image has no WebKitGTK. In `wirevault_dev` run `cargo test` and `cargo clippy` **without** `--workspace` (`--workspace` ignores `default-members` and would build the desktop crate); in the desktop container `--workspace` builds everything.
- For desktop E2E, T4/T17 add the E2E database (`wirevault_e2e_db`, also profile `desktop`) and run the server from `apps/server/dist` inside the desktop container on `localhost`, as the web E2E does. The web page is then a secure context (on `http://wirevault_dev:8080` MiniBrowser reported `isSecureContext === false`).
- The release profile (WireTerm's: `lto = true`, `codegen-units = 1`, `opt-level = 3`, `panic = "abort"`, `strip = true`) must go into the **root** `Cargo.toml`: profiles of workspace members are ignored. It also applies to the other crates' release builds there (`crates/cli`); T4 decides whether that is wanted or uses a named profile (`[profile.desktop-release]`, `tauri build -- --profile …`). **Decided in T4:** the named profile `desktop-release` (inherits `release`), built with `tauri build -- --profile desktop-release`; `[profile.release]` stays as it was for the CLI and core-wasm.

### E2E driver and client library

- `tauri-driver` (port 4444) + WebKitWebDriver under Xvfb, inside one `dbus-run-session` with an unlocked GNOME Keyring (below), `NO_AT_BRIDGE=1`.
- Client: `webdriverio` (pinned, 10.2.0 in the spike) with standalone `remote()`, capabilities `{ 'tauri:options': { application: <binary> } }`. Running it under vitest with one worker is provisional and untested (the spike used plain Node scripts); T17 confirms it or falls back to a plain Node script that runs WebdriverIO `remote()`. No `@wdio/cli` test runner and no mocha. Plain W3C `fetch` calls would be leaner, but would mean writing waiting and element helpers; WebdriverIO is what the Tauri docs use.
- E2E uses a debug build (`tauri build --debug --no-bundle`, about 1.5–2 min cold, seconds incremental) at `/workspace/target/debug/<binary>`.
- Ports: `tauri-driver` uses 4445 for its WebKitWebDriver. Any other WebKitWebDriver (MiniBrowser, below) gets another port, e.g. 4446.
- Because of single instance, every session must end its app (`deleteSession()`), or the next session's app exits at once as a second instance.

### Keyring in the container

- Desktop E2E always runs inside `dbus-run-session -- sh -c 'printf test | gnome-keyring-daemon --unlock --components=secrets >/dev/null; …'`.
- T7 maps `keyring::Error::NoDefaultStore` and `NoStorageAccess(_)` (and any other platform failure) to "no keystore": store nothing, reconnect on every start and say so. `NoEntry` means "not connected yet". WireTerm's `local_secrets/store.rs` (`Lookup::{Found, Missing, Unavailable}`) is the pattern.
- The "no keystore" path is testable in the container by starting the app without unlocking GNOME Keyring (`NoStorageAccess`) or without a session bus (`NoDefaultStore`; then single instance does not work either).

### TLS features of the HTTP plugin

```toml
tauri-plugin-http = { version = "2.10", default-features = false, features = ["rustls-tls-native-roots", "http2", "charset", "system-proxy"] }
```

- rustls on `ring` as required, plus the operating system's root certificates (a company CA in the Windows store or `/etc/ssl/certs` is trusted, as WireTerm does with `rustls-native-certs`), instead of the bundled `webpki-roots`.
- Without `cookies`: the desktop authenticates by bearer only, and the plugin keeps no cookie jar of server cookies.
- T4 adds a check (e.g. in the desktop container's test script) that `cargo tree -i aws-lc-sys --target all` and `cargo tree -i openssl-sys --target all` find nothing.
- Capability: `http:default` with `allow` for the server origin(s); a URL outside the scope is rejected in the WebView before any request.

### Network errors of the HTTP plugin

- The plugin's `fetch` rejects network errors with a string. `packages/client` and the extension's offline code expect the browser's `TypeError` (`packages/client/src/stores/vault.ts` decides "the answer got lost" with `error instanceof TypeError`).
- T7 wraps the plugin's `fetch` before handing it to `createClient({ fetch })`: any rejection that is not a scope error becomes `new TypeError(String(e))`. The offline copy and the queue (T8) then see the same errors as in the browser.

### WebView CSP

`app.security.csp` in `tauri.conf.json` (checked in the spike: worker, wasm, HTTP plugin, opener and IPC work under it):

```
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; img-src 'self' data:; connect-src ipc: http://ipc.localhost; object-src 'none'; base-uri 'none'
```

- Mirrors the web app's CSP from `apps/server/src/index.ts`. `'wasm-unsafe-eval'` is needed for WebView2 (Chromium), although WebKitGTK ignores it.
- `connect-src` lists only Tauri's IPC (`ipc:` on Linux/macOS, `http://ipc.localhost` on Windows); the server is reached through the HTTP plugin, so its origin never goes into the CSP.
- If WireLayer's styles need more than `style-src 'self'` in the WebView, T6 widens it exactly as far as needed and notes why.
- Checked in T4 with WireLayer's real CSS (`Card` through the web app's `AuthLayout`, `Alert`, `Button`, its fonts): `style-src 'self'` is enough. The built page has one stylesheet file and no `<style>` element; Vue sets inline styles through the CSSOM, which the CSP allows. No violation while loading; an injected `style` attribute, `<style>` element and `new Function` were refused. Overlays (dialogs, menus, tooltips) come with the pages in T6.

### Browser part of the connect flow in desktop E2E

- `tauri-plugin-opener` on Linux calls `xdg-open`, which outside a desktop environment hands the URL to `$BROWSER`. With `BROWSER=<script>` that appends `"$@"` to a file, the test reads the exact URL the app opened (checked: `openUrl('http://wirevault_dev:8080/connect-desktop?port=1234&state=s')` arrived unchanged).
- The test then drives the real web page in **MiniBrowser** through a second WebKitWebDriver: `WebKitWebDriver --port=4446 &` and `remote({ port: 4446, capabilities: { browserName: 'MiniBrowser', 'webkitgtk:browserOptions': { binary: '/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser', args: ['--automation'] } } })`. Checked with the app session open at the same time: MiniBrowser loaded the recorded URL (the web app's sign-in page) in 884 ms and showed both inputs; the container's memory peak was 0.48 GB.
- So T17 signs in, confirms "Desktop-App verbinden" on `/connect-desktop` and lets the page redirect to the app's callback on `127.0.0.1` — all inside the desktop container, no Playwright browsers needed. A direct API path (cookie sign-in, `POST /api/v1/desktop/codes`, `GET /callback`) remains possible for tests that are not about the page.

### Tray and single instance under Xvfb

- E2E cannot click the tray (no tray host in Xvfb). The tray menu's actions ("Öffnen", "Sperren", "Beenden") call plain functions that T4 unit-tests or E2E reaches through the same commands the window uses; the menu itself is a manual check on a real desktop (T17).
- Single instance needs the session bus: desktop E2E runs in `dbus-run-session` (above). A second start under E2E (T4's "second start brings the window forward") is a plain process start in the same bus, checked by its exit code and the first instance's reaction.

## Evidence files

The spike code, build logs and screenshots were under `spikes/desktop` and deleted before the commit; the numbers above are copied from them.
