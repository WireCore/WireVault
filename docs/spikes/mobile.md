# Mobile app spike (Phase 8, Task 1)

Whether and how the React Native (Expo) app gets the Rust core, builds its Android dev build and is tested, measured before the app is built. The spike was a throwaway Expo SDK 58 app (`tmp/spike/app`, git-ignored; its source files are kept as a reference in [`mobile/`](mobile/README.md), with the steps to run it again): a mini crate `wv_spike` (one uniffi function over `wirevault_core::crypto::derive_key`) as a React Native library in `modules/core`, a local Expo module in Kotlin (`modules/autofill`: autofill service and credential provider stubs), and a screen that runs Argon2id, the `session` store of `packages/client` under Pinia and a few platform probes. Kept: this document, the reference files in `docs/spikes/mobile/`, `.docker/mobile/Dockerfile` and `scripts/mobile/`; the `wirevault_mobile_dev` service lives in the main checkout's local `docker-compose.override.yml`.

Setup:

- WSL2 (NAT networking, about 11 GiB), Docker Desktop. `wirevault_dev`, `wirevault_db` and `wirevault_maildev` of the parallel strand stayed up; every heavy step went through `.superpowers/sdd/heavy`.
- Windows: Android SDK in `C:\Users\Wiifree\AppData\Local\Android\Sdk` (NDK 27.1.12297006, build-tools 37.0.0, CMake 3.22.1), Android Studio's JBR as `JAVA_HOME`, Node 22.16, emulator AVD `Pixel_9_Pro` (Android 16, x86_64, Google Play image). Nothing was installed on Windows apart from the app's npm packages and Gradle's own downloads.
- Versions resolved: `expo` 58.1.5, `react-native` 0.88.2 (AGP 9.2.1, Gradle 9.4.1, NDK 27.1.12297006, compileSdk 37, minSdk 24), `pinia` 4.1.1, `vue` 3.5.48, `uniffi-bindgen-react-native` 0.31.0-8 (uniffi 0.31), `@ubjs/react-native` and `@ubjs/core` 0.31.0-8, Maestro 2.14.0, `cargo-ndk` 4.1.2, Rust 1.96.0.

Nothing found blocks the plan: Rust reaches React Native and the Windows Gradle build works. The decisions for later tasks are in [Decisions for later tasks](#decisions-for-later-tasks).

## Summary

| #   | Question                  | Result                                                                                                                                                                                                                      |
| --- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Mobile container          | image `wirevault-mobile-dev` (dev image + NDK r27b, Android targets, `cargo-ndk`, Java 17, Maestro) built in 3 min 40 s; `mem_limit: 4g` is tight for the first Cargo build (peak 3.99 GiB incl. page cache)                |
| 2   | Rust to React Native      | yes, with the **`jsi2` flavour** of uniffi-bindgen-react-native: Rust ships as `lib<name>.so`, the prebuilt player `@ubjs/react-native` loads it; Argon2id (65536/3/1) on the emulator 211–294 ms, byte-equal to the vector |
| 3   | Gradle on Windows         | yes: sync 0.7 s, `npm install` 12 s, `expo prebuild` 2 s, cold `assembleDebug` (x86_64) 3 min 12 s, rebuild 8–39 s; up to 8.5 GB working set on Windows (64 GB host), WSL untouched                                         |
| 4   | Pinia stores under Hermes | yes: `createPinia` + `setActivePinia`, the whole store graph of `packages/client` bundles and runs; `useStore` over `watch` + `useSyncExternalStore` re-renders on store changes                                            |
| 5   | Storage and platform      | Hermes has no IndexedDB, `localStorage`, `document`, `Worker`, WebAssembly, `crypto.getRandomValues`/`subtle`, `navigator.locks`, no `Blob` from bytes; `expo/fetch` streams response bodies                                |
| 6   | WireLayer Native          | covers most of the boards; missing: list row, `CopyButton`, sensitive clipboard with expiry, masked value row, title as trigger (in `WIRELAYER-LUECKEN.md`)                                                                 |
| 7   | Autofill and passkeys     | feasible as a local Expo module in Kotlin: the autofill service gets fill requests and shows its dataset; the credential provider registers                                                                                 |
| 8   | E2E                       | Maestro in the mobile container drives the Windows emulator through the Windows adb server (`--host host.docker.internal`); a 16-step flow takes 35 s                                                                       |

## 1. Mobile container

**Answer:** `.docker/mobile/Dockerfile` builds on the dev image (`wirevault-wirevault_dev`, build it first) and adds `unzip`, `procps`, OpenJDK 17 (Maestro), the Linux NDK r27b = 27.1.12297006 (the version Windows has and React Native 0.88 asks for, SHA-256 checked), Maestro 2.14.0 (SHA-256 checked, analytics off), the Rust targets `aarch64-linux-android` and `x86_64-linux-android` `cargo-ndk` 4.1.2 and the uniffi-bindgen-react-native CLI 0.31.0-8, prebuilt as `ubrn` (without its wasm feature), so no build compiles it inside the 4 GiB container. The service in the main checkout's `docker-compose.override.yml` (not versioned):

```yaml
services:
    wirevault_mobile_dev:
        build:
            context: ../WireVault-mobile/.docker/mobile
        image: wirevault-mobile-dev
        container_name: wirevault_mobile_dev
        user: node
        command: sleep infinity
        mem_limit: 4g
        environment:
            CARGO_BUILD_JOBS: 4
            DATABASE_URL: mysql://wirevault:wirevault@wirevault_db:3306/wirevault_mobile
            STORAGE_PATH: /workspace/tmp/files
            EXPO_NO_TELEMETRY: 1
        # Windows' localhost: the adb server (5037) for Maestro.
        extra_hosts:
            - host.docker.internal:host-gateway
        ports:
            - 8087:8087
            - 8088:8088
        volumes:
            - ../WireVault-mobile:/workspace
            - cargo_registry:/usr/local/cargo/registry
            - cargo_target_mobile:/workspace/target

volumes:
    cargo_target_mobile:
```

No `depends_on`: `docker compose up -d --no-deps wirevault_mobile_dev` never touches the other strand's containers; the database is reached over the shared Compose network. The database `wirevault_mobile` was created once in `wirevault_db` with root and granted to `wirevault` like `.docker/db/init.sql`.

**Evidence:**

- `docker compose build wirevault_mobile_dev` (through `heavy`): 3 min 40 s; image 4.32 GB on Docker Desktop's disk (C:), the container's writable layer 0.44 GB after the spike. With the prebuilt ubrn CLI (and `procps`) the cold image build takes 8 min 48 s (the CLI compiles in about 5 min of it, outside the container's 4 GiB limit), image 4.34 GB.
- In the container: `Pkg.Revision = 27.1.12297006`, `rustup target list --installed` gives `aarch64-linux-android`, `wasm32-unknown-unknown`, `x86_64-linux-android`, `x86_64-unknown-linux-gnu`; `cargo ndk --version` 4.1.2; `openjdk 17.0.21.1`; `maestro --version` 2.14.0.
- Memory (`docker stats` every 5 s): the first `ubrn build` of the spike (the ubrn CLI from source, before it moved into the image, plus `wirevault-core` for two ABIs, `CARGO_BUILD_JOBS=4`) reached 3.99 GiB of 4 GiB; `docker stats` counts page cache, and the build did not fail. Lowest `MemAvailable` in WSL during the spike: 3.6 GiB (with the other strand busy).
- Disk: `cargo_target_mobile` 2.0 GB after the spike, the shared `cargo_registry` 1.1 GB; the spike's `node_modules` 430 MB on the WSL disk.

**Entscheidung:** Der Mobile-Container bleibt bei `mem_limit: 4g` und `CARGO_BUILD_JOBS=4`; schwere Schritte darin laufen nur über `heavy`, Ports 8087 (Metro) und 8088 (Server), eigenes Target-Volume `cargo_target_mobile`, Start mit `docker compose up -d --no-deps wirevault_mobile_dev`; die ubrn-CLI ist im Image vorgebaut (`ubrn`), ein erster `ubrn build` kompiliert sie also nicht mehr im Container.

## 2. Rust to React Native

**Answer:** uniffi-bindgen-react-native 0.31 has two ways. The `jsi` flavour generates C++ that the app compiles against the Rust static library. The **`jsi2` flavour** builds the crate as a `cdylib` per ABI and generates only TypeScript plus a small Android library (`build.gradle`, an empty `ReactPackage`, `jniLibs/`); one prebuilt native player, `@ubjs/react-native`, loads any such library. `jsi2` fits the split "Rust in the Linux container, Gradle on Windows" exactly: Windows compiles no Rust and no generated C++, it only packages the `.so` files. The Rust call works on the emulator, returns the key of the `crypto-v1` vector byte for byte, and an `async fn` does not block the JS thread.

**Evidence:**

- The library: `modules/core/package.json` with `name`, `react-native: ./src/index.tsx`, `repository` (required by ubrn) and `codegenConfig.android.javaPackageName`; `ubrn.config.yaml` with `rust.directory`, `rust.manifestPath` and `jsi2.androidTargets: [arm64-v8a, x86_64]`. The crate: `crate-type = ["lib", "cdylib"]`, `uniffi = "=0.31"`, `wirevault-core` by path.
- Build in the container (through `heavy`): `CARGO_TARGET_DIR=/workspace/target/spike ../../node_modules/.bin/ubrn build jsi2 android --release --and-generate`. First run 4 min 37 s (about 3 min of it compiling the ubrn CLI itself, which the npm package's `bin/cli.cjs` does with `cargo run` on first use; the image now ships it prebuilt as `ubrn`, see question 1), then `arm64-v8a` 46 s and `x86_64` 34 s for the crate with `wirevault-core`. A rebuild after changing the crate: 3.5 s. The image's prebuilt `ubrn` regenerates byte-identical TypeScript (`diff -r` of `src/` empty) in 1.8 s. ubrn passes `-Wl,-z,max-page-size=16384` (16 KB pages for Android 15+) and a soname.
- Output: `libwv_spike.so` 1.0 MB (arm64) / 0.92 MB (x86_64) unstripped, 0.72 MB stripped in the APK; `src/generated/*.ts`, `src/index.tsx` (imports `@ubjs/react-native`, throws if it is missing). The app needs `@ubjs/react-native` and `@ubjs/core` as **direct** dependencies (autolinking reads only the app's `package.json`). The generated TypeScript is not formatted ("No prettier found").
- The generated `android/build.gradle` declares an AGP 8.7.2 `buildscript` classpath; the app's AGP 9.2.1 build accepts it.
- Argon2id with the core's defaults (`m = 65536`, `t = 3`, `p = 1`), password and salt of `crates/core/tests/vectors/crypto-v1.json`, on the emulator (x86_64 guest on the Windows host), release build of the crate, first value a warm-up:

    | Call                              | Key                          | ms per run                   | JS thread                                             |
    | --------------------------------- | ---------------------------- | ---------------------------- | ----------------------------------------------------- |
    | `argon2idVector(5)` (sync)        | `56553a5a…6412155c` = vector | 522, 404, 276, 251, 224, 220 | blocked for the whole 1.9 s                           |
    | same, second run                  | same                         | 294, 242, 244, 245, 231, 211 | blocked, 1.47 s                                       |
    | `argon2idVectorAsync(5)` (thread) | same                         | 261, 249, 264, 218, 218, 211 | free: a 10 ms `setInterval` ticked 86 times in 1.43 s |

    The async variant (`mobile/app/modules/core/rust/src/lib.rs`) is an `#[uniffi::export] async fn` that runs the work on a `std::thread` and resolves through a `Waker`; the player delivers the wake-up back on the JS thread. The emulator is an x86_64 guest on a desktop CPU; a mid-range phone will be slower (the web spike measured about 230 ms in desktop browsers).

**Entscheidung:** `crates/core-native` wird mit der `jsi2`-Variante von uniffi-bindgen-react-native 0.31.0-8 gebaut (`cdylib`, `uniffi = "=0.31"`, App mit `@ubjs/react-native` und `@ubjs/core` 0.31.0-8 als direkte Abhängigkeiten); `dispatch` wird als `async fn` exportiert, die auf einem eigenen Thread rechnet, damit Argon2id und Anhänge den JS-Thread nie blockieren.

## 3. Gradle on Windows

**Answer:** the dev build is `npx expo prebuild --platform android` and `gradlew assembleDebug` in `C:\Projekte\Wirecore\WireVault-mobile`, started from WSL through `cmd.exe`. `scripts/mobile/sync-windows.sh` copies the app there with `rsync` (without `node_modules`, the generated `android/` and `ios/`, Rust sources and `target/`; `@wirevault/*` workspace packages are removed from the copied `package.json`, only Metro needs them). `scripts/mobile/android.sh` runs the steps.

**Evidence** (spike app; Windows memory is the sum of the working sets of `java`, `clang`, `ld.lld`, `ninja`, `cmake` and `node`, sampled every 10 s with `tasklist.exe`):

| Step                                                                                                                                   | Time       | Memory          |
| -------------------------------------------------------------------------------------------------------------------------------------- | ---------- | --------------- |
| `scripts/mobile/sync-windows.sh tmp/spike/app`                                                                                         | 0.7 s      | –               |
| `npm install` on Windows (500 packages, lockfile from the container)                                                                   | 12 s       | –               |
| `npx expo prebuild --platform android --no-install` (`CI=1`)                                                                           | 2 s        | –               |
| `gradlew assembleDebug -PreactNativeArchitectures=x86_64`, cold (the Gradle cache on Windows already held downloads of other projects) | 3 min 12 s | 8.0–8.5 GB peak |
| same after changing only JS or the `.so`                                                                                               | 8 s        | –               |
| same after `android.sh build` (prebuild regenerates `android/`), new Kotlin module                                                     | 39 s       | –               |
| `adb install -r` of the 47.9 MB debug APK                                                                                              | < 1 s      | –               |

- The `.so` reaches the APK: `lib/x86_64/libwv_spike.so` next to `libubrn_jsi_player.so` and `libuniffi_runtime_jsi.so`.
- The debug build asks Metro on `10.0.2.2:<port>` on the emulator (Windows' localhost), so the port is baked in with `-PreactNativeDevServerPort=8087`; Docker Desktop publishes 8087 on Windows' localhost. A first build without it showed "Unable to load script".
- Gradle runs on Windows' memory (64 GB, about 25 GB free), not WSL's; it does not need the `heavy` lock, but the Rust build before it does.
- Windows folder after the spike: 2.9 GB (`node_modules`, `android/` build output).
- Gradle runs with `-Pandroid.builder.sdkDownload=false`: AGP would otherwise install a missing platform, build-tools or NDK into the Windows SDK. With it, a version bump fails the build with a message instead; only the Gradle cache may grow.
- Lockfile: `sync-windows.sh` never overwrites or deletes `package-lock.json` in the Windows folder. The first `npm install` there writes it; later runs install the locked versions and only resolve what `package.json` changed. It is a Windows-local lock, not the monorepo's root lock: T5 pins the native packages (`expo*`, `react-native*`, `@ubjs/*`) to exact versions in `apps/mobile/package.json`, so the native code Gradle builds and the JS Metro bundles in the container come from the same versions. `@wirevault/*` packages and `workspace:` specs are removed from `dependencies`, `devDependencies` and `peerDependencies` of the copy.

**Entscheidung:** Gradle, Emulator und adb laufen unter Windows in `C:\Projekte\Wirecore\WireVault-mobile`; der Weg ist `scripts/mobile/android.sh build` (Sync, `npm install`, `expo prebuild`, `assembleDebug` nur für x86_64 mit `reactNativeDevServerPort=8087`) und `scripts/mobile/android.sh install`; Gradle lädt nie SDK-Teile nach (`android.builder.sdkDownload=false`), die Lockdatei bleibt unter Windows; Rust wird vorher im Container gebaut.

## 4. Pinia stores under Hermes

**Answer:** the stores of `packages/client` run in Hermes without a Vue app. `setActivePinia(createPinia())` at module level, then `useSessionStore()` outside any component. Importing `stores/session` pulls in the whole graph (all stores, `lib/*`, `crypto/cryptoApi.ts`, `zxcvbn`); none of it touches a browser API at import time. Metro (with the worktree's `packages/client` in `watchFolders`) picks Vue's `vue.runtime.esm-bundler.js`; no compiler, no DOM code runs.

The bridge:

```ts
function useStore<S, T>(store: S, selector: (s: S) => T): T {
	const subscribe = useCallback(
		(onChange: () => void) =>
			watch(() => selector(store), onChange, { flush: 'sync' }),
		[store, selector]
	);
	return useSyncExternalStore(subscribe, () => selector(store));
}
```

**Evidence** (Maestro flow, see question 8; the buttons change only the store, no React state): `email: (none)` → set `session.user` → `email: user1@example.com` and the computed `hasSecondFactor` → `second factor: true` → again → `user2@example.com` → `session.$patch({ user: null })` → `email: (none)`, `second factor: false`. Bundle: 909 modules, 8.5 MB (dev), 4.7 s cold in the container. Metro warns about require cycles inside `packages/client/src/stores` (`session` ↔ `vault`, `vault` ↔ `recovery` …); they also exist for the web app and are harmless.

**Limits:** `useSyncExternalStore` compares snapshots with `Object.is`. A selector must return a primitive or a value whose identity changes with it (a `ref` that is replaced); for arrays changed in place (`push`) the hook needs a version counter or `toRaw` copy. Pinia 4 bundles `@vue/devtools-api` (dev only, nothing connects).

**Entscheidung:** Die Pinia-Stores aus `packages/client` laufen unverändert in der App; die Brücke ist `useStore(store, selector)` über `watch` + `useSyncExternalStore`, Selektoren geben primitive oder neu zugewiesene Werte zurück (für in place geänderte Listen ein Versionszähler in der Brücke). Keine eigene Zustandsschicht.

## 5. Storage and platform seams

**Answer:** probes in Hermes (Expo SDK 58, RN 0.88.2): `indexedDB`, `localStorage`, `document`, `Worker`, `WebAssembly`, `crypto.getRandomValues`, `crypto.subtle`, `navigator.locks` are `undefined`; `new Blob([new Uint8Array(4)])` throws "Creating blobs from 'ArrayBuffer' and 'ArrayBufferView' are not supported"; `ReadableStream`, `TextEncoder` and `structuredClone` exist. `fetch` from `expo/fetch` streamed an 8.48 MB response in 1037 chunks through `response.body.getReader()`.

What `packages/client` needs and the seam it gets:

| Where                                                                                           | Needs                               | Seam on mobile                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lib/idb.ts` (via the hosts' `offlineCache` and `pendingQueue` stores)                          | IndexedDB                           | `KeptStore` and `PendingStore` are host-provided already; T4's `KeyValueStore` on `expo-sqlite` (kv-store)                                                            |
| `crypto/workerClient.ts`, `crypto.worker.ts`, `send.worker.ts`, `import.worker.ts`              | `Worker`, WebAssembly (`core-wasm`) | `createClient({ createCryptoBackend: createNativeBackend })` (T3); no `createImportWorker`: import and export stay in the web app                                     |
| `stores/vault.ts` auto-lock (`document` listeners, `localStorage` minutes)                      | `document`, `localStorage`          | `createClient({ autoLock: false })`, the app locks itself (`AppState`, also in the background, T6)                                                                    |
| `stores/vault.ts` `autoLockMinutes`, `stores/recovery.ts` fingerprint                           | `localStorage` (sync)               | a small `globalThis.localStorage` shim in the app over `expo-sqlite/kv-store`'s sync API; no change in `packages/client`                                              |
| `stores/orgs.ts`, `stores/sends.ts`                                                             | `crypto.getRandomValues`            | filled from `expo-crypto` at app start (as WireStock does)                                                                                                            |
| `lib/sendApi.ts` `publicKeyHash`                                                                | `crypto.subtle.digest('SHA-256')`   | a core request in `core-native` behind a client seam (T3/T4); no JS crypto                                                                                            |
| `lib/sendApi.ts` `shareLink`                                                                    | `location.href`                     | the server address as base (T4 seam or shim)                                                                                                                          |
| `lib/attachmentApi.ts` (`sealStream`, `openStream`), `attachmentDownload.ts`, `stores/sends.ts` | `Blob` from bytes, `ReadableStream` | streams from `expo/fetch` (`createClient({ fetch })`); the result goes block by block into a file (`expo-file-system`) instead of a `Blob` (T3 `dispatch_stream`, T8) |
| `stores/items.ts`                                                                               | `navigator.locks`                   | already guarded with `typeof`; nothing to do                                                                                                                          |
| `lib/http.ts`                                                                                   | cookies or bearer                   | `auth: { kind: 'bearer' }` like the extension, `credentials: 'omit'`                                                                                                  |

**Entscheidung:** IndexedDB wird über die vorhandenen Host-Nähte (`KeptStore`, `PendingStore`) und T4s `KeyValueStore` auf `expo-sqlite` ersetzt, `localStorage` über einen kleinen Shim auf `expo-sqlite/kv-store`, Zufall über `expo-crypto`; Anhänge und Sends laufen gestreamt über `expo/fetch` in Dateien (`expo-file-system`), nie als `Blob`; SHA-256 und alle übrige Krypto kommen aus `core-native`.

## 6. WireLayer Native

**Answer:** compared the 39 `M-*.dc.html` boards of the design folder (the acceptance list is these 39; the plan's "40" is off by one) (structure, roles, ARIA labels, texts) with the components of `@wirecore/wirelayer-native` 0.13.2. Covered: `BottomNavigation` (5 items with badge), `PageHeader` (back, actions), `SearchField`, `Input`/`PasswordInput`/`Textarea`/`Field`, `Select`, `Switch` (label and description), `SegmentedControl`, `Slider`, `ChipGroup`, `Avatar`/`Persona`, `Badge`, `Banner`, `Alert`, `EmptyState`, `Drawer` (`placement="bottom"` as sheet) and `Dialog`, `Countdown`/`RingProgress` (TOTP), `Progress`/`MeterGroup` (strength), `Timeline` (history), `Stepper`, `SelectionCard`/`RadioGroup` (conflict), `Toast`, `Spinner`, `QrCode`.

Missing (written to `WIRELAYER-LUECKEN.md` in the main checkout):

- a list row (leading avatar or icon, title, subtitle, trailing content, `onPress`, 44 px), used on 11 boards;
- `CopyButton` (the Vue package has it);
- `useClipboard` without "sensitive" (Android 13+ `EXTRA_IS_SENSITIVE`, iOS `localOnly` and expiry) and without clearing after 30 s; `expo-clipboard` has neither;
- a masked value row (dots, show, copy) for `DataList`/`Descriptions`;
- `PageHeader` with the title as a trigger (M-Tresor opens M-Tresor-wechseln).

Not WireLayer's job: the camera view with the scan frame and torch (M-QR, `expo-camera`), the coloured characters of the generated password (M-Generator).

**Entscheidung:** Die App nutzt WireLayer Native für alles Vorhandene; Listenzeile, Kopier-Knopf, verdeckte Wertzeile, Titel als Auslöser und die sensible Zwischenablage mit Ablauf (eigenes kleines Expo-Modul) baut sie selbst, bis WireLayer nachzieht.

## 7. Autofill and passkeys

**Answer:** both run as a local Expo module (`modules/<name>/` with `expo-module.config.json`, `android/build.gradle` with `expo-module-gradle-plugin` and a `version`, a library `AndroidManifest.xml` whose services merge into the app). The spike module [`mobile/app/modules/autofill`](mobile/app/modules/autofill) built in the same Gradle run:

- `WvAutofillService` (`BIND_AUTOFILL_SERVICE`, `@xml/autofill_service`): walks the `AssistStructure`, collects password and username fields and `webDomain`, and answers with one **authenticated** response (`FillResponse.setAuthentication` with a `PendingIntent` to the app). Set as the emulator's service (`settings put secure autofill_service …`), focusing a password field logged `WvAutofill: fill request app=net.wirecore.wirevault.spike webDomain=null fields=1` and showed the "WV Spike: …" suggestion (screenshot in the run). The system also attaches the credential manager as secondary provider (`AutofillSession: Primary service component name: … WvAutofillService, secondary … CredentialAutofillService`).
- `WvCredentialService` (`androidx.credentials:credentials:1.5.0`, `CredentialProviderService`, `BIND_CREDENTIAL_PROVIDER_SERVICE`, capabilities password and public key) is registered (`dumpsys package` lists it under `android.service.credentials.CredentialProviderService`). Enabling it in the system settings and a real `get` request (Chrome and a WebAuthn page) were not tried.
- The module's `Function("isEnabled")` over `AutofillManager.hasEnabledAutofillServices()` answered `false` while the service was active; the system logged an `isServiceEnabled(): failed java.lang.NullPointerException` in `AutofillManagerService` (Android 16 emulator). T10 reads `Settings.Secure` `autofill_service` instead.
- The emulator's autofill setting was set back to Google's service afterwards.

How the service gets the unlocked key: the service runs in the app's process but must not decrypt on its own. Its response is locked (authentication); a tap starts an activity of the app. That activity is a React Native activity with its own root component (M-Autofill as a sheet) on the app's existing `ReactHost`: if the app is unlocked in this process, the stores are already open and JS picks the entries (eTLD+1 of `webDomain`, else the stored `androidapp://<package>`) and returns the `Dataset` through the module; if it is locked (or the process was killed), the same sheet unlocks with the master password or the fingerprint (the account key sealed with a Keystore key behind `BiometricPrompt`, T6). The passkey provider uses the same activity for `getCredential`/`createCredential` (Android 14+ only); the ES256 signature comes from `core-native`.

**Entscheidung:** Autofill-Dienst und Credential-Manager-Provider kommen als lokales Expo-Modul in Kotlin; beide antworten nur gesperrt und öffnen eine React-Native-Activity der App (eigene Root-Komponente auf demselben `ReactHost`), die mit Master-Passwort oder Fingerabdruck entsperrt und die Treffer wählt; den biometrischen Schlüssel hält `expo-secure-store` mit `requireAuthentication` (Keystore, BiometricPrompt), nicht ein eigenes Modul (im Spike nicht auf dem Emulator geprüft, T6 prüft mit `adb emu finger touch`).

## 8. E2E

**Answer:** Maestro 2.14.0 in the mobile container drives the Windows emulator. Maestro's device discovery (`dadb`) first asks an adb server on the given host; with `extra_hosts: host.docker.internal:host-gateway`, Docker Desktop forwards to Windows' localhost, where `adb.exe`'s server listens on 5037. No adb key, nothing on Windows.

**Evidence:**

- From the container, ports 5037 and 5555 on `host.docker.internal` are open (with `host-gateway`; without the `extra_hosts` entry the name does not resolve in the Compose container).
- Flows: [`mobile/e2e/flow.yaml`](mobile/e2e/flow.yaml), [`mobile/e2e/autofill.yaml`](mobile/e2e/autofill.yaml).
- `maestro --host host.docker.internal hierarchy` printed the emulator's view tree in 9.8 s.
- `maestro --host host.docker.internal test flow.yaml`: launch, Argon2id sync and async (asserts the vector key), four store changes, the `expo/fetch` stream: 16 steps, all `COMPLETED`, 35 s wall time; again after the layout change of the reference app (17 steps, a `scrollUntilVisible` added), 40 s, Argon2id 201–330 ms per run. React Native's `testID` is Maestro's `id`. `takeScreenshot` writes below `~/.maestro/tests/<run>/` (absolute paths are refused).
- Appium was not needed (the order was Maestro first).

**Entscheidung:** E2E läuft mit Maestro 2.14.0 im Mobile-Container gegen den adb-Server unter Windows: `maestro --host host.docker.internal test <flows>`, immer über `heavy`; Flows referenzieren `testID`s.

## Decisions for later tasks

- **T3 `crates/core-native`:** `crate-type = ["lib", "cdylib"]`, `uniffi = "=0.31"`, `ubrn.config.yaml` with `jsi2.androidTargets: [arm64-v8a, x86_64]`; `pub async fn dispatch(request_json: String) -> Result<String, CoreError>` computes on a thread (pattern of question 2), never on the JS thread. The library lives in `apps/mobile/modules/core/` (`package.json` with `react-native`, `repository`, `codegenConfig.android.javaPackageName`); `src/generated/` is generated and not formatted by ubrn: keep it out of Prettier and ESLint or format it after generating. The repo crate builds in the workspace's target volume; `CARGO_TARGET_DIR` is only needed for crates outside the workspace.
- **T3/T8 streaming:** yes, `dispatch_stream` (open, push block, finish) is needed: Hermes cannot build a `Blob` from bytes, so attachments and Sends go block by block between `expo/fetch` streams, the core and `expo-file-system`.
- **T4:** additive seams for `crypto.subtle.digest` (`publicKeyHash`) and `location.href` (`shareLink`) besides `KeyValueStore`; `localStorage` is shimmed in the app, not changed in the client.
- **T5:** `metro.config.js` adds the worktree's `packages/` to `watchFolders`; root layout fills `crypto.getRandomValues` from `expo-crypto` and `localStorage` from the kv-store shim before the stores load; `createClient({ autoLock: false, auth: { kind: 'bearer', … }, fetch: expoFetch, createCryptoBackend: createNativeBackend })`; `setActivePinia(createPinia())` once; `useStore` as in question 4.
- **T6:** the biometric key in `expo-secure-store` with `requireAuthentication: true`, seals the account key through the core like the desktop app (`seal_biometric`); to be checked on the emulator (`adb -e emu finger touch 1` after enrolling a fingerprint).
- **T10/T11:** local Expo module as in question 7 (needs `version` in its `build.gradle`); check enabled state through `Settings.Secure`; restore the emulator's autofill and credential settings after E2E runs.
- **Server for the emulator (T2/T6):** the built server on port 8088 with `WEB_ROOT=apps/web/dist` and the database `wirevault_mobile`; the emulator opens it as `http://localhost:8088` through `adb reverse tcp:8088 tcp:8088` (a secure context for the web app, unlike `10.0.2.2`). Not started in the spike.

## Commands

The paths under `apps/mobile` exist from the task named in each comment; before that, run the spike under `tmp/spike` ([mobile/README.md](mobile/README.md)).

```bash
# Image and container (from the main checkout, heavy for the build) — exists now
cd /home/wiifree/Projects/WireCore/Intern/WireVault/WireVault
.superpowers/sdd/heavy docker compose build wirevault_mobile_dev
docker compose up -d --no-deps wirevault_mobile_dev

# Native libraries (container, heavy) — apps/mobile/modules/core from Task 3
.superpowers/sdd/heavy docker compose exec -T wirevault_mobile_dev sh -c \
  'cd /workspace/apps/mobile/modules/core && ubrn build jsi2 android --release --and-generate'

# Metro on 8087 (container) — apps/mobile from Task 5
docker exec -d wirevault_mobile_dev sh -c 'cd /workspace/apps/mobile && exec npx expo start --port 8087 > /workspace/tmp/metro.log 2>&1'
docker exec wirevault_mobile_dev pkill -f 'expo start'   # stop it

# Windows: emulator, dev build, install (WSL, not in the container) — scripts exist now,
# the default app dir apps/mobile from Task 5 (pass tmp/spike/app before)
scripts/mobile/android.sh emulator   # starts the AVD unless ANDROID_SERIAL (emulator-5554) is up; 3 + 5 min timeouts
scripts/mobile/android.sh build      # sync, npm install, prebuild, assembleDebug (sdkDownload=false)
scripts/mobile/android.sh install    # adb install, adb reverse 8087 and 8088

# E2E (container, heavy) — apps/mobile/e2e from Task 6
.superpowers/sdd/heavy docker compose exec -T wirevault_mobile_dev sh -c \
  'cd /workspace/apps/mobile/e2e && maestro --host host.docker.internal test .'
```

`scripts/mobile/android.sh` takes the Windows paths from `WV_ANDROID_SDK`, `WV_JAVA_HOME` and `WV_WIN_DIR` (defaults: this machine's SDK, Android Studio's JBR, `C:\Projekte\Wirecore\WireVault-mobile`) and the device from `ANDROID_SERIAL`.
