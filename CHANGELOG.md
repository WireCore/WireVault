# Changelog

All notable changes to WireVault are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-09

First release: web client and server.

### Added

- Accounts and keys: registration, master password, recovery codes, unlock, and the
  key schema with `UserKeyWrap` (crypto core in Rust, used natively and as WASM in
  the browser).
- Vault: private vault, items with field types and custom fields (login, note, card,
  identity, SSH key, API credential), folders, tags, search, trash, version history,
  password generator, and sync with client IDs, revisions and tombstones.
- Two-factor sign-in: TOTP, backup codes and passkeys.
- Vault health: leaked (leak check through a range-API proxy), weak and reused
  passwords.
- Import and export: Bitwarden and CSV import, encrypted export, SSH export.
- Self-hosting: Docker image, `docker-compose.prod.yml` (with an optional
  `docker-compose.direct.yml`), release workflow, and self-hosting and releasing
  documentation.
