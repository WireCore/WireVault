# Changelog

All notable changes to WireVault are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2027-01-02

### Added

- What someone sent to a request can be read before it is taken in, and taken in
  or discarded one by one.

### Changed

- The note made from a submission is named after the request, with the time if the
  request takes several.
- A request is deleted once all its submissions have arrived and were taken in or
  discarded.
- Updated the dependencies of all parts; the server and the CLI are built with
  Rust 1.101.

### Fixed

- CLI: a signal sent to `wirevault run` right after the command started is passed
  on to it. Before, it could end `wirevault` and leave the command running.

## [0.1.0] - 2027-01-02

First final release: everything of the release candidates
[0.1.0-rc.3](https://github.com/WireCore/WireVault/releases/tag/0.1.0-rc.3),
[0.1.0-rc.4](https://github.com/WireCore/WireVault/releases/tag/0.1.0-rc.4) and
[0.1.0-rc.5](https://github.com/WireCore/WireVault/releases/tag/0.1.0-rc.5), and
the following.

### Security

- Desktop app on Linux: another user of the same computer could cut the app off
  the system bus or make it use up memory. Updated `zbus` and `zvariant`
  (RUSTSEC-2026-0724, RUSTSEC-2026-0740, RUSTSEC-2026-0741, RUSTSEC-2026-0752).

## [0.1.0-rc.5] - 2026-12-29

### Changed

- A new entry is filled in in a dialog.

### Fixed

- A pasted SSH key is imported right away, also in the phone app, and saving
  takes it along. Before, an entry saved without "Import key" stayed empty and
  showed only the export button.

## [0.1.0-rc.4] - 2026-12-29

### Added

- The menu of an entry leads to the editor of its own type or org template, for
  those who may change it; for a built-in type to a new template with its
  fields.
- The dialog for a new Send and the attachments of an entry name the largest
  file the server takes.
- Every place that takes a file (import, key file, Send, icon, QR code of a
  one-time password) also takes one dropped on it.
- A page with a generator for passwords, passphrases and user names (a random
  word, a plus-addressed or a catch-all email address) in the web and the
  desktop app. The last 20 values stay in memory until the vault locks.
- Light, dark or the system's color scheme can be chosen in the settings of the web
  and the desktop app.
- The desktop app shows which AI programs used `wirevault mcp` on this computer.
- Vaults, folders, collections and entries can have an icon: one of 56 to choose
  from, or a picture of your own. It is encrypted like the name.
- The account picture from WireCloud is shown instead of the initials.
- An entry shows how many people it is shared with. A click opens the sharing.
- Folders in vaults, with subfolders. Everyone with access to a vault sees the
  same folders, and everyone who may write in it can change them. In the web and
  the desktop app the sidebar shows them under their vault. The "more" menu above
  the list creates, renames, moves and deletes them. Entries are dragged onto a
  vault, a folder or a collection, or sorted from the entry itself.
- Collections can contain collections.
- The phone app creates, renames, moves and deletes folders and collections, and
  puts entries into them.
- The sidebar shows how many entries a vault, a folder and a collection have. Info
  buttons explain what folders and collections are.

### Changed

- The templates of an organisation have a tab of their own. "Create a type" for a
  new entry leads there when the entry goes into a vault of the organisation.
- The sidebar groups its pages: "Security" (security report, duplicates, emergency
  access) and "Manage" (organisations, export and import, instance). The settings
  are in the account menu.
- Sharing and the history of an entry are in its "more" menu.
- SSH keys show the type, the fingerprint, the public and the private key as fields
  to copy, also right after a key was generated.
- The notes of an entry have a card of their own.
- The German texts and mails say "Tresor" everywhere, no longer "Vault".
- Folders belong to a vault now, no longer to a person. The web and the desktop
  app convert your old folders by themselves after unlocking: for entries of your
  private vaults they become folders of that vault, for entries of shared vaults
  personal collections, so nobody else sees their names. With many entries this
  takes a few minutes and goes on after the next unlock if it was interrupted.
- Update the desktop and phone apps together with the server. Older versions cannot
  create folders, do not show the new ones, and cannot renew the key of a vault that
  has folders. A desktop app of 0.1.0-rc.3 that changes the organisation collections of
  an entry takes it out of its folder, for everyone in the vault.
- An emergency contact with access to view can also read the folder names of your
  private vaults.
- The export contains all folders of the chosen vaults, and an import creates its
  folders in the target vault. Collections are not part of the export, so neither
  are old folders for entries of shared vaults, once they became collections.
- The search sits in the middle of the header, with the button for a new entry
  in it. The list of entries has icons for search, sorting and the filter by type
  and tag, which moved there from the sidebar and works within a vault or folder.
- An empty vault or folder offers buttons for a new entry and a new folder, and a
  new vault opens right after it was created.
- The actions for several entries are buttons; a dialog asks for the folder, the
  vault or the collection.
- The attachments of an entry have a card with a visible area to drop files.
- Folder, tags, added fields and the options of a choice have visible labels.
- An organisation in the sidebar can be chosen: it shows the entries of all its
  vaults.
- The list shows the check boxes on hover, or all of them once an entry is
  picked. Editing, sharing and deleting a vault moved to its "more" menu, and an
  entry shows its organisation and vault as links.
- Reloading the page keeps the vault open. The key passes to the new page
  through a service worker, in memory only and for at most ten seconds; it is
  not written to the disk. Locking, signing out and the idle time work as
  before.
- The fields of an entry are more compact, and a click anywhere on a row copies
  its value.
- Changing the type of an entry warns before it discards values the new type
  has no field for. Before, they were kept in a section of their own.
- Dialogs show their title in the header row, next to the close button.
- The desktop app and the browser extension carry the WireVault logo as their
  icon instead of the placeholder padlock.
- The web app shows the logo in the browser tab.

### Fixed

- Changing the type of an entry no longer keeps the empty fields of the old
  type.
- An empty vault shows its welcome in the middle, and "Create the first entry"
  asks for the type.

### Security

- Desktop app on Linux: losing the connection to the system bus locks the vault,
  and the app connects again. Before, a lock of the screen or a suspend went
  unnoticed from then on; another user of the same computer could cause this
  (RUSTSEC-2026-0724 in `zbus`).

## [0.1.0-rc.3] - 2026-12-27

First public release: the server with the web app, the browser extension, the
desktop app, the CLI and the mobile app for Android (not yet in the stores).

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
- Organisations: members with the roles owner, admin and member, invitations (by
  mail or link, also as registration under `REGISTRATION=invite`), membership
  keys and an organisation key with fingerprints to compare, organisation vaults
  with a grant per member, the policy "admins see all vaults", automatic
  hand-over of keys through open clients, removal and leaving with a "rotation
  recommended" hint, and an audit log. Protocol in `docs/CLIENT.md`.
- Teams: teams of an organisation with a team key (owners and admins manage
  them, any member holding the key confirms new members through key requests),
  vaults shared with a team (access path `team`), and the all-members team.
- Key rotation for vaults, teams and the organisation key after a member or
  admin lost access: done automatically by an unlocked client, with a vault
  key link that keeps a server from substituting the new key, takeover after 10
  minutes and a rekey for an orphaned or stale organisation key. "Change after
  exit" in the security report lists the passwords to change. Protocol and
  known limits in `docs/CLIENT.md`.
- A public lookup for invitations (`GET /api/v1/org-invitations/:id`) for the join
  page.
- Account recovery through an organisation: owners and admins switch it on
  (only with "admins see all vaults"), each member's client wraps its
  membership key to the organisation key. A member who lost the master password
  and every recovery code sets up a pending account key and asks; another owner
  or admin holding the organisation key approves by hand after comparing its
  fingerprint, and the member gets a mail at each step and can cancel with the
  old master password. Private vaults and other organisations stay locked
  until an old master password or recovery code restores them; a locked
  private vault can be deleted. Protocol in `docs/CLIENT.md`.
- Account key rotation in the settings, with new recovery codes; other devices
  must unlock again. Membership keys that someone who left could open are
  rotated automatically, and private vaults rotate too.
- Provisioner: an organisation's service account that hands team keys to new
  team members around the clock, run as `wirevault provision` (new CLI
  `crates/cli`, image `wirecore/wirevault-cli`). Owners and admins create it
  in the organisation settings; `wirevault provision init` turns the one-time
  setup token into a key file, and its session may call only the routes it
  needs. Protocol in `docs/CLIENT.md`, operation in `docs/self-hosting.md`.
- Custom item types: templates with sections, fields (type, label, required,
  default, options) and an icon, personal in the settings or for the whole
  organisation (owners and admins). Items of a custom type take up new
  template fields when opened and refuse to save with an empty required
  field; any item can change its type. Kept in hidden, encrypted data vaults.
- Collections: group items across vaults, personal or of the organisation
  (org collections are created by owners and admins, assigned by anyone with
  write access and seen by everyone who can read the item). The org
  assignment is sealed with the item key and moves along with every
  rotation.
- Sessions in the settings: see where the account is signed in, sign out one
  session or all others.
- Export of chosen vaults; organisations can keep members from exporting
  their vaults in the app (`exportAllowed`, enforced by the client only).
- WireCloud mode (`AUTH_MODE=wirecloud`): sign-in through WireCloud (OIDC)
  with the contract checked and applied at every sign-in, companies as
  managed organisations with WireCloud's roles and teams, events at
  `POST /wc/v1/events` (revocation, roles, teams, suspension, the daily target
  state) that take access but keep data (dormant memberships), a read-only
  suspension (`409 WC-SUS`) and the plan's limits on vaults, items and members
  (`409 WC-LIM`). Local sign-in and registration are off in this mode. Set-up
  and behaviour in `docs/wirecloud.md`, protocol in `docs/CLIENT.md`.
  `docker-compose.prod.yml` passes the settings on.
- WireCloud mode: when a company's booking ends, its organisation stays
  readable for its members, who can still sign in to read and export. The
  "Open WireCloud" link goes to `WIRECLOUD_APP_URL` (by default
  `WIRECLOUD_URL`).
- Browser extension for Chrome, Edge and Firefox 140 or newer
  (`apps/extension`, Manifest V3): connects through the web app's page
  `/connect-extension` (a session of its own, `POST /api/v1/extension/sessions`,
  at most 10 per account, listed in the sessions), unlocks with the master
  password, searches and copies, reads offline, locks automatically and with
  the screen. On pages it fills logins after a click or Ctrl+Shift+L (also
  two-step sign-ins and one-time codes), offers to save new and changed
  logins, generates passwords in registration and change forms, and saves and
  uses passkeys (ES256) in the vault; anything it does not take goes to the
  browser. Page access (`<all_urls>`) is optional; the popup asks for it
  ("Allow on all sites"). Store packages are built by
  `npm run zip -w @wirevault/extension`, uploading stays manual
  (`docs/releasing.md`). Protocol in `docs/CLIENT.md`; Firefox and Edge are
  tested by hand (`docs/spikes/extension.md`).
- Items: `url` fields may carry `match` (`domain`, `host`, `regex`, `never`)
  for which pages an entry is offered on, and the field type `passkey` holds
  a passkey (at most 8 per item). The web app shows a passkey without its key.
- Desktop app for Windows, Linux and macOS (`apps/desktop`, Tauri 2) with the
  web app's pages: connects through the web app's page `/connect-desktop` (a
  one-time code exchanged with PKCE for a desktop session of its own,
  `POST /api/v1/desktop/codes` and `/desktop/sessions`, at most 10 per
  account) and keeps the token in the system's keyring; reads and edits
  offline, sending waiting edits in order and merging conflicts field by
  field; locks after idle time and with the system; updates itself from
  signed GitHub releases after a click. Optional, each off until switched on:
  an SSH agent (socket or named pipe) that asks before every signature, a
  local socket for other programs (`crates/desktop-ipc`), unlocking the
  paired browser extension (native messaging), and Windows Hello. Installers
  (NSIS, deb, rpm, AppImage, DMG) are unsigned for now. Guide in
  `docs/desktop.md`, protocol in `docs/CLIENT.md`.
- CLI `wirevault` (`crates/cli`) in three modes: attached to the unlocked
  desktop app (each value approved in the app), standalone (`login` through
  the web app's new page `/connect-cli`, in the browser or by pasting a code,
  then `unlock` with the master password), or as a service account with
  `WIREVAULT_TOKEN`. `read` of `wv://` references, `run` with the values in a
  command's environment and its output masked, `inject` into templates,
  `item list|get|create|edit|delete`, `generate`, `breach check`, a headless
  SSH agent for named keys (`ssh-agent`), and a local MCP server for AI
  assistants (`mcp`) that hands out references, never values, and logs every
  call to a local `mcp-audit.log`. CLI sessions are listed like desktop
  sessions (at most 10 per account). Binaries for Linux (x86_64, arm64),
  Windows and macOS in each release, unsigned for now. Guide in
  `docs/cli.md`, protocol in `docs/CLIENT.md`.
- Mobile app for Android and iOS (`apps/mobile`, React Native with Expo and
  WireLayer Native, after the design's mobile boards; Phase 8): connects
  through the web app's page `/connect-mobile` (a one-time code with PKCE,
  `kind: 'mobile'`, return to `wirevault://connect`; the web app's settings
  show a QR code with the server address) for a session of its own (at most 10
  per account, "WireVault mobile" in the session list), keeps the account key
  only sealed by a key of the Android Keystore or iOS Keychain, unlocks with
  the master password or the fingerprint, reads, searches, edits (also
  offline, merged field by field like the desktop app), shows codes, the
  generator, the security report, history and trash, and does Send,
  requests, sharing, emergency approvals and organisation members. Copied
  values are marked sensitive and cleared after 30 seconds; the screen is
  secured while unlocked. On Android an autofill service fills logins of the
  matching site or app and saves new ones, and on Android 14+ a Credential
  Manager provider makes and uses passkeys in the extension's format. Crypto
  only in the Rust core (`crates/core-native`, answers byte-equal to
  core-wasm). Android is tested on the emulator (Maestro); the iOS part
  (Face ID, a credential provider extension for passwords and passkeys) is
  written but has not been built or run yet. No store release, no
  telemetry. Guide in `docs/mobile.md`, protocol in `docs/CLIENT.md`.
- Service accounts for automation: owners and admins create them in the
  organisation settings, share vaults with them read-only and issue tokens
  with an expiry (at most a year), each shown once and revocable on its own;
  at most 50 per organisation. Tokens a departing owner or admin made are
  revoked. Operation in `docs/self-hosting.md`.
- Desktop socket: `list` names each item's vault and organisation, so
  references by name resolve; a `read` from the CLI's MCP server is approved
  every time.

- File store for Send and attachments: `STORAGE_DRIVER=fs|s3` (default `fs`),
  ciphertext only, under random names. Limits (admin area): Send file, Send
  storage per account, attachment and attachment storage per account or
  organisation (`413 SN-SIZE`, `409 SN-QUOTA`). Operation in
  `docs/self-hosting.md`.
- Attachments on items: each file has its own key, sealed in 1 MiB blocks;
  web and desktop upload, list, preview and download, the extension lists, the
  CLI downloads (`item attachment get`). Exports can include them (ZIP
  container), the import of 1PUX and KDBX takes them along.
- Send and Reverse Send: share a text or a file through a link whose key lives
  only in the URL fragment, with an expiry, a maximum of views, an optional
  password and "hide sender"; or collect secrets from people without an
  account through a request link. Public routes `/api/v1/public/send/*` and
  `/request/*` with their own rate limits, and `404 SN-GONE` for every
  unavailable link.
- Sharing one item with a person or a team (`ItemGrant`, read or write),
  shown under "Shared with me"; taking it back marks the item key for rotation
  and the owner's client rotates it. CLI, extension and desktop read shared
  items.
- Emergency access: a trusted person with an account (view or takeover, a
  waiting period of 1 to 30 days) gets sealed wraps that the server releases
  only after the wait, unless the owner rejects. The owner confirms the
  person's fingerprint once. The wait is enforced by the server, not by the
  cryptography. Needs SMTP.
- New built-in types: server, database, Wi-Fi (with a QR code), license,
  certificate and kubeconfig.
- Import of 1Password `.1pux` and KeePass KDBX 4 (AES-256 or ChaCha20, Argon2
  or AES-KDF, key file optional) with limits against hostile files and a
  report of what was not taken (for example passkeys).
- Duplicates (same domain and user name, or the same password) with merging,
  multiple selection with move, folder, favourite, collection and trash, and
  drag and drop. `POST /api/v1/items/:id/move` re-wraps the item key for
  another vault; leaving an organisation's vault follows its export policy
  (`403 IT-EXP`).
- Autofill of cards and addresses in the extension, only after a click, never
  into hidden fields or foreign frames, card data never on `http` pages.
- SSH certificates: an `sshKey` can carry an OpenSSH certificate; the
  desktop agent and `wirevault ssh-agent` offer it for a matching key that has
  not expired.
- Reminders in the vault health report ("expires soon", "not edited for a
  long time" with a period per vault) and a daily desktop notification;
  2FA hints from the public 2fa.directory list, loaded by the server once a
  day (`GET /api/v1/twofactor-directory`, `TWOFACTOR_DIRECTORY=off`).
- Security mails on a sign-in from a new device, on an export
  (`POST /api/v1/audit/export`) and after five failed key proofs; the first
  two can be switched off per account.
- SIEM webhooks per organisation and for the instance: signed
  (`X-WireVault-Signature`), delivered from a database outbox with backoff,
  switched off with a mail after three days of failures, only `https` targets
  that resolve to public addresses (`WEBHOOK_ALLOW_PRIVATE=1` for a SIEM in
  your own network). Operation in `docs/self-hosting.md`.

### Changed

- The web app, the desktop app and the browser extension are shaped after the
  design boards (Phase 7): one logo, the sidebar frame with quick search, the
  new sign-in, vault, editor, sharing, settings, organisation and desktop
  screens, and the extension's popup, field menu, save and passkey dialogs; light and dark
  everywhere. No new functions or API changes; what a board shows that the app
  cannot do yet is listed in `docs/design/boards.md`.
- The web app's API calls, crypto, sync and stores moved into
  `packages/client`, shared components into `packages/ui`; the web app works
  as before.
- Key proofs are bound to the account key: a key switch ends every proof, and
  a client still holding the old key locks with a hint.
- Sharing a vault with a member names the member's membership key
  (`membershipKeyId` in `POST /api/v1/vaults/:id/grants`).
- Releases: `release.yml` also builds the desktop app on Linux, Windows and
  macOS, attaches the installers and the updater's `latest.json` and publishes
  the GitHub release only after checking it (`scripts/updater.mjs`). CI tests
  the desktop app on Linux and builds it on Windows and macOS when its sources
  change.
- The SSH agent protocol and the local listeners moved from the desktop app
  into the shared crates `ssh-agent-proto` and `local-listen`, used by the
  app and the CLI; the app behaves as before.
- Releases also attach the CLI binaries; CI checks the CLI on Windows and
  that its TLS stack has no OpenSSL. Ship the desktop app and the CLI
  together: the CLI's desktop mode needs the app of the same release.
- Releases use one GitHub environment, `release`, without an approval; its tag
  rule limits the secrets to release tags.
- Releases also build and publish the CLI image `wirecore/wirevault-cli`
  (amd64 and arm64, with the server image's tags); CI builds it when its
  sources change.
- The mobile app opens a large vault faster: it sends the core requests of
  one turn as one `batch` request over the native bridge (about 46
  crossings instead of 20 000 when unlocking 10 000 items), and
  `crates/core-native` answers `batch`. In a release build on the emulator
  the list of 10 000 items now shows after 14 seconds on the first unlock
  and 20 seconds on a later start (before 21 and 25; 7 and 9 right after a
  cold boot of the emulator), at a median memory under 300 MB.
  `apps/mobile/e2e/perf/large-vault.sh` measures it (`docs/mobile.md`, "Large vaults").
- CI is faster: the jobs no longer wait for each other in a chain (lint, server
  tests and the audit run apart, rust and wasm wait only for the short `changes` job), the web E2E runs
  in four shards next to the extension and WireCloud suites on a build made
  once, a new job checks the mobile app (typecheck and unit tests, no build),
  and a job runs only when a change can affect its area
  (`scripts/ci-changes.mjs`); a release still runs every job. A newer push
  cancels the older run of the same pull request. The extension E2E now uses the e2e
  build it needs. Nothing of this ran on GitHub yet (the repository is private).

### Fixed

- Cleanup after Phase 3 ("Aufräumen nach Phase 3"): about 260 small points
  parked from 2c to 3 are fixed, found already done, or documented as
  accepted. Visible changes: a suspended WireCloud organisation stays readable
  for at most 30 days, then its members become dormant (`403 WC-END` between
  the end of the 30 days and the check that makes them dormant,
  `readOnlyUntil` in the sync and a "read only until" banner); signing
  out in WireCloud mode also ends the WireCloud session; a request with an
  unsupported content type answers `415 V-IP` instead of 500; an unknown
  recovery request is `404 RC-NF`; a membership key rotation sends the vault
  grants in pages; the CI builds the CLI and the extension packages; the e2e
  suites refuse to run at the same time on their shared database.
- Cleanup after Phase 8 ("Aufräumen nach Phase 8"): the 189 points parked
  from the first cleanup and Phases 4 to 8 are fixed, found already done,
  documented as accepted, or listed in the ordered checklist "Vor dem ersten
  Release" in `docs/releasing.md`. Visible changes: rate-limit answers of
  token sign-ins no longer tell whether a token id exists, and the limit
  counts per token and address (IPv6 per /64); an unknown `/.well-known/`
  path answers `404` JSON; rejecting a recovery request without the
  organisation key's proof, and the losing one of two approvals, answer
  `404 RC-NF`; a suspended account or organisation refuses a Send before its
  upload, reverse-send submissions and the webhook test event (`409 WC-SUS`);
  webhooks go out in batches of 100; the CLI has `--reveal-private` for
  `run` and `inject`, `status` checks the token, and a timeout on Windows
  ends the whole process tree; the MCP server refuses an empty purpose; the
  desktop app shows one approval dialog at a time (SSH agent and socket),
  names forwarded agent sessions, keeps merge notes across a restart, shows
  the account name when unlocking and its notices under the header, and
  speaks the app language in the tray; the extension's overlay fails closed
  and its click gate checks transforms and filters; the mobile app names the
  requesting app with its package, gives up on a server after 30 seconds,
  switches dark mode without a restart and shows a website's host; the web
  app's QR code for the mobile app uses `PUBLIC_URL`; the release workflow
  creates a draft first, needs one approval and tags the image only when it
  publishes, with `SHA256SUMS` of the CLI binaries.
