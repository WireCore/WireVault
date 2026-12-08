# Phase 0 spike results

## SSH formats

Importer: `wirevault_core::ssh::import`. Crates: `ssh-key` 0.7, `pkcs8` 0.11, `rsa` 0.10, `sec1` 0.8, `p256`/`p384`/`p521` 0.14 (same RustCrypto generation as `sha2` 0.11).
"ok" means every fixture (plain, CRLF and BOM copy, encrypted where applicable) matches `ssh-keygen -l` (SHA256 and MD5) and re-imports from the normalised OpenSSH private key.

| Format | Ed25519 | RSA | ECDSA (P-256/384/521) | FIDO (sk-ed25519, sk-ecdsa) |
| --- | --- | --- | --- | --- |
| OpenSSH private, unencrypted | ok | ok | ok | ok |
| OpenSSH private, encrypted (bcrypt/aes256-ctr) | ok | ok | ok | n/a |
| PKCS#1 PEM | n/a | ok | n/a | n/a |
| PKCS#8 PEM, unencrypted | ok | ok | ok (P-256/384/521) | n/a |
| PKCS#8 PEM, PBES2 (aes-256-cbc) | ok | ok | ok (P-256/384/521) | n/a |
| SEC1 PEM (`EC PRIVATE KEY`, with and without `EC PARAMETERS`) | n/a | n/a | ok | n/a |
| OpenSSH public line | ok | ok | ok | ok |
| RFC 4716 public | ok | ok | ok (P-256) | n/a |
| SPKI PEM public | ok | ok | ok (P-256) | n/a |
| OpenSSH certificate | ok | not covered | not covered | not covered |
| Legacy encrypted PEM (`DEK-Info`) | folgt in Task 4 | folgt in Task 4 | folgt in Task 4 | n/a |
| DSA PEM | n/a | n/a | n/a | folgt in Task 4 |
| PuTTY PPK v2/v3 | folgt in Task 4 | folgt in Task 4 | folgt in Task 4 | folgt in Task 4 |

Notes:
- For certificates the fingerprint is that of the certified key, as `ssh-keygen -l` prints it.
- Inputs above 64 KiB are rejected before parsing; non-UTF-8 input is `SSH_UNKNOWN_FORMAT`.
- Encrypted PKCS#8: only a failed decrypt or a garbage plaintext is `SSH_WRONG_PASSPHRASE`; unsupported encryption schemes or key types (Ed448, secp256k1, ...) are `SSH_UNSUPPORTED`.
