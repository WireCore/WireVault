# CLI spike (Phase 5, Task 1)

Four questions the full CLI (`crates/cli`) depends on, answered before it is built: MCP over stdio, the keyring on a server, masking in `run`, and building the CLI for Windows and macOS. The spike code (`spikes/cli/`: `keyring`, `mask`, `mcp-own`, `mcp-rmcp`, each a standalone crate with a copy of the root `Cargo.lock`) was deleted afterwards; only this document is kept.

In the same task the SSH agent protocol and the local listeners moved out of the desktop app into `crates/ssh-agent-proto` and `crates/local-listen`, so the CLI's headless SSH agent (T11) uses the same code. See [Shared crates](#shared-crates).

Setup:

- Linux: `wirevault_dev` (Debian bookworm, Rust 1.96.0 from `rust-toolchain.toml`, no D-Bus) and `wirevault_desktop` (with `dbus`, `gnome-keyring`), `CARGO_BUILD_JOBS=4`, host CPU AMD Ryzen 9 3900X.
- Windows: the checkout `C:\Projekte\Wirecore\WireVault` on `phase-5`, Rust 1.98.1 `stable-x86_64-pc-windows-msvc` (`RUSTUP_TOOLCHAIN=stable`, as in Phase 4), Visual Studio 2019 build tools; no CMake, NASM, Perl or clang there.
- Versions: `keyring` 4.2.0 (`keyring-core` 1.1.0, `zbus-secret-service-keyring-store` 1.0.1), `aho-corasick` 1.1.5, `rmcp` 3.13.0, `serde_json` 1.0.157, `aws-lc-sys` 0.47.0.

Nothing found blocks the plan. The decisions for later tasks are in [Decisions for later tasks](#decisions-for-later-tasks).

## Summary

| #   | Question                  | Result                                                                                                                                                                                                                                                  |
| --- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | MCP over stdio            | own JSON-RPC layer on `serde_json`: no new crate, 0.45 MB binary, 6 crates; `rmcp` 3.13.0 works but brings 70 crates and 3.16 MB for the same one tool                                                                                                  |
| 2   | `keyring` without a store | fails fast (< 25 ms), never hangs: no bus or no provider is `NoDefaultStore` at `Entry::new`; a locked keyring is `NoStorageAccess` on write and `NoEntry` on read; fallback to a `0600` file                                                           |
| 3   | Masking across reads      | Aho-Corasick (built: every overlapping match, their union masked) plus holding back only the longest tail that starts a value; output equals masking the whole stream at once; 1.0–1.3 GB/s for up to 10 values, 0.33 GB/s for 100, plain copy 1.4 GB/s |
| 4   | Windows and macOS         | the CLI builds natively on Windows (release 1 min 41 s, 4.1 MB, `aws-lc-sys` with prebuilt NASM, no CMake); macOS only in CI (`aws-lc-sys` needs the Apple toolchain); the shared crates are clippy-clean for Windows and macOS                         |

## 1. MCP over stdio

**Answer:** our own thin JSON-RPC 2.0 layer. MCP over stdio is newline-delimited JSON-RPC; the CLI's server needs `initialize`, `ping`, `tools/list`, `tools/call` and to ignore notifications. That is about 70 lines on `serde_json`, which the CLI already has. `rmcp` is licensed fine and works, but costs 2.7 MB, 64 more crates and an async runtime for features the CLI does not use.

**Evidence:** the same server with one tool (`list_items`, a string argument, a text result), once by hand (`mcp-own`) and once with `rmcp` (`default-features = false, features = ["base64", "macros", "server", "transport-io"]`, the README's recommendation without `chrono`), release builds with `strip = true`, both fed the same session (`initialize` with `2025-06-18`, `notifications/initialized`, `tools/list`, `tools/call`, an unknown method):

|                                         | own layer                     | `rmcp` 3.13.0                                                                         |
| --------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------- |
| Crates (normal deps, unique, with root) | 6 (`serde_json` and its deps) | 70 (`tokio`, `tokio-util`, `futures`, `schemars`, `rmcp-macros`, `uuid`, `pastey`, …) |
| Release binary                          | 452,912 bytes                 | 3,162,736 bytes                                                                       |
| Release build (same target folder)      | 3 s                           | 35 s                                                                                  |
| `ring` / `rustls` / `aws-lc-rs`         | none                          | none (TLS only with the HTTP transports)                                              |
| Licenses                                | MIT / Apache-2.0              | `rmcp` Apache-2.0; the tree MIT, Apache-2.0, Unlicense OR MIT, Zlib, Unicode-3.0      |
| Session                                 | all four answered correctly   | all four answered correctly                                                           |

Both answered `initialize` with the client's `protocolVersion`, listed the tool with its input schema (`rmcp` adds `$schema` from `schemars`), returned `{"content":[{"type":"text",…}],"isError":false}` and `-32601` for the unknown method. Apache-2.0 would be compatible with AGPL-3.0; the licenses are not the reason.

What `rmcp` would bring that the CLI does not need now: the HTTP transports, a client, progress, cancellation, sampling, elicitation, schema generation. Its major version moves fast (3.x by late 2026), so every bump would be a review.

## 2. `keyring` on a server without Secret Service

**Answer:** `keyring` 4.2 (the version and default features the desktop app uses: Secret Service over zbus on Linux, Credential Manager on Windows, Keychain on macOS) fails fast and cleanly when there is no usable store. The CLI tries the keyring first and falls back to a `0600` file with a warning, as the global constraints say. A locked keyring is the subtle case: writing fails, but reading returns `NoEntry`, the same as "no token stored".

**Evidence:** a throwaway binary calling `Entry::store_status()`, `Entry::new("com.wirecore.wirevault", "cli:https://spike.invalid")`, `set_password`, `get_password`, `delete_credential`, timed from the start:

| Environment                                                                      | Result                                                                                                                                               |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wirevault_dev`: no session bus (`DBUS_SESSION_BUS_ADDRESS` unset)               | `store_status`: `PlatformFailure(Zbus(Connection(NotFound … /run/user/1000/bus)))`; `Entry::new`: `NoDefaultStore`; 0.7 ms                           |
| Bus address set to a missing socket                                              | the same, at that path; 0.5 ms                                                                                                                       |
| `dbus-run-session` with no Secret Service provider (own bus config, no services) | `store_status`: `ServiceUnknown` ("The name org.freedesktop.secrets was not provided by any .service files"); `Entry::new`: `NoDefaultStore`; 3.8 ms |
| `dbus-run-session`, GNOME Keyring activated by the bus but not unlocked          | `Entry::new` ok; `set_password`: `NoStorageAccess(NoResult)`; `get_password`: `NoEntry`; `delete_credential`: `NoEntry`; 22–25 ms                    |
| The same with `gnome-keyring-daemon --start`, not unlocked                       | the same; 10 ms                                                                                                                                      |
| `dbus-run-session` with `gnome-keyring-daemon --unlock` (control)                | `set`, `get` (the value back), `delete` ok, then `get`: `NoEntry`; 23 ms                                                                             |

**Limits:** not measured: a real desktop session where GNOME Keyring or KWallet shows an unlock prompt. There the call may wait for the user; over SSH into such a session nobody sees the prompt. The hand test in T14 should cover it.

## 3. Masking in `run` across buffer boundaries

**Answer:** each output stream of the child (stdout, stderr) gets its own masker. The spike ran Aho-Corasick over all values (`MatchKind::LeftmostLongest`) and replaced each match with `<concealed by WireVault>`. As built (Phase 5 T9), it uses the standard match kind with an overlapping search (`find_overlapping_iter`) and masks the union of all match spans: each run of bytes they cover becomes one marker, because leftmost-longest let part of a value that overlaps another one show. Of each read it writes everything except the longest tail that is a proper prefix of some value. That tail waits for the next read; at the end of the stream it is written, masked if it is a whole value.

This is the sliding window from the plan, shrunk to what can still become a value: a match that starts before the held tail ends inside the buffer, so it is final. Ordinary output that cannot start a value is never delayed. A prompt that does not end in the start of a value appears at once. A secret split over two writes, even one byte at a time, is still masked.

**Evidence** (throwaway crate `spikes/cli/mask`, release build in `wirevault_dev`):

- Tests: a value split at every byte gives the same output as the unsplit stream and never shows the value. With the values `ab`, `abcd`, `xab` and every cut of `xabcd`, `zabcd`, `ab`, `xab`, `abc`, the output equals masking the whole stream (a short value at a boundary does not leak the rest of a longer one). 2,000 random rounds (alphabet `abc`, 1–4 values of 1–5 bytes, up to 60 bytes, up to 5 cuts) give output identical to the whole stream. A naive suffix check and a trie walk gave the same hold-back point.
- Cost: 64 MiB of printable text, every value planted 10 times, reads of 8 KiB and 64 KiB, single thread. The hold-back point comes from a trie walk over the last `longest - 1` bytes; a naive suffix check per value was 2.6–4.5× slower with many values.

| Values      | Reads  | Plain copy | Masked     | Building the automaton | Most bytes held |
| ----------- | ------ | ---------- | ---------- | ---------------------- | --------------- |
| 1 × 32 B    | 8 KiB  | 1368 MiB/s | 1176 MiB/s | 0.08 ms                | 1               |
| 1 × 32 B    | 64 KiB | 1322 MiB/s | 1273 MiB/s | 0.04 ms                | 1               |
| 10 × 32 B   | 8 KiB  | 1384 MiB/s | 1037 MiB/s | 0.27 ms                | 15              |
| 10 × 32 B   | 64 KiB | 1259 MiB/s | 1204 MiB/s | 0.19 ms                | 2               |
| 100 × 32 B  | 8 KiB  | 1398 MiB/s | 328 MiB/s  | 2.5 ms                 | 24              |
| 100 × 32 B  | 64 KiB | 1344 MiB/s | 359 MiB/s  | 1.6 ms                 | 21              |
| 1000 × 32 B | 8 KiB  | 1415 MiB/s | 109 MiB/s  | 7.8 ms                 | 28              |
| 100 × 4 KiB | 8 KiB  | 1423 MiB/s | 27 MiB/s   | 337 ms                 | 4091            |
| 100 × 4 KiB | 64 KiB | 1370 MiB/s | 60 MiB/s   | 349 ms                 | 4078            |

Worst case for the hold-back (output `aaa…`, value `a{63}b`): 938 MiB/s, never more than 63 bytes held. A child's terminal output is far below these rates. The cost only shows with hundreds of values or with large values such as private keys (4 KiB each).

**Limits** (for the docs of `run`): a value the child transforms (base64, JSON or URL escaping, a line break inserted, upper case) is not recognised. The child writes into pipes, not a terminal, so programs that check `isatty` change their output (colours, prompts); `--no-masking` hands it the terminal.

## 4. Building the CLI for Windows and macOS

**Answer:** Windows: a native build, as in Phase 4, works without extra tools. `aws-lc-sys` builds with `cc` and its prebuilt NASM objects; neither CMake nor NASM is needed. macOS: only in CI on a macOS runner, because `aws-lc-sys` compiles C for the target and needs the Apple toolchain. The shared crates have no C code and were checked for both macOS targets from Linux.

**Evidence:**

- Windows checkout synced by `git fetch` and a fast-forward to `phase-5`, then `set RUSTUP_TOOLCHAIN=stable && set CARGO_BUILD_JOBS=4 && cargo build --release -p wirevault-cli`: `Finished release in 1m 41s`, `target\release\wirevault.exe` 4,102,144 bytes, `wirevault.exe --help` lists `provision`.
- `cargo tree -p wirevault-cli -e normal -i aws-lc-sys` on Windows: `aws-lc-sys v0.47.0`, features `prebuilt-nasm`; `-i ring`: nothing. The CLI uses `rustls` with `aws-lc-rs` (`crates/cli/Cargo.toml`), the desktop app `ring` (`scripts/desktop-tls-check.sh`).
- The build printed one warning, `linker_messages`: the MSVC linker reports the import library `wirevault.lib`/`wirevault.exp` it writes. It is harmless, and seen with Rust 1.98.1, which is newer than the pinned 1.96.0.
- `cargo tree -p wirevault-cli -e normal,build --target …` from Linux: for `aarch64-apple-darwin` and `x86_64-apple-darwin` `aws-lc-sys` 0.47.0 with `cc` 1.13.0 and the optional `cmake` 0.1.58, `security-framework` 3.7.0 for the platform verifier; for `x86_64-pc-windows-msvc` the same `aws-lc-sys` and `windows-sys` 0.61.2/0.101.0.
- In a throwaway `docker compose run --rm --no-deps wirevault_dev` container (the targets were added there and went away with it): `cargo clippy --target <t> -p ssh-agent-proto -p local-listen --all-targets --all-features -- -D warnings` is clean for `aarch64-apple-darwin`, `x86_64-apple-darwin` and `x86_64-pc-windows-msvc`.
- On Windows itself: `cargo clippy -p ssh-agent-proto -p local-listen --all-targets [--all-features] -- -D warnings` clean, `cargo test -p ssh-agent-proto -p local-listen` 9 passed (the Unix socket tests are not built there). `cargo clippy -p wirevault-desktop [--all-targets] -- -D warnings` clean.

## Shared crates

- `crates/ssh-agent-proto` (from `apps/desktop/src-tauri/src/agent/protocol.rs`): `MAX_MESSAGE` (256 KiB), `Request` (`Identities`, `Sign`, `SessionBind`, `Other`), `read`, `parse`, `is_login_of`, `failure`, `success`, `identities`, `signature`. With the feature `test-util`, `testing::{message, sign_request, session_bind}` for other crates' tests. Depends only on `tokio` (`io-util`).
- `crates/local-listen` (from `apps/desktop/src-tauri/src/listen/`): `start(path, serve)` (Unix socket `0600` in a folder `0700`, a stale socket replaced only after `ECONNREFUSED`, a foreign file reported; on Windows the named pipe with the own-SID DACL, `reject_remote_clients` and `first_pipe_instance`; 32 clients, 100 ms pause after an accept error), `Running`, `Peer`, `Queue` (16 waiting), `MAX_CONNECTIONS`, `MAX_QUEUED`, `IDLE` (60 s), `socket_path` (Unix), `pipe_name`. With `test-util`, `fill` (the 32-client check, Unix). No Tauri, no GTK: both crates are in `default-members` and build in `wirevault_dev`.
- The settings switch (`enable`, `Status`) and the frontend's pending answers (`Pending`) stay in the app (`apps/desktop/src-tauri/src/listen/mod.rs`), as do the approvals and Tauri events of `agent/`.

## Decisions for later tasks

### MCP (T12)

- Our own JSON-RPC 2.0 layer over stdio on `serde_json`, no MCP crate. One JSON object per line on stdout. Nothing else goes to stdout; logs go to stderr.
- Methods: `initialize`, answered with the client's `protocolVersion` if supported, else the newest one supported, plus `capabilities: { tools: {} }` and `serverInfo`. Also `ping`, `tools/list` with hand-written input schemas, and `tools/call`. Notifications (no `id`, e.g. `notifications/initialized`, `notifications/cancelled`) get no answer.
- Errors: `-32700` for unparsable input, `-32601` for an unknown method, `-32602` for an unknown tool or bad arguments. A tool that runs and fails answers with a result `isError: true` and a text, never with a value.
- Tests: recorded sessions as in the spike (request lines in, expected lines out), plus a check that no answer contains a value.
- Look at `rmcp` again only if the CLI needs an HTTP transport, sampling or elicitation.

### Keyring and fallback (CLI storage)

- `keyring = "4.2"` with its default features, as the desktop app. Service `com.wirecore.wirevault`, account `cli:<server origin>`.
- Storing: if `Entry::new` or `set_password` fails (`NoDefaultStore`, `NoStorageAccess`, any platform failure), write the token to a `0600` file in the `0700` config folder and warn once on stderr that the machine has no usable keyring.
- Reading: first the keyring, then the file. `NoEntry` is no proof that nothing is stored: a locked keyring answers reads with `NoEntry`.
- Logout deletes both: the keyring entry and the file.
- Both failure paths are fast (< 25 ms). No timeout around the calls is needed for the cases measured; the desktop-session unlock prompt is unmeasured (see the limits above).

### Masking in `run` (T9)

- One masker per child stream, as spiked: Aho-Corasick (`aho-corasick` 1.1.5, already in `Cargo.lock`) with `LeftmostLongest` over all non-empty values. Hold back only the longest tail that is a proper prefix of a value (trie walk). Write the rest at once, and the held tail masked at the end of the stream.
- Keep the property test from the spike: random values and random cuts give the same output as the whole stream at once.
- No timer that flushes held bytes: a held tail is by definition the start of a value.
- Open for T9: whether very short values (1–3 bytes) are masked, since they would garble ordinary output, and whether multi-line values (private keys) are also masked line by line.

### Headless SSH agent (T11)

- Use `local-listen::start` and `ssh-agent-proto` as the desktop app does. `start` spawns on the current tokio runtime (`rt`, `net`, `time`), so the CLI's agent needs one. The errors are `in_use`, `foreign`, `failed`.
- Default address: not the desktop app's `ssh-agent.sock` / `wirevault-ssh-agent`. While the app's agent runs, `start` would report `in_use`. A name of its own (for example `socket_path("cli-ssh-agent.sock")`, `pipe_name("cli-ssh-agent")`) or `--socket`.
- `--confirm` asks one terminal question at a time through `Queue`.

### Release builds (T14)

- Windows: build natively on `windows-latest` (`cargo build --release -p wirevault-cli`); no CMake or NASM setup step.
- macOS: build on `macos-latest` for `aarch64-apple-darwin` and `x86_64-apple-darwin` (`rustup target add` as the desktop release job does) and join them with `lipo -create`. No cross build from Linux.
- The CLI uses `aws-lc-rs`, the desktop app `ring`. The Phase 5 plan's tech stack says "ureq mit rustls/`ring` wie der Provisioner", but the provisioner already uses `aws-lc-rs`. Unifying them is not needed for the builds; if wanted, it is a separate change to `crates/cli`.
- CI already sees the new crates: `crates/` is in the desktop change filter, and `cargo test`/`cargo clippy` without `--workspace` include them through `default-members`.
