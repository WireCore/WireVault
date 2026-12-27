# Phase 0 spike results

## SSH formats

Importer: `wirevault_core::ssh::import`. Crates: `ssh-key` 0.7, `pkcs8` 0.11, `rsa` 0.10, `sec1` 0.8, `p256`/`p384`/`p521` 0.14 (same RustCrypto generation as `sha2` 0.11), `aes` 0.9, `cbc` 0.2, `des` 0.9, `sha1` 0.11, `md-5` 0.11, `argon2` 0.6. DSA needs no extra crate (`ssh-key` with its `dsa` feature).
"ok" means every fixture (plain, CRLF and BOM copy, encrypted where applicable) matches `ssh-keygen -l` (SHA256 and MD5) and re-imports from the normalised OpenSSH private key.

| Format                                                               | Ed25519 | RSA           | ECDSA (P-256/384/521) | DSA         | FIDO (sk-ed25519, sk-ecdsa) |
| -------------------------------------------------------------------- | ------- | ------------- | --------------------- | ----------- | --------------------------- |
| OpenSSH private, unencrypted                                         | ok      | ok            | ok                    | ok          | ok                          |
| OpenSSH private, encrypted (bcrypt/aes256-ctr)                       | ok      | ok            | ok                    | ok          | n/a                         |
| PKCS#1 PEM                                                           | n/a     | ok            | n/a                   | n/a         | n/a                         |
| PKCS#8 PEM, unencrypted                                              | ok      | ok            | ok (P-256/384/521)    | n/a         | n/a                         |
| PKCS#8 PEM, PBES2 (aes-256-cbc)                                      | ok      | ok            | ok (P-256/384/521)    | n/a         | n/a                         |
| SEC1 PEM (`EC PRIVATE KEY`, with and without `EC PARAMETERS`)        | n/a     | n/a           | ok                    | n/a         | n/a                         |
| OpenSSH public line                                                  | ok      | ok            | ok                    | ok          | ok                          |
| RFC 4716 public                                                      | ok      | ok            | ok (P-256)            | n/a         | n/a                         |
| SPKI PEM public                                                      | ok      | ok            | ok (P-256)            | n/a         | n/a                         |
| OpenSSH certificate                                                  | ok      | not covered   | not covered           | n/a         | not covered                 |
| Legacy encrypted PEM (`DEK-Info`: AES-128/192/256-CBC, DES-EDE3-CBC) | n/a     | ok (all four) | ok (P-256, aes128)    | ok (aes256) | n/a                         |
| DSA PEM (`DSA PRIVATE KEY`)                                          | n/a     | n/a           | n/a                   | ok          | n/a                         |
| PuTTY PPK v2 and v3, unencrypted and encrypted                       | ok      | ok            | ok (P-256)            | ok          | n/a                         |

Notes:

- PPK: v3 Argon2 parameters come from the file and are capped (256 MiB, 64 passes, 16 lanes) before deriving; above that is `SSH_UNSUPPORTED`. A MAC failure is `SSH_WRONG_PASSPHRASE` for encrypted files and `SSH_MALFORMED` for unencrypted ones. Ed25519 and ECDSA private parts are checked against the public blob.
- Legacy PEM: bad padding or an unparsable plaintext is `SSH_WRONG_PASSPHRASE`; other ciphers are `SSH_UNSUPPORTED`. PKCS#8 DSA (`BEGIN PRIVATE KEY` with a DSA OID) is `SSH_UNSUPPORTED`.
- DSA `bits` is derived from the length of `p` (1024 for all fixtures).
- For certificates the fingerprint is that of the certified key, as `ssh-keygen -l` prints it.
- Inputs above 64 KiB are rejected before parsing; non-UTF-8 input is `SSH_UNKNOWN_FORMAT`.
- Encrypted PKCS#8: only a failed decrypt or a garbage plaintext is `SSH_WRONG_PASSPHRASE`; unsupported encryption schemes or key types (Ed448, secp256k1, ...) are `SSH_UNSUPPORTED`.

## WASM size

`packages/core-wasm/pkg/core_bg.wasm`, release build of `wirevault-core-wasm` (default `opt-level = 3`, no LTO, no `wasm-opt`; binaryen is not in the dev image). Measured with `node scripts/wasm-size.mjs`.

|                | KiB    |
| -------------- | ------ |
| raw            | 1597.0 |
| gzip (level 9) | 464.2  |

It contains argon2, XChaCha20-Poly1305, X25519 and the whole SSH importer (RSA, DSA, ECDSA, PPK, legacy PEM). `opt-level = "z"`, LTO and `wasm-opt -Oz` are untried levers if the size matters.

## Argon2id times

Default parameters (`m = 65536` KiB, `t = 3`, `p = 1`), one `deriveKey` call. Browser times are from the e2e run in `wirevault_e2e` (headless Chromium 159 and Firefox 159 on Linux, WSL2, 4 GiB limit), measured inside the web worker with `performance.now()`, wasm loaded from the server. Native is `cargo test --release -p wirevault-core --test kdf_timing -- --ignored --nocapture` (5 runs, after one warm-up).

|                         | ms                          |
| ----------------------- | --------------------------- |
| native (release)        | 157 to 166                  |
| Chromium (wasm, worker) | 226                         |
| Firefox (wasm, worker)  | 242 (360 in an earlier run) |

wasm is about 1.4 to 1.5 times slower than native, far below the 10 s limit in the e2e test. One run per browser, no repeated measurement. The 64 KiB seal/open takes 2 to 6 ms, wrap/unwrap under 2 ms and the Ed25519 import 0 to 3 ms in both browsers.

## Web delivery and CSP

The server sends `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`. The spike page, the module worker and the wasm run under it in Chromium and Firefox. The e2e test listens for `securitypolicyviolation` DOM events (and console messages) in both browsers and finds none; a second test proves the listener sees a blocked inline script.

- WireLayer (Vue components plus Tailwind) needs no inline styles: `style-src 'self'` is enough, so it was not widened.
- Vite inlines assets under 4 KiB as `data:` URIs. A small font did that and Chromium blocked it. `build.assetsInlineLimit: 0` emits them as files instead of allowing `data:` in `font-src`.

## Production image

`docker build -f .docker/prod/Dockerfile -t wirevault:smoke .` (wasm, builder and runtime stage, node:26-alpine, runs as `node` on port 80) gives an image of 350 MB on disk (`docker image ls`). Build took about 3 minutes with warm layer caches for the base images. `scripts/smoke-image.sh` passes against it.

## Ergebnis Phase 0

| Topic                                    | Result                                                                                                                                                                                          |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSH formats                              | OpenSSH, PKCS#1/#8 (also PBES2), SEC1, legacy encrypted PEM, DSA PEM, PuTTY PPK v2/v3, public formats, FIDO keys covered. Not covered: RSA/ECDSA/FIDO certificates (see the table above).       |
| WASM size                                | 1597 KiB raw, 464 KiB gzip, release build without LTO or `wasm-opt` (untried levers remain)                                                                                                     |
| Argon2id (`m = 65536`, `t = 3`, `p = 1`) | native about 160 ms, Chromium 226 ms, Firefox 242 ms                                                                                                                                            |
| CSP                                      | `script-src 'self' 'wasm-unsafe-eval'` is enough for page, worker and wasm; no inline styles                                                                                                    |
| Production image                         | 350 MB                                                                                                                                                                                          |
| Passkeys                                 | Chromium (headless, Playwright): register and sign in against a real RP (`@simplewebauthn/server`) work, `signCount` grows. Firefox and Edge: pending, manual test, checklist in `passkeys.md`. |

Proposed decision on D11 (does the WASM core carry): **yes.** Reasons: the whole core (Argon2id, AEAD, wrapping, SSH import) runs in both browsers under a strict CSP; Argon2id takes 1.4 to 1.5 times the native time (about 230 ms), well below what a login tolerates; 464 KiB gzip is acceptable for an app that is loaded once and cached. The size has known levers (`opt-level = "z"`, LTO, `wasm-opt`) if it ever matters. The fallback plan (a second core in TypeScript for the web) is not needed for now. Caveats: one measurement per browser, no mobile or low-end device numbers.

Passkeys in Phase 3: feasible with limits. Chromium is proven; Firefox and Edge need the manual test, and the Phase-3 must-fixes in `passkeys.md` (origin from `sender`, error types, relay error handling) come first.

## Phase-1-Gates

What Phase 1 must do before building on Phase 0:

- KDF parameter upper and lower bounds in `derive_key` before the client accepts parameters from a server (the lower bound stops a malicious server from forcing weak re-wraps).
- Negative envelope-parsing tests (padding, wrong part counts, wrong nonce/epk length, unknown alg, short ciphertext) and a low-order recipient test before the first stored envelope.
- KDF cost caps for uploaded OpenSSH (bcrypt rounds) and PKCS#8 (PBKDF2 iterations, scrypt N) keys, consistent with the PPK cap (R10). Done: bcrypt rounds <= 1024, PBKDF2 iterations <= 10,000,000, scrypt N <= 2^20, r <= 16, p <= 16, all `SSH_UNSUPPORTED` before any derivation.
- Done in 1b (possession proof, `docs/CLIENT.md`). The gate before any vault data existed was a proof of possession of the private key for wrap changes (an ECDH-based MAC against a server X25519 key). Before it, `PUT /keys/me/password` and `/recovery` needed only a fresh session and hard-deleted the old wraps, so the login password alone could destroy the account key (R8). Now they need the proof as well (`403 K-PR` without it).
- Leak-check proxy behind authentication; HIBP cache bounded by bytes; per-account rate limit for vault health.
- Remove the spike page (with its bundled test private key) from the production web bundle.
- Opaque key handles in core-wasm instead of raw key bytes in JS.
- Passkey Phase-3 must-fixes are in `passkeys.md`.
