# Changelog

All notable changes to WireVault are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Organisations: members with the roles owner, admin and member, invitations (by
  mail or link, also as registration under `REGISTRATION=invite`), membership
  keys and an organisation key with fingerprints to compare, organisation vaults
  with a grant per member, the policy "admins see all vaults", automatic
  hand-over of keys through open clients, removal and leaving with a "rotation
  recommended" hint, and an audit log. Protocol in `docs/CLIENT.md`.
- A public lookup for invitations (`GET /api/v1/org-invitations/:id`) for the join
  page.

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
