# Releasing WireVault (maintainer guide)

The release is built by `.github/workflows/release.yml` when you push a tag.
Tags have no `v`: `X.Y.Z` or `X.Y.Z-rc.N`. Every job is skipped while the
repository is private.

## One-time setup

1. **Make the repository public** when you are ready to publish.
2. **Enable GitHub Private Vulnerability Reporting** in the repository
   settings (Settings, Code security). `SECURITY.md` points to it.
3. **Fill in the contact address** in `SECURITY.md` (it is a marked
   placeholder).
4. **Docker Hub**: create the organization `wirecore` and the repository
   `wirevault`, then create an access token that can push to it.
5. **Environment `release`** (Settings, Environments): add a protection rule
   (required reviewer) and the secrets `DOCKERHUB_USERNAME` and
   `DOCKERHUB_TOKEN`. The `image` job uses this environment. GitHub Container
   Registry needs no extra secret (`GITHUB_TOKEN`).
   The `desktop` jobs use it too: add the update key pair as described under
   [Key pair (once)](#key-pair-once) (secrets `TAURI_SIGNING_PRIVATE_KEY`,
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, variable `TAURI_UPDATER_PUBKEY`).
   A release waits for the reviewer once: the image and the three desktop
   builds start together after the draft release and wait for the
   environment at the same time, so one review approves all four (not
   tested).
6. **Environment `registry`**: no required reviewer, deployment tags
   restricted to the release tags (rule `[0-9]*`; the tags have no `v`), and
   the same secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`. Only the
   `publish` job uses it, to tag the image at the end; without a reviewer it
   adds no second approval, and the tag rule keeps branches from using its
   secrets.
7. Dependabot opens weekly pull requests for npm, cargo, docker and GitHub
   Actions even while the repository is private; their CI runs are skipped
   then, so check them after the repository is public.

## Release steps

1. Pick the version. A release candidate needs its own `## [X.Y.Z-rc.N]`
   section in `CHANGELOG.md`; a final release needs `## [X.Y.Z]`. Otherwise
   the `verify` job fails when it builds the notes, before any image is
   pushed. Write the section before you tag and set its date
   (`## [X.Y.Z] - YYYY-MM-DD`) to the day you tag.
2. Set the version in all files and check it:

    ```bash
    docker compose exec wirevault_dev sh -c 'cd /workspace && node scripts/version.mjs set X.Y.Z-rc.N && node scripts/version.mjs check'
    ```

    The tag must equal this version (the `verify` job checks it).

3. Commit, then tag and push the tag (the maintainer does this, after review):

    ```bash
    git tag X.Y.Z-rc.N
    git push origin X.Y.Z-rc.N
    ```

After the first push, set the visibility of the `wirevault` package on GitHub
(organization, Packages, Package settings) to public: GHCR packages are
private by default (per GitHub docs, not tested). Check anonymously:
`docker logout ghcr.io && docker pull ghcr.io/wirecore/wirevault:<tag>`.

The workflow then checks the tag format and version, runs the CI checks and
creates the GitHub release as a draft (a pre-release for `-rc.N`). Then three
jobs run in parallel:

- `image` builds `linux/amd64` and `linux/arm64`, pushes it to
  `wirecore/wirevault` and `ghcr.io/wirecore/wirevault` by digest only,
  without any tag, attests it and smoke-tests the pushed digest;
- `desktop` builds the desktop app on Linux, Windows and macOS and attaches
  the installers and `latest.json` to the draft;
- `cli` attaches the CLI binaries to the draft.

`image` and `desktop` wait for the approval of the `release` environment;
one review starts both. When all three passed, the `publish` job
(environment `registry`, no reviewer) attaches `SHA256SUMS` of the CLI
binaries, checks `latest.json` (`scripts/updater.mjs check`), tags the
image's digest on both registries (`docker buildx imagetools create`) and
then publishes the release. Nothing carries a version before that: if any
job fails, there is a draft and an untagged digest, nothing else. See
[Desktop app updates](#desktop-app-updates). If `publish` itself fails after
it tagged the image, re-run `publish`: its steps are idempotent.

Tags that `publish` sets: a release candidate gets only its full tag
(`0.1.0-rc.1`). A final release gets `X.Y.Z` and `X.Y` (for `0.1.0`: `0.1.0`
and `0.1`). There is no `latest` and no floating major tag while the major
version is 0.

### npm audit exceptions

The `audit` job runs `node scripts/audit.mjs` (`npm audit --omit=dev`) and
fails on every high or critical advisory that is not on the allowlist in that
script. An entry names the advisory (GitHub id), the package, a one-line
reason and an expiry date; an expired entry fails the job, an entry that no
longer matches anything only warns and should be removed. Add an entry only
after reviewing why the advisory does not apply, and give it a date by which
the real fix (upgrade) is due.

## CLI image and binary

The provisioner's image `wirecore/wirevault-cli` (`.docker/cli/Dockerfile`)
and the `wirevault` binaries belong to every release, with the same version
(`scripts/version.mjs` sets `crates/cli/Cargo.toml` too).

**Binaries:** the `cli` job of `release.yml` builds them, unsigned (D24),
after the CI checks and the draft release, and attaches them to the draft:
`wirevault-X.Y.Z-linux-x86_64` (Ubuntu 22.04, so glibc 2.35 and newer),
`-linux-arm64` (the `ubuntu-22.04-arm` runner), `-windows-x86_64.exe`,
`-macos-arm64` and `-macos-x86_64` (cross-built on the arm64 runner). Each
binary but the macOS x86_64 one must print `wirevault X.Y.Z` before it is
attached. `publish` waits for all five, downloads them from the draft and
attaches `SHA256SUMS` (one `sha256sum` line per binary); users check a
download with `sha256sum -c --ignore-missing SHA256SUMS`. None of this has
run yet (not tested).

**Rule: the desktop app and the CLI ship together.** Every release has both,
with the same version; never release one of them alone. The reason: the
CLI's desktop mode talks to the running desktop app and needs the app of
the same release. An older app ignores `purpose`, does not know `orgId`,
the vault names in `list` and `hello.integration`, so it is not recognised
and does not name its vaults. The release notes tell users to update both
together.

**Image:** `release.yml` does not build it yet, so until it does, the
maintainer builds and checks it after the server image (not tested):

```bash
docker build -f .docker/cli/Dockerfile --build-arg VERSION=X.Y.Z \
    --build-arg REVISION="$(git rev-parse HEAD)" \
    -t wirecore/wirevault-cli:X.Y.Z -t wirecore/wirevault-cli:X.Y .
docker run --rm wirecore/wirevault-cli:X.Y.Z --version
docker run --rm --entrypoint id wirecore/wirevault-cli:X.Y.Z -u   # not 0
```

Push both tags to Docker Hub (repository `wirevault-cli`, created once like
`wirevault`) and `ghcr.io/wirecore/wirevault-cli`, with the same tag rules as
the server image.

The `e2e-build` job in `ci.yml` builds the CLI
(`cargo build --release --locked -p wirevault-cli`) and passes the binary in
its artifact to the four `e2e-web` shards; `provisioner.spec.ts` and
`cli.spec.ts` need it.

Architectures: the image compiles the binary inside its build stage, so a
plain `docker build` makes an image for the host's architecture only. For
both architectures use
`docker buildx build --platform linux/amd64,linux/arm64 --push ...` (the arm64
half is compiled under emulation, slow; not tested).

## Browser extension

The extension (`apps/extension`) has the same version as everything else
(`scripts/version.mjs` sets its `package.json`; WXT writes it into the
manifest, and an `-rc.N` becomes `version_name`). Nothing is published by a
workflow; the maintainer builds the packages and uploads them by hand.

### Build and check

The two store builds have the same manifest version, so a release candidate
and the final release both say `0.1.0` (an `-rc.N` only adds `version_name`).
The stores reject a second upload of the same version: upload the packages
only for the final release, or bump the version for a new upload. This is
accepted.

Run in the dev container, with `WIREVAULT_E2E_HOSTS` unset (the script refuses
otherwise; that variable adds the test hosts to the manifest):

```bash
docker compose exec -T wirevault_dev sh -c 'cd /workspace && npm run zip -w @wirevault/extension'
docker compose exec -T wirevault_dev sh -c 'cd /workspace && npm run lint:firefox -w @wirevault/extension'
```

The script refuses while `apps/extension/public/icons/*.png` are still the
generated placeholder padlocks (`WIREVAULT_ALLOW_PLACEHOLDER_ICONS=1` allows a
local test package only). After the build it also checks both built manifests
and scripts (`scripts/extension-check.mjs`): no `host_permissions`, no
`key`, no `localhost`, no `wirevault:forms` test route; it fails otherwise.

The sources zip for Mozilla is made on the host, where git is, from a clean,
committed checkout (it fails on uncommitted changes). It holds the tracked
files of `HEAD` only (`git archive`), so untracked or ignored local files such
as `secrets/` or `docker-compose.override.yml` can never be in it:

```bash
scripts/extension-sources.sh
```

`apps/extension/.output/` then holds `wirevault-extension-X.Y.Z-chrome.zip`
(Chrome and Edge), `-firefox.zip` and `-sources.zip`. Before uploading, check
both `manifest.json` files: only the permissions below (the script already
refuses `host_permissions`, `localhost` and the test route).

Extension ids for the desktop app: the host manifests of the desktop app
allow only the ids in `CHROMIUM_IDS` and `FIREFOX_IDS`
(`apps/desktop/src-tauri/src/native_messaging/manifests.rs`). Until now
`CHROMIUM_IDS` is empty: a release build admits no Chrome or Edge extension
at all. The development id of the `key` in the dev and e2e builds
(`DEV_CHROMIUM_ID`) is allowed in debug builds of the app only, never in a
release: anyone can load an extension with that public key and get that id.
Once the Chrome Web Store and Edge Add-ons have assigned the item ids
(after the first upload), add both there and release the desktop app with
them; otherwise the store builds cannot unlock through the app. The Firefox id
is fixed (`wirevault@wirecore.net`). A store build never has `key` (the check
script refuses it). For the store review: `nativeMessaging` is optional and
only asked when the user pairs with the desktop app; it talks only to the host
`com.wirecore.wirevault` that the WireVault desktop app installs.

Pre-upload checklist: real icons in place (the files in
`apps/extension/public/icons/` are placeholders until replaced; the hash in
`scripts/extension-zip.mjs` stays as it is, the script only blocks the
placeholder's hash, so the replacement unblocks it); manifests checked; lint
has 0 errors; the privacy answers below match the code.

`web-ext lint` must report 0 errors. Known warnings: four
`UNSAFE_VAR_ASSIGNMENT` for `innerHTML`, all inside the bundled Vue runtime,
none in our code. `strict_min_version` is 140 (Android 142) because
`data_collection_permissions` needs Firefox's built-in consent step.

### Permissions

| Permission                         | Why                                                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| `storage`                          | Server address, session token, settings; the session store for the unlocked state. |
| `scripting`                        | Registers and injects the autofill and passkey content scripts.                    |
| `alarms`                           | Auto-lock, background sync, emptying the clipboard.                                |
| `idle`                             | Locks with the screen.                                                             |
| `activeTab`                        | The current tab's address for the popup's list.                                    |
| `clipboardWrite`                   | Copy password or code.                                                             |
| `offscreen` (Chrome and Edge only) | The service worker has no clipboard.                                               |
| optional `<all_urls>`              | Server address: asked when connecting. All pages: asked from the popup.            |
| optional `nativeMessaging`         | Pairing with and unlocking through the WireVault desktop app: asked when pairing.  |

There is no `contextMenus` and no `host_permissions` in a store build. The
extension's CSP adds `'wasm-unsafe-eval'` for the WebAssembly core (no remote
code).

### Chrome Web Store

1. Developer dashboard, new item (later: the item's Package tab), upload
   `wirevault-extension-X.Y.Z-chrome.zip`.
2. Store listing: use the texts below, screenshots of the popup (1280x800), the
   128 px icon (the final one, not the placeholder).
3. Privacy tab: single purpose "Fill and save passwords from the user's own
   WireVault server". Permission justifications: the table above. Remote code:
   no. Data use: tick "Authentication information" (passwords and passkeys,
   sent end-to-end encrypted to the connected server) and "Website content"
   (sign-in forms are read on pages the user granted access to; kept on the
   device until the user saves). Confirm the limited-use statements: no sale,
   no use outside the password manager, no advertising, no human reading.
   Chrome's policy text does not say whether end-to-end encrypted data sent to
   the user's server counts as collected and treats transmission as handling,
   so the conservative answer is to declare it.
4. Submit for review.

### Edge Add-ons

Partner Center, Edge Add-ons, new extension, upload the same Chrome zip.
Availability, listing and privacy texts as above. Submit.

### Firefox Add-ons (AMO)

1. Developer Hub, submit a new add-on (listed), upload
   `wirevault-extension-X.Y.Z-firefox.zip`.
2. Answer "Do you need to submit source code" with yes and upload
   `-sources.zip`. Build instructions for the review notes:
   the steps under "Building from the sources zip" below. The output in
   `apps/extension/.output/firefox-mv3` equals the uploaded package, except
   for build paths inside `core_bg.wasm`.
3. Data collection: the manifest declares
   `required: ["authenticationInfo"]`. Mozilla's page defines the data
   transmitted "outside the add-on or the local browser" and does not exempt
   end-to-end encrypted data or the user's own server; in WireCloud mode the
   server is WireCore's. So `none` would not be safe, and only the category
   that clearly applies is declared (vault contents, URLs and notes are
   ciphertext to the server). If AMO review asks for more, add it to
   `wxt.config.ts`.
4. Listing and privacy texts as below. Submit.

### Building from the sources zip

Tested once in the dev container (Debian bookworm, Rust 1.96 with the
`wasm32-unknown-unknown` target from `rust-toolchain.toml`,
`wasm-bindgen-cli` 0.2.130, Node 26; the container has no `unzip`, so the zip
was unpacked on the host). In an empty directory:

```bash
unzip wirevault-extension-X.Y.Z-sources.zip
npm ci --ignore-scripts
scripts/build-wasm.sh
npm run postinstall -w @wirevault/extension
npm run build:firefox -w @wirevault/extension
```

`--ignore-scripts` skips the server's Prisma `postinstall`, which downloads
engines (network) and which the extension does not need; the extension's
`postinstall` (`wxt prepare`) then runs by hand. `build-wasm.sh` needs network once for the Cargo crates, and `npm
ci` for the npm packages. Result: every file of `.output/firefox-mv3` is
identical to the uploaded package except `core_bg.wasm`, which differs
(build paths are embedded in it); the Rust build is not byte-reproducible
across directories.

### Store texts

Short description (max 132 characters): "Password manager for WireVault
(self-hosted or WireCloud): fill logins, save new ones, use passkeys.
End-to-end encrypted."

Description: WireVault is a zero-knowledge password manager. The extension
fills sign-in forms after you click a suggestion or press Ctrl+Shift+L, offers
to save new logins, generates passwords and stores passkeys. Your vault is
encrypted on your device; the server only ever sees ciphertext. You need a
WireVault server, either one you host yourself (see the self-hosting guide) or
the one WireCore operates as WireCloud; enter its address once when you
connect the extension.

Privacy statement: The extension sends data only to the WireVault server the
user connects it to: a server the user runs, or WireCloud, which WireCore
operates. What it sends is the vault in end-to-end encrypted form (items,
passkeys, sync state) and the session token; the server also holds the
account's metadata (e.g. sign-in sessions, item counts and timestamps). The
keys never leave the device, so neither a self-hosting operator nor WireCore
can read vault contents. The extension has no analytics, no telemetry, no
advertising and makes no requests to third parties. It loads and runs no
remote code. On pages where the user granted access it reads sign-in forms to
offer filling and saving; a captured sign-in stays in the extension (session
storage) until the user confirms saving it, and is discarded otherwise.

### CI

The `extension` job in `ci.yml` builds the zips (`npm run zip`, with
`WIREVAULT_ALLOW_PLACEHOLDER_ICONS=1` while the icons are placeholders: remove
that line when they are replaced). It does not lint with `web-ext` and
`release.yml` does not attach the zips to the release; both are done by hand.

## Desktop app updates

The desktop app updates itself with `tauri-plugin-updater`: it checks the
release's `latest.json` at start and on "Nach Updates suchen" and installs only
after the user clicks "Installieren und neu starten". The update must be
signed with your key; the app refuses anything else. The committed
`tauri.conf.json` holds no key, so development and any build without the
release `--config` have the updater off (the settings say so). The desktop E2E
builds with `apps/desktop/e2e/updater.json`: a throwaway key and a local
server that answers only in its update step.

### Key pair (once)

Generate it in the desktop container; the CLI asks for a password (use a
strong one, it is a secret too). `secrets/` is ignored by git:

```bash
docker compose --profile desktop run --rm wirevault_desktop sh -c 'cd /workspace/apps/desktop && npx tauri signer generate -w /workspace/secrets/wirevault-updater.key'
```

This writes `secrets/wirevault-updater.key` (private) and
`secrets/wirevault-updater.key.pub` (public). Then:

1. In the environment `release` add the secrets `TAURI_SIGNING_PRIVATE_KEY`
   (the content of `wirevault-updater.key`) and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
2. Add the public key (the content of `wirevault-updater.key.pub`, one base64
   line) as the variable `TAURI_UPDATER_PUBKEY` of the environment `release`.
   It is not secret, but it must not be in `tauri.conf.json`. Both must be
   from the same pair: the `publish` job compares their key ids and refuses
   the release otherwise.
3. Keep both files and the password in a safe offline backup and delete them
   from `secrets/`. Installed apps trust only this key: if it is lost, they
   can never update again and users have to install the next version by
   hand.

### Release build (`release.yml`)

The `desktop` job runs on `ubuntu-22.04`, `windows-latest` and
`macos-latest` (`--target universal-apple-darwin`), each in the environment
`release`:

1. `node scripts/updater.mjs config apps/desktop/updater.json` writes the
   updater config with the public key from `TAURI_UPDATER_PUBKEY`. It fails
   the release if the key is missing, empty or not a `tauri signer` public
   key, or an endpoint is not `https`, instead of shipping an app whose
   updater is silently off. The file:

    ```json
    {
    	"bundle": { "createUpdaterArtifacts": true },
    	"plugins": {
    		"updater": {
    			"pubkey": "<TAURI_UPDATER_PUBKEY>",
    			"endpoints": [
    				"https://github.com/WireCore/WireVault/releases/latest/download/latest.json"
    			],
    			"requireSignedVersion": true,
    			"windows": { "installMode": "passive" }
    		}
    	}
    }
    ```

2. `tauri-apps/tauri-action` runs
   `tauri build --config updater.json -- --profile desktop-release` with the
   signing secrets in the environment and uploads to the draft: Windows
   `WireVault_X.Y.Z_x64-setup.exe`, Linux `.deb`, `.rpm` and `.AppImage`,
   macOS `.dmg` and `WireVault.app.tar.gz`, each updater file with its
   `.sig`. Windows builds NSIS only (`bundle.targets` in `tauri.conf.json`):
   WiX refuses a pre-release such as `rc.1` in the version, NSIS writes
   `X.Y.Z.0` as the file version.
3. Each job merges its entries into the release's `latest.json`.

`createUpdaterArtifacts` makes the bundler write a `.sig` next to every
updater file. The Tauri CLI (2.13) writes the version into each signature's
trusted comment (`timestamp:…`, `file:…`, `version:X.Y.Z`; checked with a
local build), so the config sets `requireSignedVersion`: the app refuses an
update whose signature is for another version than `latest.json` announces
(an old, genuinely signed file behind a new version number).

`latest.json` has an entry per installer, which the app looks up first
(`{os}-{arch}-{installer}`), and the `{os}-{arch}` fallback for older apps.
A `.deb` or `.rpm` install so gets the new package, never the AppImage:

```json
{
	"version": "X.Y.Z",
	"notes": "The CHANGELOG.md section",
	"pub_date": "2026-12-13T12:00:00Z",
	"platforms": {
		"linux-x86_64": { "signature": "<.AppImage.sig>", "url": "…" },
		"linux-x86_64-appimage": { "signature": "<.AppImage.sig>", "url": "…" },
		"linux-x86_64-deb": { "signature": "<.deb.sig>", "url": "…" },
		"linux-x86_64-rpm": { "signature": "<.rpm.sig>", "url": "…" },
		"windows-x86_64": { "signature": "<-setup.exe.sig>", "url": "…" },
		"windows-x86_64-nsis": { "signature": "<-setup.exe.sig>", "url": "…" },
		"darwin-aarch64": { "signature": "<.app.tar.gz.sig>", "url": "…" },
		"darwin-aarch64-app": { "signature": "<.app.tar.gz.sig>", "url": "…" },
		"darwin-x86_64": { "signature": "<.app.tar.gz.sig>", "url": "…" },
		"darwin-x86_64-app": { "signature": "<.app.tar.gz.sig>", "url": "…" }
	}
}
```

tauri-action also adds `darwin-universal` entries; the `url`s are GitHub's
asset API addresses. The `publish` job runs
`node scripts/updater.mjs check latest.json X.Y.Z`: every key above must be
there with an `https` URL and a signature for exactly `X.Y.Z` whose signed
file name fits the installer (`.deb` for `-deb`, and so on), and every
signature must carry the key id of `TAURI_UPDATER_PUBKEY` (minisign's 8-byte
id after `Ed`/`ED`). A signing secret from another key pair than the public
key would otherwise ship an app that can never update; nothing else notices
it, not even the rc dry run. `publish` runs in the environment `registry`,
which lacks the variables of `release`, so the `desktop` job hands it the
public key as its output `pubkey` (it is not secret). Only then is the draft
published.

`version` has no `v`. `releases/latest/download/` points to the newest release
that is not a pre-release, so a release candidate is never offered as an
update. While the repository is private the URL answers 404; the app then
shows "Keine Verbindung zum Update-Server" on a manual check only.

### If a desktop build fails

The draft stays a draft; nobody sees it. Re-run the failed jobs from the
workflow run (the image is not pushed again): tauri-action replaces the
assets and `latest.json` entries of that platform. Two jobs that finish at the
same moment can lose each other's `latest.json` entries; then `publish` fails
on the missing keys, before it tags anything, and a re-run of that
platform's job fixes it. To give up, delete the draft
(`gh release delete X.Y.Z`). The image was pushed by digest only and never
tagged, so nothing else is public; its untagged versions can be deleted as
in [Removing a pre-release](#removing-a-pre-release).

### Checking a signature by hand

Before relying on `requireSignedVersion` (and after any Tauri CLI update),
check one signature of the release:

```bash
gh release download X.Y.Z --pattern '*.AppImage.sig' --dir /tmp/sig
base64 -d /tmp/sig/*.AppImage.sig
```

The `trusted comment:` line must contain `version:X.Y.Z`. If it does not, the
CLI no longer signs the version: remove `requireSignedVersion` from
`scripts/updater.mjs` (and its test) before the next release, or every update
is refused. The `publish` job would already have failed on such a release.

## Vor dem ersten Release

Everything that cannot be done or tested in the development setup, in this
order. Tick each item in the release issue; an open item blocks the final
release. The sections below hold the details.

### 1. Keys and IDs

- [ ] [One-time setup](#one-time-setup) done: the repository is public,
      Private Vulnerability Reporting is on, `SECURITY.md` has its contact
      address, Docker Hub has `wirecore/wirevault` and
      `wirecore/wirevault-cli`, the environment `release` has its reviewer
      and secrets.
- [ ] The environment `registry` exists: no required reviewer, deployment
      tags restricted to the release tags (rule `[0-9]*`), and the same
      registry secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` (GHCR
      uses `GITHUB_TOKEN`). `publish` tags the image with them.
- [ ] The update key pair exists ([Key pair (once)](#key-pair-once)): the
      secrets `TAURI_SIGNING_PRIVATE_KEY` and
      `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` and the variable
      `TAURI_UPDATER_PUBKEY` of the environment `release`, from one pair,
      with an offline backup.

### 2. Workflow dry run

- [ ] The first `X.Y.Z-rc.N` tag is the first run of `release.yml` ever
      (every job is skipped while the repository is private). Run it before
      the final tag, as described under
      [First release: dry run, then final](#first-release-dry-run-then-final).
- [ ] Desktop and CI jobs that never ran: the macOS jobs of `ci.yml` (never
      compiled), `cargo audit` in the `rust` job, the `ubuntu-22.04` runner
      of the desktop builds. The same goes for the jobs added when CI was
      split up: `changes` (the area filter `scripts/ci-changes.mjs`, which
      must turn every area on for a tag), `lint`, `server`, `audit` (without
      `npm ci`), `mobile`, `e2e-build` and the E2E jobs `e2e-web` (four
      shards), `e2e-extension` and `e2e-wirecloud`. They only ran locally,
      replayed step by step.
- [ ] CLI jobs that never ran: the `ubuntu-22.04-arm` runner, the macOS
      build of the CLI (`aws-lc-sys`, and the `x86_64-apple-darwin` cross
      build on the arm64 runner), the Windows CI (`cli-windows`) with the
      toolchain 1.96.0 of `rust-toolchain.toml`.
- [ ] A full Windows `cargo check` of the CLI: the `cfg(windows)` calls in
      the `execute` path (the MCP job object of `run_with_secrets`) were
      never checked inside the CLI, only in a stand-alone crate (the dev
      container has no MinGW). The Windows CI's clippy covers it; to check
      before the tag, run `cargo check -p wirevault-cli` in the Windows
      checkout.
- [ ] The release flow: one review starts `image` and the three desktop
      builds together; while the draft waits, neither registry shows a tag
      for the version; `publish` runs without a review (environment
      `registry`), attaches `SHA256SUMS`, sets the tags and publishes only
      after all jobs passed. The attestation and the SBOM are still attached
      to the tagged image (`docker buildx imagetools inspect`).
- [ ] Docker Hub retention: check whether Docker Hub keeps the untagged
      digest that `image` pushed while the draft waits for `publish` (an
      untagged image may be removed after a while).

### 3. Hand tests per platform

On the release candidate, with a test account on a test server.

**Windows** ([desktop](#windows-10-and-11-nsis-webview2) and
[CLI](#cli-hand-test-windows-macos-linux-keyrings) hand tests):

- [ ] Node 26 on the Windows machine (it has Node 22.16): needed for a build
      or the E2E there.
- [ ] The whole desktop hand test for Windows. In addition: after the
      extension's lock (the app locks, the extension follows) no
      `wirevault.exe` is left in the task manager (the relay reads requests
      one after the other and may miss the end of stdin during the
      `extension.lock` long poll, if Chrome or Edge do not end the `cmd /c`
      child).
- [ ] CLI: another Windows user's pipe (exit code 3, nothing sent); Windows
      OpenSSH against `wirevault ssh-agent`; the console flush of
      `ssh-agent --confirm` (keys typed before the question are discarded);
      Ctrl+C in `wirevault run`.
- [ ] MCP `run_with_secrets` on Windows: a command that starts a child and
      runs past the timeout (e.g. `cmd /c "ping -n 100 localhost"`) ends
      with its whole process tree (job object), no `ping.exe` left.
- [ ] The desktop notification of the vault health reminder.
- [ ] Mark-of-the-Web: an attachment saved from the desktop app carries the
      `Zone.Identifier` stream (`Get-Item <file> -Stream Zone.Identifier`),
      and opening a saved `.exe` warns.
- [ ] Lock watch: the app's log shows no lock watch error at start; Win+L
      locks the vault (if the watch cannot start, the log names the failing
      call and its error code).
- [ ] Windows Hello on a real disk: switching on twice leaves one wrap file
      and no temporary file in
      `%LOCALAPPDATA%\com.wirecore.wirevault\biometric\`; a wrap file with
      broken content says so on unlock, turns Hello off and can be set up
      again.

**macOS** ([desktop](#macos-never-run-before-the-first-release) and
[CLI](#cli-hand-test-windows-macos-linux-keyrings) hand tests, never run):

- [ ] The whole desktop hand test for macOS.
- [ ] CLI: `login` and `logout` with the macOS keychain; the binary after
      removing the quarantine flag; `read` in the desktop mode.
- [ ] The desktop notification of the vault health reminder.

**Linux:**

- [ ] The desktop hand test on a real GNOME (Wayland and X11) and a real KDE
      ([Linux desktops](#linux-desktops)).
- [ ] CLI: the keyring leftover with the file fallback (cancel the keyring
      prompt: the token goes to the file and the old keyring entry is gone).
- [ ] SSH certificates against a real `sshd` with `TrustedUserCAKeys`: the
      agent offers the key with its certificate, and `ssh` signs in with it.
- [ ] The desktop E2E against a real `sshd` (the E2E checks the agent only
      with `ssh-add` and `ssh-keygen -Y sign`).
- [ ] An imported `sshKey` whose public key is a pasted non-OpenSSH key
      (for example a PEM or SSH2 block): the desktop socket's `read` of that
      field answers `unsupported` (`wirevault read` in the desktop mode); an
      OpenSSH public key still reads.

**Browser extension:**

- [ ] Firefox: `scripting.updateContentScripts` by hand. Install a build
      whose content scripts registered with another `runAt` (a build
      before cb0056b, which moved a script to `document_start`), grant
      "all pages", then update to the release build: the registrations are
      updated (`registerScripts` in `entrypoints/background.ts`), and
      filling and passkeys work without granting again.
- [ ] The extension's hand test in Firefox and Edge (the E2E runs Chromium
      only): connect, fill, save, passkeys, pairing with the desktop app.

**Android** ([hand tests in docs/mobile.md](mobile.md#hand-tests-not-automated)):

- [ ] Clipboard below Android 14 (M-5): on a phone with Android 13 or older
      (plain foreground service, no emulator below API 34 was available),
      copy a password, switch to another app: the notification shows, and
      the clipboard is empty after 30 seconds.
- [ ] Chrome 159 or newer: autofill (fill, save) and a passkey's creation
      and sign-in by hand. Chrome 159 exposes no page content to the
      accessibility tree, so the Maestro phases 9 and 10 ran on the
      factory Chrome 133.
- [ ] The line "Anfrage von <App>" in the fill sheet (M-1), with an app that
      is not a trusted browser and has a web view showing a sign-in page:
      the line names the app and its package.
- [ ] The passkey Maestro flows once right after a cold emulator boot, so
      that the system sheet's direct "Continue" branch of
      `apps/mobile/e2e/passkeys/steps/save-in-wirevault.yaml` has run.
- [ ] The rest of the Android list in docs/mobile.md.

**iOS** (never built here):

- [ ] The Mac list in docs/mobile.md,
      [Auf einem Mac bauen und von Hand prüfen](mobile.md#auf-einem-mac-bauen-und-von-hand-prüfen)
      (M-17). In step 6, if Safari's passkey registration or sign-in ends in
      "failed" at once, check which identity type it sends: the extension
      takes only URL or domain identities (`isSite`).
- [ ] The decision on the hand-over (step 9 there).

### 4. Stores

- [ ] Real icons in `apps/extension/public/icons/` (the zip script refuses
      the placeholders), and the `WIREVAULT_ALLOW_PLACEHOLDER_ICONS=1` line
      removed from the `extension` job of `ci.yml`.
- [ ] Upload to the [Chrome Web Store](#chrome-web-store),
      [Edge Add-ons](#edge-add-ons) and [Firefox Add-ons](#firefox-add-ons-amo)
      as described above.
- [ ] The mobile app's download link (M-13): the update screen
      (`apps/mobile/src/app/update.tsx`, `STORE`) points to
      `https://github.com/WireCore/WireVault/releases/latest`, which answers
      404 while the repository is private, and no release carries an
      Android build yet. Make the repository public and attach the app, or
      point the link to the store listing.
- [ ] A store build of the mobile app must not come from a tree where
      `scripts/mobile/android.sh release` left its measurement manifest
      (cleartext traffic allowed); `android.sh build` removes it.
- [ ] The Chrome Web Store and Edge Add-ons item ids, assigned at the first
      upload above, are in `CHROMIUM_IDS`
      (`apps/desktop/src-tauri/src/native_messaging/manifests.rs`); release
      the desktop app with them. Until then no store build of the extension
      can pair with the app.

## First release: dry run, then final

Before the first tag, with the extension uploaded once: put the item ids the
Chrome Web Store and Edge Add-ons assigned into `CHROMIUM_IDS` in
`apps/desktop/src-tauri/src/native_messaging/manifests.rs` (empty until
then; the development id stays out of it, debug builds add it on their own),
so the host manifests the app writes admit the store builds. Without them
the store extensions cannot pair with the app. The Firefox id
`wirevault@wirecore.net` is already there.

Run `0.1.0-rc.1` first, then `0.1.0`. After each, check:

- Docker Hub and GHCR show the tags listed above.
- The CLI image `wirecore/wirevault-cli` is built and pushed by hand (see
  above), `docker run --rm wirecore/wirevault-cli:<tag> --version` prints
  the release version, and the architectures match what you pushed (a plain
  `docker build` gives one). The release has the five CLI binaries and
  `SHA256SUMS`, and `sha256sum -c --ignore-missing SHA256SUMS` passes for a
  downloaded binary; go through the
  [CLI hand test](#cli-hand-test-windows-macos-linux-keyrings).
- `docker buildx imagetools inspect wirecore/wirevault:<tag>` lists both
  architectures.
- The GitHub release page exists, is marked pre-release for an rc, and its
  link to `docs/self-hosting.md` resolves.
- Pull the image and start it as described in `docs/self-hosting.md`. For the
  rc use `base=.../0.1.0-rc.1` and `WIREVAULT_VERSION=0.1.0-rc.1`: the tag
  `0.1.0` and the image tag `0.1` do not exist for an rc.
- The release has the desktop installers and `latest.json` (see
  [Release build](#release-build-releaseyml)); one signature decodes to a
  trusted comment with `version:<tag>` ([by hand](#checking-a-signature-by-hand)).
- Install on Windows, a Debian or Ubuntu, and macOS, as `docs/desktop.md`
  describes for unsigned builds, and go through the
  [desktop hand test](#desktop-hand-test-windows-macos-linux-desktops).
- From `0.1.0` on: an installed older version offers the update under
  "Nach Updates suchen" and installs it (AppImage, `.deb`, Windows, macOS).

## Desktop hand test (Windows, macOS, Linux desktops)

The desktop E2E (`npm run e2e -w @wirevault/desktop`) runs only on Linux under
Xvfb: no tray host, no window manager, no screen lock, no real browser with
the extension, no installer. Everything below is checked by hand on the
release candidate, with a test account on a test server. Tick what passed in
the release issue; a failure blocks the final release.

### Windows 10 and 11 (NSIS, WebView2)

- **Installer:** SmartScreen shows "Unknown publisher" and the file name; the
  app installs for the user only, starts from the start menu, and the
  uninstaller removes it.
- **WebView:** unlock works (crypto worker and wasm under the CSP with
  `'wasm-unsafe-eval'`); the WebView2 dev tools show no CSP error.
- **Connect:** "Im Browser verbinden" opens the default browser on
  `/connect-desktop`; nothing happens without the click; after it the app is
  connected. After a restart it is still connected (Credential Manager:
  `com.wirecore.wirevault`, `session:<server>`).
- **Unlock, offline:** read and edit an item; stop the server, edit, start it
  again: the change is sent.
- **Downloads:** CSV export and SSH public key land in Downloads; a second
  export gets a new name; an item titled `CON` or `a.` or `x:y` gives a valid
  file name. The import's file chooser opens and imports.
- **Single instance and tray:** a second start brings the window forward. The
  tray icon shows; "Öffnen", "Sperren" and "Beenden" work; with the SSH agent
  on, closing the window keeps the app in the tray.
- **SSH agent over the pipe** with Windows OpenSSH
  (`$env:SSH_AUTH_SOCK="\\.\pipe\wirevault-ssh-agent"`): `ssh-add -L` lists
  the offered key; `ssh` or `ssh-keygen -Y sign` asks in the app (program
  name, PID and path shown) and signs on "Einmal"; "Ablehnen" refuses; two
  requests at once come one after the other. Another Windows user gets
  "access denied" on the pipe; a second app start does not take it. A
  reconnect storm (for example `1..200 | % { ssh-add -L }` in PowerShell,
  and several in parallel) leaves the agent answering: the accept loop stops
  (and logs it) if Windows refuses a new pipe instance.
- **Desktop socket:** `client \\.\pipe\wirevault-desktop list` and `read`
  (the `desktop-ipc` example) ask in the app; locked, `read` answers `locked`.
- **System lock, suspend, idle:** Win+L and sleep lock the vault at once.
  Auto-lock 1 minute: untouched, it locks after a minute; typing in another
  program keeps it open (system idle time). Check sleep on a Modern Standby
  device too.
- **Clipboard:** a copied password is gone after 30 seconds and is not in the
  clipboard history (Win+V).
- **Windows Hello:**
    - switching on asks for the master password, then shows two Hello prompts
      (key creation, first signature), each in front of the app window;
    - cancel leaves it off; trying again works;
    - unlock is one prompt, also after a restart;
    - three failed unseals (edit a byte of the wrap file in
      `%LOCALAPPDATA%\com.wirecore.wirevault\biometric\`) delete the wrap; the
      password works;
    - remove the PIN in the Windows settings: the next unlock says so and falls
      back to the password;
    - change the master password in the web app: the next Hello unlock says it
      changed, the password works;
    - disconnect: the wrap file and the Hello key are gone;
    - a second server with an account of the same id gets its own Hello key;
    - no `CO_E_NOTINITIALIZED` in the log.
- **Browser extension** (Firefox with any build; Chrome and Edge with the
  store builds, or with the e2e build against a debug build of the app, the
  only one that allows the development id): the host manifests are under
  `HKCU\Software\<browser>\NativeMessagingHosts\com.wirecore.wirevault`;
  pairing shows the same six digits in both and is confirmed in the app; the
  locked extension unlocks through the app ("Jedes Mal fragen" asks,
  "Gekoppelter Extension vertrauen" does not); locking the app locks the
  extension; without the app the extension works as before. Firefox: pairing
  and unlock still finish when the popup closes (MV3 event page). Host mode
  of the release build: the browser starts the installed `.exe` (GUI
  subsystem, no console window; Chrome and Edge run it through `cmd /c` with
  redirected stdio), it reaches the running app over its pipe and opens no
  second window. Every step gets its answer: pairing goes through all three
  requests to the code and "Koppeln", unlock answers, and the open lock watch
  locks the extension when the app locks (the relay sends one request and
  reads its answer before the next; on the synchronous pipe a pending read
  would block the write).
- **Updater:** an installed older version offers the update, installs it
  (NSIS, passive) and restarts into the new version as one instance, locked;
  waiting offline edits are still there.

### Linux desktops

- **GNOME (Wayland and X11) and KDE:** the screen lock (logind `LockedHint`)
  and suspend lock the vault; the tray menu works (AppIndicator).
- **Keyring:** GNOME Keyring or KWallet keeps the session; without a keyring
  the app says so and connects again at each start.
- **Updater:** AppImage replaced in place and restarted as one instance;
  `.deb` and `.rpm` updates ask for the password.
- **Browser extension:** as on Windows, with the manifests in the browsers'
  `NativeMessagingHosts` folders.

### macOS (never run before the first release)

- The `.dmg` opens after "Open Anyway" on Apple silicon and Intel.
- Connect (the session in the keychain), unlock, offline edit, downloads into
  Downloads, the import's file chooser.
- SSH agent at `~/.wirevault/ssh-agent.sock` with the system's `ssh`; the
  desktop socket next to it.
- The menu bar icon with "Öffnen", "Sperren", "Beenden"; a second start
  brings the window forward.
- Auto-lock counts only use of the app (no system lock or idle time on macOS);
  the Windows Hello option is not shown.
- Browser extension pairing and unlock with the manifests under
  `~/Library/Application Support/…`.
- Updater: the `.app.tar.gz` update installs and restarts.

## CLI hand test (Windows, macOS, Linux keyrings)

The CLI's tests (`cargo test`, `cli.spec.ts`, the desktop E2E) run on Linux
without a keyring, and CI checks Windows with clippy and the unit tests only.
Check by hand on the release candidate, with a test account on a test
server:

- **Keyring fallback (Linux with GNOME Keyring):** `wirevault login` stores
  the token in the keyring (seahorse: `com.wirecore.wirevault`,
  `cli:<server>`). Lock the keyring, `login` again and cancel the unlock
  prompt: the token goes to the file with a warning, and the old keyring
  entry is gone.
  Unlock the keyring, `login` again: the file is gone.
- **macOS keychain:** `login` stores the token in the login keychain;
  `logout` removes it.
- **Windows, another user's pipe:** with a second Windows account running
  the desktop app (`\\.\pipe\wirevault-desktop`), `wirevault read` as the
  first user says the app is not reachable (exit code 3) and sends nothing.
- **Windows OpenSSH:** `wirevault ssh-agent --key …` in one console,
  `$env:SSH_AUTH_SOCK="\\.\pipe\wirevault-cli-ssh-agent"` in another:
  `ssh-add -L` lists the key, `ssh-keygen -Y sign` signs.
- **Windows console:** `ssh-agent --confirm` discards keys typed before the
  question (type `y` early, then sign: it still asks); Ctrl-C in
  `wirevault run -- ping -t localhost` ends the command and `run`.
- **Unlock on Windows:** `$env:WIREVAULT_SESSION = wirevault unlock --raw`
  in PowerShell, then `wirevault read …`.
- **macOS:** the binary runs after removing the quarantine flag; `read` in
  the desktop mode against the macOS app.

## If the post-push smoke test fails

The smoke test runs after the push by digest (the arm64 image is not
smoke-tested at any point). If it fails, the image is on the registries
without any tag, `publish` does not run, no tag moves and the release stays
a draft. Then:

1. Delete the draft (`gh release delete X.Y.Z`); the desktop and CLI jobs
   may have attached their files to it.
2. Delete the untagged versions of that digest if you like, as in
   [Removing a pre-release](#removing-a-pre-release).
3. Fix the cause, then release the next patch version (or the next rc) with a
   new tag. Do not re-push the same tag.

## Removing a pre-release

Delete the GitHub release (if the run got that far) and the tag:

```bash
gh release delete X.Y.Z-rc.N --cleanup-tag
```

If the `release` job failed there is no release page, the command fails
and the tag stays: then run `git push --delete origin X.Y.Z-rc.N`. After
any later failure the draft exists and the command deletes it.

Delete the image tag in the Docker Hub web UI and under the repository's
Packages page on GitHub. The workflow does not remove registry tags. GHCR
lists versions rather than tags: a multi-arch image with SBOM and provenance
shows several untagged versions besides the tagged one, delete those of the rc
too.
