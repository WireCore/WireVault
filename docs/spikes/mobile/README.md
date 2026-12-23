# Mobile spike files (Phase 8, Task 1)

The files of the throwaway spike app behind [../mobile.md](../mobile.md), kept as a reference for Tasks 3, 5, 10, 11 and the E2E setup. They are not part of any build: the Rust crate has its own `[workspace]` and is not a member of the repository's workspace, and the TypeScript and JavaScript files end in `.txt` so that ESLint and the TypeScript project leave them alone.

| File                                                | What it shows                                                                                                                                  | Used by     |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `app/modules/core/rust/Cargo.toml`, `Cargo.lock`    | a `cdylib` crate on `uniffi = "=0.31"` and `wirevault-core` by path (the path assumes the copy under `tmp/spike/app/modules/core/rust`)        | T3          |
| `app/modules/core/rust/src/lib.rs`                  | `uniffi::setup_scaffolding!()`, a sync export, and the **async export that computes on a thread** (`std::thread` + `Waker` + `poll_fn`)        | T3          |
| `app/modules/core/ubrn.config.yaml`, `package.json` | the `jsi2` configuration and the library's `package.json` after `ubrn build jsi2 android --and-generate` (it adds `@ubjs/*`)                   | T3          |
| `app/package.json`, `app.json`, `index.js.txt`      | the Expo SDK 58 app with `@ubjs/react-native` and `@ubjs/core` as direct dependencies and the library as `file:./modules/core`                 | T5          |
| `app/metro.config.js.txt`                           | Metro with the worktree's `packages/client` in `watchFolders`                                                                                  | T5          |
| `app/App.tsx.txt`                                   | `setActivePinia(createPinia())`, the `useStore` bridge, the Hermes probes, the `expo/fetch` stream probe, the Rust calls                       | T4, T5      |
| `app/modules/autofill/…`                            | local Expo module in Kotlin: `expo-module.config.json`, `build.gradle` (needs `version`), manifest, autofill service, credential provider stub | T10, T11    |
| `e2e/flow.yaml`, `e2e/autofill.yaml`                | Maestro flows (`id` = React Native `testID`)                                                                                                   | E2E (T6 on) |

## Run the spike again

From the worktree, with the mobile container up and the emulator running (`scripts/mobile/android.sh emulator`):

```bash
# 1. The app under tmp/ (git-ignored)
mkdir -p tmp/spike && cp -r docs/spikes/mobile/app tmp/spike/app && cp docs/spikes/mobile/e2e/*.yaml tmp/spike/
for f in App.tsx index.js metro.config.js; do mv "tmp/spike/app/$f.txt" "tmp/spike/app/$f"; done
docker compose -f ../WireVault/docker-compose.yml -f ../WireVault/docker-compose.override.yml \
  exec -T wirevault_mobile_dev sh -c 'cd /workspace/tmp/spike/app && npm install --no-audit --no-fund'

# 2. Rust for Android and the bindings (container, heavy); `ubrn` is prebuilt in the image
cd ../WireVault && .superpowers/sdd/heavy docker compose exec -T -e CARGO_TARGET_DIR=/workspace/target/spike \
  wirevault_mobile_dev sh -c 'cd /workspace/tmp/spike/app/modules/core && ubrn build jsi2 android --release --and-generate'

# 3. Metro on 8087 (container)
docker exec -d wirevault_mobile_dev sh -c 'cd /workspace/tmp/spike/app && exec npx expo start --port 8087 > /workspace/tmp/spike/metro.log 2>&1'

# 4. Windows: build and install (WSL, from the worktree)
cd ../WireVault-mobile && scripts/mobile/android.sh build tmp/spike/app && scripts/mobile/android.sh install

# 5. E2E (container, heavy)
cd ../WireVault && .superpowers/sdd/heavy docker compose exec -T wirevault_mobile_dev \
  sh -c 'cd /workspace/tmp/spike && maestro --host host.docker.internal test flow.yaml'
```

The app id is `net.wirecore.wirevault.spike`; remove it afterwards with `adb.exe uninstall net.wirecore.wirevault.spike`. `autofill.yaml` needs the spike's autofill service selected first (`adb.exe shell settings put secure autofill_service net.wirecore.wirevault.spike/net.wirecore.wvspike.autofill.WvAutofillService`); set it back to `com.google.android.gms/com.google.android.gms.autofill.service.AutofillService` afterwards.
