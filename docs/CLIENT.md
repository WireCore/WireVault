# WireVault protocol — what a client has to build

For the desktop app, the CLI and the browser extension, which build on this.
Everything here is taken from the running code (Phase 1a: account,
keys, recovery; 1b: vaults, items, folders, sync; 1c: second factor, vault
health, export and import; 2a: organisations; 2b: teams and rotation; 2c:
account recovery and key changes; 2c2: the provisioner; 2d: types,
collections, sessions and export; 2e: WireCloud mode; 3: the browser
extension; 4: the desktop app; 5: CLI, service accounts and MCP; 6: files, Send,
sharing, emergency access and more) and has been played
through in the browser; it is not a statement of intent. Sharing with other
users happens inside organisations (see
[Organisations (2a)](#organisations-2a)), per item and with an emergency contact
(see
[Files, Send, sharing and emergency access (6)](#files-send-sharing-and-emergency-access-6)).
A Send is for people without an account.

Sources: `crates/core` (formats and flows, the single implementation of every
cryptographic step; the web app uses it as WebAssembly), `apps/server/src`
(endpoints). A client must not re-implement the cryptography: it links the
core.

## Contents

- [The structure in one picture](#the-structure-in-one-picture)
- [Formats `wv1`](#formats-wv1)
- [KDF and its bounds](#kdf-and-its-bounds)
- [Recovery codes](#recovery-codes)
- [Proof of possession](#proof-of-possession)
- [Vaults and grants](#vaults-and-grants)
- [Items (format v1)](#items-format-v1)
- [Folders of a vault](#folders-of-a-vault)
- [Personal data (`user_data_key`)](#personal-data-user_data_key)
- [Sync](#sync)
- [Merging](#merging)
- [The flows](#the-flows)
- [Two-factor sign-in](#two-factor-sign-in-1c)
- [Vault health](#vault-health-1c)
- [Export format v1](#export-format-v1-1c)
- [Import](#import-1c)
- [SSH export](#ssh-export-1c)
- [Import and history routes](#import-and-history-routes-1c)
- [Organisations (2a)](#organisations-2a)
- [Teams and rotation (2b)](#teams-and-rotation-2b)
- [Account recovery and key changes (2c)](#account-recovery-and-key-changes-2c)
- [Provisioner (2c2)](#provisioner-2c2)
- [Types, collections, sessions and export (2d)](#types-collections-sessions-and-export-2d)
- [WireCloud mode (2e)](#wirecloud-mode-2e)
- [Browser extension (3)](#browser-extension-3)
- [Desktop app (4)](#desktop-app-4)
- [Files, Send, sharing and emergency access (6)](#files-send-sharing-and-emergency-access-6)
- [Endpoints](#endpoints)
- [Errors](#errors)

## The structure in one picture

```
login password ──▶ better-auth session (cookie)         proves who you are to the server
master password ─▶ Argon2id ─▶ wrap key ─┐
recovery code 1..8 ▶ Argon2id ─▶ wrap key ─┤  each opens its own copy of
                                          ▼
                       the account's private X25519 key  (never leaves the client)
                       public key + the 9 wraps are stored on the server
```

- The **login password** only signs in to the server. It never takes part in
  any key. The client asks for it again (fresh session, see
  [Errors](#errors) `A-RA`) before changing wraps.
- The **master password** and the **recovery codes** never reach the server.
  Each of them derives a key (Argon2id) that encrypts _the same_ 32-byte
  private key. That makes nine independent ways in: one password wrap and
  eight recovery-code wraps.
- The server stores the public key and the wraps and cannot open any of them.
- A page load / process start begins locked: the private key lives only in
  memory. The one exception is a reload of the web app, see [Lock](#lock).

## Formats `wv1`

All binary parts are **base64url without padding** inside envelopes, parts are
joined with `.`. Anything that does not match exactly is `InvalidEnvelope`.

### Envelope (symmetric): `wv1.xc20p.<nonce>.<ciphertext>`

- Cipher XChaCha20-Poly1305. `nonce`: 24 random bytes. `ciphertext`:
  ciphertext followed by the 16-byte tag.
- The AAD (below) is authenticated, not stored. A wrong key, a changed
  ciphertext and a different AAD all fail the same way (`Decrypt`).
- Used for the private-key wraps of the account (key = Argon2id output).
  Maximum length the server accepts: 512 characters (item `data`: 270000).
  Server pattern: `^wv1\.xc20p\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$`.

### Wrap (asymmetric): `wv1.x25519-xc20p.<epk>.<nonce>.<ciphertext>`

Wraps a 32-byte key for the owner of a public key (sealed-box style; needs no
private key of the sender). Used for the grant of a vault key (`VaultGrant`).

- `epk`: 32-byte ephemeral X25519 public key. `nonce`: 24 bytes.
  `ciphertext`: 32 + 16 bytes exactly.
- Wrap key: `HKDF-SHA256(salt = empty, ikm = X25519(eph_private,
recipient_public), info = "wirevault/wrap/v1" || epk || recipient_public)`,
  32 bytes. A non-contributory (low-order) shared secret is rejected.
- Then XChaCha20-Poly1305 as above with the caller's AAD.
- Server pattern:
  `^wv1\.x25519-xc20p\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$`, at most
  512 characters.

### Wrap from a sender: `wv1.x25519a-xc20p.<epk>.<nonce>.<ciphertext>`

Like the wrap above, but authenticated: it opens only with the recipient's
private key **and** the sender's public key, so the recipient knows who
wrapped it (HPKE's auth mode). Core `wrap_key_from` / `unwrap_key_from`; used
by the desktop app to hand the account key to a paired browser extension
([Native messaging](#native-messaging)). Never stored on the server.

- `epk`, `nonce` and `ciphertext` as above (32 + 16 bytes).
- Wrap key: `HKDF-SHA256(salt = empty, ikm = X25519(eph_private,
recipient_public) || X25519(sender_private, recipient_public), info =
"wirevault/wrap-auth/v1" || epk || sender_public || recipient_public)`. The
  recipient computes `X25519(recipient_private, epk) ||
X25519(recipient_private, sender_public)`.
- Another sender, recipient or AAD is `Decrypt`; a low-order sender key is
  `InvalidPublicKey`, a low-order `epk` `Decrypt`; a plain wrap given here (or
  this one to `unwrap_key`) is `InvalidEnvelope`.
- Vectors: `crates/core/tests/vectors/extension-unlock.json`, written by
  `node scripts/vectors/extension-unlock.mjs` independently of the core.

### AAD domains

Format: `domain || 0x00 || for each field: u32 big-endian length || bytes`.
Numbers (`key_id`, versions) are u32 big-endian, 4 bytes, as a field.

| Domain                       | Fields                                                                           | Used for                                                                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `wirevault/user-key/v1`      | `user_id` (UTF-8), `key_id` (u32), `kind` (`password` or `recovery_code`, UTF-8) | the wraps of the account's private key                                                                                                  |
| `wirevault/vault-key/v1`     | `vault_id`, `vault_key_version` (u32)                                            | X25519 wrap of the vault key in `VaultGrant`                                                                                            |
| `wirevault/vault-name/v1`    | `vault_id`, `vault_key_version` (u32)                                            | vault name, sealed with the vault key                                                                                                   |
| `wirevault/vault-icon/v1`    | `vault_id`, `vault_key_version` (u32)                                            | vault picture, sealed with the vault key                                                                                                |
| `wirevault/vault-folders/v1` | `vault_id`, `vault_key_version` (u32)                                            | folder tree of a vault, sealed with the vault key                                                                                       |
| `wirevault/item-key/v1`      | `vault_id`, `vault_key_version` (u32)                                            | item key, sealed with the vault key                                                                                                     |
| `wirevault/item-blob/v1`     | `item_id`, `item_key_version` (u32), `schema_version` (u32)                      | item content, sealed with the item key                                                                                                  |
| `wirevault/folder/v1`        | `user_id`, `folder_id`                                                           | name of a [former personal folder](#the-former-personal-folders), sealed with the `user_data_key`; only read and re-sealed, no new ones |
| `wirevault/item-meta/v1`     | `user_id`, `item_id`                                                             | `ItemUserMeta`, sealed with the `user_data_key`                                                                                         |

`wirevault/extension-unlock/v1` with `origin` (the server origin), `user_id`
and the extension's request `nonce` (32 bytes) binds the account key the
desktop app wraps for the browser extension
([Native messaging](#native-messaging)).
`wirevault/biometric-unlock/v1` with `origin` and `user_id` binds the account
key the desktop app seals for its Windows Hello unlock
([Windows Hello](#windows-hello)).
`wirevault/cli-session/v1` with `origin` and `user_id` binds the account key
the CLI seals with its session key between calls
([CLI sessions](#cli-sessions-5)).

(`vault_id`, `item_id`, `folder_id` and `user_id` are their UTF-8 text.)

Binding `user_id`, `key_id` and `kind` means a wrap moved to another account,
another key generation or another kind does not open. `key_id` is the
generation of the account key: `1` until the first switch (see
[Account recovery and key changes (2c)](#account-recovery-and-key-changes-2c)).
The same holds for the vault domains: a key, blob, name or folder tree moved to
another vault, item or user does not open (`Decrypt`). The revision is **not**
part of any AAD (see [Known limitations](#known-limitations)).

## KDF and its bounds

Argon2id, version 0x13, output 32 bytes. The parameters `{ m, t, p }`
(memory in KiB, iterations, lanes) and a 16-byte random salt are stored with
every wrap, so they can be raised later.

| Value | Default (new wraps) | Minimum | Maximum |
| ----- | ------------------- | ------- | ------- |
| `m`   | 65536               | 19456   | 262144  |
| `t`   | 3                   | 2       | 10      |
| `p`   | 1                   | 1       | 8       |

- **Stored parameters are untrusted input.** Check them against the bounds
  _before_ Argon2 allocates `m` KiB; outside the bounds the client must refuse
  (`KdfParams`) and treat the server's answer as suspicious. The server
  enforces the same bounds on write (`400 V-IP`) as a second line of defence.
- Salt: at least 8 bytes accepted by the core, 16 bytes written and required
  by the server.
- The master password is **NFC-normalized** before Argon2 (macOS types NFD,
  Windows NFC; the same text must give the same key). Recovery codes are
  normalized as described below.
- Strength is the client's business (the web app: at least 12 characters and
  zxcvbn score 3, with email and name as guessable input). The server cannot
  check a master password and never sees it.

## Recovery codes

- 120 bits from the OS random source: Crockford Base32 without `I L O U`
  (alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`), 6 groups of 4 characters
  joined with `-`, e.g. `WT7K-4M2P-9XQD-R3FV-8HLN-2JWC`.
- **Normalization** before the KDF: keep ASCII letters and digits only, upper
  case, `I`/`L` become `1`, `O` becomes `0`, regroup in fours with `-`.
  Characters outside the alphabet are kept, so such a code fails at decryption
  instead of crashing.
- **Label**: the first group (4 characters, 20 bits) of the normalized code.
  It is stored in plain text next to the wrap so that a client tries the
  matching wrap first instead of running up to eight Argon2 derivations.
  Labels within one set are unique.
- Exactly **eight** codes exist at a time. Each wrap can be used once
  (`usedAt`, `state` `used`); once the client marks it the server no longer
  returns that wrap, the code is spent.

## Proof of possession

Changing wraps needs more than the login password: the session must show that
it can open the account key. Flow, after unlock, before the change:

1. `POST /api/v1/keys/me/proof/challenge` answers `201 { id, serverPublicKey,
nonce }` (base64; `serverPublicKey` is a fresh X25519 key, `nonce` 32 bytes).
2. The client computes the tag with the core (`possession_tag`) from the
   private key and sends `POST /api/v1/keys/me/proof { id, tag }`. `204`
   marks this session as proven; anything else is `403 K-PF`.
3. Now `PUT .../password`, `PUT .../recovery` and `POST .../recovery/:id/used`
   work for this session (without the proof: `403 K-PR`). The same holds for
   every changing call under `/api/auth/organization/*` (see
   [Organisations](#organisations-2a)). The proof lives and dies with the
   session, and since 2c it names the account key id: a switch of the account
   key ends it (see
   [Generations of the account key](#generations-of-the-account-key)).

```
tag = HKDF-SHA256(ikm  = X25519(user_private, server_epk),
                  salt = nonce,
                  info = "wirevault/proof/v1" || server_epk || user_public,
                  L    = 32)
```

The server computes the same secret as X25519(server_epk_private, user_public),
stores only `sha256(tag)` and drops the ephemeral private key at once, so it
holds no secret that opens a wrap. A challenge is valid for 2 minutes, once, and
only for the session that fetched it. Test vector: `proof` in
`crates/core/tests/vectors/crypto-v1.json`.

## Vaults and grants

```
private key ──▶ opens the VaultGrant (X25519 wrap) ──▶ vault key
vault key ──▶ opens the item key of every item        (envelope, AAD item-key/v1)
item key  ──▶ opens the item content                  (envelope, AAD item-blob/v1)
```

- A **vault** has a client-chosen id (UUIDv7, lower case; the server checks
  `^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`), an
  encrypted name (vault key, AAD `vault-name/v1`), an optional picture, a
  `keyVersion` (always `1` for now) and a `revision`. The **picture** (`icon`,
  AAD `vault-icon/v1`) is a `data:` URL of a small WebP, PNG or JPEG image (at
  most 16 000 characters), sealed like the name; `null` means none. A client
  shows nothing else than such a URL (`isImageData`): another member may have
  sealed any text. A vault can also have a [folder tree](#folders-of-a-vault).
- A **`VaultGrant`** carries the vault key wrapped for one user
  (`wv1.x25519-xc20p`, AAD `vault-key/v1`), a role (`read`, `write`, `manage`)
  and `keyVersion`. The schema also has `granteeType` and `state` so that team
  grants and emergency access need no data migration later; the web app and the
  endpoints know only users, and in 1b the creator is the only user and gets
  `manage`.
- The web app shows **one private vault per user** (created on the first
  unlock after sign-up: a fresh random vault key wrapped to the _verified_
  public key, never to one the server supplied). The API and the schema allow
  several vaults.
- Without an active grant a vault and its items do not exist for the caller:
  `404 VA-NF`, never `403`. A role that is too weak for a vault the caller
  can see is `403 A-NATR`. Writing items and folders needs `write` or `manage`; renaming
  and deleting the vault needs `manage`.
- A vault can only be deleted when every item is purged (`409 VA-NE`).
  Creating a vault with a taken id is `409 VA-EX`.
- `TemporaryGrant` and team keys do not exist yet (Phase 2b and later).
  Member and org grants of organisation vaults are described in
  [Organisations (2a)](#organisations-2a).

## Items (format v1)

An item is one row (`id` UUIDv7 from the client, `vaultId`, `itemKey`,
`itemKeyVersion`, `vaultKeyVersion`, `schemaVersion`, `data`, `revision`,
`deletedAt`, `purgedAt`, `updatedAt`). `itemKey` is a random 32-byte key sealed
with the vault key; `data` is the item JSON sealed with the item key. The
**schema version** is `1`; it is in the AAD of the blob and stored as
`schemaVersion`. The server sees ciphertext, sizes, times and ids only.

The plaintext is JSON (camelCase), permanent format:

```json
{
	"type": "login",
	"templateVersion": 1,
	"title": "Example",
	"sections": [
		{
			"id": "main",
			"label": null,
			"fields": [
				{
					"id": "username",
					"type": "text",
					"role": "username",
					"label": null,
					"value": "alice"
				},
				{
					"id": "0193…",
					"type": "concealed",
					"role": null,
					"label": "PIN",
					"value": "1234"
				}
			]
		}
	]
}
```

**Field types and values (value forms, version 1)**

The value forms below are version 1 of the item format (schema version
`1`) and frozen from the first release on: a client writes exactly these
forms and accepts them. A new form or a stricter check needs a new schema
version; a new kind of value comes as a new field type, which older clients
keep unchanged (see below). The test vectors
`crates/core/tests/vectors/item-fields-v1.json` hold valid and invalid
values for every type; `crates/core/tests/item.rs` checks them against the
core. The checks are on the form only: `url`, `email` and `number` take any
string (a client checks the content where it helps the user).

Note: `certificate` in the `sshKey` value came with Phase 6. A client built
before it rejects an item whose `sshKey` value has it (`ITEM_INVALID`); no
client was released before, so the forms of version 1 include it.

| Type                                                                                                          | Value                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `text`, `concealed`, `url`, `email`, `phone`, `number`, `multiline` (Markdown), `totp`, `reference` (item id) | string                                                                                                                                                                         |
| `date`                                                                                                        | `YYYY-MM-DD`; `""` means no value                                                                                                                                              |
| `monthYear`                                                                                                   | `YYYY-MM`; `""` means no value                                                                                                                                                 |
| `boolean`                                                                                                     | bool                                                                                                                                                                           |
| `select`                                                                                                      | string, plus `options: string[]` on the field                                                                                                                                  |
| `address`                                                                                                     | `{ street, city, postalCode, region, country }`                                                                                                                                |
| `sshKey`                                                                                                      | `{ privateKey: string \| null, publicKey, fingerprint, keyType, comment, certificate? }` (unencrypted OpenSSH PEM; `certificate`: an OpenSSH certificate of the key, optional) |
| `passkey`                                                                                                     | a WebAuthn credential of the extension or the mobile app, see [Field type `passkey`](#field-type-passkey)                                                                      |
| `file`                                                                                                        | reserved for later clients; kept, not editable in 1b                                                                                                                           |

A `url` field may carry `match` (Phase 3), see
[`url` field: `match`](#url-field-match).

**Unknown content is preserved.** An unknown field type (for example `file`
written by a later client) is valid and stays unchanged on read,
edit and merge. It may lack `value` (absence is kept; an explicit `null` is
kept, too). Unknown keys on the item, on a section and on a field are
preserved as well. A client must never delete data it does not understand.

**Ids.** Template sections and fields have fixed ids (`main`, `username`,
`password`, ...); custom ones get a UUIDv7. Field ids and section ids share
one namespace within an item, so each id is unique. `label: null` on a
template field means the client translates by `templates.<type>.fields.<id>`.

**Limits** (checked by the core before sealing; `parse` and `to_json` give the
same code). Length limits are `ITEM_TOO_LARGE`: plaintext JSON at most 196608
bytes (192 KiB), title at most 1000 characters, a value at most 65536
characters. Count and shape limits are `ITEM_INVALID`: at most 50 sections and
500 fields, unique ids, correct value shapes. The server only sees the sealed
size: `data` at most 270000 characters (body limit 300 KiB); `itemKey`, grant
envelope and vault name at most 512.

**Templates** (`templateVersion` 1, data in the core, so every client shows
the same). All fields are in the section `main`, except `apiCredential.env`:

| Type            | Fields (id: type)                                                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `login`         | username: text (role `username`), password: concealed (role `password`), url: url, totp: totp, notes: multiline                                                             |
| `note`          | notes: multiline                                                                                                                                                            |
| `card`          | cardholder: text, number: concealed, expiry: monthYear, cvv: concealed, pin: concealed, notes: multiline                                                                    |
| `identity`      | firstName, lastName: text; email: email; phone: phone; address: address; birthDate: date; company: text; notes: multiline                                                   |
| `sshKey`        | key: sshKey, notes: multiline                                                                                                                                               |
| `apiCredential` | token: concealed, username: text, url: url, expires: date, notes: multiline; section `env` (empty; custom `concealed` fields, label = variable name)                        |
| `server`        | host: text, port: number, username: text (role `username`), password: concealed (role `password`), sshKeyRef: reference, wireTermProfile: text, notes: multiline            |
| `database`      | dbType: text, host: text, port: number, database: text, username: text (role `username`), password: concealed (role `password`), connectionUrl: concealed, notes: multiline |
| `wifi`          | ssid: text, password: concealed (role `password`), security: text (`WPA`, `WEP` or `nopass`), notes: multiline                                                              |
| `license`       | product: text, licenseKey: concealed, licensedTo: text, validUntil: date, notes: multiline                                                                                  |
| `certificate`   | certificate: multiline (PEM), privateKey: concealed, chain: multiline, validUntil: date, notes: multiline                                                                   |
| `kubeconfig`    | context: text, kubeconfig: concealed, notes: multiline                                                                                                                      |

`wireTermProfile` is a plain
reference to a WireTerm profile (nothing resolves it). `privateKey` and
`kubeconfig` are `concealed` but hold several lines: clients show them in a
text area, never a single-line input. The web app draws a Wi-Fi QR code
(`WIFI:T:<WPA|WEP|nopass>;S:<ssid>;P:<password>;H:false;;`, the characters
`\ ; , : "` escaped with a backslash, no `P:` for `nopass` or an empty
password) locally after a click; nothing is sent anywhere.

**Helpers in the core** (clients call them, they do not reimplement them):
password and passphrase generator (password: length 4 to 128, default 20,
classes `lower`, `upper`, `digits`, `symbols` `!@#$%^&*-_=+?`, one character of
every chosen class at least, `avoidAmbiguous` drops `0O1lI`; passphrase: 3 to
20 words from the EFF large list, default 5, separator `-`, options
`capitalize` and `includeNumber`; rejection sampling, `entropyBits` returned;
errors `GENERATOR_OPTIONS`), TOTP (`otpauth://totp/...` or a bare Base32
secret; SHA1, SHA256 or SHA512, 6 to 8 digits, period 1 to 300 s, default
SHA1/6/30; error `TOTP_INVALID`), SSH key import and generation (`ed25519`
default, `rsa3072`, `rsa4096`, `ecdsa256`, `ecdsa384`, `ecdsa521`; error
`SSH_GENERATE`). Export of SSH keys comes with the data exchange (1c).

**Trash and tombstones.** `POST /items/:id/trash` sets `deletedAt`,
`POST /items/:id/restore` clears it. Deleting for good
(`DELETE /items/:id`) works only from the trash (`409 IT-TR` otherwise): it sets
`data` and `itemKey` to `null`, sets `purgedAt`, deletes the history, the
item's `ItemUserMeta` rows and its `ItemOrgMeta`. The row stays as a **tombstone** so that other
clients learn about the deletion. The trash is never emptied automatically.

**Moving an item.** `POST /items/:id/move` `{ vaultId, itemKey,
itemKeyVersion, vaultKeyVersion }` (`If-Match`) puts the item into another
vault. The client opens the item key with the old vault key and seals it
with the target vault's current key (AAD `item_key(targetVaultId, version)`,
`vaultKeyVersion` that version, `409 RO-VER` otherwise); `itemKeyVersion`
names the item key it wrapped (`409 RO-VER` if the item key changed). Data,
history and attachments stay as they are: they are sealed with the item key,
whose AAD names no vault. The caller needs `write` on both vaults through a
vault grant: an item grant ("shared with me") is `404 IT-NF`, an emergency
grant `403 A-NATR`, a data vault on either side `403 DV-OP`, the same vault
`400 V-IP`, an item in the trash `409 IT-DEL` (it is restored first). In
`wirecloud` mode both areas must be writable (`409 WC-SUS`) and a move into
another area counts against its item limit (`409 WC-LIM`). Moving out of
an org vault into a vault outside that org follows the org's
[export policy](#export-policy): with `exportAllowed` false a member gets
`403 IT-EXP`, owners and admins may. The web app asks before a move that
leaves the org or the private area would delete grants or collection
assignments.

- **Storage owner changes** (another org, or between an org and a private
  vault): the attachments' bytes move to the new owner's usage (`409
SN-QUOTA` if it is full) and the item's grants are deleted, since they
  reached the item through the old owner's org or people.
- **Same owner** (two vaults of one org, or the own private vaults): the
  item grants stay valid as they are; the item key, which they wrap, does
  not change.
- **Item key:** marked stale (`keyStale`) on every move except between
  private vaults of one owner. The readers of the source vault held the item
  key, as on a revoke; the next client with `manage` on the target vault
  rotates this item (and re-wraps the remaining grants).
- A new storage owner drops the item's `ItemOrgMeta` (its folder and org
  collections). With the same owner the row stays, and the client sets its
  `folderId` for the new vault. The caller's own meta (tags, favourite, own
  collections) stays in both cases.
- The target folder is a second write after the move
  (`PUT /items/:id/org-meta`). If only that one fails, the item is in the new
  vault without the folder: `MOVE_PLACE_FAILED` in our clients, where the same
  call again only places it.
- Each move is audited (`item.move` with item id and both vault ids) in
  every org involved. The revision goes up; other clients see the new
  `vaultId` in the next sync.

**History.** Every change of `data` stores the previous state as `ItemHistory`
(at most 100 per item, the oldest drops). The server copies the ciphertext; it
works because the AAD does not contain the revision. `GET /items/:id/history`
returns `[{ revision, itemKeyVersion, schemaVersion, data, createdAt }]`.
Restoring a version means: open it, write it as the new current version (the
current one goes into the history).

## Folders of a vault

Folders divide up one vault, private or shared, and can be nested. Everyone who
reads the vault sees the same folders. They carry no rights.

### The folder tree

All folders of a vault are **one sealed text** in `Vault.folders`: JSON, sealed
with the vault key (AAD `vault-folders/v1`):

```json
{
	"folders": [
		{ "id": "<uuid>", "parentId": null, "name": "Network" },
		{ "id": "<uuid>", "parentId": "<uuid>", "name": "Firewalls" }
	]
}
```

- **Limits**, checked by the core when it seals and opens a tree
  (`sealVaultFolders`, `openVaultFolders`): at most 1000 folders; ids unique;
  `id` and a `parentId` of 1 to 64 characters; `name` 1 to 200 characters
  (`ITEM_INVALID` otherwise). Sealed at most 384 KiB (393 216 characters,
  `ITEM_TOO_LARGE`; the server refuses more with `400 V-IP`). Our clients use a
  UUIDv7 as id.
- **Unknown keys** of the tree and of each folder are kept: a client writes back
  what it read, with its own change in it.
- **Checked by the clients only**, and only for folders a change creates or
  moves: at most 20 levels (`FOLDER_TOO_DEEP`), and never into itself or a
  folder below it (`FOLDER_CYCLE`). What someone else wrote does not block other
  changes.
- **Reading a broken tree:** a parent that is not in the list counts as the top
  level. A circle ends at its first repeat; its folders are shown at the top
  level.
- **Deleting** a folder removes it and all folders below it from the tree. It
  never deletes items: they keep their `folderId` and show at the top level of
  the vault, as for any folder that does not exist.
- A chosen folder shows the items of the folders below it too.

### Changing the tree

`PUT /api/v1/vaults/:id/folders` `{ data, keyVersion }` replaces the whole tree.

- It needs `write` on the vault. A data vault has no folders (`403 DV-OP`), a
  vault suspended by WireCloud refuses (`409 WC-SUS`).
- `If-Match` is the revision of the **tree**, `foldersRevision`: 0 while there
  never was one, up by one with each write. The vault's own `revision` stays. A
  stale one is `409 S-CF` with `current: { data, revision }` (`data` may be
  `null`). The client opens that tree, applies the same change to it and sends
  once more, so two people who change different folders both succeed.
- `keyVersion` must be the vault's current one, else `409 RO-VER` (checked
  first): reload and try again.
- A tree that does not open is never overwritten (`FOLDERS_UNREADABLE`): its
  items show at the top level, the folders cannot be changed on that client.
- A change is not audited, like a rename of the vault.

### The folder of an item

It is `folderId` in the item's [`ItemOrgMeta`](#itemorgmeta), sealed with the
item key, for items of private and shared vaults alike. It is not in the item:
moving an item to another folder makes no version in the history and leaves
`editedAt` alone. The server sees that an item has such a row, not what is in it.

- An item without the row, with `folderId: null`, or with the id of a folder its
  vault does not have is at the top level.
- An item shared through an item grant has no folder for the person it is shared
  with: they do not get the row.
- Folders and places need the server: they never wait in an offline queue
  (`ORGANIZE_OFFLINE`).

### Rotation and older clients

A vault rotation carries the tree to the new key, see
[Rotation](#rotation). Clients before folders in vaults (up to
0.1.0-rc.3) keep working with the items, but:

- they show no folders of a vault and can no longer create, rename or move a
  personal folder (those routes are gone, `404 NF`); an import of a file with
  folders stops before it saves anything;
- they cannot rotate a vault that has a tree: `409 RO-FOLD`, nothing changes
  (a rotation by such a client drops the picture of a vault without a tree);
- when they change the org collections of an item, they write its `ItemOrgMeta`
  without `folderId`: the item falls back to the top level of its vault;
- they show nested collections as one flat list; a rename there keeps the
  parent, a delete leaves the collections below in place, at the top level.

Update the desktop and phone apps together with the server.

### The former personal folders

Until 0.1.0-rc.3 folders belonged to a user, not to a vault: one row per folder
with its sealed name, and `folderId` in the user's `ItemUserMeta`. The server
cannot convert them, it sees only ciphertext. The web and the desktop app do it
(`packages/client/src/lib/convertFolders.ts`) after every load of the open
vault until nothing is left; the phone app and the extension do not.

- **An item of a private vault:** its folder, with the folders above it, is made
  in that vault under the **same ids**, and the item is put into it.
- **An item of a vault of an organisation:** its folder, with those above it,
  becomes a **personal collection** of the user under the same id, and the item
  is assigned to it. Personal folder names so stay hidden from the other
  members. A name is cut to 100 characters, the limit of a collection.
- An item that already has a folder in its vault keeps it. A collection the user
  has deleted since is not made again.
- After the assignment `folderId` in `ItemUserMeta` is set to `null`. An empty
  folder goes to the first private vault. At last the old folder is deleted
  (`DELETE /api/v1/folders/:id`), only once it and all folders below it have
  their new place and no item points to them.
- Each step can be repeated, so a run may stop anywhere and two devices may run
  at once. After 100 steps it waits 30 seconds, to leave room below the rate
  limit; many items take minutes.

**Left as it is** and tried again after the next load: items that wait in the
offline queue, items that do not open or lie in a locked private vault, and
everything for a private vault that rotates, is suspended, cannot be written or
whose tree does not open. A folder that breaks a limit of the vault (20 levels, 1000 folders, the size) stays unconverted for
good unless room is made. While an old folder or a meta does not open, or a
private vault is locked, no old folder is deleted. The clients do not show
unconverted folders any more; the [export](#export-format-v1-1c) still contains
those its items use.

## Personal data (`user_data_key`)

Per-user item metadata belongs to one user, not to a vault, so it is not
sealed with a vault key:

```
user_data_key = HKDF-SHA256(ikm = user_private, salt = empty,
                            info = "wirevault/user-data/v1", L = 32)
```

It is symmetric and **derived, not stored**: accounts from 1a need no
migration and nothing more is wrapped. Since 2c a switch of the account key
keeps the data key by sealing it under the new key (`dataKeyWrap`, see
[Account recovery and key changes (2c)](#account-recovery-and-key-changes-2c));
`dataKeyWrap: null` means derived as above. It seals `ItemUserMeta` (AAD
`item-meta/v1`) and the names of the
[former personal folders](#the-former-personal-folders) (AAD `folder/v1`).

- **`ItemUserMeta`**: per user and item, sealed JSON
  `{ folderId, tags, favorite, lastUsedAt, collections }` (at most 4096
  characters sealed; `collections` since 2d, see
  [Collections](#collections)). `folderId` is the item's former personal
  folder: clients write `null` for new items and otherwise only clear it. The
  folder of an item is in its [`ItemOrgMeta`](#itemorgmeta). **Tags are plain
  strings in this meta** (there is no tag table); renaming a tag rewrites the metas of the affected items.
  Other vault members see nothing of it, and the item's own revision does not
  change. `PUT
/items/:id/meta` without `If-Match` creates the row (only while none exists),
  with `If-Match` it replaces it.

## Sync

`GET /api/v1/sync` returns everything the user can see in one answer:
`{ image, vaults, items, folders, metas, orgMetas, shared, orgs }` (`orgs` and the
extra vault fields: [Organisations (2a)](#organisations-2a); `orgMetas`:
[`ItemOrgMeta`](#itemorgmeta); `shared`:
[Files, Send, sharing and emergency access (6)](#files-send-sharing-and-emergency-access-6)). There is no delta sync in 1b
(`?since=` comes with the desktop app); the web app keeps nothing offline.

- `vaults[]`: `{ id, name, icon, folders, foldersRevision, keyVersion, revision,
role, grant: { envelope, keyVersion }, travelSafe, approvalRequired }`.
  `folders` is the sealed [folder tree](#folders-of-a-vault) or `null`. Notice a
  new tree by `foldersRevision`, not by `revision`; a rotation re-seals it at the
  same `foldersRevision` under a new `keyVersion`.
- `items[]`: the item row (`data` and `itemKey` are `null` for a tombstone)
  with its `attachments` (phase 6, [Attachment routes](#attachment-routes)).
- `folders[]`: `{ id, parentId, name, revision, deletedAt }`, the caller's
  [former personal folders](#the-former-personal-folders).
- `metas[]`: `{ itemId, data, revision }`.

**Revisions.** They start at 1 and count up with every change. Every change
needs `If-Match: "<revision>"` (the meta `PUT` for a first write needs none).

- Header missing: `428 S-PR`.
- Revision stale: `409 S-CF` with `{ code, current }`; `current` has the shape
  of the entry in the sync answer (or `null` if it is gone), so the client can
  merge without another round trip.
- Answers to a change carry `ETag: "<revision>"` and `{ revision }`.

Two concurrent writers therefore never overwrite each other silently: the
second one gets `409`, merges (below) and saves again with the new revision.
A client that reads a **stale or withheld** state is not told; see
[Known limitations](#known-limitations).

## Merging

On `409 S-CF` the client has three states: `base` (what it opened), `mine`
(its edit) and `theirs` (`current`, decrypted). Core `merge(base, mine, theirs)`
works on `title`, `type`, sections (by id) and fields (by id):

- One side changes, the other does not: the change stands.
- Both change the same thing differently: `mine` wins and its id is listed in
  `conflicts`; the state of `theirs` stays reachable in the item history. Both
  sides adding the same field id with different content counts as the same
  case (mine + a conflict).
- One side deletes, the other changes: the change stays.
- Order: `theirs`, then the new fields of `mine`. The result never has a
  duplicate field id; a field moved by one side appears once (at the position
  of `theirs` if `theirs` moved it, otherwise `mine`'s).
- Unknown keys and unknown field types are carried through.

The client saves the merged item with the revision of `theirs` and tells the
user about `conflicts`.

## The flows

"Core" below means the functions in `crates/core/src/account`.

### Register

1. `GET /api/v1/instance` → `registration`: `setup` (no account yet; the first
   account becomes the instance admin), `invite` (needs an invitation) or
   `open`; `mail`: whether the server can send mail.
2. `POST /api/auth/sign-up/email` with `{ email, password, name, inviteToken? }`
   (`password` is the _login_ password; the web app sends the email as `name`).
   `inviteToken` is the `invite` query parameter of the link
   `<PUBLIC_URL>/register?invite=<token>`. Without mail configured the account
   is signed in at once (cookie). With mail no session is opened: the answer has
   `token: null`, the server mails a link that lands on
   `<PUBLIC_URL>/login?verified=1`, and `POST /api/auth/sign-in/email` answers
   `403 EMAIL_NOT_VERIFIED` until the link has been used.
3. Continue with "Create keys".

The invitation link comes from an admin: `POST /api/v1/admin/invites`. The
token is shown only in that answer.

### Create keys (first start after registration)

1. `GET /api/v1/keys/me`: `404 K-NF` means this account has no keys yet.
2. Check the master password (strength, see above). Core `setup(user_id,
key_id = 1, master_password)` generates the X25519 key pair, the password
   wrap (kind `password`) and eight recovery codes with their wraps (kind
   `recovery_code`).
3. `POST /api/v1/keys/me` with `{ publicKey, password, recovery[8] }` (the
   wire format is below). `201`; `409 K-EX` if keys exist already (another
   tab or device was first: do not show a second set of codes, go to unlock).
4. Show the eight codes **once**; continue only after the user confirms they
   are stored. They cannot be shown again, only replaced.

### Unlock

1. `GET /api/v1/keys/me` → `keyId`, `publicKey`, `wraps`.
2. Take the wrap with `type: "password"`. Core `unlock(user_id, key_id,
password, secret, wrap, public_key)`: check the KDF parameters, derive, open
   with AAD `user-key/v1`, require 32 bytes, and **compare the public key
   derived from the opened key with the `publicKey` the server sent**.
3. Errors: `Decrypt` = wrong master password. `KeyMismatch` and `KdfParams` =
   the server's answer does not fit: do not offer a retry, warn that stored
   data may have been tampered with.
4. The data key: `dataKeyWrap` opened with the private key (core
   `unwrap_user_data_key`, AAD `user-data-key/v1` with `keyId`), or derived
   when it is `null`. With a `sealed` key, data the active key does not open
   is locked, not tampered with: see
   [Unlock with a sealed key](#unlock-with-a-sealed-key).

### Recover (master password forgotten)

1. Sign in with the login password, `GET /api/v1/keys/me`.
2. Normalize the code; pick the wraps of `type: "recovery_code"` with
   `usedAt == null`, the one whose `label` equals the code's label first. Try
   them in that order; a `Decrypt` failure moves on, any other error stops.
   None opens → "code does not fit or was used".
3. With the opened private key build a new password wrap for the new master
   password (core `wrap_private_key`, same `user_id`/`key_id`, fresh salt and
   nonce).
4. Pass the [proof of possession](#proof-of-possession) with the opened key
   (challenge, tag, `POST .../proof`), then `PUT /api/v1/keys/me/password`.
   Needs a **fresh session** (`403 A-RA` if the sign-in is older than 10
   minutes): ask for the login password, sign in again, retry. Signing in
   again creates a **new session**, and the proof belongs to the session: after
   `A-RA` the client repeats the proof before the retry (`403 K-PR` otherwise).
5. `POST /api/v1/keys/me/recovery/<id>/used` (same session, proof as above)
   marks the code as spent (`id` is
   the wrap's `id`). The key is open at this point even if this call fails
   (the code may then still work once more; tell the user to create new
   codes soon).

Without a working code the way back is an org with account recovery on:
[Recover through an org](#recover-through-an-org-member) (2c).

### Change master password

Unlocked client, fresh session. Wrap the private key under the new password
as in step 3 above, pass the proof of possession and `PUT
/api/v1/keys/me/password`. If the answer is `403 A-RA`, ask for the login
password and sign in again: that is a new session, so the proof is repeated
before the retry. The recovery wraps stay valid.

### Regenerate recovery codes

Unlocked client, fresh session. Core `new_recovery_codes(user_id, key_id,
private_key)`; pass the proof of possession, then `PUT
/api/v1/keys/me/recovery` with the eight new wraps (the old ones are deleted in
the same transaction). After `403 A-RA` and a new sign-in the proof is
repeated (new session). Show the new codes once.

### Lock

Drop the private key from memory (zeroize) and free every key handle. The web
app does it on the Lock button, on sign-out, on idle (default 15 minutes, 1 to
240 configurable) and when the tab was hidden longer than that. Lock always
wins: no decrypted item, draft or dialog stays in the store or the DOM, an open
editor is dropped without asking about unsaved edits.

**Reload of the web app** (`apps/web/src/lib/handover.ts`,
`apps/web/public/handover.js`): while the vault is open, the page keeps a copy
of the account key's bytes outside WASM. When it goes away (`pagehide`), it
posts them to a service worker of the same origin, which holds them in memory
for at most 10 seconds and gives them out once. The next page of the same tab
asks for them with a random name from `sessionStorage`, checks the key against
the account's public key, proves possession and starts a new idle time.

- The key is never written to storage by the app; only the random name is.
- A locked or signed-out page hands over nothing. A page the browser brings
  back from its back/forward cache loads again without handing its key over, so
  a lock in a later page of the tab holds.
- For those 10 seconds the vault can be opened without the master password by
  reopening the closed tab in the same browser profile, as long as its session
  is valid. A new tab does not have the name.
- Without service workers (some private windows, plain `http` other than
  localhost), or when the browser ends the worker early, the page starts locked.
- The desktop app and the browser extension do not use it.

## Two-factor sign-in (1c)

Provided by better-auth (`twoFactor` and `@better-auth/passkey` plugins); the
login password stays the first step. The vault is not affected: the master
password still unlocks it, a second factor protects only the server login.

- **TOTP**: SHA-1, 6 digits, 30 seconds, plus **10 backup codes** (each works
  once). Turning it on and off needs the **login password** (not the master
  password). The secret is shown once as `otpauth://` URI (QR code) and as text;
  the account has TOTP only after a first valid code. The server rejects
  `trustDevice` (`400`) on both verify routes: no "remember this device".
  New backup codes (`POST /api/auth/two-factor/generate-backup-codes`) and
  turning TOTP off (`POST /api/auth/two-factor/disable`) also need a session
  of at most **10 minutes** (else `403 A-RA`). `POST
/api/auth/change-password` and `POST /api/auth/two-factor/get-totp-uri` are
  refused with `403 A-OFF`: with the password alone they would hand out a new
  fresh session or the TOTP secret.
- **Sign-in with TOTP**: `POST /api/auth/sign-in/email` answers
  `{ twoFactorRedirect: true }` and sets a short-lived cookie instead of a
  session; then `POST /api/auth/two-factor/verify-totp` `{ code }` or
  `verify-backup-code` `{ code }` opens the session. Verifying is limited to
  **5 per minute and account** (in memory, per process, whatever the address)
  and, from better-auth, to 5 per minute and address and route: `429`.
- **Passkey sign-in** is a sign-in of its own, not a step after the password:
  a passkey with user verification (`userVerification: required`) is
  multi-factor already and counts as a second factor. Relying party id is the
  hostname of `PUBLIC_URL`, the expected origin `new URL(PUBLIC_URL).origin`.
  Registering a passkey needs a session of at most **10 minutes** (else `403
A-RA`, like the other sensitive changes) and rejects `createSession`.
- **Passkey-only accounts** (at least one passkey, no TOTP) must sign in with
  a passkey: `POST /api/auth/sign-in/email` with the right password answers
  `403 A-PK`, opens no session and clears the session cookie (so a client
  that used it for a fresh session is signed out afterwards and signs in with
  the passkey instead). The web app shows "This account signs in with a
  passkey" and offers the passkey button; its fresh-session step offers
  "Confirm with a passkey" and switches to it on `A-PK`. A user who lost the
  passkey gets back in through the admin reset or the emergency script below,
  then signs in with the password.
- **Required 2FA** (`require-2fa`, set by the instance admin, visible as
  `require2fa` in `GET /api/v1/instance`): an account without TOTP and
  without passkey gets `403 A-2FA` on every `/api/v1` route except `GET
/api/v1/instance`. `/api/auth/*` stays reachable, so the account can set a
  factor up. The web app sends such an account to `/two-factor-setup`, even
  before the master password is set. Two guards keep the admin from locking
  himself out: `409 A-2FS` when an admin without his own second factor turns
  the setting on, and `403 A-2FL` when the last factor of an account (last
  passkey, or TOTP without a passkey) would be removed while the setting is on.
- **Admin reset**: `POST /api/v1/admin/users/:id/reset-2fa` (instance admin,
  fresh session, `A-RA` otherwise; `400 V-IP` on the admin's own id, `404 NF`
  for an unknown id) removes TOTP, backup codes and passkeys of the account
  and **ends all its sessions** (a lost device may still be signed in); `204`.
  With SMTP configured the account gets a mail. The master password and the
  data are not touched.
- **Emergency script** for an admin who is locked out: in the production image
  (`WORKDIR /app`) run `node apps/server/dist/scripts/reset-2fa.js <email>`.
  It does the same as the admin reset, prints one line and exits `1` for an
  unknown email.

## Vault health (1c)

Computed in the client from the decrypted items; the server stores nothing
about it. The web app runs it when the report is opened and keeps the result
in memory only: it is dropped when the vault locks, and a running check stops
at the lock.

- **Which values**: the leak check covers every non-empty `concealed` field
  except the card template's number, CVV and PIN (they would always be
  "leaked"). **Weak** (zxcvbn score below 3, or shorter than 8 characters) and
  **reused** (same value in two or more items, compared in memory) apply only
  to fields with `role: "password"`.
- **What leaves the client**: only the first 5 hex characters of the SHA-1
  (NFC-normalized password) go to `GET /api/v1/breach/range/:prefix`. The
  suffix is compared locally with the returned range (core `breach_query`,
  `breach_count`). Never a password, never the full hash.
- **Requests**: at most 4 concurrent, one request per distinct prefix. On `429
RL` a prefix is retried after 2, 4 and 8 seconds, then reported as
  `unchecked`. Any other error (`B-UP`, `B-NF`, network) is `unchecked` for
  that prefix, which is not "safe". `B-OFF` (`HIBP_MODE=off`) disables the
  leak part and the report says so; weak and reused still work.

### Reminders and 2FA hints

All computed in the client; the server sees none of it.

- **Expiring** (`findExpiring`): a card's `monthYear` (valid through the end
  of that month), a `validUntil` date (through that day, UTC) and the
  certificate on an `sshKey` field (`validBefore` from core `ssh_certificate`;
  a certificate for another key, a host certificate or one without an end is
  left out). Listed from 30 days before; passed dates are listed as expired.
- **Not edited in a long time** (`findStale`): items with a password field
  last saved (`editedAt`, any field: an edit of the title also resets it, so
  this is not the exact age of the password) more than the vault's period ago.
  The period (off, 90, 180 or 365 days) is stored per vault in `localStorage` on
  the device (`wirevault:staleDays:<vault id>`), not synced. Default off.
- **Desktop notification**: once per local day and account, after unlock when
  the items are loaded (`reminders.ts`, Rust command `notify`). The text has
  counts only, never titles or values. Nothing to report: no notification.
- **2FA hint**: login items without a TOTP field whose URL's registrable
  domain is in the list of `GET /api/v1/twofactor-directory` (the whole list
  in one request, `{ domains: string[] }`, ETag, `private, max-age=86400`).
  The server loads `https://api.2fa.directory/v3/totp.json` once a day (10 s
  timeout, 5 MiB cap, redirects refused), keeps the last good copy and logs a
  failure once; after a failed load it retries after 5 min, 15 min, then
  hourly.
  `TWOFACTOR_DIRECTORY=off` or no internet: the list stays empty and the hint
  does not show.

## Export format v1 (1c)

The encrypted export is one JSON file, `wirevault-export-<date>.wvx.json`:

```json
{
	"format": "wirevault-export",
	"version": 1,
	"kdf": {
		"alg": "argon2id",
		"m": 65536,
		"t": 3,
		"p": 1,
		"salt": "<base64url, no padding, 16 bytes>"
	},
	"payload": "wv1.xc20p.<nonce>.<ciphertext>"
}
```

- Key: Argon2id over the export password (NFC-normalized, see
  [KDF](#kdf-and-its-bounds)) and `salt`. On opening, `m`, `t` and `p` are
  checked against the **same bounds as for the account wraps** before Argon2
  runs (`KDF_PARAMS`). `format`, `version` and `alg` must match exactly, else
  `EXPORT_INVALID`.
- `payload` is an [envelope](#envelope-symmetric-wv1xc20pnonceciphertext) of the
  UTF-8 JSON below. AAD: domain `wirevault/export/v1`, one field, the file's
  `version` as u32 big-endian. A wrong password is `Decrypt` (`DECRYPT_FAILED`
  in the web app).
- The web app asks for an export password of at least 12 characters and zxcvbn
  score 3 (email and name count as guessable), entered twice. The file is read
  on this device only.

Payload (camelCase; `item` is an [item v1](#items-format-v1); the export
holds **everything**, including trash and history):

```json
{
	"exportedAt": "2026-12-09T10:00:00.000Z",
	"folders": [{ "id": "<uuid>", "parentId": "<uuid>|null", "name": "Work" }],
	"items": [
		{
			"item": { "...": "item v1" },
			"folderId": "<uuid>|null",
			"tags": ["tag"],
			"favorite": false,
			"trashed": false,
			"createdAt": "<ISO 8601>",
			"updatedAt": "<ISO 8601>",
			"history": [
				{ "item": { "...": "item v1" }, "createdAt": "<ISO 8601>" }
			]
		}
	]
}
```

**Folders in the file:** all folders of the chosen vaults, also empty ones, each
with a new id (two vaults can hold the same one). The file does not say which
vault a folder or item came from. An item without a folder in its vault keeps its
[former personal folder](#the-former-personal-folders) while that is not
converted; of those folders only the ones in use and their parents are written.
Folders more than 100 levels deep are folded into the 100th, else the file would
not open again. If a vault's folders cannot be read, its items are exported
without a folder and the web app says so. **Collections are not in the file**,
so the sorting of items from shared vaults that went into personal collections
is not either.

Every item, also those in `history`, must be a valid item v1 (`EXPORT_INVALID`
otherwise). A foreign integer above 2^53 in the `extra` keys of an item makes
the call fail (`EXPORT_INVALID` on opening, `IMPORT_FORMAT` through the import
entry point), not silently round. Import always creates **new ids and new item
keys** (also for the own export), so the same file can be imported into any
account, and twice.

**With attachments (6)** the export is a ZIP container,
`wirevault-export-<date>.wvx.zip`, of stored (uncompressed) entries, no
ZIP64 (at most 4 GiB, else `EXPORT_TOO_LARGE`):

- `export.wvx.json`: the export file above. Each item may carry
  `"attachments": [{ "id": "<uuid>", "name": "…", "size": <plaintext bytes>,
"mime": "…" }]` (absent when it has none, so a file without attachments is
  unchanged).
- `attachments/<id>`: that attachment's file as a [block
  stream](#sealed-files-blocks), kind `attachment`, object id `<id>`, under
  the **export key** itself (the Argon2id key of the payload; the AAD
  domains `export` and `file-block` keep the two uses apart). The ids are new
  for the export, never the server's.
- Core: `export_key` / `seal_export_with_key`, `open_export_key` /
  `open_export_with_key`, `import::import_export_with_key`; `core-wasm`
  `newExportKey`, `sealExportWithKey`, `openExportKey`,
  `importExportWithKey`, all in the import worker, whose handle feeds
  `FileBlockWriter` / `FileBlockReader`. Vector:
  `crates/core/tests/vectors/export-attachment.json`
  (`scripts/vectors/export-attachment.mjs`).
- The import reads the entries lazily from the file, creates the items, then
  uploads each attachment as a new one (new id and file key); one that fails
  (too large for this server, quota, damaged) is a warning
  `ATTACHMENT_NOT_IMPORTED`, the item stays. Entries are not trusted: a
  compressed, encrypted or ZIP64 entry, a name twice or an entry outside the
  file is `IMPORT_FORMAT`; CRCs are not checked (the content is
  authenticated).

**CSV export** never contains attachments. It is the Bitwarden
layout, **unencrypted**, `\r\n` line ends:
`folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp`.
Logins become `login`, every other type `note`. Trash and history are left
out. Fields without a column go to `fields` as `label: value` lines; a value
with a newline or `: ` (or a label with a newline) becomes a `label:\nvalue`
block in `notes`. A value that starts with `=`, `+`, `-` or `@` is **not**
altered (that would corrupt passwords), so a spreadsheet may read it as a
formula. The folder column is the `/`-joined path: a folder name that contains
`/` is ambiguous on re-import. The web app shows a warning and asks for
confirmation first.

## Import (1c)

Everything runs in the client (core-wasm `detectImport`, `importFile`); the
server only receives sealed items through the
[import route](#import-and-history-routes).

| Format                         | Detected by                                         | Notes                                                                                     |
| ------------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| WireVault export               | `format: "wirevault-export"`                        | needs the export password; trash, history, folders, tags, favorites come back             |
| Bitwarden JSON                 | top-level `items` / `folders`                       | `passwordProtected` files need the password                                               |
| Bitwarden CSV                  | the Bitwarden header                                | columns as in the CSV export                                                              |
| Chrome / Edge CSV, Firefox CSV | `name,url,username,password,note` / Firefox columns | logins only                                                                               |
| Any other CSV                  | none of the above                                   | the client maps columns: title, username, password, URL, one-time password, notes, folder |
| 1Password 1PUX                 | a ZIP with `export.data`                            | vaults become folders; files become attachments                                           |
| KeePass KDBX 4                 | the KeePass signature, version 4                    | needs the password and/or key file (`keyFile`); KDBX 3 and older: `IMPORT_UNSUPPORTED`    |

`;` separates the columns when the header line has more of them than commas;
a UTF-8 BOM is stripped. UTF-16 gives `IMPORT_ENCODING`; other binary files
`IMPORT_FORMAT`.

**Bitwarden JSON mapping**: type 1 login (username, password, TOTP, the first
URI as `url`, further URIs as `URL 2`, `URL 3` …), 2 note, 3 card (holder,
number, code as `cvv`, expiry as `YYYY-MM`, brand as extra field), 4 identity
(name, email, phone, company, address; title, middle name, username, SSN,
passport and license number as extra fields), 5 SSH key (read and normalized
like an SSH import). Other types are skipped (`TYPE_UNSUPPORTED`). Custom
fields: type 0 text, 1 concealed, 2 boolean, 3 linked (skipped,
`LINKED_FIELD`); values are kept as the exact text of the file (numbers also
above 2^53, booleans as `true`/`false`). A password history becomes the
section "Password history"; FIDO2 credentials are not imported
(`PASSKEY_NOT_IMPORTED`). Folders: Bitwarden folder names with `/` become
nested folders; favorites are kept. In **Bitwarden CSV** the `login_uri` is
split on `,` and newlines, so a URL that itself contains `,` is split; the
`fields` column is split at the last `: ` of each line. Imported labels
("Password history", "URL 2", "Brand" …) are fixed English text.

**Protected Bitwarden JSON** (`passwordProtected`, `encKeyValidation`): the
key comes from the password with PBKDF2-SHA256 (**5000 to 10 000 000**
iterations) or Argon2id (salt = SHA-256 of the salt string; memory in MiB
16 to 1024, iterations 2 to 10, parallelism 1 to 16); outside these bounds the
file is refused (`KDF_PARAMS`). The MAC is verified **before** anything is
decrypted; a wrong password or damaged file is `DECRYPT_FAILED`.
Account-restricted exports (`encrypted: true` without a password) are not
supported (`IMPORT_UNSUPPORTED`).

**1PUX mapping** (categories): login and password → login (username and
password fields, all URLs, the first one-time password), credit card → card,
identity → identity, software license → license, database → database,
wireless router → wifi (security as `WPA`, `WEP` or `nopass`), server →
server, API credential → API credential, SSH key → SSH key; notes, documents
and every other category become notes. Section fields that fill no template
field become custom fields in a section of the same title; dates and month
fields become `YYYY-MM-DD` / `YYYY-MM`. Tags, favorites, creation time and the
password history are kept; archived items come back trashed; passkeys are not
(`PASSKEY_NOT_IMPORTED`).

**KDBX 4**: AES-256 or ChaCha20, KDF Argon2d, Argon2id or AES-KDF; a key file
is read as KeePass does (XML v1/v2, 32 bytes, 64 hex digits, else its
SHA-256). An empty password counts as no password (as in KeePassXC), so a
KeePass 2 database with an empty master password plus a key file opens with
the key file alone. Argon2 memory above 1 GiB, iterations above 1000,
parallelism above 64, memory × iterations above 16 GiB (e.g. 1 GiB × 16,
64 MiB × 256) or more than 100 000 000 AES-KDF rounds give `KDF_PARAMS`; at
these bounds the KDF alone takes minutes in the worker. A wrong password or key
file is `DECRYPT_FAILED` (header HMAC); a damaged or truncated file is
`IMPORT_FORMAT`. Groups below the root group become folders, entries in the
recycle bin come back trashed, `otp` becomes the one-time password, other
strings become custom fields (protected ones concealed), history entries and
KeePassXC passkeys (`PASSKEY_NOT_IMPORTED`) are not imported.

**Attachments (1PUX, KDBX).** Each item lists `files` (`name`, `mime` =
`application/octet-stream`, `data` as bytes) for the client to upload as
attachments. A file above `maxAttachmentBytes` (at most 100 MB), or one that
would take the unpacked total past 200 MiB, is left out
(`ATTACHMENT_TOO_LARGE`); one the file only names is `ATTACHMENT_MISSING`. These
files come out of the parse as bytes, so the import holds them in memory until
the client has uploaded them (they are not streamed): at most the 200 MiB above
in one import, plus the file itself (50 MiB). A WireVault archive is different:
its files are opened and uploaded one at a time.

**Limits.** Exceeding one fails the whole file with `IMPORT_TOO_LARGE`: file
64 MiB, 50 000 items, rows or folders, 1000 columns in one CSV record,
2 000 000 cells in one CSV, 2 000 000 nodes in a Bitwarden or 1PUX JSON, folder
depth 100. 1PUX and KDBX files: 50 MiB; unpacked 200 MiB (`export.data` or the
KDBX payload; the attachments handed out count against the same 200 MiB with the
document, see above); a ZIP with more than 100 016 entries. Folder names are cut
to 200 characters and a path to 1000 (`FOLDER_TRUNCATED`); values are cut to 65
536 characters, titles to 1000 (`FIELD_TRUNCATED`).

**Warnings.** The result carries a list of `{ code, rowOrIndex, detail }`: the
physical 1-based start line of the record for CSV (quoted newlines counted,
the header is line 1), the 1-based position for JSON. Codes: `SKIPPED_EMPTY`,
`LINKED_FIELD`, `PASSKEY_NOT_IMPORTED`, `SSH_KEY_INVALID` (the text is kept),
`FIELD_TRUNCATED`, `FIELD_INVALID`, `FOLDER_TRUNCATED`, `ITEM_TOO_LARGE` and
`ITEM_INVALID` (that entry is skipped, the rest imports), `TYPE_UNSUPPORTED`,
`HISTORY_TRUNCATED`, `ATTACHMENT_TOO_LARGE`, `ATTACHMENT_MISSING`. Error codes
of the call: `IMPORT_FORMAT` (also with the line for CSV), `IMPORT_ENCODING`,
`IMPORT_UNSUPPORTED`, `IMPORT_TOO_LARGE`, `KDF_PARAMS`, `KDF_FAILED`,
`DECRYPT_FAILED`, `EXPORT_INVALID`.

**Folders.** The import makes the folders in the **target vault**, from their
name paths, not from ids, in one change of its
[folder tree](#folders-of-a-vault) before it saves any item. A folder of the
vault with exactly the same path is used again. Re-importing an own WireVault
export therefore turns a folder name that contains `/` into nested folders,
merges folders of the same path (also those of two exported vaults) and trims
blank space around names (an empty name level is dropped). What does not fit into
the vault (more than 1000 folders with those already there, deeper than 20
levels) falls back to the nearest folder above that exists, with the warning
`FOLDER_TRUNCATED`. No item is lost. If the folders cannot be saved, the import
stops and nothing is imported. The folder goes with each item as `orgMeta`.

**Saving.** The client seals each item with a fresh item key and sends batches
of at most 100 items and 6 MiB to the import route. A batch is one
transaction (all or nothing); the import as a whole is not. A stopped import
(error, closed tab, lock) leaves the saved batches in the vault, and importing
the same file again **adds them a second time**. There is no duplicate
detection (the web app only warns when the vault is not empty). An item larger
than 8 MiB with its history loses its **oldest** versions (`HISTORY_TRUNCATED`).

## SSH export (1c)

`exportSshKey(privateOpenssh, format, passphrase?, comment)` turns the
stored (unencrypted) OpenSSH key into a file. An empty passphrase means
unencrypted.

| Format            | Passphrase protection                                       | Comment              |
| ----------------- | ----------------------------------------------------------- | -------------------- |
| OpenSSH           | bcrypt-pbkdf, 16 rounds, `aes256-ctr`                       | kept                 |
| PKCS#8 (PEM)      | PBES2: scrypt (log2 N 14, r 8, p 1) and AES-256-CBC         | none                 |
| PKCS#1 (PEM, RSA) | traditional `DEK-Info: AES-256-CBC`                         | none                 |
| PuTTY PPK v3      | Argon2id (m 8192 KiB, t 21, p 1), AES-256-CBC, HMAC-SHA-256 | kept, CR/LF to space |

scrypt uses log2 N 14, not 17: OpenSSL caps PBE-scrypt at 32 MiB. All four
formats were checked against `ssh-keygen`, `openssl` and `puttygen` (the PPK by
a signature check), and every file can be read back by the SSH import, so the
cost parameters stay within its caps. The web app exports the public key as a
`.pub` file without any passphrase.

## Import and history routes (1c)

See the table in [Vaults, items, folders, sync](#vaults-items-folders-sync).

- `POST /api/v1/vaults/:id/items/import` takes `{ items: [...] }`, at most 100
  entries (body limit 8 MiB). An entry is `{ id, itemKey, itemKeyVersion,
vaultKeyVersion, schemaVersion, data, trashed?, meta?, orgMeta?, history? }`; `history`
  is up to 100 `{ data, schemaVersion, itemKeyVersion }` (oldest first), `meta`
  the sealed per-user meta (tags, favorite; at most 4096 characters), `orgMeta`
  `{ data, itemKeyVersion }` the sealed [`ItemOrgMeta`](#itemorgmeta) with the
  folder (`400 V-IP` for another key version than the entry's, `400 IOM-ORG` in
  a data vault).
  The revision becomes the number of history entries plus one. All entries are
  written in **one transaction**: `409 IT-EX` if one id exists, `404 VA-NF`,
  `403 A-NATR`; `201 { imported }`. Needs write access to the vault.
- `GET /api/v1/vaults/:id/history?after=<id>&limit=<1..500>` returns
  `{ entries: [{ id, itemId, revision, itemKeyVersion, schemaVersion, data,
createdAt }], next }` for the history of the vault's live items, ordered by
  the history row id (stable, not chronological: group by item, sort by
  revision). `next` is the cursor for `after`, `null` at the end. It pages by
  id and is **not a snapshot**: rows written during the paging may or may not
  show up.

## Organisations (2a)

An organisation (org) groups accounts that share vaults. 2a has owners, admins
and members, org vaults with a grant per member, and a policy (D36) that lets
owners and admins see every org vault. Team keys, rotation and recovery
through the org key come later (2b, 2c). The server is the better-auth
`organization` plugin plus the routes below; the cryptography is in
`crates/core/src/crypto/org.rs` and reaches the web app through
`core-wasm` (`newKeyPair`, `wrapMembershipKey`, `unwrapMembershipKey`,
`wrapOrgKey`, `unwrapOrgKey`, `fingerprint`). Private keys stay in handles.

### Key chain

```
account private key ──▶ opens the membership key   (one per member and org)
membership key      ──▶ opens vault keys of the vaults granted to that member
membership key      ──▶ opens the org key           (owners and admins only)
org key             ──▶ opens vault keys of the vaults granted to the org (D36 on)
```

- The **membership key** is an X25519 key pair made by the member's client.
  The public half is stored in the clear, the private half is wrapped to the
  member's own public key (`MembershipKey.privateWrap`). Nobody else can open
  it, so a vault key wrapped to a membership key is for that member only.
- The **org key** is an X25519 key pair made by the first owner or admin's
  client (`keyId` 1). The public half is stored in the clear. The private half
  is stored once per owner or admin as an **`OrgKeyGrant`**: wrapped to that
  member's membership key.
- An org vault has `ownerOrgId` set. Its vault key is wrapped to the creator's
  membership key (a member grant, role `manage`) and, with D36 on, also to the
  org key (the org grant, role `manage`, `granteeType 'org'`).
- Vault keys, items and names inside an org vault are exactly those of a
  private vault ([Vaults and grants](#vaults-and-grants)).

### AAD domains

Same encoding as [AAD domains](#aad-domains).

| Domain                        | Fields                                | Used for                                                               |
| ----------------------------- | ------------------------------------- | ---------------------------------------------------------------------- |
| `wirevault/membership-key/v1` | `user_id`, `org_id`, `key_id` (u32)   | the membership private key, wrapped to the account key                 |
| `wirevault/org-key/v1`        | `org_id`, `key_id` (u32), `member_id` | the org private key, wrapped to one member's membership key            |
| `wirevault/vault-key/v1`      | `vault_id`, `vault_key_version` (u32) | unchanged: also the wrap of a vault key to a membership or the org key |

2c adds `wirevault/membership-recovery/v1` (the membership key wrapped to
the org key) and `wirevault/user-data-key/v1`: see
[Account recovery and key changes (2c)](#aad-domains-3).

### Fingerprint

`fingerprint(public)` is the first 16 bytes of
`SHA-256("wirevault/fingerprint/v1" || 0x00 || public key)`, as 8 lower-case
hex groups of 4 separated by spaces (`ab12 cd34 ...`). It is shown for the org
key (join page, settings) and for the membership key of every member, so two
people can compare it on the phone. A client compares it with a key it
**opened**, not with what the server states: the web app opens the membership
and org key with the private half and checks that its public key equals the one
the sync names (on a mismatch the org's vaults stay hidden). This check only
shows that the private and public half belong together, not who made the pair:
see [Known limitations](#organisations-2a-1).

### Roles and paths

Org roles: `owner`, `admin`, `member` (an invitation names exactly one of
`admin` or `member`; a role value is never a list). Owners and admins are
**managers**.

| Role   | Can                                                                                                                     |
| ------ | ----------------------------------------------------------------------------------------------------------------------- |
| owner  | everything below; delete the org; promote and demote admins; the last owner cannot leave or be removed                  |
| admin  | invite, remove members (not owners), change member roles, create org keys, grant vaults, switch D36, read the audit log |
| member | see the member list, create org vaults, leave                                                                           |

A vault can be reached through three **paths**; the sync returns one entry per
vault (the best path: highest role, then newest key version, then `user`, then
`member`, then `org`) with `via` set to the path:

- `user`: a private vault, grant wrapped to the account key.
- `member`: a grant for the member's membership key.
- `org`: the org grant, only for a manager who holds an `OrgKeyGrant` of the
  current `keyId` while D36 (`adminsSeeAllVaults`) is on.

No access at all is `404 VA-NF` (also for a removed member with an open
session); too weak a role is `403 A-NATR`. Only org vaults can be shared; a
private vault stays private. Grants go to members, never to a user id.

### Sync fields

`GET /api/v1/sync` adds `orgs[]` and three fields per vault:

```ts
type VaultDto = {
	/* as before */ orgId: string | null;
	via: 'user' | 'member' | 'org';
	keyStale: boolean;
};
type OrgDto = {
	id: string;
	name: string;
	slug: string;
	role: 'owner' | 'admin' | 'member';
	policy: { adminsSeeAllVaults: boolean }; // true while there are no org keys yet
	orgKey: null | {
		keyId: number;
		publicKey: string; // base64
		stale: boolean;
		grant: null | { envelope: string }; // managers holding an OrgKeyGrant of keyId
	};
	membership: {
		memberId: string;
		key: null | { keyId: number; publicKey: string; privateWrap: string };
	};
	pendingKeyRequests: number; // managers: all open requests of the org; members: 0
};
```

A client opens `grant.envelope` of a vault with the key that matches `via`.
Without that key (for example a manager still waiting for the org key) the
vault is **hidden**, not reported as unreadable.

### Joining

1. A manager invites an email address: better-auth `organization/invite-member`
   (`role` `admin` or `member`; 10 per minute). The invitation is valid for 7
   days. With SMTP the server mails the link; without it
   (`GET /api/v1/instance` says `mail: false`) the web app shows the link. The
   invitation id in `/invite/org/<id>` is a bearer secret.
2. The join page reads the public `GET /api/v1/org-invitations/:id` (no session,
   30 per minute and address): `{ orgName, role, email, expiresAt, orgKey }`
   (`orgKey` is `null` or `{ keyId, publicKey }`). It shows the org name, the
   role, the org key fingerprint and the locked email address.
3. Without an account the invitee registers: sign-up with `orgInvitationId` is
   allowed under `REGISTRATION=invite` for exactly the invited address
   (`403 I-EM` for another, `403 I-IV` for an unknown, used, withdrawn or
   expired invitation). The invitation is **not** used up by the sign-up. After
   the keys are set up the web app returns to the join page (`?to=`, local
   paths only).
4. The unlocked client accepts: `organization/accept-invitation`. The next sync
   shows the org; the client creates the **membership key**
   (`PUT /api/v1/orgs/:orgId/membership-key`).
5. Owners and admins get the org key through a `KeyRequest` (below).

Required two-factor applies to every `/api/auth/organization/*` call
(`403 A-2FA`).

### KeyRequests

A `KeyRequest` is a task for an online client that holds a key. The server
writes it, an unlocked manager's client fulfils it with a wrap the server
cannot make. `kind` is:

- `org_key`: a member became owner or admin (or created their membership key
  as one) and has no `OrgKeyGrant`. A manager with an `OrgKeyGrant` wraps the
  org key to the target's membership key.
- `vault_org`: D36 was switched on while an org vault has no org grant. A
  member with a `manage` grant (or a manager with the org key and an org grant)
  wraps the vault key to the org key.

`keyId` is the org key's `keyId` for both kinds. `memberId` and `vaultId`
are `''` where a kind does not use them (not `null`, so that the unique index
over kind, org, member, vault and key deduplicates). The web app answers open
requests after every sync (so on unlock), and every 5 minutes while unlocked,
at most 50 per pass. A client only fulfils what it can wrap with keys it has
opened; the rest stays for someone else.

### Lifecycle

- **First manager**: after `organization/create` the creator's client sends
  `PUT /api/v1/orgs/:orgId/keys` with the membership key (if missing), the org
  key and its own `OrgKeyGrant`. D36 is on by default.
- **Promotion** (`update-member-role` to `admin` or `owner`): an `org_key`
  request for that member. Until a manager fulfils it, the member is waiting.
- **Demotion** to `member`: the `OrgKeyGrant` is deleted. If one existed, the
  org key is marked `stale` ("Rotation empfohlen", audit `orgkey.revoke`).
  The only holder of the org key cannot be demoted while others stay in the
  org (`409 O-LK`): first another manager has to receive the org key.
- **Removal** and **leaving** (`remove-member`, `leave`; leave has its own
  path because the plugin runs no hooks for it): under the org lock the
  member's key requests, member grants, `OrgKeyGrant` and membership key are
  deleted. Vaults the member held a grant on get `keyStale`; if they held an
  `OrgKeyGrant`, the org key is `stale`. With D36 off, a removal that would
  leave a vault without a `manage` member is refused (`409 O-LM`, `vaultIds`).
  The only holder of the org key cannot leave or be removed while others stay
  (`409 O-LK`). After the plugin has deleted the member the cleanup runs once
  more, for what an open client of theirs created in between.
- **D36 off** deletes all org grants and `vault_org` requests (refused with
  `409 O-LM` if a vault would have no `manage` member); **on** creates
  `vault_org` requests. Changing it needs a fresh session (`A-RA`).
- **Deleting an org** needs it to hold no vaults (`409 O-VE`). Only the
  owner can.
- `keyStale` and `stale` mark "Rotation recommended"; the rotation is
  described in [Teams and rotation (2b)](#teams-and-rotation-2b).

### Audit log

Every change above writes an `AuditEvent` in the same transaction as the
change (except `org.create`, see [Known limitations](#known-limitations)).
Actions: `org.create`, `org.delete`, `org.keys.create`, `org.policy.update`,
`member.invite`, `member.invite.cancel`, `member.join`, `member.role.update`,
`member.remove`, `member.leave`, `member.key.create`, `orgkey.grant`,
`orgkey.revoke`, `vault.create`, `vault.delete`, `vault.grant`,
`vault.grant.update`, `vault.grant.revoke`, `keyrequest.fulfill`. Events carry
ids, roles and the address and user agent of the request, never a name,
email, envelope or private wrap. They have no foreign keys, so they outlive
the org. Owners and admins also get a mail when an org key is shared.

### Teams and rotation (2b)

A **team** is a named group of members of one org. A vault can be granted to a
team, and every member of the team who holds the team key reaches it. 2b also
adds the **rotation**: a new key for a vault, a team or the org after someone
who held the old key left. There are no team roles: owners and admins manage
teams (create, rename, delete, add and remove members) and the grants of
vaults they manage; any member of a team who holds the team key may confirm
the team key for others. The cryptography is in `crates/core/src/crypto/team.rs`
and `vault.rs` and reaches the web app through `core-wasm` (`wrapTeamKey`,
`unwrapTeamKey`, `sealVaultKeyLink`, `openVaultKeyLink`, `resealItemBlob`).

Teams live in the better-auth plugin tables (`Team`, `TeamMember`), but only
our routes change them: the plugin's changing endpoints (`create-team`,
`update-team`, `remove-team`, `add-team-member`, `remove-team-member`) and
`invite-member` with a `teamId` answer `403 A-OFF`. Team names are plaintext
at the server (see [Known limitations](#teams-and-rotation-2b-1)).

### Key chain

```
membership key ──▶ opens the team key           (one wrap per team member)
org key        ──▶ opens the team key           (managers, only while D36 is on)
team key       ──▶ opens vault keys of the vaults granted to the team
```

- The **team key** is an X25519 key pair made by the client of whoever creates
  the team (`keyId` 1). The public half is stored in the clear, the private
  half as a **`TeamKeyGrant`** per team member (wrapped to the member's
  membership key) and, while D36 is on, one more wrapped to the org key.
  A team key that goes stale is replaced by a rotation (`keyId` + 1).
- The team id is chosen by the client (UUIDv7, like vaults), because the team
  key's AAD binds it. A taken id answers `409 T-EX`.
- A vault grant to a team is the vault key wrapped to the team's **public
  key** (`granteeType 'team'`, `granteeId` the team id), AAD unchanged
  (`wirevault/vault-key/v1`).
- Every org has an **all-members team** (`kind 'all'`, shown as "All members"):
  every member is in it except the [provisioner](#provisioner-2c2), it cannot
  be changed (`409 T-ALL`). Its first key is made by the first owner or admin
  client that sees `key: null`.
- A wrap to the org key carries the `orgKeyId` it was made for (`vault_org`,
  `team_org` fulfilment, vault and team creation, rekey grants): a mismatch
  with the current org key is `409 RO-VER`. The AAD does not bind the org key
  id; the field is how the server tells a wrap to the old key from one to the
  new one.

### AAD domains

Same encoding as [AAD domains](#aad-domains).

| Domain                        | Fields                                                  | Used for                                                          |
| ----------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------- |
| `wirevault/team-key/v1`       | `team_id`, `key_id` (u32), `grantee_type`, `grantee_id` | the team private key, wrapped to a member (`member`) or the org   |
| `wirevault/vault-key-link/v1` | `vault_id`, `from_version` (u32), `to_version` (u32)    | the new vault key sealed under the old one (symmetric, see below) |
| `wirevault/vault-key/v1`      | `vault_id`, `vault_key_version` (u32)                   | unchanged: also the wrap of a vault key to a team key             |

`grantee_type` is `member` (`grantee_id` the member id) or `org` (the org id).
A key sealed under one domain opens as `Decrypt` under another.

### Access path `team`

The sync returns one entry per vault, the best path as in 2a, now with four
paths and `teamId` (the team whose key opens `grant`, `null` for the others):

- `team` counts for a vault when the caller is in the team, holds their own
  member wrap of the team's **current** `keyId`, and the vault belongs to the
  team's org.
- **Ranking:** highest role first, then the newest grant `keyVersion`, then
  `user`, `member`, `team`, `org`.

```ts
type VaultDto = {
	/* as in 2a */ via: 'user' | 'member' | 'team' | 'org';
	teamId: string | null;
	keyStale: boolean;
	exposedAt: string | null; // see "Exposure"
	rotating: null | {
		by: string | null; // user id of the rotating client
		heartbeatAt: string | null;
		link: string | null; // the vault key link (below)
		fromGrant: { envelope: string; keyVersion: number } | null;
	};
};
type TeamDto = {
	id: string;
	name: string;
	kind: 'custom' | 'all';
	isMember: boolean;
	key: null | {
		keyId: number;
		publicKey: string;
		stale: boolean;
		grant: null | { envelope: string }; // own wrap; members and managers only
		orgGrant: null | { envelope: string }; // managers with the org key, D36 on
	};
};
// OrgDto.teams: TeamDto[]; ItemDto.editedAt: string
```

A client opens a team key with its own member wrap (membership key) or with
the org wrap (org key) and checks that the public key of what it opened
equals the one the sync names; only then it opens vault keys with it. Without
that key the team's vaults are hidden.

A grant to a team is made by a `manage` client of the vault
(`POST /vaults/:id/grants` with `teamId`, wrap to the team's public key;
`409 T-NK` without a team key). A `PATCH` or `DELETE` of a grant applies to
the grantee's grants of every key version. Revoking a team grant marks the
vault stale and exposed. The "last manager" rule (`409 O-LM`) counts a team
grant with `manage` only while the team has a holder of its key.

### KeyRequests (team)

- `team_key`: a member was added to a team with a key (or created their
  membership key). Whoever holds a member wrap of the current team key and is a
  team member or a manager (or a manager with the org key while D36 is on)
  wraps the team key to the target's membership key. The request carries
  `team: { id, keyId, publicKey }` and
  `member: { memberId, userId, name, key }`. This is how a team member confirms
  without any manager being online.
- `team_org`: D36 was switched on and a team key has no org wrap. The same
  people fulfil it by wrapping the team key to the org key (`orgKeyId` in the
  body).

A client only fulfils what it can wrap with keys it opened through this org,
and **only if the members list shows the same `memberId`, `keyId` and
`publicKey` as the request** (D38): it wraps to the key of the list.
`keyId` of both kinds is the team key's id; `teamId` is `''` for the 2a kinds.

### Lifecycle

- **Add** a member: `POST /teams/:id/members`; a `team_key` request follows.
- **Remove** or **leave** (`DELETE /teams/:id/members/:memberId`; the member
  themselves or a manager): the member's wraps of that team are deleted, and
  if they held one the team key is `stale` and every vault granted to the team
  is `keyStale` and exposed. The only holder of the current team key cannot
  leave while others stay (`409 T-LK`, counting the org wrap only while D36 is
  on). The same check runs for every team of an org when a member leaves or is
  removed (`release`) and for a demotion (`409 T-LK`; a demoted manager's wraps
  of teams they are not in are deleted, with the race guarded under the org
  lock by a rollback in a savepoint).
- A team left **without any wrap of its current key** anyone can open (no
  member wrap, and no org wrap or D36 off), e.g. after its last holder left
  with nobody else in the team, loses its vault grants and its key (wraps and
  requests too) in the same transaction (audit `team.keys.drop` with
  `vaultIds`); `409 O-LM` still refuses where a vault would lose its last
  manager. Switching D36 off does the same for empty teams held only by the org
  wrap. A manager's client then sets a new key (`PUT /teams/:teamId/keys`,
  automatically, as for the all-members team, and only for the all-members
  team or a team that owner or admin is a member of); the vaults are shared
  again by hand.
- **Delete** a team: refused while a vault is granted to it (`409 T-VG`).
- **D36 off** deletes the org wraps of team keys, refused with `409 T-LK`
  (`teamIds`) if a team would be left without a member holder.
- **Demotion or removal of a manager** with the org key: org key `stale`,
  every team key with an org wrap `stale`, and with D36 on every org vault with
  an org grant `keyStale` and exposed.

### Rotation

A rotation replaces a key and re-seals what hangs below it, so that whoever
lost access and kept the old key can read nothing **new**. It starts when a
key is `stale`. Order inside a client pass:

1. **Own membership key** (2c, see
   [Membership key rotation](#membership-key-rotation)), if stale, also while
   the org key is stale (then without a recovery wrap).
2. **Org key** (`GET`/`POST /orgs/:orgId/keys/rekey`), if stale.
3. **Team keys** (`GET`/`POST /teams/:teamId/rotation`), if stale.
4. **Vaults** (below), if `keyStale` or `rotating`.

A step that needs a stale key above it waits (`409 RO-ORD`). The web app runs
the engine after every sync (so on unlock), for whatever its user may
rotate; no click. It reads each org's members list once per pass, reloads
after each org or team step and once after all vault steps, pauses 250 ms
between item batches, and on `429 RL` stops the pass without an error and
runs again after `Retry-After` (a minute without it). Every route needs the
key proof (`K-PR`). Since 2c private vaults rotate too, by their owner only
(`404 VA-NF` for anyone else; the one recipient is the owner's user grant).
Every change runs under the org lock, for a private vault under the owner's
account key row.

Nothing new is wrapped to a stale key, as whoever lost it could open it:
a team grant to a stale team key, a `team_org` fulfilment and the org wrap of
a new team key (team `POST`, `PUT /teams/:teamId/keys`) while the org key
or the creator's own membership key is stale are `409 RO-ORD`; the client skips
them until the rotation is done.

**Vault rotation N to N+1**

| Method | Path                            | Who    | Body                                                                                                       | Success                                    |
| ------ | ------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| GET    | `/vaults/:id/rotation`          | manage | none                                                                                                       | `200` see below                            |
| POST   | `/vaults/:id/rotation`          | manage | `{ fromVersion, toVersion, name?, icon?, folders?, link?, grants? }` (body limit 2 MiB)                    | `204`                                      |
| GET    | `/vaults/:id/rotation/items`    | write  | query `limit` (50), `after`                                                                                | `200` the pending items with their history |
| POST   | `/vaults/:id/rotation/items`    | write  | `{ items: [{ id, revision, vaultKeyVersion, itemKey?, itemKeyVersion?, data?, history?, attachments? }] }` | `200 { conflicts, remaining }`             |
| PUT    | `/vaults/:id/rotation/grants`   | manage | `{ toVersion, grants }`                                                                                    | `204`                                      |
| POST   | `/vaults/:id/rotation/complete` | manage | `{ toVersion }`                                                                                            | `204`                                      |

`GET /vaults/:id/rotation` answers `{ fromVersion, toVersion, rotating: null |
{ by, heartbeatAt, link }, keyStale, name, icon, folders, foldersRevision,
recipients: [{ granteeType,
granteeId, role, publicKey, keyId }], remaining }`: one recipient per grantee
with an active grant, with that grantee's current key (membership key, team key,
org key; the org only while D36 is on). `409 RO-ORD` if the team key or org key
of a recipient is stale.

Order of a fresh rotation:

1. `GET`; verify every recipient's public key (below).
2. New vault key; wrap it to every recipient with `vault-key/v1` at `toVersion`;
   seal the name and the picture under it; re-seal the folder tree (below);
   seal the **link** (below).
3. `POST rotation`: the server checks `fromVersion` is the current version
   (`409 RO-VER`), that `grants` are exactly the recipients (`409 RO-SET`) with
   the right `keyId` each (`409 RO-VER`), creates the grants at `toVersion`,
   sets the name, the picture (none sent: it is gone) and the folder tree,
   `keyVersion = toVersion`, `keyStale = false` (the new key
   covers every loss so far) and stores the link. Old grants stay.
4. Batches of at most 50 items (one page of `rotation/items`) and 3.75 MiB of
   entries as sent (JSON; an item of up to 3.5 MiB goes alone): for each item
   open its key with the old vault key, make a new item key, seal it under the
   new vault key, re-seal the data and every history version into the new item
   key (`resealItemBlob`, no plaintext in JS) and `POST rotation/items`.
   `vaultKeyVersion` must be `toVersion` (`409 RO-VER`); the history must be
   exactly the stored revisions (`400 V-IP`); an item whose `revision` changed
   is in `conflicts` and is retried after a sync. The batch body is limited to
   4 MiB (`413`). Attachment metadata comes along re-sealed (phase 6,
   [Attachment routes](#attachment-routes)): `409 RO-ATT` if one is missing.
5. When `remaining` is 0, `POST complete`: `409 RO-INC` while items remain,
   `409 RO-SET` if a grantee has no grant at `toVersion` (fill them with
   `PUT rotation/grants`, idempotent, full set). It deletes every grant of an
   older version, clears the rotation fields and sets `rotatedAt`.

A recipient is verified before anything is wrapped: a member must appear in the
org's members list with the same `memberId`, `keyId` and `publicKey`; a team in
the sync with the same `keyId` and `publicKey` and not stale; the org with the
org key the sync names (equal to the opened one, if this client opened it). One
bad entry refuses the whole set (`ROTATION_RECIPIENTS`). The server decides
who the recipients are (see limitations).

**The vault key link.** The new vault key is also stored sealed under the
**old** vault key (`wirevault/vault-key-link/v1`, bound to `vault_id`,
`from_version`, `to_version`) as `Vault.rotationLink`. It is returned by `GET
rotation` and in the sync as `rotating.link`, and cleared on complete. A
client takes the `toVersion` key for batches, grants and for writing **only**
by opening the link with the genuine old key; a `toVersion` grant that opens
to a different key is refused (`ROTATION_KEY_MISMATCH`). Without a verified
link a rotating vault has no write key: reading stays possible, writing fails
with `ROTATION_KEY_MISSING`. This keeps a server from handing a resuming client
a key of its own, as only someone who held the old key can make a link.
A grantee added during a rotation has only a `toVersion` grant, so cannot open
the link and cannot write until the rotation completes.

**The folder tree.** While the vault has one, `POST rotation` must carry it:
`folders: { data, revision }` with the tree under the new key and the
`foldersRevision` that was read. The core moves it unread (`resealVaultFolders`),
so a tree a later client wrote with other limits or keys comes along whole. It
keeps its revision. Only a tree that does not decrypt is given up, with
`folders: { dropped: true, revision }`: the server deletes it, counts the
revision up and records the audit event `vault.folders.drop` (target the vault,
`data: { vaultId, reason: "unreadable" }`); the items stay, at the top level.
Exactly one of `data` and `dropped` (`400 V-IP`). Without `folders` although a
tree is stored, with one although none is, or with another revision:
`409 RO-FOLD`, and nothing has changed. The client then reads the rotation again
and starts it once more. A client that does not know folders therefore cannot
rotate such a vault and lose them. A resume or takeover needs no tree.

**While a vault rotates**

- `PUT /items/:id` of an item not yet moved to the new version, or with a
  changed `itemKey`/`itemKeyVersion`, is `409 RO-VER`. A writer therefore
  rotates the item first (a one-item batch to `rotation/items`, `write` is
  enough), then saves ("rotate on save"). New items use the vault's
  `keyVersion`, which during a rotation is `toVersion`.
- The sync gives `grant` at `toVersion` (name, new items) and
  `rotating.fromGrant` (same path, old version) for the items not moved.
- Member and grant changes apply to both versions. A member removed meanwhile
  loses both, the recipient set shrinks and `keyStale` is set again.
- **Heartbeat and takeover.** The rotating client (`rotationBy`, a user id)
  renews `rotationHeartbeatAt` with each of its batches; other clients' batches
  do not. Another `manage` client gets `409 RO-RUN { by, heartbeatAt }` while
  the heartbeat is younger than **10 minutes**; after that `POST rotation` with
  the same versions **takes over** (`name`, `icon`, `folders`, `link` and `grants` are ignored),
  then `PUT rotation/grants` and the batches continue with the link from the
  sync.
- An item with its history over **3.5 MiB** cannot be rotated in a batch: the
  server trims the history by count (100) and by bytes (oldest first) when it
  saves, and refuses an import beyond it (`400 V-IP`).
- `rotation/items` takes `write` so that writers can rotate on save; it never
  renews the heartbeat for anyone but the rotator.

**Team rotation**

`GET /teams/:teamId/rotation` answers
`{ fromKeyId, toKeyId, recipients, vaults }` (recipients: every member with a
membership key that is not `stale`, plus the org while D36 is on; a member left
out gets a `team_key` request, which waits (`409 RO-ORD` on fulfil, not listed)
until they rotated their membership key; `vaults`: `{ id, keyVersion }` of the
team's vault grants, including the old version of a rotating vault). `POST`
takes `{ fromKeyId, toKeyId, publicKey, grants, vaultGrants }` (at most 5000
vault grants; body limit 4 MiB): the client wraps the new team private key to
every recipient (`team-key/v1`) and re-wraps the team's vault keys to the new
team public key. The server replaces all wraps and the vault grants' envelopes
in one transaction and clears `stale`. A vault shared with the team while its
key was stale (and not `keyStale` yet) becomes `keyStale` and exposed in the
same transaction. Who may do it: whoever can open the current team key (member
wrap, or a manager with the org key while D36 is on), with a membership key that
is not stale (`409 RO-ORD`). `409 RO-ORD` too when only members with stale keys
would be left and D36 is off (nobody would get the new key).

**Org rekey**

`GET /orgs/:orgId/keys/rekey` answers `{ fromKeyId, toKeyId, orphaned, stale,
recipients, teams, vaults }`; `POST` takes `{ keyId, publicKey, grants,
teamOrgGrants?, vaultOrgGrants? }` (`204`), `grants` as
`[{ memberId, keyId, envelope }]` with `keyId` the recipient's membership key
from `recipients` (`409 RO-VER` once that member rotated it meanwhile).

- `409 O-KE` when the key is neither **orphaned** (nobody holds a grant of
  the current key) nor stale. The engine rekeys an orphaned key automatically
  (a manager with a membership key, like the first org key in 2a).
- A **stale** rekey needs the old key: `403 A-NATR` if the caller cannot open
  it. It needs `vaultOrgGrants` for every live org grant (every vault version
  that has one, **at most 5000 per rekey**) and `teamOrgGrants` for team keys
  held only through the org wrap (`409 T-LK`), otherwise they would not open
  with the new key. `409 RO-SET` if `grants` are not exactly the managers with a
  membership key that is not `stale` (a departed holder of the old org key
  could open a stale one, see
  [Membership key rotation](#membership-key-rotation)), `400 V-IP` for bad
  `teamOrgGrants`/`vaultOrgGrants`. The caller's own membership key must not be
  stale (`409 RO-ORD`: rotate it first); a caller without one gets `409 M-NK`,
  also for an orphaned key. A manager left out gets an `org_key` request; it is
  not listed and its fulfilment is `409 RO-ORD` until they rotated their
  membership key (which makes it anew).
- `keyId` must be current + 1 (`409 RO-VER`). All org wraps of the old key
  are replaced; org vaults with an org grant become `keyStale` (and exposed if
  orphaned) so that the vault rotation follows. A stale rekey also marks every
  team key with an org wrap `stale`, including one wrapped after the loss.

### Exposure and `editedAt`

When someone who could read a vault loses access without the vault being
rotated since, the vault gets `exposedAt` (first time since the last completed
rotation) next to `keyStale`. Every item has `editedAt`, set by create, import
and `PUT /items/:id` (so by a save or a version restore), not by rotation,
trash, restore or purge. The web app's security report lists **"Change after
exit"**: live items with a password field in a vault where
`editedAt < exposedAt`, grouped by vault; saving the item removes it. A
`manage` client can mark a vault as done: `DELETE /vaults/:id/exposure`
(`204`, audit `vault.exposure.clear`). It reveals nothing to the server: the
password field is found by the client.

### Endpoints (2b)

| Method       | Path                               | Who                              | Body                                                    | Success                                                        |
| ------------ | ---------------------------------- | -------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------- |
| GET          | `/orgs/:orgId/teams`               | any member                       | none                                                    | `200 [{ id, name, kind, isMember, memberCount, key }]`         |
| POST         | `/orgs/:orgId/teams`               | owner, admin                     | `{ id, name, key: { keyId: 1, publicKey, grants } }`    | `201`                                                          |
| PATCH        | `/teams/:teamId`                   | owner, admin                     | `{ name }`                                              | `204`                                                          |
| DELETE       | `/teams/:teamId`                   | owner, admin                     | none                                                    | `204`                                                          |
| PUT          | `/teams/:teamId/keys`              | owner, admin                     | `{ keyId: 1, publicKey, grants }` (first key of a team) | `201`                                                          |
| GET          | `/teams/:teamId/members`           | team members, managers           | none                                                    | `200 [{ memberId, userId, name, email, key, teamKeyGranted }]` |
| POST         | `/teams/:teamId/members`           | owner, admin                     | `{ memberId }`                                          | `204`                                                          |
| DELETE       | `/teams/:teamId/members/:memberId` | owner, admin; the member (leave) | none                                                    | `204`                                                          |
| GET/POST     | `/teams/:teamId/rotation`          | see above                        | see above                                               | `200` / `204`                                                  |
| GET/POST     | `/orgs/:orgId/keys/rekey`          | owner, admin                     | see above                                               | `200` / `204`                                                  |
| GET/POST/PUT | `/vaults/:id/rotation[...]`        | see above                        | see above                                               | see above                                                      |
| DELETE       | `/vaults/:id/exposure`             | `manage`                         | none                                                    | `204`                                                          |
| POST         | `/vaults/:id/grants`               | `manage`                         | `{ memberId, membershipKeyId \| teamId, role, ... }`    | `201`                                                          |

The team `POST` takes exactly the caller's own member wrap, plus the org wrap
while D36 is on (`400 V-IP` otherwise); a taken id is `409 T-EX`. The key
requests of 2a are extended with the kinds above. Audit actions added:
`team.create`, `team.update`, `team.delete`, `team.member.add`,
`team.member.remove`, `team.keys.create`, `team.keys.drop`, `teamkey.grant`,
`teamkey.rotate`, `vault.rotate`, `vault.folders.drop`, `vault.exposure.clear`,
`orgkey.rotate`, `member.role.revert`.

### Errors (2b)

| Code      | HTTP | Meaning                                                                                                                          |
| --------- | ---- | -------------------------------------------------------------------------------------------------------------------------------- |
| `T-NF`    | 404  | No such team, or the caller is not in its org (or not in the team)                                                               |
| `T-ALL`   | 409  | The all-members team cannot be changed                                                                                           |
| `T-VG`    | 409  | The team still has vault grants                                                                                                  |
| `T-KE`    | 409  | The team key exists already                                                                                                      |
| `T-EX`    | 409  | A team with this id exists already                                                                                               |
| `T-NK`    | 409  | The team has no key (yet)                                                                                                        |
| `T-LK`    | 409  | The change would leave a team without a holder of its key (`teamIds` where it names several)                                     |
| `T-MEM`   | 409  | The member is not in this org                                                                                                    |
| `RO-RUN`  | 409  | Another client rotates and its heartbeat is younger than 10 minutes (`by`, `heartbeatAt`)                                        |
| `RO-INC`  | 409  | The rotation is not complete: items remain (`remaining`)                                                                         |
| `RO-SET`  | 409  | The recipient set changed or is not exactly the one sent                                                                         |
| `RO-ORD`  | 409  | A key above must be rotated first (team key, org key), or a wrap would go to a stale key                                         |
| `RO-VER`  | 409  | The version or key id is not the current one, an item is not on the new version, or a wrap to the org carries another `orgKeyId` |
| `RO-FOLD` | 409  | The rotation does not carry the vault's folder tree, or not the stored revision of it: read it again                             |

`A-OFF` also covers the plugin's changing team endpoints. Client-side errors of
the rotation engine (raised before anything is sent, or shown after a failed
pass): `ROTATION_RECIPIENTS` (a recipient does not match the members list or the
sync), `ROTATION_KEY_MISSING` (no key for the new version: no verified link, or
the vault key cannot be opened here), `ROTATION_KEY_MISMATCH` (the `toVersion`
grant does not open to the key of the link), `ROTATION_NAME` (the vault name did
not open, so it cannot be re-sealed), `ROTATION_ITEM` (an item cannot be moved
and blocks the rotation; the error names the item and vault, and a `manage` user
may delete it for good), `ROTATION_CONFLICT` (an item kept changing).

### Account recovery and key changes (2c)

2c lets the owners and admins of an org recover a member's account when the
member lost the master password **and** every recovery code, and it adds
generations of the account key: a key can be replaced (by such a recovery or
by a voluntary rotation in the settings), and data of the old key can be
brought back. The cryptography is in `crates/core/src/crypto/org.rs` and
`crates/core/src/account/mod.rs` and reaches the web app through `core-wasm`
(`wrapMembershipRecovery`, `unwrapMembershipRecovery`, `newSymmetricKey`,
`wrapUserDataKey`, `unwrapUserDataKey`). Test vectors:
`crates/core/tests/vectors/recovery.json`.

A recovery is never automatic: the login password (and second factor) only
let someone ask; another owner or admin who holds the org key approves by
hand after comparing a fingerprint with the member. Approving gives the member
back the data of **that** org only. Private vaults and other orgs stay locked
until an old secret (old master password or old recovery code) restores them.

### Key chain

```
org key        ──▶ opens the recovery wrap of a membership key  (recovery on)
account key    ──▶ opens the sealed user data key                (dataKeyWrap)
```

- The **recovery wrap** (`MembershipKey.recoveryWrap`) is the membership
  private key wrapped to the public org key, made by the member's own client.
  Whoever opens the org key can open every recovery wrap, which is why
  recovery is only allowed while D36 is on (owners and admins see every org
  vault anyway).
- The **user data key** (metas and the former personal folders, see
  [Personal data](#personal-data-user_data_key)) is no longer always derived:
  `dataKeyWrap` `null` means derived as before, otherwise it is a 32-byte key
  sealed under the account key (below). A key switch so does not re-seal
  folders and metas, and accounts from before 2c need no migration.

### AAD domains

Same encoding as [AAD domains](#aad-domains).

| Domain                             | Fields                                                               | Used for                                                                      |
| ---------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `wirevault/membership-recovery/v1` | `org_id`, `org_key_id` (u32), `member_id`, `membership_key_id` (u32) | X25519 wrap (`wv1.x25519-xc20p`) of the membership private key to the org key |
| `wirevault/user-data-key/v1`       | `user_id`, `key_id` (u32)                                            | the user data key, sealed (`wv1.xc20p`) under the account key `key_id`        |
| `wirevault/membership-key/v1`      | `user_id`, `org_id`, `key_id` (u32)                                  | unchanged: also the membership key wrapped to a new account key               |

The **data key seal** is symmetric, so that only the holder of the account
private key can make it (an X25519 wrap to the public key could be made by
the server, which could then plant a data key it knows):

```
seal_key    = HKDF-SHA256(ikm = account private key, salt = empty,
                          info = "wirevault/user-data-key-wrap/v1", L = 32)
dataKeyWrap = wv1.xc20p envelope of the 32-byte data key under seal_key,
              AAD user-data-key/v1 (user_id, key_id of that account key)
```

Core `wrap_user_data_key(data_key, user_private, user_id, key_id)` and
`unwrap_user_data_key(envelope, user_private, user_id, key_id)`. The server
checks the `wv1.xc20p` pattern, at most 512 characters.

### Generations of the account key

- `UserKeys` is always the **active** key; `keyId` counts up by 1 with every
  switch (it is part of the `user-key/v1` AAD of every wrap).
- `InactiveUserKey { userId, keyId, state, publicKey, dataKeyWrap, createdAt }`
  holds the keys that are not active: at most one `pending` per account (a
  recovery waiting for approval, `keyId` = active + 1) and any number of
  `sealed` (an active key replaced by a recovery, kept for restoring its data).
- `UserKeyWrap.state` is `active` or `used` for the active key's wraps,
  `pending` or `sealed` for those of an inactive key of the same `keyId`. When
  a pending key becomes active, the old key's unused wraps are sealed and its
  used codes are deleted: a spent code never opens the sealed key.
- `GET /api/v1/keys/me` adds `dataKeyWrap`, `pending: null | { keyId,
publicKey, createdAt }` and `sealed: [{ keyId, publicKey, dataKeyWrap,
createdAt, wraps }]` (oldest first; `wraps` as in `wraps`). `wraps` itself
  stays the active key's active wraps (used codes are not listed).
- **Key proofs are bound to the key.** A challenge and a session's proof carry
  the account `keyId`; a proof counts only while that is the active key (also
  for the `K-PR` check of `/api/auth/organization/*`). Every switch of the
  active key (approval of a pending key, rotation) deletes **all** proofs and
  open challenges of the account, the switching session's included. A client
  whose proof then fails with `K-PF` holds an old key: it must lock and tell
  the user ("your account key was changed, unlock again").
- Every write that wraps something to the account key (own vault grant,
  membership key, private vault rotation, password and recovery wraps, merge,
  rotate, giving up a sealed key) checks the proven `keyId` against the locked
  key row (`403 K-PR` after a switch), so nothing lands wrapped to a key that
  is no longer active. The server takes the account key row before the org
  lock.

### Recovery policy and recovery wrap

- `OrgKey.recoveryEnabled` (off by default), in the sync as
  `policy.recoveryEnabled`. `PATCH /orgs/:orgId/policy` takes
  `{ adminsSeeAllVaults?, recoveryEnabled? }` (at least one): owners and
  admins, fresh session, key proof. Recovery on while D36 is off, or D36 off
  while recovery is on, is `409 RC-D36`. Recovery **off** deletes every
  recovery wrap and every open recovery request of the org in the same
  transaction.
- After each sync a member's client sets up its recovery wrap when recovery is
  on, it has a membership key, the org key exists and is not stale, and the
  sync's `membership.key.recovery` is `null` or names another `orgKeyId`:
  core `wrap_membership_recovery(membership_private, org_public, org_id,
org_key_id, member_id, membership_key_id)` with the org public key **from
  the sync** (D38), then `PUT /orgs/:orgId/membership-key/recovery
{ orgKeyId, envelope }` (key proof; `204`). `409 RC-OFF` while recovery is
  off, `M-NK` without a membership key, `RO-VER` for another org key id,
  `RO-ORD` while the org key is stale.
- `MembershipKey.recoveryOrgKeyId` is the org key id of the wrap. It **stays
  set** when the wrap is deleted (recovery off, org rekey): it means "this
  membership key was wrapped to an org key once".
- An **org rekey** deletes every recovery wrap to an older org key; the
  clients wrap again to the new one.
- **Org key lost** (a holder demoted, removed or gone): next to the 2b marks,
  every membership key with `recoveryOrgKeyId` set becomes `stale`, whatever
  the policy is now (the holder could open its wrap), the departed holder's
  own one included if it stays.

Sync additions (`OrgDto`): `policy.recoveryEnabled`, and on
`membership.key` `recovery: null | { orgKeyId }` (a wrap to the current org
key exists; the wrap itself is not sent) and `stale`. The members list
(`GET /orgs/:orgId/members`) adds `recovery: boolean` (a wrap to the current
org key), filled only for owners and admins (`false` for plain members).

### Membership key rotation

A `stale` membership key is replaced by its own member's client: the rotation
engine of 2b now runs **membership key → org key → team keys → vaults**, so
that a new org or team key is never wrapped to a membership key a departed
holder of the old org key can open (through its recovery wrap). The org rekey
and the team rotation leave stale membership keys out; their members get the
new keys by `org_key` / `team_key` request once they rotated (see
[Org rekey](#rotation) and team rotation). Creating a team key is refused
(409 RO-ORD) while the creator's own membership key is stale. A vault rotation
does not wait for a recipient's stale membership key: the new vault key is
wrapped to it as to any other. When that member rotates the stale key, every
vault with a member grant to it becomes `keyStale` again (a second round; not
exposed), so a vault key the departed holder could open is replaced once more.

1. `GET /orgs/:orgId/membership-key/envelopes` (key proof) answers
   `{ vaultGrants: [{ vaultId, keyVersion, envelope }], teamKeyGrants:
[{ teamId, keyId, envelope }], orgKeyGrants: [{ keyId, envelope }] }`:
   every envelope wrapped to the own membership key (all vault key versions,
   also of a rotating vault).
2. New key pair; open each envelope with the old membership key and wrap it to
   the new one (same AAD as before, with the new key's public half); wrap the
   new private half to the own account key (`membership-key/v1`, `keyId` + 1)
   and, while recovery is on and the org key is not stale, to the current org
   key. While the org key is stale there is no recovery wrap: the client adds
   it after the rekey (as after every sync).
3. `POST /orgs/:orgId/membership-key/rotate` with `{ keyId, publicKey,
privateWrap, recovery: null | { orgKeyId, envelope }, vaultGrants,
teamKeyGrants, orgKeyGrants }` (key proof; body up to 4 MiB, at most 5000
   vault grants, 1000 team key grants, 10 org key grants; `204`). More vault
   grants go ahead in pages: `POST
/orgs/:orgId/membership-key/rotate/vault-grants` with `{ keyId, publicKey,
vaultGrants }` (key proof; the same `keyId` and `publicKey` as the rotation,
   at most 5000 per page, the web app sends 2000; `204`). Each must be one of
   the member's vault grants, once (`409 K-SET`); `keyId` is checked as below.
   Pages sent for another `publicKey` (an earlier try) are dropped; sending a
   page again is harmless. The rotation counts the pages of its `publicKey`
   together with its own `vaultGrants` and drops all pages of the member. A
   deleted vault takes the pages' grants for it along.

The server checks `keyId` = current + 1 (`409 M-VER`, `M-NK` without a key),
`recovery` for the current org key while recovery is on and the org key is
not stale (`RO-VER`), absent while the org key is stale (`RO-ORD`) or recovery
is off (`RC-OFF`), and that the
three lists are exactly all envelopes of the old key (`409 K-SET`: reload and
retry). It replaces them in one transaction, clears `stale`, sets
`recoveryOrgKeyId` to the new wrap's org key id (or `null`), deletes the
member's recovery requests and makes their `org_key` and `team_key` requests
anew (new ids), so that no wrap for the old key is accepted. Rotating a
`stale` key marks every vault with a member grant to it `keyStale`. Audit
`member.key.rotate`.

Sharing a vault with a member now names the membership key the envelope is
wrapped to: `POST /vaults/:id/grants` with `memberId` needs `membershipKeyId`
(`409 M-VER` if it is not the member's current key, `M-NK` if they have
none); `teamId` together with `memberId` or `membershipKeyId` is `400 V-IP`.

### Recover through an org (member)

The member signs in with the login password; the master password and the
codes are lost, so nothing here needs the key proof.

1. `GET /api/v1/keys/me/recovery-orgs` answers the orgs that can help: recovery
   on and an own recovery wrap to the current org key, as `[{ orgId, name,
orgKey: { keyId, publicKey }, request: null | { id, userKeyId, createdAt }
}]` (`request` is `null` for one that no longer holds).
2. Check the new master password (strength). Core `setup(user_id, key_id =
active + 1, master_password)` makes the new pair, its password wrap and
   eight codes. Make a **new random data key** and seal it under the new key
   (`wrap_user_data_key`, `key_id` of the new key): the old data key is not
   known.
3. `PUT /api/v1/keys/me/pending` with `{ keyId, publicKey, password,
recovery[8], dataKeyWrap }`: fresh session (`403 A-RA`), no proof, 5 per
   minute and account; `201`. `409 K-VER` unless `keyId` = active + 1. It
   replaces an earlier pending key with its wraps and requests. The account
   gets the mail `recovery-requested` ("was this you?"). Audit
   `user.key.pending` (`orgId` null).
4. Keep the new public key on this device (the web app: `localStorage`,
   public data only): the fingerprint the member reads out to the admin comes
   from here, never from the server.
5. Per chosen org `POST /api/v1/orgs/:orgId/recovery-requests { userKeyId }`
   (fresh session, no proof, 5 per minute and account): `201 { id }`. A new
   request replaces the member's earlier one in that org. `409 RC-OFF` while
   recovery is off, `RC-NW` without a recovery wrap to the current org key,
   `K-VER` if `userKeyId` is neither the pending nor the active key. The
   owners and admins holding the org key get the mail `recovery-request` with
   the fingerprint of the target key. Audit `member.recovery.request`.
6. Show the eight new codes once, as after "Create keys".
7. Wait: poll `GET /keys/me` (the web app every 30 seconds) and show the
   fingerprint of the own new key. If the server's `pending` is not the key
   this device made, warn and show none. Once `keyId` is the new key's and
   `publicKey` the own one, unlock with the new master password. A pending
   key that is gone counts as cancelled.

A request **holds** while recovery is on, the member is still in the org, the
membership key and its `recoveryOrgKeyId` are those at the time of the request
(the request keeps a snapshot of both), and the target key still waits or is
active. Otherwise it is `RC-GONE`. A request that was deleted (the member
left, recovery switched off, a new or cancelled pending key, a concurrent
approval) is unknown: `RC-NF`.

**Cancelling.** The real owner of the account gets the mail and unlocks with
the **old** master password; the web app then shows a banner with "Cancel":
`DELETE /api/v1/keys/me/pending` (proof of the active key; `204`, `409 K-PEND`
without a pending key). It deletes the pending key, its wraps and the requests
aimed at it (requests aimed at the active key stay); audit
`user.key.pending.cancel`. The member can also withdraw a single request:
`DELETE /api/v1/recovery-requests/:id` (session only; audit
`member.recovery.cancel`).

**Several orgs.** The first approval makes the pending key active. In another
org the member then asks for the **active** key (`userKeyId` = its `keyId`);
that approval only re-wraps the membership key.

### Approve (owner or admin with the org key)

1. `GET /api/v1/orgs/:orgId/recovery-requests` (key proof; owners and admins
   holding an `OrgKeyGrant` of the current key, `403 A-NATR` for anyone else)
   answers the requests that still hold: `[{ id, memberId, userId, name,
email, createdAt, userKey: { keyId, publicKey }, membershipKey: { keyId,
publicKey }, recovery: { orgKeyId, envelope } }]`.
2. The client checks the request against the **members list**: same
   `memberId` and `userId`, membership key with the same `keyId` and
   `publicKey`, and `recovery.orgKeyId` is the org key it opened. It opens the
   recovery wrap with the org key (core `unwrap_membership_recovery`) and
   requires the opened key's public half to equal the listed one. Any mismatch
   stops it ("data does not fit"); nothing is sent.
3. It shows name, email, time and the **fingerprint of `userKey`** and asks:
   "Did you talk to the member and compare the fingerprint?" A client never
   offers the approval of the own request.
4. It wraps the membership key to `userKey.publicKey` (core
   `wrap_membership_key`, `membership-key/v1` with the membership key's
   `keyId`) and sends `POST /api/v1/recovery-requests/:id/approve
{ privateWrap }` (fresh session, key proof, 10 per minute and account;
   `204`). The membership key handle is freed in any case.

The server checks the caller holds the current org key (`403 A-NATR`), is in
the request's org (`404 RC-NF`) and is not the member (`403 RC-SELF`). An
unknown request is `404 RC-NF` as well, so nobody outside the org learns
whether an id exists, and so is one a concurrent approval took meanwhile;
one that no longer holds is `409 RC-GONE` (and deleted).
Then, in one transaction: if the target key is pending, it becomes the active
key (the old active key and its wraps become `sealed`, the pending wraps
`active`; every proof and challenge of the account goes), the membership key
gets `privateWrap`, the request is deleted. Audit `member.recovery.approve`
(`userKeyId`, `keySwitched`); the member gets the mail `account-recovered`
(org and approver). Rejecting is `DELETE /api/v1/recovery-requests/:id` by a
holder of the org key (key proof; audit `member.recovery.reject`, `404 RC-NF`
for an unknown request or a caller outside the org, with or without the
proof; an owner or admin of the org without it gets `403 K-PR`).

### Unlock with a sealed key

Unlock (see [Unlock](#unlock)) now also opens the data key:
`dataKeyWrap ? unwrap_user_data_key(dataKeyWrap, private, user_id, keyId) :
derive`. After a recovery the account has a `sealed` key, and part of its data
is wrapped to it:

- A private vault whose grant the active key does not open, and an org whose
  membership key it does not open, is **locked**, not tampered with, while a
  sealed key exists. Metas and [former personal
  folders](#the-former-personal-folders) the active data key does not open are
  left out (the item shows without tags, favourite and own collections). The
  folders of a vault depend on its vault key only: they are locked with the
  vault and come back with it. Without a sealed key the
  tamper warning stays as before.
- A `sealed` entry with `keyId` >= the active one, or with the active public
  key, is ignored.
- A locked private vault can be deleted with its items:
  `DELETE /api/v1/vaults/:id?withItems=1` (`If-Match`, owner only).

### Restore the data of a sealed key

With the old master password or an old recovery code:

1. Open the sealed key: core `unlock` with its `keyId`, its wraps and its
   `publicKey` (password wrap, or the code wraps label first, as in
   [Recover](#recover-master-password-forgotten)). Only a failure to decrypt
   means "this secret does not open the old key".
2. Its data key: its `dataKeyWrap` opened with the old private key, or derived
   from it.
3. Collect only what the old key opens and the active key does not:
   own user grants and membership key wraps from `GET
/api/v1/keys/me/envelopes` (`{ grants: [{ vaultId, keyVersion, envelope }],
membershipKeys: [{ memberId, orgId, keyId, privateWrap }] }`, key proof),
   former personal folders and metas from the sync, the own Sends' `ownerMeta` and the
   requests' `privateKey` and `ownerMeta` from `GET /sends` and
   `GET /send-requests`. Re-wrap them to the active key, re-seal them with the
   active data key.
4. `POST /api/v1/keys/me/sealed/:keyId/merge { grants: [{ vaultId,
keyVersion, envelope }], membershipKeys: [{ memberId, keyId, privateWrap }],
folders: [{ id, name, revision }], metas: [{ itemId, data, revision }],
sends?: [{ id, ownerMeta }], requests?: [{ id, privateKey, ownerMeta }] }`
   (key proof; the first four arrays required, `sends` and `requests`
   optional; a Send or request that is gone or not the caller's is skipped,
   they expire on their own; exactly these fields: entries of
   `GET /keys/me/envelopes` carry `orgId` and must be reduced to
   `{ memberId, keyId, privateWrap }`, any other field is `400 V-IP`; at most
   500 entries per batch together, `400 V-IP` beyond; `204`). An id that is not
   the caller's is `404` (`VA-NF`, `K-NF`, `F-NF`, `IT-NF`) and the batch
   changes nothing; a membership key that is no longer at `keyId` (rotated
   meanwhile) is `409 K-SET`, a folder or meta no longer at the `revision` of
   the sync it was read from (changed on another device) `409 S-CF` (without
   `current`), both without a change; `404 K-NF` without such a sealed key. All
   of these mean the data changed meanwhile: run the restore again. The web app
   does that once by itself after `S-CF` and reports a second one. Folders and
   metas get a new revision. The first batch per key is audited
   (`user.key.restore`).
5. `DELETE /api/v1/keys/me/sealed/:keyId` (fresh session, key proof; `204`,
   `404 K-NF`) and reload. Audit `user.key.sealed.delete`.

A restore that stops (error, lock) leaves the sealed key in place; the next
run starts again and only collects what is still locked. Used codes of the
sealed key are not marked (the server marks only the active key's codes); the
sealed key goes with its wraps at the end. **Giving up** an old key is the
same `DELETE` without a merge: what only it opens stays locked for good. When
it is the last sealed key, the client first deletes the locked private vaults
with their items (`DELETE /vaults/:id?withItems=1`, after one confirmation
that lists them): afterwards nothing would list them, and their grants to the
lost key would block every account key rotation (`ROTATE_UNREADABLE`). The
next load then creates a new default private vault if none is left. An org
whose membership key only the old key opened stays locked: recover through
it or leave it before renewing the account key.

### Rotate the account key (settings)

A voluntary replacement of the account key for the same master password, with
new recovery codes. Not while a key is pending or sealed.

1. Check the master password by opening the active password wrap again.
2. Core `setup(user_id, keyId + 1, master_password)`; seal the **current**
   data key under the new key (`wrap_user_data_key`).
3. `GET /keys/me/envelopes`; open every own grant and membership key wrap with
   the old key and wrap it to the new one.
4. `POST /api/v1/keys/me/rotate { keyId, publicKey, password, recovery[8],
dataKeyWrap, grants: [{ vaultId, keyVersion, envelope }], membershipKeys:
[{ memberId, keyId, privateWrap }] }` (fresh session, key proof; body up to
   2 MiB; `204`).
5. Adopt the new key, prove it at once (the server dropped every proof of the
   account, this session's too) and show the eight new codes once.

The server checks `keyId` = active + 1 (`409 K-VER`), no pending key
(`K-PEND`) and no sealed key (`K-SEAL`), and that `grants` are exactly all own
user grants (all versions) and `membershipKeys` exactly all own membership keys
at their current `keyId` (`409 K-SET` otherwise: one rotated meanwhile).
More than 2000 grants are `413` (code `V-IP`). In one transaction the new key
becomes active, the old wraps are **deleted** (not sealed), the grants and
membership key wraps are replaced, the owner's private vaults become `keyStale`
(the old key knew their keys, so the rotation engine re-keys them; private
vaults rotate like org vaults, owner only, the one recipient being the owner's
user grant; a vault that is rotating meanwhile is marked again and rotates once
more) and every proof and challenge of the account is deleted. Audit
`user.key.rotate`. If the answer is lost, the client asks `GET /keys/me`: the
new `keyId` with its own public key means done; anything else locks, with the
hint to unlock again and create new recovery codes. The rotation engine does
not run in the same tab during an account rotation.

### Mails, audit and limits (2c)

- **Mails** (`en`, `de`; a failed send is logged, not thrown):
  `recovery-requested` to the member, `recovery-request` to every owner and
  admin holding the org key (with the fingerprint), `account-recovered` to the
  member (org and approver).
- **Audit**, org: `org.policy.update` (with `recoveryEnabled` in `data`),
  `member.recovery.wrap`, `member.recovery.request`, `member.recovery.approve`,
  `member.recovery.reject`, `member.recovery.cancel`, `member.key.rotate`.
  Account (`orgId` null): `user.key.pending`, `user.key.pending.cancel`,
  `user.key.rotate`, `user.key.restore`, `user.key.sealed.delete`.
- **Rate limits per route**, counted per account (per address without a
  session): `PUT /keys/me/pending` and `POST …/recovery-requests` 5 per minute,
  `POST /recovery-requests/:id/approve` 10 per minute.

### Endpoints (2c)

| Method | Path                                              | Who                                                    | Body                                                                               | Success                          |
| ------ | ------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------- | -------------------------------- |
| PATCH  | `/orgs/:orgId/policy`                             | owner, admin; proof, fresh                             | `{ adminsSeeAllVaults?, recoveryEnabled? }`                                        | `204`                            |
| PUT    | `/orgs/:orgId/membership-key/recovery`            | any member (own key); proof                            | `{ orgKeyId, envelope }`                                                           | `204`                            |
| GET    | `/orgs/:orgId/membership-key/envelopes`           | any member (own key); proof                            | none                                                                               | `200` see above                  |
| POST   | `/orgs/:orgId/membership-key/rotate`              | any member (own key); proof                            | see above                                                                          | `204`                            |
| POST   | `/orgs/:orgId/membership-key/rotate/vault-grants` | any member (own key); proof                            | `{ keyId, publicKey, vaultGrants }`                                                | `204`                            |
| GET    | `/keys/me/recovery-orgs`                          | user (no proof)                                        | none                                                                               | `200` see above                  |
| PUT    | `/keys/me/pending`                                | user, fresh, no proof                                  | `{ keyId, publicKey, password, recovery[8], dataKeyWrap }`                         | `201`                            |
| DELETE | `/keys/me/pending`                                | proof of the active key                                | none                                                                               | `204`                            |
| POST   | `/orgs/:orgId/recovery-requests`                  | member, fresh, no proof                                | `{ userKeyId }`                                                                    | `201 { id }`                     |
| GET    | `/orgs/:orgId/recovery-requests`                  | owner, admin with the org key; proof                   | none                                                                               | `200` see above                  |
| POST   | `/recovery-requests/:id/approve`                  | owner, admin with the org key; proof, fresh            | `{ privateWrap }`                                                                  | `204`                            |
| DELETE | `/recovery-requests/:id`                          | the member (no proof); a holder of the org key (proof) | none                                                                               | `204`                            |
| GET    | `/keys/me/envelopes`                              | proof                                                  | none                                                                               | `200 { grants, membershipKeys }` |
| POST   | `/keys/me/sealed/:keyId/merge`                    | proof                                                  | `{ grants, membershipKeys, folders, metas, sends?, requests? }`                    | `204`                            |
| DELETE | `/keys/me/sealed/:keyId`                          | proof, fresh                                           | none                                                                               | `204`                            |
| POST   | `/keys/me/rotate`                                 | proof, fresh                                           | `{ keyId, publicKey, password, recovery[8], dataKeyWrap, grants, membershipKeys }` | `204`                            |
| DELETE | `/vaults/:id?withItems=1`                         | owner of a private vault; proof                        | none (`If-Match`)                                                                  | `204`                            |

All paths are under `/api/v1`. "Proof" is the key proof of the active key
(`403 K-PR`); "fresh" a session at most 10 minutes old (`403 A-RA`).

### Errors (2c)

| Code      | HTTP | Meaning                                                                                            |
| --------- | ---- | -------------------------------------------------------------------------------------------------- |
| `RC-OFF`  | 409  | Recovery is off in this org (or a recovery wrap was sent while it is off)                          |
| `RC-D36`  | 409  | Recovery needs D36: recovery on with D36 off, or D36 off with recovery on                          |
| `RC-NW`   | 409  | The member has no recovery wrap to the current org key                                             |
| `RC-NF`   | 404  | No such recovery request (any more), or the caller is not in its org                               |
| `RC-SELF` | 403  | Nobody approves their own recovery                                                                 |
| `RC-GONE` | 409  | The request no longer holds (membership key, org key, target key or policy changed); it is deleted |
| `K-VER`   | 409  | The account key id is not the expected one (active + 1, or the target of a request)                |
| `K-PEND`  | 409  | A pending key exists (rotate), or there is none to cancel                                          |
| `K-SEAL`  | 409  | A sealed key exists (rotate)                                                                       |
| `K-SET`   | 409  | The wraps sent are not exactly all of the key's (rotate of the account or a membership key)        |
| `M-VER`   | 409  | The membership key id is not the current one (+ 1 for a rotation)                                  |

`K-PR` also means "the key proven by this session is no longer the active
one". Client-side errors of the web app: `RECOVERY_MISMATCH` (the request does
not fit the members list or the opened key), `ROTATE_UNKNOWN` (the outcome of
an account rotation could not be settled), `ROTATION_BUSY` (the rotation engine
runs).

### Provisioner (2c2)

An org can run a **provisioner**: a service account that hands team keys to
new team members around the clock, without an opened web client (D28, D37).
It is the CLI `wirevault provision` from `crates/cli` (image
`wirecore/wirevault-cli`); operating it is described in
[self-hosting](self-hosting.md#11-provisioner). It confirms `team_key`
requests only: no `org_key`, `vault_org` or `team_org` request, no rotation,
no recovery.

**Trust boundary (D38).** The provisioner holds a membership key like any
member and opens every team key of the teams it is added to. It is only in
those teams, never in the all-members team (it does not join it, and adding
it is `409 T-ALL` like any change to that team): new members get the
all-members key from an opened client of a member who holds it, as before.
Whoever has the host it runs on, or its key file, has those team keys and so
the team vaults. Like a web client it wraps a team key to the membership public
key that `GET /key-requests` names, i.e. to what the server says. It only wraps
a team key it opened itself through its own chain (account key → membership key
→ its own team key wrap), never one handed to it otherwise.

### Service account

- `POST /orgs/:orgId/provisioner` (owner or admin; proof, fresh) creates a
  user `Provisioner` with the address `provisioner-<userId>@service.invalid`,
  verified, without an `Account` row (no password, passkey or mail sign-in),
  `User.serviceOrgId` set to the org and `User.serviceKind` `provisioner`
  (phase 5 adds `automation`; `serviceOrgId` is not unique, the service
  checks the one provisioner per org under a lock of the org row). It joins
  the org with role `member` (`409 PV-ROLE` for a role change: it never holds
  the org key). One per org (`409 PV-EX`). Mails to it are skipped.
- The answer carries the **setup token** `wvsetup_` + 32 random bytes
  (base64url), valid 24 h and once. The server stores only `SHA-256(token)`.
- Removing the provisioner's member row (`remove-member`, like any member)
  deletes the service account with its tokens and sessions. Deleting the org
  deletes it too.

### Setup (`wirevault provision init`)

1. Creates the key file (mode 0600, never overwrites one) **before** the token
   is spent, and a fresh X25519 account key pair.
2. `POST /service/setup` `{ token, publicKey }` (no session; 5 per minute and
   address) stores the public key as account key `keyId` 1 (no wraps, no
   recovery codes) and deletes the setup token in the same transaction:
   a second or parallel setup gets `401 PV-TOK`. Answer
   `201 { userId, orgId, memberId, apiToken }`; `apiToken` is `wvapi_` + 32
   random bytes (base64url), without expiry, stored as SHA-256 only.
3. Writes the key file:

    ```json
    {
    	"version": 1,
    	"server": "https://vault.example",
    	"userId": "…",
    	"orgId": "…",
    	"memberId": "…",
    	"apiToken": "wvapi_…",
    	"privateKey": "<base64, 32 bytes>"
    }
    ```

4. Opens a session (below), creates the membership key (`keyId` 1, private
   half wrapped to its own account public key, never to one from the server)
   with `PUT /orgs/:orgId/membership-key` and prints its
   [fingerprint](#fingerprint). The org settings show the same one, so the
   admin compares both.

### Session exchange

`POST /service/session` `{ token: apiToken }` (no session; 10 per minute and
address) answers `201 { sessionToken, userId, orgId, memberId, keyId }`, or
`401 PV-TOK` for anything but a live API token (e.g. after removal). The CLI
sends `Authorization: Bearer <sessionToken>` (better-auth `bearer` plugin) and
proves the account key (`POST /keys/me/proof/challenge`, `POST /keys/me/proof`)
right away. On `401 A-NA` or `403 K-PR` it exchanges and proves again once.
`assertSecondFactor` (`A-2FA`) does not apply to service accounts.

A service account's session may call only these routes (method and route
pattern), everything else is `403 PV-SVC`:

| Method | Path                          |
| ------ | ----------------------------- |
| GET    | `/keys/me`                    |
| POST   | `/keys/me/proof/challenge`    |
| POST   | `/keys/me/proof`              |
| GET    | `/sync`                       |
| PUT    | `/orgs/:orgId/membership-key` |
| GET    | `/key-requests`               |
| POST   | `/key-requests/:id`           |

`/api/auth/*` with a bearer token is always `403 PV-SVC` (no leaving the org,
no role change, no sign-out). A stolen API token so reaches the team keys the
provisioner can open, nothing more.

### The loop (`wirevault provision`)

Every `--interval` seconds (`WIREVAULT_INTERVAL`, default 10, at least 2):

1. `GET /key-requests`. If a `team_key` request names a team key the
   provisioner has no own wrap of, or it has not opened its keys yet:
   `GET /sync`, open the membership key (checked against its public key) and
   the own team key wraps (`wirevault/team-key/v1` AAD as in
   [2b](#key-chain-1)).
2. For each `team_key` request whose team key (same `keyId` and public key as
   the request names) it opened: wrap it to the request's
   `member.key.publicKey` and `POST /key-requests/:id` `{ envelope }`. Log
   `confirmed team_key team=<id> member=<id>`. `404`/`409` (`KR-NF`,
   `KR-GONE`) are logged as skipped. A request whose team key it cannot open
   (e.g. right after a rotation, while its own `team_key` request is open)
   is skipped and tried again next round.
3. The audit event is `keyrequest.fulfill` with the provisioner as actor.

One log line per event on stdout, never a key, token or envelope. Network and
server errors are logged (`error …`) and the next round tries again.

**Exit codes:** `0` after SIGTERM or SIGINT, `2` for a configuration error
(key file missing, malformed, readable by group or others, or not the
account's key: `403 K-PF`), `3` for `401 PV-TOK` at the session exchange (the
provisioner was removed). It ends then instead of trying again.

**Audit:** `provisioner.create` (actor: the owner or admin),
`provisioner.setup` (actor: the provisioner), its confirmations as above,
`member.remove` for its removal.

### Endpoints (2c2)

| Method | Path                       | Who                        | Body                   | Success                                                                  |
| ------ | -------------------------- | -------------------------- | ---------------------- | ------------------------------------------------------------------------ |
| POST   | `/orgs/:orgId/provisioner` | owner, admin; proof, fresh | none                   | `201 { memberId, setupToken }`                                           |
| GET    | `/orgs/:orgId/provisioner` | owner, admin; proof        | none                   | `200 { memberId, setUp, setupExpired, membershipPublicKey, lastSeenAt }` |
| POST   | `/service/setup`           | no session (setup token)   | `{ token, publicKey }` | `201 { userId, orgId, memberId, apiToken }`                              |
| POST   | `/service/session`         | no session (API token)     | `{ token }`            | `201 { sessionToken, userId, orgId, memberId, keyId }`                   |

`GET /orgs/:orgId/members` marks the provisioner with `service: true`
(and every service account with `serviceKind`: `provisioner`, `automation`
or null for people).
`setupExpired` is true while it is not set up and its setup token has run
out (24 h): remove it and create it again. `lastSeenAt` is the `updatedAt` of
its newest session; better-auth refreshes it about once a day, so it can be up
to a day behind.

### Errors (2c2)

| Code      | HTTP | Meaning                                               |
| --------- | ---- | ----------------------------------------------------- |
| `PV-EX`   | 409  | The org has a provisioner already                     |
| `PV-NF`   | 404  | The org has no provisioner                            |
| `PV-TOK`  | 401  | The setup or API token is unknown, expired or used up |
| `PV-SVC`  | 403  | The route is closed to service accounts               |
| `PV-ROLE` | 409  | A provisioner's role cannot be changed                |

## Types, collections, sessions and export (2d)

Custom item types (**templates**) and **collections** are records in hidden
**data vaults**: one per user and one per organisation. The server sees only
vaults and sealed items, never a template, a collection name or an
assignment. Collections group items across vaults; they carry no rights, and
everyone sees only the items their vault grants let them read (D31).

### Data vaults

A data vault is an ordinary vault with `Vault.dataFor` set: the user id for
the private data vault, the org id for the org data vault. `GET /sync` marks
it with `vaults[].data: true`. A client hides data vaults from every vault
list, the search, the security report, the "rotation recommended" and "change
after exit" lists and the export; their items are records, not items.

- **Create:** `POST /vaults` with `data: true` (default `false`), wrapped like
  any vault: to the own account key, or with `orgId` to the own membership key.
  Its name means nothing (the web app seals `data`). One per user or org:
  `409 DV-EX`. An org data vault is created by owners and admins only
  (`403 DV-ROLE` for a member, checked before `DV-EX`, so a member learns
  nothing about its existence) and never gets an org grant (`orgGrant` is
  `403 DV-OP`, also with D36 on).
- **Sharing:** an org data vault is created together with its only shared
  grant, one for the org's all-members team with role `manage`:
  `POST /vaults` with `data: true` and `orgId` requires
  `teamGrant: { teamId, keyId, envelope }`, the vault key wrapped to the
  all-members team's current key `keyId` (`400 V-IP` without it, and with it
  on any other vault). The server checks it like a team grant: another team
  is `403 DV-OP` (whatever the state of its key), an unknown one `404 O-NF`,
  the all-members team without a key `409 T-NK`, with a stale key
  `409 RO-ORD`, another than its current key `409 RO-VER`. Vault, member grant
  and team grant are written in one transaction, so an org data vault never
  exists without the team grant. A client therefore creates it only while the
  all-members team key is open on it and not stale (the web app says the
  organisation's types and collections are not available yet).
  `POST /vaults/:id/grants` takes no grant for a data vault, and changing or
  revoking one is refused too (`403 DV-OP`). Members reach the org data vault
  through the all-members team key; the member grant of the creating admin goes
  when that admin leaves. Data vaults never count as left without a manager, so
  they never block a leave, a removal or a role change (`409 O-LM`), and a
  `vault_org` key request is never made or fulfilled for them (`403 DV-OP`).
- **Writing:** owners and admins write the items of an org data vault
  (create, change, trash, restore, purge, import); a member's write is
  `403 DV-ROLE`, whatever the grant says. The rotation routes of an org data
  vault are open to owners and admins only too (`403 DV-ROLE`), so a member's
  client skips it: an org data vault stays stale until an owner's or admin's
  client runs the rotation.
- **Not allowed** on any data vault (`403 DV-OP`): renaming it
  (`PATCH /vaults/:id`), a folder tree (`PUT /vaults/:id/folders`), clearing its
  exposure (`DELETE /vaults/:id/exposure`)
  and deleting it, with one exception: the user deletes the own private data
  vault with `DELETE /vaults/:id?withItems=1` (the 2c path for a locked
  private vault, which also removes own types and collections). Deleting an
  organisation deletes its data vault with all records; it does not count
  for `409 O-VE`.

### Records

A record is an item of a data vault. Its blob is the record as JSON, sealed
like an item (`schemaVersion` 1, AAD `wirevault/item-blob/v1`, at most
192 KiB). The core validates every record (`parseDataRecord`,
`dataRecordToJson`); unknown keys of later clients are kept.

```json
{ "kind": "collection", "name": "Kunde Müller", "parentId": "<record id>" }
```

```json
{
	"kind": "template",
	"name": "Router",
	"icon": "server",
	"version": 3,
	"sections": [
		{
			"id": "main",
			"label": null,
			"fields": [
				{
					"id": "f1",
					"type": "text",
					"label": "Host",
					"role": null,
					"required": true,
					"default": null,
					"options": null
				}
			]
		}
	]
}
```

- `parentId` (collections only): 1 to 64 characters, absent or `null` at the top
  level; see [Collections](#collections).
- `name` 1 to 100 characters; `icon` 1 to 32 characters of `[a-z0-9-]`; at
  most 20 sections and 100 fields in all; a field `label` 1 to 200 characters,
  a section `label` optional (`null`) or 1 to 200.
- Section and field ids: 1 to 64 characters, unique across sections and
  fields together (one namespace, as in an item).
- `type`: one of the 15 field types of an item (`text`, `concealed`, `url`,
  `email`, `phone`, `number`, `multiline`, `totp`, `reference`, `date`,
  `monthYear`, `boolean`, `select`, `address`, `sshKey`).
- `role`: `username` (only on `text` and `email`), `password` (only on
  `concealed`) or `null`.
- `options`: only on `select`, and required there: 1 to 50 entries of 1 to 200
  characters.
- `default`: a string on `text`, `url`, `email`, `phone`, `number`,
  `multiline` and `select` (there one of the `options`), a boolean on
  `boolean`, otherwise `null`.
- `version` is at least 1 and goes up by one with every change of the
  template. A client saves a template only from the version it read; a
  different stored version or a `409` is a conflict, nothing is merged.
- A record that breaks a limit is `ITEM_INVALID` (only the size is
  `ITEM_TOO_LARGE`). A record that does not open is left out.
- Deleting a template or a collection is final: a data vault has no trash.
  The client moves the record to the trash and purges it right away
  (`DELETE /items/:id` purges only from the trash). Records still in a data
  vault's trash (from older clients, or a purge that failed) are purged by the
  next client that may write that data vault (the owner for the private one,
  an owner or admin for an org's) after its sync. A record in the trash is
  never saved again. The ids of purged records are dead: the next write of a
  meta or org meta drops them.

### Items of a custom type

An item of a custom type has `type = "t:" + <item id of the template record>`
and `templateVersion` = the template's `version`. The template is looked up
among the own templates and those of the org the item's vault belongs to;
otherwise the type is unknown and the item shows with its own labels.

- **New item** (`newItemFromTemplate`): the template's sections and fields
  with their ids and labels, each with its default or the empty value.
- **Reconcile** (`reconcileItem`): when an item is opened, the client brings
  it up to the current template. Missing template fields are added (empty or
  with the default) right after their template predecessor; fields of the same
  id and type take the template's label and options; nothing is removed or
  retyped, so a field the template dropped or retyped stays as an own field
  with its value. The detail view only shows the result; the editor starts
  from it and saving writes it.
- **Fixed fields:** in the web app the fields of the item's template cannot be
  renamed or removed in the item (a reconcile would bring them back).
- **Required fields** (`missingRequired`): the ids of required template fields
  that are missing, `null`, `""`, an address whose parts are all `""`, or an
  SSH key without a public key (a boolean is never empty). The editor refuses
  to save while there are any. The server does not check this.
- **Change type** (`changeItemType`, target a built-in type or a template):
  the item becomes a new item of the target with the same title and unknown
  keys; fields that match keep their values; of the others, those with a value
  move to a section `other` (`other-2`, … on a clash), keep their type and
  lose their `role`, and blank ones stay behind. The apps do not keep that
  section (`changeType`, `packages/client/src/lib/changeType.ts`): they name
  the fields, ask, and discard the values. Saving writes the change.
- The export holds such items with their fields and labels; templates and
  collections are not exported.

### Collections

- **Personal collections:** records of the own data vault. An item's own
  collections are the ids in `collections` of its `ItemUserMeta`
  (`{ folderId, tags, favorite, lastUsedAt, collections }`). Any item of a vault
  the user reads can go into one; an item shared through an item grant cannot
  (it has no meta of the recipient).
- **Org collections:** records of the org data vault, created, renamed, moved
  and deleted by owners and admins. An item of one of the org's vaults belongs to
  them through its [`ItemOrgMeta`](#itemorgmeta), readable by everyone who
  reads the vault. Changing it needs `write` on the item's vault.
- **Nested:** `parentId` of the record is the id of the collection it lies in,
  of the same data vault. The server knows nothing of it. A parent that does not
  exist counts as the top level, and a circle ends at its first repeat. A client
  refuses to move a collection into itself or one below it
  (`COLLECTION_CYCLE`); there is no limit on the depth.
- A chosen collection shows the items of those below it too.
- **Deleting** a collection deletes those below it as well, the lowest first, so
  that a failure on the way leaves none without its parent. Items stay.
- Changes to collection records and org assignments need the server; they never
  wait in an offline queue (`ORGANIZE_OFFLINE`).
- A write keeps an id unless this client knows it is dead: a collection record
  in the trash, or a record of another scope (another data vault, or not a
  collection). Ids this client has not loaded are kept, since they may be
  newer than its last sync.

#### `ItemOrgMeta`

What everyone in the item's vault shares about it: its
[folder](#folders-of-a-vault) and its org collections. One row per item of a
private or shared vault, sealed JSON (at most 4096 characters sealed):

```json
{ "collections": ["<record id>"], "folderId": "<folder id>|null" }
```

`collections` is empty in a private vault. A client keeps unknown keys when it
writes. An item without a row has neither folder nor org collections.

Sealed with the **item key** (not with the all-members team key), so it moves
with the item through every rotation:

| Domain                       | Fields                                            | Used for      |
| ---------------------------- | ------------------------------------------------- | ------------- |
| `wirevault/item-org-meta/v1` | `item_id`, `item_key_version` (as `item-blob/v1`) | `ItemOrgMeta` |

`aad_item_org_meta("i1", 2)` is
`776972657661756c742f6974656d2d6f72672d6d6574612f7631000000000269310000000400000002`
(vector in `crates/core/tests/vectors/item-org-meta.json`).

- `PUT /items/:id/org-meta` `{ data, itemKeyVersion }` with `If-Match`
  (without the header: no row may exist yet, revision 0, as for
  `PUT /items/:id/meta`). `itemKeyVersion` must be the item's current one
  (`409 RO-VER`, checked under the locks of a rotation; reload and try again). A
  stale revision is `409 S-CF` with the stored row in `current`; the client
  applies its change on top of it. It needs `write` on the vault. An item of a
  data vault is `400 IOM-ORG`, one moved to another vault meanwhile
  `404 IT-NF`, one in a suspended area `409 WC-SUS`. The item's own revision
  does not change, and the server does not check whether the folder exists.
  Answer `{ revision }` with `ETag`.
- `GET /sync` returns `orgMetas: [{ itemId, data, itemKeyVersion, revision }]`
  for the items of the vaults the caller reads, not for items shared through an
  item grant.
- **Rotation:** a vault rotation carries each item's org meta, opened with the
  old item key and sealed with the new one, as `orgMeta: { data,
itemKeyVersion, revision }` in `POST /vaults/:id/rotation/items` (pages of
  `GET …/rotation/items` include it, or `null`). It keeps its revision. If the
  stored org meta was set, changed or removed since the page was read (the
  revision differs, or one is sent where none is stored), the item goes into
  `conflicts`, like a changed item, and is retried after a sync. A wrong
  `orgMeta.itemKeyVersion` is `400 V-IP`. An org meta that does not open
  (unreadable for everyone anyway) does not hold up the rotation: the client
  sends `orgMeta: { revision, dropped: true }` (no `data`, `400 V-IP` with
  it), the server removes the row and records the audit event
  `item.orgmeta.drop` (target the item, `data: { vaultId, reason:
"unreadable" }`). A client never writes over an org meta it cannot open: it
  refuses to change that item's folder and org collections
  (`ORG_META_UNREADABLE`).

### Sessions

The account's sessions (better-auth `session` rows), without their tokens:

- `GET /sessions` → `200 [{ id, createdAt, lastActiveAt, ipAddress,
userAgent, current }]`, newest first, only unexpired ones. `lastActiveAt` is
  the row's `updatedAt`, which better-auth refreshes about once a day, so it
  can be up to a day behind.
- `DELETE /sessions/:id` ends another session at once (`204`). The own current
  session is `400 S-CUR` (sign out instead); an unknown id or one of another
  user is `404 S-NF`.
- `DELETE /sessions` ends all sessions but the current one (`204`).
- Audit event `session.revoke` (no org), with `data.count`: the sessions it
  ended. Expired sessions are signed out already and are not counted (nor
  touched).
- better-auth's own session routes (`GET /api/auth/list-sessions`,
  `POST /api/auth/revoke-session`, `/revoke-sessions` and
  `/revoke-other-sessions`) answer `403 A-OFF`: they hand out session tokens
  and end sessions without the possession proof or an audit event. Signing
  out (`POST /api/auth/sign-out`) works as before.

A browser whose session was ended shows the sign-in page after its next page
load.

### Export policy

`OrgKey.exportAllowed` (default `true`), set by owners and admins with
`PATCH /orgs/:orgId/policy` `{ exportAllowed }` and returned as
`orgs[].policy.exportAllowed` in `GET /sync`. When it is `false`, the web app
does not let a **member** pick that org's vaults for the encrypted or CSV
export; owners and admins always can. An org vault whose org is missing
from the sync counts as blocked. The export chooses vaults (all readable
ones by default) and takes all their folders. The block works in
the client only: the server cannot tell an export from reading. Moving an
item out of the org is the exception: the server refuses it to members
(`403 IT-EXP`, see [Moving an item](#items-format-v1)).

### Endpoints (2d)

| Method | Path                  | Who                  | Body                                    | Success                    |
| ------ | --------------------- | -------------------- | --------------------------------------- | -------------------------- |
| POST   | `/vaults`             | as before            | plus `data?: boolean`, `teamGrant?`     | `201` vault (`data`)       |
| PUT    | `/items/:id/org-meta` | `write` on the vault | `{ data, itemKeyVersion }`, `If-Match?` | `200 { revision }`, `ETag` |
| PATCH  | `/orgs/:orgId/policy` | owner, admin (fresh) | plus `exportAllowed?`                   | `204`                      |
| GET    | `/sessions`           | own                  | none                                    | `200` sessions             |
| DELETE | `/sessions/:id`       | own                  | none                                    | `204`                      |
| DELETE | `/sessions`           | own                  | none                                    | `204`                      |

All need the [proof of possession](#proof-of-possession) (`403 K-PR`).
`GET /sync` adds `vaults[].data`, `orgMetas` and `orgs[].policy.exportAllowed`.
None of the new routes is open to a provisioner's session (`403 PV-SVC`).

### Errors (2d)

| Code      | HTTP | Meaning                                                                                                                                       |
| --------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `DV-EX`   | 409  | The user or org has a data vault already                                                                                                      |
| `DV-OP`   | 403  | Not allowed on a data vault (delete, rename, folders, exposure, any grant change, org grant, a `teamGrant` for another team than all members) |
| `DV-ROLE` | 403  | Only owners and admins create, write or rotate the org data vault                                                                             |
| `IOM-ORG` | 400  | The item is a record of a data vault: it has no folder and no org collections                                                                 |
| `S-NF`    | 404  | No such session, or it belongs to another user                                                                                                |
| `S-CUR`   | 400  | The current session ends by signing out, not here                                                                                             |

## WireCloud mode (2e)

An instance with `AUTH_MODE=wirecloud` takes its accounts, organisations,
roles and teams from WireCloud. Keys, vaults, items and every flow above stay
the same. Set-up and the server's side (events, dormant memberships,
suspension, limits) are in [wirecloud.md](wirecloud.md); this section is what
a client sees.

### `authMode`

`GET /api/v1/instance` always has `authMode: 'local' | 'wirecloud'`. In
`wirecloud` mode it also has `wirecloudUrl` (where WireCloud is),
`wirecloudAppUrl` (where WireCloud's app is, for links),
`registration: 'closed'` and `require2fa: false`.

A client in `wirecloud` mode:

- offers no registration, password, second factor or passkey (those routes
  answer `403 A-OFF`), and only one sign-in:
  `POST /api/auth/sign-in/sso` with `{ providerId: 'wirecloud',
callbackURL, errorCallbackURL }` answers `{ url, redirect }`, and the
  browser goes to `url`. WireCloud sends it back through
  `/api/auth/sso/callback/wirecloud`, which sets the session cookie and
  redirects to `callbackURL` (relative paths such as `/` work). A refusal
  goes to `/login?wc_error=<reason>` (below);
- after the first sign-in creates keys and recovery codes as after a
  registration ([Create keys](#create-keys-first-start-after-registration)),
  and unlocks after every later one;
- treats `401 A-NA` as signed out: a sign-in counts for at most 12 hours;
- gets a fresh session (for the changes that need one) by signing in at
  WireCloud again;
- does not manage members, roles, invitations or teams of a managed
  organisation (`403 A-OFF` or `403 WC-MG`); it may link to
  `wirecloudAppUrl`;
- signs out at WireCloud too: before `POST /api/auth/sign-out` it asks
  `GET /api/v1/wirecloud/end-session` (signed in) for `{ endpoint, params }`
  and, with an endpoint, sends the browser there afterwards (WireCloud's
  `end_session_endpoint` with `id_token_hint` and `client_id`; as a GET
  address up to 8000 characters, above that as a form POST, as the ID token
  can be too long for an address); with `{ endpoint: null }` the sign-out
  stays local.

Only the web app signs in this way. The browser extension and the desktop app
get their own session through the web app
([Browser extension (3)](#browser-extension-3),
[Desktop sessions](#desktop-sessions)); sign-in of the CLI through WireCloud
is not built yet.

### Sync fields (2e)

Only in `wirecloud` mode:

```ts
type Limits = { vaults?: number; items?: number; members?: number };
type SyncDto = {
	/* as before */
	wirecloud: {
		privateSuspended: boolean; // the private area is read-only
		privateLimits: Limits;
		// Organisations whose `members` limit kept the user out.
		refusedOrgs: { orgId: string; name: string }[];
	};
};
type OrgDto = {
	/* as before */
	// Only for an organisation from WireCloud.
	wirecloud?: { managed: true; suspended: boolean; limits: Limits };
	// Only while suspended: the end of the read-only time (ISO time,
	// suspension + 30 days). After it the organisation leaves the sync.
	readOnlyUntil?: string;
	// Only for owners and admins of an organisation from WireCloud: false
	// while no active owner or admin holds the current org key.
	keyHeldByActive?: boolean;
	teams: (TeamDto & { managed: boolean })[]; // WireCloud owns the team
};
```

- A missing limit key means no limit.
- `GET /orgs/:orgId/teams` has `managed` on each team too (and
  `POST /orgs/:orgId/teams` on the new one: always `false`, since a managed
  organisation answers `403 WC-MG`), and for owners and
  admins of an organisation from WireCloud `keyHeldByActive`: `false` when
  no active member holds a wrap of the current team key. Such a key stays
  until a holder returns; a client does not replace it.
- A **dormant** membership is absent: its organisation is missing from
  `orgs`, and vaults it reached only through that organisation are missing
  from `vaults`. When WireCloud gives the access back, the old keys work
  again unless a rotation replaced them in between; then the org key (owners
  and admins) and the team keys come through key requests, and direct vault
  grants have to be given again.
- A vault of a suspended area stays readable and exportable; a client offers
  no change there.

### Errors (2e)

| Code     | HTTP | Meaning                                                                                                   |
| -------- | ---- | --------------------------------------------------------------------------------------------------------- |
| `A-OFF`  | 403  | A local way in (sign-up, password, second factor, passkey, `/api/auth/organization/*`, `/api/v1/admin/*`) |
| `WC-MG`  | 403  | WireCloud manages the teams and their members in this organisation                                        |
| `WC-SUS` | 409  | WireCloud has suspended the area; `details: { scope: 'org' \| 'private' }`                                |
| `WC-LIM` | 409  | The plan's limit is reached; `details: { limit: 'vaults' \| 'items' \| 'members', max }`                  |
| `WC-END` | 403  | The organisation was suspended 30 days ago or more: its read-only time has ended                          |
| `A-NA`   | 401  | Not signed in; in `wirecloud` mode also a sign-in older than 12 hours (the session is deleted)            |

### Sign-in refusals (`wc_error`)

| `wc_error`              | Meaning                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| `no_grant`              | The account has no access to this instance (let in read-only as with `subscription_required`)    |
| `mfa_required`          | WireCloud wants a second factor for this sign-in                                                 |
| `account_suspended`     | The WireCloud account is suspended                                                               |
| `subscription_required` | No active subscription (let in read-only while an organisation or the private area is suspended) |
| `app_not_available`     | The instance is not available to this account                                                    |
| `unknown_audience`      | WireCloud does not know this instance                                                            |
| `email_conflict`        | An account here has the address but is not linked to this WireCloud account, or the reverse      |
| `unknown_role`          | Only companies with a tool role WireVault does not know, and no private access                   |
| `invalid_contract`      | The `wc` claim of the ID token could not be read                                                 |

Other failures of the OIDC sign-in itself come back as
`/login?error=<code>`. A refused sign-in ends every session of the account.

## Browser extension (3)

The browser extension (`apps/extension`, WXT, Manifest V3; Chrome, Edge and
Firefox 140 or newer) is a client like the web app: it links the core as
WebAssembly and shares the API calls, the crypto backend, sync and stores
(`packages/client`) and the item views (`packages/ui`) with the web app. This
section is what it adds to the protocol and how it keeps what it holds.

### `url` field: `match`

A field of type `url` may carry `"match": "domain" | "host" | "regex" |
"never"`; absent means `domain`. `match` on any other field type is
`ITEM_INVALID`. Every client decides with the core:
`url_matches(value, mode, pageUrl, psl)` (WebAssembly:
`urlMatches(value, mode, pageUrl, registrableDomain)`) and
`is_http_downgrade(value, pageUrl)` (`isHttpDowngrade`).

- Only `http` and `https` pages match. A value without a scheme is read as
  `https://`. Hosts are compared in lower case and punycode, without a
  trailing dot.
- `domain`: the same host, or the same registrable domain by the public
  suffix list with its private part (`a.github.io` and `b.github.io` do not
  match). Ports are ignored. IP addresses and hosts without a registrable
  domain (single-label or internal names) match their exact host only. The
  caller supplies the lookup, so the core stays platform neutral (the
  extension: `tldts`, `getDomain(host, { allowPrivateDomains: true })`); a
  lookup that throws, answers a bare suffix or a domain that is not a suffix
  of the host counts as none.
- `host`: the same host and the same port.
- `regex`: the value is a regular expression (Rust `regex` syntax, at most
  500 characters) matched against the whole page URL (anchored as
  `^(?:…)$`). A value that does not compile is `ITEM_INVALID` when saving and
  never matches.
- `never`: the entry is never offered on that value's host and port, whatever
  its other `url` fields say.
- `is_http_downgrade`: the value is `https` (or has no scheme) and the page is
  `http`. The extension then asks before filling and never saves or updates
  such an entry from that page. A `regex` entry on an `http` page asks too,
  as the expression does not say which scheme it means.

### Field type `passkey`

A WebAuthn credential the browser extension or the mobile app created (the
same format on both: a passkey made by one signs in with the other); its value:

```json
{
	"credentialId": "base64url",
	"rpId": "bank.example",
	"userHandle": "base64url",
	"userName": "ann@bank.example",
	"userDisplayName": "Ann",
	"privateKey": "PKCS#8 DER, standard base64",
	"algorithm": -7,
	"signCount": 0,
	"createdAt": "2026-12-11T10:00:00Z",
	"discoverable": true
}
```

The core checks: `credentialId` and `userHandle` are non-empty base64url
without padding, `rpId` is not empty, `privateKey` is a P-256 key,
`algorithm` is `-7` (ES256, the only one), `signCount` fits 32 bits,
`createdAt` is RFC 3339, `discoverable` is a boolean. More keys are allowed
and kept (later WebAuthn fields). At most 8 passkey fields per item; more is
`ITEM_INVALID`, also when a merge would produce them. The web app shows the
relying party, user name and creation date, never the private key (also not
in the history). An import never brings passkeys (`PASSKEY_NOT_IMPORTED`).

What the extension and the mobile app answer (the app as an Android
Credential Manager provider and through the iOS credential provider
extension, keys made and used by the Rust core): attestation `none`, flags
UP, UV, BE and BS (backup eligible and backed up: the passkey syncs with the
vault), AT on creation; `clientDataJSON` with `crossOrigin: false`. The
signature counter is always 0 (WebAuthn's "no counter", as synced passkeys send)
and never written back: a sign-in changes nothing in the item and adds no
history version.

### Extension session

The extension never signs in itself and never calls `/api/auth/*`. It gets a
session of its own through the web app:

- `POST /api/v1/extension/sessions` (no body) needs a cookie session signed
  in at most 10 minutes ago, else `403 A-RA` (the web page then shows its
  "sign in again" prompt and tries once more). At most 10 calls per minute.
- `201 { token, sessionId, userId, name, email }`, once (the popup names the
  account with them; its token cannot ask `/api/auth`): `token` is
  `<session token>.<signature>`, the form better-auth's `bearer` plugin
  accepts in `Authorization: Bearer`. The session's user agent starts with
  `WireVault extension` (then the browser's); this is how the server tells
  extension sessions apart.
- At most 10 extension sessions per account: a new one ends the oldest. Audit
  event `session.extension.create` with `data.ended`.
- The session is never fresh (`403 A-RA` wherever a fresh sign-in is needed,
  so it cannot mint another one), and better-auth refuses it on `/api/auth/*`
  as a bearer header and as a cookie (`403 PV-SVC`). The extension uses
  `/api/v1` only. It unlocks with the master password and proves possession of
  the account key for its own session, as the web app does.
- It is listed in `GET /sessions` like any session and can be ended there.
  The extension disconnects with `DELETE /sessions/:ownId`: for an extension
  session ending itself this needs no possession proof and no second factor
  (also under `require-2fa`), and is not `S-CUR`.
- In `wirecloud` mode the 12-hour limit applies from the extension session's
  own creation: then `401 A-NA`, the session is deleted, and the extension
  says so and connects again through the web app. Otherwise it lives as long
  as any other session.

### Handing the token over

1. In the popup the user enters the server address (`https`, plain `http`
   only for `localhost`). The extension asks for the host permission of that
   origin, registers a content script for that host (at runtime, not
   persisted, at `document_start`), notes the origin as "connecting" and
   opens `<server>/connect-extension`.
2. The page needs a signed-in browser (else the sign-in page). On the user's
   click it first posts `{ type: 'wirevault:hello' }` to its own origin and
   waits up to 5 seconds for `{ type: 'wirevault:ready' }`: the content script
   passes the hello on, and the background answers only while a connect to
   `sender.origin` is in progress. Without that answer the page says the
   extension was not found and creates no session. With it, the page creates
   the session and posts
   `{ type: 'wirevault:connect', token, sessionId, userId, server, name, email }`
   with `window.postMessage` to its own origin. The token is never in a URL,
   in storage or in the page. The background keeps `name` and `email` only as
   text (the popup's avatar shows the name's initials, else the server's).
3. The content script takes a message only if `event.origin` is the page's
   origin and `event.source === window`, and passes it on. Match patterns
   cannot name a port, so the background checks the rest: a connect to that
   origin is in progress, and `sender.origin` (as the browser reports it) and
   the message's `server` both equal it, scheme, host and port. The page takes
   `wirevault:ready` and `wirevault:connected` only from its own origin and
   window too.
4. The background keeps the session and removes the content script; the
   content script answers the page `{ type: 'wirevault:connected' }`. Only
   then does the page show success.

### What the extension keeps where

- **Bearer token and session id:** the extension's IndexedDB, which content
  scripts (running with the page's origin) cannot open. Without the master
  password it opens no data.
- **Offline copy:** the server's answers to `GET /sync` and `GET /keys/me`
  as sent (contents sealed; ids, times and org names plain, as on the server),
  also in the extension's IndexedDB. The vault opens and reads from it when
  the server cannot be reached; nothing is edited offline.
- **Unlocked state:** the account key in `storage.session` (memory only,
  gone when the browser ends, kept when the browser stops the service
  worker). Chrome and Edge keep content scripts out of it
  (`setAccessLevel('TRUSTED_CONTEXTS')`); Firefox has no access levels, so
  there it is sealed with AES-GCM under a non-extractable key in the
  extension's IndexedDB. Never in `storage.local`.
- **Per-tab secrets** in `storage.session`, sealed the same way: a sign-in
  the page sent (from the user's trusted typing or the generated password,
  2 minutes from the last change) and the generated password of the tab
  (30 minutes from the last generation). Gone with the tab, at lock and once
  used.
- **Settings** (`storage.local` or the extension's IndexedDB): server address,
  auto-lock minutes, the "never save on this site" hosts, passkeys on or off
  and the hosts where the browser answers passkey calls.
- **Locking:** after 15 minutes without use (1 to 240, or only when the browser
  ends), when the screen locks, from the popup. Copied secrets leave the
  clipboard after 30 s. Sync: at unlock, every 5 minutes while unlocked, and
  when the popup opens (at most every 30 s); open key requests are fulfilled
  as in the web app.

### Filling, saving and passkeys

Content scripts on pages run only while the user has granted the optional
`<all_urls>` permission. While it is missing, the connected popup shows
"Allow on all sites", which asks the browser from the user's click
(`permissions.request`); the background registers the scripts when it is
granted and removes them when it is taken back. Every decision is the
background's, with the frame's address as the browser reports the sender,
never as a page says.

- **Offers:** the readable login entries whose `url` fields match the frame
  and, in a sub frame, the top page too (a sandboxed frame gets nothing where
  the browser reports the sender's origin). The
  list shows title and user name only, in a closed shadow root. A foreign
  frame (one whose own site's entries would not fit the top page) shows no
  icon.
- **Fill:** only after the user's trusted click on an entry or the shortcut
  (Ctrl+Shift+L), never on page load, never into hidden fields (`display`,
  `visibility`, zero size, outside the window, `aria-hidden`, covered). The
  background checks the entry against the asking frame again before it hands
  out user name, password or one-time code. Clicks on the overlay count only
  when they are trusted and the overlay has been visible and unstyled by the
  page (opacity, filter, clip-path, mask, blend mode, a transform, `scale`,
  `rotate` or `translate` that does more than move or enlarge it, a motion
  path, `zoom` below 1, hit test) for at least 300 ms, measured per frame; a
  filter that keeps the page readable on `html` or `body` (a dark mode,
  grayscale; not `opacity`, `blur`, a brightness or contrast outside
  50–200 %, a half inversion, or one function twice on both together)
  counts as unstyled, and a click refused that way says so in the list.
  From the keyboard: arrow down in the field opens the list on its first entry,
  Escape closes it, Enter counts on the focused entry only. A field not in
  the window (below it, say) stays empty with a hint to scroll there and
  pick again. A one-time code is filled into a code field or copied once
  the login went in (cleared after 30 s). A user name from the first step
  of a two-step sign-in narrows the next step's list for 5 minutes, on the
  same site only.
- **Save and update:** after a sign-in, registration or password change form
  was sent, the question to save the login or update the entry with that
  user name (in any case). Only trusted typing or the background's own
  generated password counts; the input recorder listens on the window in the
  capture phase from `document_start`, before any page script, so a page
  that changes the field after a keystroke gets nothing out. Nothing is kept
  while locked, from a foreign frame or for a "never" host; one capture per
  frame and form, for 2 minutes, sealed in `storage.session`. A page can
  bring up the question but never write: the write needs the user's trusted
  click on the question for exactly that capture, and what is written comes
  from the background. If the sign-in form comes back with the same user
  name, the sign-in failed: no question. From an `http` page an `https`
  entry of that user is neither updated nor copied (no question), and a
  `regex` entry of that user is updated only after a second click. Save and
  update questions are the same size: with several vaults to write to, the
  update keeps the place of the vault choice; with one, neither shows it. A
  save holds its tab until the server answers or the request fails, so a
  second click never saves twice. "Never on this site" is listed in the
  popup's settings and can be removed.
- **Generator:** in registration and new-password fields of the page's own
  frames, 20 characters by the web app's defaults.
- **The WireVault web app itself** (the connected server's origin, in the
  frame or the top page): no overlay, no offers, no fill, no generator and
  no save question there, so its master password never goes into the vault.
- **Passkeys:** `navigator.credentials.create/get` are wrapped in the page's
  world. The relying party must be the frame's host or a registrable suffix
  of it (never a public suffix), checked against `sender`; a foreign `rpId`
  goes to the browser without a question (it applies its own `rpId` and
  Related Origin Requests checks), and WireVault never signs for it. Nothing
  is created or signed
  before the user's trusted click in the question. Calls from cross-origin
  frames, `mediation: 'conditional'`, other algorithms than ES256, calls while
  locked, without a matching passkey, with passkeys switched off or declined go
  to the browser's own implementation unchanged. An `excludeCredentials` hit
  first asks the user, then answers `InvalidStateError`; declined, the browser
  answers (as for any declined question). Aborts give `AbortError`.

## Desktop app (4)

### Desktop sessions

The desktop app never signs in itself and never calls `/api/auth/*`. It gets
a session of its own through the web app, with a one-time code bound to a
PKCE challenge (RFC 7636, `S256`). The CLI (phase 5) uses the same endpoints
with `kind: 'cli'`, see [CLI sessions](#cli-sessions-5).

1. The app makes a `verifier` (43 to 128 characters from `[A-Za-z0-9-._~]`)
   and its `challenge`: base64url without padding of SHA-256(`verifier`),
   exactly 43 characters. It opens a loopback listener and
   `<server>/connect-desktop` with port, state and challenge.
2. On the user's click the page calls `POST /api/v1/desktop/codes` with
   `{ challenge, kind? }`. This needs a cookie session signed in at most 10
   minutes ago, else `403 A-RA` (the page then asks to sign in again). A
   challenge of the wrong length or with other characters, or a `kind` other
   than `desktop` (the default), `cli` or `mobile`, is `400 V-IP`.
   `201 { code }`: 32 random bytes, base64url without padding. The server
   keeps only SHA-256(`code`), the challenge, the kind and the account, for
   60 seconds.
   Expired codes are deleted when a new one is created.
3. The page sends the browser to the app's loopback listener with the code.
   The app calls `POST /api/v1/desktop/sessions` with `{ code, verifier }`, no
   sign-in, at most 10 calls per minute and address (`429 RL`). The desktop
   app makes this call in Rust, before the server's origin enters its
   WebView's HTTP scope, and answers the waiting browser only after it (in
   German or English after `Accept-Language`).
   `201 { token, sessionId, userId, name, email }`, once (name and email
   for the kinds `desktop` and `mobile`, not for `cli`): `token` is
   `<session token>.<signature>`, the form better-auth's `bearer` plugin
   accepts in `Authorization: Bearer`.
4. An unknown, expired or already used code, or a verifier whose SHA-256 is
   not the challenge, gives `400 DC-CODE`, all alike. The code is gone after
   the first exchange whatever the outcome: a wrong verifier uses it up. A
   code or verifier of the wrong form is `400 V-IP` (the code is kept). The
   code alone is worth nothing without the app's verifier.

The session:

- Its user agent starts with `WireVault desktop` (then the app's own); this
  is how the server tells desktop sessions apart.
- At most 10 desktop sessions per account: a new one ends the oldest desktop
  session (extension sessions are counted on their own). Audit event
  `session.desktop.create` with `data.ended`.
- Like an [extension session](#extension-session): never fresh (`403 A-RA`
  wherever a fresh sign-in is needed, so it cannot ask for a code or open an
  extension session), refused on `/api/auth/*` as a bearer header and as a
  cookie (`403 PV-SVC`), listed in `GET /sessions`, and it ends itself with
  `DELETE /sessions/:ownId` without a possession proof or a second factor.
  The app unlocks with the master password and proves possession of the
  account key for its own session, as the web app does.
- In `wirecloud` mode the 12-hour limit applies from the desktop session's
  own creation: then `401 A-NA` and the session is deleted.

### Mobile sessions (8)

The mobile app (Android, iOS) connects like the desktop app, through the same
two endpoints, with `kind: 'mobile'` in `POST /api/v1/desktop/codes`. The kind
is stored with the code and taken from it at the exchange, as for the CLI.

- **Sign-in:** the app opens `<server>/connect-mobile?state&challenge` (state
  22 to 64, challenge exactly 43 characters of `[A-Za-z0-9_-]`) in the
  browser. On the user's click the page asks for the code and sends the
  browser to `wirevault://connect?code=…&state=…`; the app checks `state`
  and exchanges the code with its verifier. For a code of kind `desktop` or
  `mobile` the exchange's answer adds the account's `name` and `email`:
  `201 { token, sessionId, userId, name, email }` (the app names the account
  on its unlock screen; its token cannot ask `/api/auth`).
- **Versions:** `GET /api/v1/instance` carries `version` (the server's
  version, one for all parts) and `minMobileVersion` (the oldest mobile app
  that may still write). An older app says so (M-Update) and only reads. A
  server without `version` is older than mobile sessions (no
  `/connect-mobile`): the app does not connect there and says the server is
  too old.
- The session's user agent starts with `WireVault mobile` (then the app's
  own); the session list shows "WireVault mobile (Android|iOS)". At most 10
  mobile sessions per account, counted apart from the other kinds; audit
  event `session.mobile.create` with `data.ended`. Otherwise it is a client
  session like the desktop one.
- **Server address:** Settings, "Connect a phone", shows a QR code that holds
  only the server's public base URL (no token, no code): `publicUrl` of
  `GET /api/v1/instance` (the server's `PUBLIC_URL` without a trailing
  slash; behind a proxy the browser's address may be one the phone cannot
  reach), the page's own origin where the server has none.

### CLI sessions (5)

How to use the CLI: [cli.md](cli.md). This section is the protocol and the
exact rules behind it.

The CLI connects like the desktop app, through the same two endpoints: it
asks the page for a code with `kind: 'cli'`. The kind is stored with the
code; `POST /api/v1/desktop/sessions` takes it from there (an unknown body
field is dropped), so whoever holds a code cannot change its kind. The
session differs from a desktop session only in:

- its user agent starts with `WireVault CLI` (then the CLI's own,
  `WireVault CLI/<version> (<os>)`; the web app's session list shows
  "WireVault CLI (<os>)");
- at most 10 CLI sessions per account, counted apart from desktop and
  extension sessions; audit event `session.cli.create` with `data.ended`.

The CLI (`crates/cli`) uses the session as bearer on `/api/v1` only, never
on `/api/auth`: a cookie session with its user agent would count as a CLI
session.

- **Sign-in** (`wirevault login`):
  `/connect-cli?mode=loopback&port&state&challenge` with a listener on
  `127.0.0.1` under the desktop app's rules (exact path and `Host`, `state`
  compared in constant time, 8 connections at once, 5 s per request, 5 minutes
  in all), or with `--no-browser` `/connect-cli?mode=paste&state&challenge` and
  the code pasted. The token, session id and user id go to the OS keyring
  (service `com.wirecore.wirevault`, account `cli:<origin>`); without a usable
  one, to `<config>/wirevault/token-<hash>` (0600) with a warning. `<hash>` is
  the first 8 bytes of SHA-256 of the origin, in hex.
- **Unlock** (`wirevault unlock`): the password wrap from `GET
/api/v1/keys/me`, Argon2id with its stored parameters, the account key
  checked against the public key, then the
  [proof of possession](#proof-of-possession) for the session. The CLI makes a
  random 32-byte session key and writes the account key sealed with it (AEAD,
  AAD `wirevault/cli-session/v1` over origin and user id; core
  `seal_cli_session`, vectors `crates/core/tests/vectors/cli-session.json` from
  `scripts/vectors/cli-session.mjs`) to `<config>/wirevault/session-<hash>.bin`
  (0600, a temp file renamed over it). It prints the session key, base64url,
  as `export WIREVAULT_SESSION=…`. Without the variable, with another key
  or with a damaged file the CLI is locked (exit code 4). `wirevault lock`
  deletes the file; `wirevault logout` ends the session
  (`DELETE /api/v1/sessions/:id`) and deletes token and file.
- **Server addresses:** the desktop app's rule: `https`, or `http` only for
  this machine and private network addresses (with a warning). The
  provisioner follows it too. Unlike the desktop app, the CLI has an opt-in,
  `--insecure-http` or `WIREVAULT_INSECURE_HTTP=1`: `http` to any host (a
  compose service name such as `http://wirevault`), with a warning on
  every call that reaches the server (one line on stderr per process, also
  for a server `login` stored that way); credentials in the address and
  other schemes stay refused.
- **Modes**, for `read`, `run`, `inject`, `item list|get` and `status`
  (writing and `ssh-agent`: see below): the token mode if `WIREVAULT_TOKEN`
  is set; else the desktop mode if the [desktop socket](#desktop-socket)
  answers `hello` within its limits with `unlocked` and `integration` true;
  else standalone. A `WIREVAULT_TOKEN` that is not UTF-8 is exit code 2,
  unless `--mode standalone` or `--mode desktop` is given (they do not read
  it). `--mode desktop|standalone|token` forces one: forced, a
  desktop app that is not reachable or has the integration off is exit
  code 3 ("start the desktop app and turn on its desktop integration
  (Settings)"), a locked one exit code 4 ("unlock the WireVault desktop app"),
  the token mode without `WIREVAULT_TOKEN` exit code 2. `wirevault status` names
  the mode: in the desktop mode the app's account; in the token mode the server
  from `WIREVAULT_SERVER` and whether the token holds (it signs in, asks
  `GET /keys/me` and ends the session; `token: not accepted` is exit code
  3, or 2 for a token of the wrong form); standalone, without a request to the
  server, the server, signed in, locked or unlocked.
- **Desktop mode**: the CLI asks the app over the socket (client in
  `desktop_ipc::client`): `hello`, `list` (approved in the app), resolves the
  reference against the refs as below (an org by id or name, the id
  first; a built-in field also by the label the app shows, the
  template's), checks the field rules, `read` (approved in the app), and
  `hello` again. Only if both `hello` name the same server and user and the
  app is still unlocked does the value go out; an account switch meanwhile
  is exit code 3, a lock exit code 4, both without a value. The app's
  answers map to exit codes: `locked` 4, `denied` with the reason
  `account_changed` 3 (as the CLI's own check), other `denied` and
  `unsupported` 6, `not_found` 5. On Windows the client first checks that
  the pipe's server runs as the own user; a pipe of another user counts as
  no app (exit code 3, nothing sent). A `totp` field gives its current
  code with or without `?attribute=totp`; an `sshKey` its public key,
  `--reveal-private` is exit code 6.
- **Token mode** (`WIREVAULT_TOKEN` set, an
  [automation account](#service-accounts-5) token): it wins over the other modes
  and never touches the keyring, the token file or the session file. A set
  variable that is not UTF-8 is exit code 2. The server is `WIREVAULT_SERVER`,
  required (exit code 2 without it, before any request), under the address rule
  above; never the server of `login`, which would receive the token's `authKey`.
  The CLI parses the token, derives `authKey` and `wrapKey` (core
  `parse_service_token`, `service_token_keys`), signs in with
  `POST /service/token-session`, opens the account key in memory
  (`open_service_key`), syncs, reads, and ends the session with
  `DELETE /sessions/:id` when it is done (best effort, at most 3 s). A
  `401` at any step (`SA-TOK`: expired, revoked or unknown; `A-NA`: revoked
  meanwhile) is exit code 3 with a message naming the token. A `429` at
  sign-in is tried once more after `Retry-After` (at most 5 s, else 2 s),
  then exit code 1; a `404` there (a server without service tokens) is exit
  code 1 ("update the server").
- **References** `wv://<vault>/<item>/<field>`, for an org vault also
  `wv://<org>/<vault>/<item>/<field>`, optionally `?attribute=totp` (no other
  query). A part with `/`, `?` or `%` is percent-encoded (`%2F`, `%3F`,
  `%25`); other characters stay as they are. Each part is an id or a name
  (org name, vault name, item title, field label; a built-in field has no
  label, so it goes by its id, e.g. `password`). An id wins over a name.
  Names are compared byte for byte: no case folding, no Unicode
  normalisation. Only vaults the account opens count, and an item only in
  its resolved vault; items that do not open are no candidates (a note on
  stderr gives their count only). No match is `not_found: …`, several
  `ambiguous: …` with the candidates' ids, both exit code 5; a malformed
  reference exit code 2.
- **Shared items** (item grants) are in the pseudo-vault `shared`:
  `wv://shared/<item>/<field>` (never with an org part). A real vault with
  the id or name `shared` wins over it. The CLI opens them as the web app
  does ([Shared with me](#shared-with-me-sync)), with the sender keys of
  `GET /orgs/:orgId/members` and `GET /people`; it reads them only (`item
edit` and `delete` refuse the vault `shared`). A service account never
  gets item grants: the token mode asks no key route and finds no `shared`.
  In the desktop mode the desktop app's list names a shared item with its
  real vault id (no name).
- **`wirevault read <reference>`** prints exactly the value, with a line
  break only when stdout is a terminal; errors print nothing on stdout. A
  `passkey` field never (exit code 6). A `totp` field gives its stored
  secret, with `?attribute=totp` the current code. An `sshKey` gives its
  public key, the private key only with `--reveal-private`. Other values that
  are not text as JSON, a field without a value as `""` (as the
  [desktop socket](#desktop-socket)'s `read`).
- **`wirevault run [--env-file <file>]… [--no-masking] -- <command>…`**
  starts the command with its references resolved. A reference is a
  variable whose whole value is a reference: in the current environment or
  in an env file (`KEY=value` lines, `#` comments, an optional `export `,
  one pair of quotes stripped; a file's value wins over the environment's,
  a later file over an earlier one; a malformed line is exit code 2 naming
  file and line, never its content). Values follow the rules of `read`
  without `--reveal-private`. Every reference is resolved before the
  command starts, in one mode session (in the desktop mode one `list` and
  one approved `read` per reference); one that fails ends `run` with its
  exit code, naming the variable, and the command never starts. The token
  session has ended before the command starts. The command's exit code is
  passed through; on Unix a death by signal is `128 + signal`, and SIGINT
  and SIGTERM sent to `wirevault` are forwarded to it (a SIGINT not when
  `wirevault` runs in the terminal's foreground group, where the terminal
  sends it to the command itself). On Windows Ctrl-C reaches the command
  through the shared console. A command that cannot be started is exit
  code 1.
- **Masking in `run`:** the command's stdout and stderr are pipes, each
  with its own masker: every value of at least 4 bytes, and of a
  multi-line value also each line of at least 4 bytes, is masked, also
  when the command writes it in pieces. So are the values of
  `WIREVAULT_TOKEN` and `WIREVAULT_SESSION` as the command sees them; they
  stay in its environment (a nested `wirevault read` works). Every
  occurrence counts, overlapping ones too (Aho-Corasick over all
  occurrences); each run of bytes they cover becomes one
  `<concealed by WireVault>`, so two values that overlap or follow each
  other directly give one marker and no part of either shows. Of each read
  only the longest tail that is a proper prefix of a value is held back,
  and at the end of the stream written masked if it is a whole value; see
  the [spike](spikes/cli.md#3-masking-in-run-across-buffer-boundaries).
  Shorter values and lines are not masked: one warning on stderr names
  their count, never them. Limits: a value the command transforms (base64,
  JSON or URL escaping, a line break inserted, upper case) is not
  recognised; and as the command writes into pipes, programs that check
  `isatty` change their output (colours, prompts). `--no-masking` hands it
  the terminal unmasked. `run` waits for both pipes to close, so a
  background process that keeps them open keeps `run` waiting.
- **`wirevault inject [-i <template>] [-o <file>] [--force]`** replaces
  each `{{ wv://… }}` (blanks inside the braces allowed) of the template
  (default stdin) with its value by the rules of `run`; other `{{ … }}`
  stay. All references resolve before anything is written; an error names
  the template line, as does a `{{ wv://` without a closing `}}` (exit
  code 2). With `-o` the file is created with mode 0600 (Unix):
  an existing file is exit code 2 before any request unless `--force`;
  the content goes to a temp file beside it (0600), then is renamed over
  it, so a failure leaves neither part of it nor a temp file, and with
  `--force` the old file stays as it was. Without `-o` the result goes to
  stdout.
- **`wirevault item list [--json]`** lists every item with title, id,
  vault (`<org>/<vault>` for an org vault), type and field names (id,
  label, type), never a value; a table or JSON. In the desktop mode the
  app's `list` (approved there), which names no item type.
- **`wirevault item get <wv://vault/item> [--json] [--reveal-private]
[--raw]`** (`wv://<org>/<vault>/<item>` for an org vault) shows an item's
  fields with values by the rules of `read`: a `passkey` without a value, an
  `sshKey` its public key, the private key only with `--reveal-private`.
  Control characters in a value (terminal escape sequences, e.g. from a
  Reverse Send note) are shown escaped (`\u{1b}`, `\r`); `--raw` prints
  values exactly as stored. Titles, labels and attachment names never
  carry control, bidi or zero-width characters (`?` instead).
  In the desktop mode each value is an approved `read` of the app (a
  `totp` as its current code), and `--reveal-private` on an item with an
  SSH key is exit code 6. Standalone and token mode also list the item's
  attachments (name, size, id; never the content or the file key).
- **`wirevault item attachment get <wv://vault/item> <name|id> -o <file>
[--force]`** writes one attachment to a file (mode 0600), in the
  standalone and the token mode (automation accounts may download). The id
  wins; a name must be unique (`ambiguous`, exit code 5). An existing file
  needs `--force`. The file is opened block by block into a temp file beside
  the target and renamed over it after the reader's `finish()`; a stream
  that stops early or does not open leaves no file (exit code 1); Ctrl-C or
  SIGTERM removes the temp file too (exit code 130). The
  desktop mode cannot transfer files over its socket: exit code 6.
- **Writing** (`item create`, `item edit`, `item delete`) works in the
  standalone mode only: the desktop mode is exit code 6 ("writing is not
  available through the desktop app; use `--mode standalone`"), as is the
  token mode ("service accounts are read-only"), both before any request.
  Each command syncs, then writes as the web app does (`stores/items.ts`),
  with the same core functions. The vault needs the role `write` or
  `manage` (else exit code 6 before any write); a `403` of the server is
  exit code 6 too. So is a vault WireCloud suspended (the private area
  by `wirecloud.privateSuspended`, an org vault by its org's
  `wirecloud.suspended`, as the web app's `canWrite`), before any write;
  a `409 WC-SUS` of the server is exit code 6 as well. A vault whose key is
  being rotated takes new content only under the new key, and only once its link
  opened (`writeKey`); otherwise, and for an item not moved to the new key yet,
  nothing is written (exit code 1; the web app moves the item first). Data
  vaults (templates, collections) are never a target: they are not among the
  vaults the CLI sees (exit code 5). On `403 K-PR` the proof is repeated
  once.
- **Fields** for `create` and `edit`: `--field <name>=<value>` sets the
  field whose id, else label, is `<name>`, by the rules of a reference (no
  match or several: exit code 5, never a guess; a built-in field by its
  id, e.g. `password`); `--field <name>:<type>=<value>` adds a field of
  that type labelled `<name>` to the first section (types as the web
  editor offers them: `text`, `concealed`, `url`, `email`, `phone`,
  `number`, `multiline`, `totp`, `reference`, `date`, `monthYear`,
  `boolean`, `address`, `sshKey`; `select` needs options, so not here).
  The value `-` is read from a hidden prompt on a terminal, or else from
  stdin (one line break at its end dropped; only one such value per call).
  The prompt reads one line, so a multi-line value (`sshKey`, `multiline`)
  must be piped (`--field key=- < id_ed25519`) or come via `--json`; `-`
  for such a field on a terminal is exit 2;
  a `concealed`, `totp` or `sshKey` value given on the command line is
  written with a warning on stderr. `--json <file>` (`-`: stdin) instead
  of `--field` takes a JSON object of `"<name>[:<type>]": <value>`. Values
  by type: a `boolean` `true` or `false`, an `address` a JSON object with
  `street`, `city`, `postalCode`, `region` and `country`, a `select` one of
  its options, an `sshKey` the key's text (private or public, imported by
  core `ssh::import` as the web app's import; one with a passphrase is
  exit code 2); in `--json` other non-string values go in as they are.
  The whole item is then checked by the core (`to_json`, the web editor's
  `validateItem`: dates `YYYY-MM-DD`, months `YYYY-MM`, limits); an
  invalid one is exit code 2 and nothing is sent. A `passkey` field is
  never set, changed or added (exit code 6); a `file` field or a type the
  CLI does not know is exit code 2. Required fields of a custom template
  are not checked (the CLI does not read templates).
- **`wirevault item create --vault <vault> --type <type> --title <title>
[--field …]… | [--json <file>]`**: `<vault>` is a name or id, `<org>/<vault>`
  for an org vault (parts %-encoded as in a reference). `<type>` is a
  built-in type (`login`, `note`, `card`, `identity`, `sshKey`,
  `apiCredential`; else exit code 2), the item core `new_item` of it. The
  CLI makes a UUIDv7 and a random item key, seals the item key with the
  vault's current key (`seal_item_key`, AAD `item_key(vault, version)`) and
  the item with the item key (`seal_item_blob`, AAD `item_blob(id, 1, 1)`),
  and sends `POST /vaults/:id/items` with `id`, `itemKey`,
  `itemKeyVersion: 1`, `vaultKeyVersion`, `schemaVersion: 1` and `data`.
  stdout gets the new id.
- **`wirevault item edit <wv://vault/item | id> [--title <title>]
[--field …]… | [--json <file>]`** changes the title and the named fields
  only; every other field, unknown keys and fields of types the CLI does
  not know (a later client's, a custom template's) stay as they are. It
  seals with the item's key and key version and sends `PUT /items/:id`
  (`data`, `schemaVersion`) with `If-Match` the revision it read. On
  `409 S-CF` it opens `current`, merges as in [Merging](#merging) (core
  `merge(read, edit, current)`) and sends the merge once more with the
  revision of `current`; as the web app, the edit wins a field both
  changed, and stderr names those fields (the other value stays in the
  item's history). A second `409`, or a `current` that is gone or does not
  open, is exit code 1 and nothing more is written. Nothing on stdout.
- **`wirevault item delete <wv://vault/item | id> [--yes]`** moves the
  item to the trash as the web app does: `POST /items/:id/trash` with
  `If-Match`. On a terminal it asks first (`y` or `yes`; anything else is
  exit code 1, nothing deleted); without a terminal `--yes` is required,
  else exit code 2 before any request. By id, an item that does not open
  can be trashed too. A `409` is exit code 1: changed meanwhile, nothing
  deleted.
- **`wirevault generate`** prints a password from the core generator with
  the web app's defaults and bounds (`--length` 4–128, default 20;
  `--no-lower`, `--no-upper`, `--no-digits`, `--no-symbols`,
  `--avoid-ambiguous`), or with `--passphrase` a passphrase (`--words`
  3–20, default 5; `--separator` at most 3 characters, default `-`, empty
  only with `--capitalize`; `--include-number`). Only the result, with a
  line break only on a terminal; other options are exit code 2.
- **`wirevault breach check`** reads a password from stdin (one line
  break at the end dropped) or a hidden prompt on a terminal, never from
  the command line, and asks the [leak check](#leak-check) as the web app
  does: only the first 5 hex characters of the SHA-1 of the NFC form go to
  the server (core `breach_query`), the count is found locally
  (`breach_count`), a `429` is retried after 2, 4 and 8 s. It prints
  whether and how often the password appears; exit code 0 either way. It
  needs the standalone session (`login`, no unlock): automation accounts
  may not use the route, so the token mode is exit code 6 before any
  request, and `--mode desktop` exit code 2. `503 B-OFF` and other failures
  are exit code 1, never "not found".
- **`wirevault ssh-agent --key <reference> [--key …] [--socket <path>]
[--confirm]`** is an SSH agent without a window for the named keys only,
  in the standalone and the token mode. It chooses its mode on its own:
  the token mode if `WIREVAULT_TOKEN` is set, else standalone; the desktop
  app is never asked. `--mode desktop` is exit code 6 at once (the app has
  its [own agent](#ssh-agent)); not signed in or locked, the error points
  at `wirevault unlock` and at the app's agent. A key is an `sshKey` field
  (`wv://<vault>/<item>/<field>`) or an item with exactly one `sshKey`
  field (`wv://<vault>/<item>`), each with `<org>/` in front for an org
  vault. Three parts fit both forms: each reading is resolved as far as
  its item; if both find an item, or either is `ambiguous`, it is
  `ambiguous` (exit code 5). A reading gives way to the other only when
  its vault or item is `not_found`; the item found must hold the key (a
  field of another type is exit code 2, never a reason to try the other
  reading). Every key resolves before anything listens;
  an error ends it with its code (a field of another type 2, no private
  key 5, DSA and `sk-` keys 6, as the app does not offer them) and nothing
  listens. Protocol, answers, bounds and socket rules are the
  [SSH agent](#ssh-agent)'s (crates `ssh-agent-proto` and `local-listen`):
  `ssh-add -L` lists exactly the named keys with the item title as
  comment; adding, removing and locking are refused (`FAILURE`); RSA signs
  with SHA-256 or SHA-512 by the request's flags. Address:
  `$XDG_RUNTIME_DIR/wirevault/cli-ssh-agent.sock` (else
  `~/.wirevault/cli-ssh-agent.sock`), Windows
  `\\.\pipe\wirevault-cli-ssh-agent`, never the app's; `--socket` gives
  another (made absolute). The listener keeps its folder at 0700, so the
  folder of `--socket` must not exist yet (it is then created 0700) or be
  a private folder (0700) already: an existing folder open to others (a
  home, a project) is exit code 2 and is never changed. A socket another
  process listens on is exit code 1. It runs in the foreground: stdout gets
  `export SSH_AUTH_SOCK=<path>` (quoted for the shell when needed; Windows
  the pipe), stderr the process id and one line per signature (key,
  fingerprint, process, host), never key material. Run it in a terminal or
  service of its own, as `eval "$(…)"` would wait for it to end.
    - **Keys in memory:** the sealed items of the named keys and the keys of
      their vaults (the other vault keys are dropped after the sync; in the
      standalone mode the account key too, in the token mode the session keeps
      it). Each signature opens the item, copies the private key, wipes the
      item's texts, signs, checks the signature against the listed public key
      and drops the copy (zeroized). The public keys stay.
    - **`--confirm`** asks on the terminal (`/dev/tty`, Windows the console)
      before each signature, with the item title, the key's fingerprint, the
      process (name and id from the socket's peer data) and, for a login, the
      host key's fingerprint from `session-bind@openssh.com`; `y` or `yes`
      signs; input typed before the question is discarded first
      (`tcflush`, Windows `FlushConsoleInputBuffer`). One question at a time: a
      request that does not get its turn within 60 s is refused. Without a
      terminal (no `/dev/tty`, a service) every signature is refused, with a
      warning at the start; in a shell's background (`&`) reading the terminal
      stops the process, so run it in the foreground of its own terminal.
    - **End:** SIGINT, SIGTERM or SIGHUP (Windows Ctrl-C) ends it with exit
      code 0. Standalone, `wirevault lock` (or `logout`, an `unlock` in
      another shell) ends it with 4: the session file must open with its
      `WIREVAULT_SESSION`, checked every 5 s and before each signature. In
      the token mode the session's `expiresAt` (required: a sign-in without
      one is exit code 1; checked every 5 s and before each signature) or a
      `401` of `GET /keys/me` (asked every 60 s and before each signature) ends
      it with 3; a server it cannot reach does not, only the expiry does. On the
      way out the socket is removed and the token session ended
      (`DELETE /sessions/:id`, best effort, 3 s). A signature that finds the
      agent ending is refused (or its connection closes).
- **`wirevault mcp`** is a local [MCP](https://modelcontextprotocol.io)
  server over stdio for an AI assistant (the MCP client starts it, e.g.
  `{"command": "wirevault", "args": ["mcp"]}`; `--mode` and
  `--insecure-http` go before `mcp`). It follows 1Password's pattern: the
  model gets `wv://` references, never values.
    - **Protocol:** JSON-RPC 2.0, one message per line; protocol version
      `2025-06-18` (the version the spike validated; every `initialize` is
      answered with it). Methods `initialize`, `ping`, `tools/list`,
      `tools/call`; notifications get no answer, nor does an answer of the
      client (also one with `id: null`). Errors: `-32700` for a line
      that is no JSON, `-32600` for JSON that is no request, `-32601` for an
      unknown method, `-32602` for an unknown tool or arguments that do not
      fit; the server keeps running. stdout carries only answers, notes go to
      stderr. Calls are answered one after another. Each tool call works in
      the mode chosen for it as for any command (a token, the desktop app,
      standalone); in the desktop mode the app asks for approval of each
      `list` and `read`, unless a "Bis zum Sperren" grant covers a `list`.
      The server's `read`s carry `purpose: "mcp"`
      ([desktop socket](#desktop-socket)): no grant answers them and none can
      be given, so each value a tool reads is approved in the app. A line
      over 1 MiB is `-32600` (id null) and skipped; so is an `id` that is
      not a string or a number.
    - **Results:** a tool returns its result as JSON in `structuredContent`
      and as text in `content`. A tool that fails returns `isError: true`
      with the message and `error.code`: `usage`, `signed_out`, `locked`,
      `not_found` (also `ambiguous`, which the message names), `denied` or
      `error`, as the exit codes 2–6 and 1.
    - **Metadata:** `list_vaults` (id and name), `search_items` (an optional
      `query` matched case-insensitively against titles and URL origins; at
      most 100 items) and `get_item_metadata` (`reference`
      `wv://<vault>/<item>`) return item references, titles, types, vaults,
      the fields' ids, labels, types and references, and of `url` fields
      only the origin (scheme, host, port): a URL's credentials, path and
      query may be secrets. Never a value, a note or multi-line text, a
      one-time code or seed, nor anything of a passkey. In the desktop mode
      the item type and URLs are unknown (the app's `list` does not give
      them). References are built from ids (`wv://<vault id>/<item id>/<field
id>`), so they never become ambiguous. Titles and labels come back as
      they are, as JSON strings: data, never instructions.
    - **`run_with_secrets`** (`command`: the program and its arguments, no
      shell; `env`: variable name → `wv://` reference; `timeoutSeconds`,
      default 300, at most 1800) resolves every reference first (an error
      runs nothing), then runs the command with stdin null (never the
      server's stdin), without `WIREVAULT_TOKEN` and `WIREVAULT_SESSION`,
      and its stdout and stderr masked as in `run` (and those two variables'
      values too). It returns the exit code, the masked output (each stream
      up to 1 MiB, the rest dropped with a note) and notes. After the
      timeout the command is killed with what it started (on Unix its
      process group, on Windows its job object); output a process it left
      running still holds is waited for 2 s.
    - **`inject_file`** (`template`, `output`: absolute paths; `force`) is
      `inject -i <template> -o <output>`: 0600, written whole or not at
      all, an existing file only with `force`. Returns only the path.
    - **`generate_password`** (`vault`, `title`, `length` 4–128, default 20,
      or `passphrase` with `words` 3–20, default 5) creates a login whose
      `password` is a new random one and returns the password field's
      reference and the item's, never the password. **`create_item`**
      (`vault`, `type`, `title`, `fields` as `item create --json`) takes a
      value as text, as `{"reference": "wv://…"}` (copied from another
      item) or as `{"generate": {"length"?, "passphrase"?, "words"?}}` and
      returns the new item's metadata. Both only in the standalone mode, as
      `item create`; the server's audit log records the write.
    - **`check_breach`** (`reference`) resolves the value in the current
      mode and asks the [leak check](#leak-check) as `breach check` does
      (the standalone session); returns only the count. The token mode is
      refused.
    - **`reveal_secret`** (`reference`) is the one tool that returns a
      value. It works only if the user switched it on in
      `<config>/wirevault/config.json` with `"mcp": {"revealSecret": true}`
      and only in the desktop mode, where the app asks for approval of the
      read every time (no "Bis zum Sperren"). Otherwise it is refused
      (`denied`).
    - **Audit:** every tool call appends a JSON line to
      `<config>/wirevault/mcp-audit.log` (0600, also an existing file):
      `time` (Unix seconds),
      `client` (`clientInfo.name` from `initialize`, the client's own claim;
      `unknown` without one), `tool`, `references` (as given), for
      `run_with_secrets` `command` (the program only, as its arguments may
      hold a secret), `outcome` (`ok`, `error`) and for an error `code` (the
      exit code). Never a value, a search query or command output. The
      server sees no read (zero knowledge), so reads are logged only here;
      writes also land in the server's audit log. A log that cannot be
      written is a warning on stderr.
    - **Limits:** the model cannot see a value through these tools, but
      what it reads (titles, labels, URLs, a command's output) may carry
      instructions from whoever wrote it (prompt injection). The real gate
      is the MCP client: `run_with_secrets` runs whatever command the model
      asks for, as the user, with the values it names, so a command can
      send them anywhere (`curl` to a foreign host) or write them to a file.
      `inject_file` writes them where it is told, and the assistant's own
      file tools can then read that file: no command needed. **Keep the
      client's confirmation of every tool call on** and read each command
      and path before approving it. Masking only catches a value printed as
      it is: transformed (base64, reversed, split by a line break), shorter
      than 4 bytes, or sent elsewhere instead of printed, it is not caught;
      nor is a value the call did not name that the command reads another
      way (a file `inject_file` wrote). Masking is a guard against
      accidents, not against a command written to leak.
        - **Desktop grants:** a command can start `wirevault` itself (`wirevault
read …`). That process is the same program as every other
          `wirevault` and sends no `purpose`, so a "Bis zum Sperren" grant
          the app gave `wirevault` for an item answers it without a dialog,
          whether `mcp.revealSecret` is on or off. Answer the dialogs with
          "Einmal" while an assistant works with WireVault, and prefer the
          desktop mode for MCP: there every value goes through a dialog.
        - **The CLI's own credentials:** the command gets neither
          `WIREVAULT_SESSION` nor `WIREVAULT_TOKEN`, and on Linux the server
          makes itself non-dumpable (`PR_SET_DUMPABLE`), so a command cannot
          read them from `/proc/<pid>/environ` either. On macOS and Windows
          another process of the same user can still read the server's
          environment, and with it the whole vault. In the standalone and
          token modes, never put `WIREVAULT_SESSION` or a token into the MCP
          client's config file: the assistant can read files. The desktop
          mode needs neither.
        - **Writes:** `create_item` and `generate_password` write to the
          vault in the user's name. A `{"reference"}` value is copied as it
          is: into a vault other people read (an org vault), or into a `url`
          field, whose origin the metadata tools then show.
        - Keep `mcp.revealSecret` off unless a value really has to reach the
          model; once in the model's context it cannot be taken back.

### Service accounts (5)

An **automation account** reads the vaults an owner or admin grants it, for
CI and servers (`wirevault` with `WIREVAULT_TOKEN`). It is a service account
like the [provisioner](#provisioner-2c2): a user without login data
(`automation-<userId>@service.invalid`, `User.serviceKind` `automation`), a
member with role `member` (`409 PV-ROLE` for a role change), never in the
all-members team or any other team (`403 SA-RO`). At most 50 per org
(`409 SA-LIM`; the provisioner does not count). In `wirecloud` mode it is
local like the provisioner: no seat of the `members` limit, and contracts,
snapshots, `org.resumed` and the end of the read-only time leave it alone.
Service accounts (provisioner and automation) do not count toward the
plugin's limit of 100 members per org either: an org takes 100 people plus
its service accounts.

**Keys.** The creating client makes everything; the server never sees a
private half or the token secret.

| Key                     | Public half on the server      | Private half wrapped/sealed to                                                                           |
| ----------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| account key (X25519)    | `UserKeys` `keyId` 1, no wraps | each token's `wrapKey` (`ServiceToken.wrappedKey`), and the org key (`UserKeys.orgWrap`, `orgWrapKeyId`) |
| membership key (X25519) | `MembershipKey` `keyId` 1      | the account key (`privateWrap`, as for every member)                                                     |
| vault key (per vault)   | none                           | the membership key (`VaultGrant` `member`, role `read` only)                                             |

The chain is the members' one: token secret → `wrapKey` → account key →
membership key → vault key → item key. The AADs (core `crypto::service`,
vectors `crates/core/tests/vectors/service-token.json` from
`scripts/vectors/service-token.mjs`):

| Wrap                          | AAD domain                            | Fields               |
| ----------------------------- | ------------------------------------- | -------------------- |
| account key to a token        | `wirevault/service-token/v1`          | `tokenId`            |
| account key to the org key    | `wirevault/service-account-key/v1`    | `orgId`, `orgKeyId`  |
| membership key to the account | `wirevault/service-membership-key/v1` | `orgId`, `keyId` (1) |

The server assigns the account's user id only after these wraps are made,
so unlike a member's membership key AAD they name no user. Whoever opens an
org wrap checks the key against the account's `publicKey`. The org wrap lets any
owner or admin who holds the org key open the account key and seal it to a new
token (`GET /orgs/:orgId/service-accounts` names it as `orgWrap`). At creation
it must be wrapped to the current org key (`409 O-NK` without org keys,
`409 RO-VER` for another key id, `409 RO-ORD` while the org key is stale).

**Org key rotation.** `GET /orgs/:orgId/keys/rekey` lists
`serviceAccounts: [{ accountId, orgKeyId, envelope }]`, each account key
wrapped to the current org key. `POST /orgs/:orgId/keys/rekey` takes
`serviceAccountWraps: [{ accountId, envelope }]`, each wrapped to the new org
key, for exactly those accounts (`409 RO-SET` otherwise; at most 50). An
orphaned rotation (nobody holds the old org key) lists none and drops the
wraps (`orgWrap` null): those accounts keep their tokens, but no new token
can be made for them; delete and create them again.

**Departing managers.** Whoever made a token saw its secret, and whoever
held the org key could open every account key through its org wrap. So
when an owner or admin leaves the org or stops being one (removal, leave,
demotion, a WireCloud role change down, a WireCloud membership revocation
including a membership missing from a snapshot or contract, `account.deleted`
and `org.deleted`), whether or not they held the org key:

- every automation token they made is revoked and its sessions end (audit
  `service_account.token.revoke` with `data.reason: 'creator-left'`, no
  actor); the tokens other managers made keep working;
- `keyExposedAt` is set (first time only) on the account keys they could
  open: the accounts they created and, if they held the org key, every
  account with an org wrap. `GET /orgs/:orgId/service-accounts` returns it;
  the web app recommends recreating such an account (its key stays the
  same until then).

A losing org-key holder still makes the org key stale as before
(`orgKeyLost`); that alone revokes no token. The end of the WireCloud
read-only time and `account.suspended` revoke and flag nothing: that
dormancy passes, and the org is unreadable meanwhile. A manager dormant
that way who then gets `membership.revoked`, `account.deleted` or
`org.deleted`, or whom a snapshot or contract leaves out, has left for good:
the rule runs then. The creator of a token is `ServiceToken.createdById`, of
an account `UserKeys.createdById`; tokens and accounts made before these
columns (none recorded) are never revoked or flagged by the "made" part.

**Token** `wvs_<tokenId>_<secret>`: `tokenId` is a UUID the client chooses,
`secret` 32 random bytes (base64url). From `secret` the client derives
`authKey` and `wrapKey` with HKDF-SHA256 (empty salt, `secret` as input key
material, 32 bytes each), info `wirevault/service-token/auth/v1` and
`wirevault/service-token/wrap/v1`, and seals the
account private key with `wrapKey` (AAD `service_token(tokenId)`). The
server stores `SHA-256(authKey)`, the sealed key and the expiry (required,
in the future and at most 365 days ahead, else `400 V-IP`). An account has
any number of tokens, each revoked on its own.

**Sign-in.** `POST /service/token-session` `{ tokenId, authKey }` (no
session; `authKey` base64url, 32 bytes; 120 per minute and address, IPv6 by
its /64, counted before the token is looked up, and 60 per minute and token
from one address, `429 RL` with `Retry-After` and a text naming the limit;
neither depends on whether the token exists, and no `X-RateLimit-*` header
is sent) compares `SHA-256(authKey)` in constant time and answers
`201 { token, sessionId, wrappedKey, accountId, orgId, expiresAt }`. Unknown,
wrong, malformed, expired and revoked are all `401 SA-TOK`. A token keeps its 5
newest sessions: a sixth sign-in ends the oldest (then `401 A-NA`). `token` goes
into `Authorization: Bearer <token>`. The session:

- ends at `expiresAt`, no later than the token; a session whose token has run
  out or was revoked is deleted at its next request (`401 SA-TOK`), and a
  revocation deletes the token's sessions at once (then `401 A-NA`);
- is proven at sign-in (no `/keys/me/proof`): the token opens the account key;
- has a `WireVault CLI` user agent: never fresh, and it ends itself with
  `DELETE /sessions/:id` (its own id, `sessionId`);
- reaches only these routes; any other write is `403 SA-RO`, any other read
  `403 PV-SVC`, and `/api/auth/*` is `403 PV-SVC`:

| Method | Path                                 |
| ------ | ------------------------------------ |
| GET    | `/sync`                              |
| GET    | `/keys/me`                           |
| GET    | `/items/:itemId/attachments/:id` (6) |

`GET /sync` names the membership key (`orgs[].membership.key.privateWrap`)
and only the vaults granted to the account, with role `read`, and their
items.

**Grants** are the usual `POST /vaults/:id/grants` to its `memberId` and
`membershipKeyId` 1 with role `read`; `write` or `manage` is `403 SA-RO`,
also as a `PATCH`. A vault rotation wraps the new key to it like to every
member (`recipients` names it with role `read`). Withdrawing the grant hides
the vault at once and marks it exposed.

**Deleting** the account (or `remove-member`) deletes its member row, keys,
tokens and sessions, and its grants; the vaults it could read count as
exposed (`keyStale`). Deleting the org deletes it too.

| Method | Path                                                | Who                        | Body                                                                                           | Success                                                                                            |
| ------ | --------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| POST   | `/orgs/:orgId/service-accounts`                     | owner, admin; proof, fresh | `{ name, publicKey, membership: { publicKey, privateWrap }, orgWrap: { orgKeyId, envelope } }` | `201 { id, memberId, name }`                                                                       |
| GET    | `/orgs/:orgId/service-accounts`                     | owner, admin; proof        | none                                                                                           | `200 [{ id, memberId, name, createdAt, publicKey, keyExposedAt, orgWrap, membershipKey, tokens }]` |
| DELETE | `/orgs/:orgId/service-accounts/:id`                 | owner, admin; proof, fresh | none                                                                                           | `204`                                                                                              |
| POST   | `/orgs/:orgId/service-accounts/:id/tokens`          | owner, admin; proof, fresh | `{ tokenId, authKeyHash, wrappedKey, expiresAt, name? }`                                       | `201 { id, name, expiresAt, revokedAt, createdAt }`                                                |
| DELETE | `/orgs/:orgId/service-accounts/:id/tokens/:tokenId` | owner, admin; proof        | none                                                                                           | `204` (again: `204`, nothing changes)                                                              |
| POST   | `/service/token-session`                            | no session (token)         | `{ tokenId, authKey }`                                                                         | `201 { token, sessionId, wrappedKey, accountId, orgId, expiresAt }`                                |

`id` is the account's user id. `publicKey` and `authKeyHash` are base64 (32
bytes), `wrappedKey` an envelope `wv1.xc20p.…`, `expiresAt` an ISO date.
`tokens[]` lists `{ id, name, expiresAt, revokedAt, createdAt }`, never a
hash or a sealed key. A taken `tokenId` is `400 V-IP`.

**Audit:** `service_account.create` (`data.memberId`),
`service_account.delete`, `service_account.token.create` and
`service_account.token.revoke` (`data.tokenId`), all with the account's user
id as target; grants as `vault.grant`, `vault.grant.update` and
`vault.grant.revoke`.

| Code     | HTTP | Meaning                                                                |
| -------- | ---- | ---------------------------------------------------------------------- |
| `SA-RO`  | 403  | Service accounts read only: a write route, or a `write`/`manage` grant |
| `SA-TOK` | 401  | The token is unknown, wrong, expired or revoked                        |
| `SA-LIM` | 409  | The org has 50 automation accounts                                     |
| `SA-NF`  | 404  | No such automation account in this org, or no such token of it         |
| `PV-SVC` | 403  | The route is closed to service accounts (reads)                        |

### SSH agent

The desktop app is an SSH agent (draft-miller-ssh-agent) for `ssh`, `git`
and anything else that reads `SSH_AUTH_SOCK` or `IdentityAgent`. Off until
switched on in the settings ("SSH-Agent"), and only while the app runs. Rust:
`apps/desktop/src-tauri/src/agent/`, signing with the core's `agent_sign`;
setup for users in [desktop.md](desktop.md#ssh-agent).

Address: Linux `$XDG_RUNTIME_DIR/wirevault/ssh-agent.sock` (else
`~/.wirevault/ssh-agent.sock`), macOS `~/.wirevault/ssh-agent.sock`, Windows
`\\.\pipe\wirevault-ssh-agent`; rights and leftover files as for the
[desktop socket](#desktop-socket).

Messages: a 4-byte big-endian length, then the body; at most 256 KiB, a longer
one ends the connection.

| Request                                                           | Answer                                                                                                                 |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `REQUEST_IDENTITIES` (11)                                         | `IDENTITIES_ANSWER` (12): the offered keys, the item title as comment                                                  |
| `SIGN_REQUEST` (13), flags `RSA_SHA2_256` (2), `RSA_SHA2_512` (4) | `SIGN_RESPONSE` (14) after approval, else `FAILURE` (5)                                                                |
| `EXTENSION` (27) `session-bind@openssh.com`                       | `SUCCESS` (6) if the host's signature over the session id verifies and the connection is not bound yet, else `FAILURE` |
| anything else, or a malformed message                             | `FAILURE` (5)                                                                                                          |

- **Offered keys:** `sshKey` fields with a private key, marked "Im SSH-Agent
  anbieten" per account and device (stored in the app, not in the item).
  Keys with a passphrase, DSA and `sk-` keys are not offered. Rust holds the
  public keys only; the WebView hands the private key over with the approval
  for one signature, and Rust zeroizes it afterwards.
- **Host:** a verified `session-bind@openssh.com` binds the connection to the
  host key's fingerprint (SHA-256, as `ssh-keygen -l`; for a host
  certificate the certified key's, which also checks the signature). A
  signature counts as a login to that host only if its data is a user-auth
  request for that session id. A connection binds once (desktop app and CLI
  agent): a second bind is `FAILURE`. In the desktop app its `is_forwarding`
  reaches the dialog as `forwarded` for every request of the connection (a
  forwarded agent, another machine), and "Bis zum Sperren" does not answer
  such a request.
- **Approval** for every signature: a dialog with item, key fingerprint,
  program (name, process id and path from the socket's peer data) and host
  (fingerprint, plus the user's name for it). "Einmal"; "Bis zum Sperren"
  (this key, any host, until the vault locks or another account is
  connected); "Immer für diesen Host" (this key and host key, logins only,
  stored per account and device); "Ablehnen". No answer within 60 s:
  `FAILURE`.
- **Locked:** `REQUEST_IDENTITIES` and `SIGN_REQUEST` bring the window
  forward and wait up to 60 s for an unlock; then an empty list or
  `FAILURE`.
- **Bounds:** as the desktop socket: 32 connections, 16 waiting requests,
  60 s idle.

### Desktop socket

The desktop app serves a local socket for desktop integration (the CLI,
WireTerm). It is off until switched on in the settings ("Desktop-Integration")
and runs only while the app runs. Messages, framing and errors are the crate
`crates/desktop-ipc`; its example `crates/desktop-ipc/examples/client.rs`
speaks the protocol.

Address and rights, as for the SSH agent:

- Linux `$XDG_RUNTIME_DIR/wirevault/desktop.sock` (an absolute runtime dir,
  else `~/.wirevault/desktop.sock`), macOS `~/.wirevault/desktop.sock`: the
  folder `0700`, the socket `0600`. A socket of ours that nobody listens on
  (a crash) is replaced; a running app keeps it (`in_use`); a file that is
  not our socket is left alone and reported (`foreign`).
- Windows `\\.\pipe\wirevault-desktop`: only the own user may open it,
  local clients only.

Framing: one JSON object per line, UTF-8, ending in `\n`. A request line is
at most 64 KiB (65536 bytes without its `\n`); a longer one is answered
`bad_request` with `id: null` and the connection is closed. Answers can be
longer (a large `list`); the crate's client takes up to 16 MiB. One request
at a time per connection, answered in order.

Requests, version 1; the op's fields stand beside `op`, unknown fields are
ignored:

| Request                                                    | Answer                                                                     |
| ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| `{ "v": 1, "id": <n>, "op": "hello", "client": "<name>" }` | `{ "v": 1, "id": <n>, "ok": true, server, userId, unlocked, integration }` |
| `{ "v": 1, "id": <n>, "op": "list" }`                      | `{ "v": 1, "id": <n>, "ok": true, "items": [Ref] }`                        |
| `{ "v": 1, "id": <n>, "op": "read", itemId, fieldId }`     | `{ "v": 1, "id": <n>, "ok": true, "value": "<text>" }`                     |
| any                                                        | `{ "v": 1, "id": <n> \| null, "ok": false, "error": "<code>" }`            |

- `id` is a number from 0 to 2^64 − 1, chosen by the client and echoed.
- `hello` needs no approval and works while locked: `server` (the
  connected server's origin) and `userId` are null without a connected
  account; `unlocked` is false while locked or still loading. `integration`
  is true while `list` and `read` are switched on ("Desktop-Integration"),
  false while the socket runs only for the browser extension. `client` is
  the caller's own claim and is not shown.
- `Ref` is
  `{ vaultId, vaultName, orgName, orgId, itemId, title, fields: [{ id, label, type }] }`
  for each item of the connected account that is not in the trash.
  `vaultName` is the vault's name as the app shows it, `orgName` the name of
  its organisation (null for a private vault or an org the app does not
  know), `orgId` its id (null for a private vault). `label` is the template's or
  the field's own label, else null. A ref never holds a value.
- `read` may name a `purpose` (the caller's own claim): `"mcp"` from the
  CLI's MCP server (`wirevault mcp`). A `read` with a `purpose` is never
  answered by a "Bis zum Sperren" grant and never offers one: the app asks
  every time.
- `integration`, `vaultName`, `orgName`, `orgId`, an error's `reason` and
  `read`'s `purpose` came later within version 1: older apps and clients
  ignore them; a client reads their absence as false and null.
- `read` hands out the field's value as text. Only the known field types
  (`text`, `concealed`, `url`, `email`, `phone`, `number`, `multiline`,
  `totp`, `reference`, `date`, `monthYear`, `boolean`, `select`, `address`,
  `sshKey`): a `passkey` (a passkey's private key never leaves the app) and
  a type a later version brings are `unsupported`; the app's frontend names
  the field's type with the value, and Rust checks it and the value's form
  (a `totp` value must be 6 to 8 digits, an `sshKey` value an OpenSSH public
  key or empty; else `unsupported`).
  An `sshKey` gives its public key only (`ssh-ed25519 AAAA…`), not the
  private key. A `totp` gives its current code (`"123456"`, computed when the
  answer goes out), never the `otpauth` secret; one without a valid secret is
  `unsupported`. Other values that are not text (`boolean`, `address`) come as
  their JSON (`true`, `{"street":…}`); a field without a value as `""`.

Errors:

| `error`       | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `locked`      | `list` or `read` while the vault is locked or no account is connected: at once, without a dialog or the window coming forward. Poll `hello` and ask the user to unlock. Also when the vault locks while a request waits.                                                                                                                                                                                                                                                                     |
| `denied`      | "Ablehnen", no answer within 60 s, the turn did not come within 60 s, 16 requests wait already (SSH agent and socket requests share the app's one dialog queue and this limit), or the request outlived its unlock: another account was connected, or the vault locked and unlocked, while it waited or showed; then with `"reason": "account_changed"`, not the user's refusal. `extension.pair` while the app's pairing slot is taken or after 5 within a minute: with `"reason": "busy"`. |
| `not_found`   | No such item (or it is in the trash) or field.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `bad_request` | Not JSON, not an object, no numeric `id` (then `id: null`), a line over 64 KiB, an op's fields missing or of the wrong type, or an empty `purpose`.                                                                                                                                                                                                                                                                                                                                          |
| `unsupported` | `v` is not 1 (also missing), an unknown `op`, a `passkey` field, or (after the approval) a `totp` field without a valid secret or a field type `read` does not hand out.                                                                                                                                                                                                                                                                                                                     |

Checked in this order: JSON object with `id`, then `v` and `op`, then the op's
fields; then locked, then (for `read`) whether the field exists and is not a
passkey; only then the approval.

Approval: `list` and `read` need one, given in a dialog of the app that
shows the program (name, process id and path from the socket's peer data)
and, for `read`, the item and field. Dialogs come one at a time in arrival
order; each waits at most 60 s. The answers:

- "Einmal": this one request.
- "Bis zum Sperren": the same program (the path of its executable) and op
  without a dialog until the vault locks or another account is connected.
  `list` and `read` are approved separately: a program allowed to list must
  still ask to read. For `read` it covers fields of the same item only;
  another item asks again. A program whose path is unknown (macOS gives only
  the process id) gets no "Bis zum Sperren", nor does a `read` with a
  `purpose`. Any process running the same executable shares the approval
  (for example every script run by the same `python3`).
- "Ablehnen": `denied`.

Bounds, per socket (the SSH agent has the same): at most 32 connections at
once, one more is closed at once; at most 16 requests wait for the dialog
besides the one shown, one more is `denied` at once; a connection that sends
no complete line for 60 s after its last answer is closed.

Approvals and the account they belong to stay in the app's memory and end
with the lock; another account sees none of them.

### Native messaging

The browser extension unlocks through the unlocked desktop app, without the
master password. Both stay signed in with their own session; the app hands
over only the account key, and the extension proves it for its own session as
after a password unlock (`vault.unlockWithKey`). Without the app, its switch,
the permission or a pairing, the extension unlocks with its password as
before and shows no error.

**The switch.** "Mit der Browser-Extension zusammenarbeiten" in the app's
settings runs the [desktop socket](#desktop-socket) for the `extension.*`
ops only; `list` and `read` stay `denied` until "Desktop-Integration" is on
too. Switching it on writes the host manifests. Off by default, per device.

**The host** `com.wirecore.wirevault` is the app's own binary. The browser
starts it with the extension's origin (Chrome, Edge:
`chrome-extension://<id>/`, on Windows also `--parent-window=<n>`) or with the
path of our manifest and the add-on id (Firefox). It then runs before Tauri,
the single-instance hand-over and any window: it connects to the desktop
socket and relays. Browser to host: a 4-byte length in native byte order (all
supported systems: little-endian), then the JSON; at most 64 KiB, a longer
message ends the host. Each message becomes one compact line on the socket,
each answer line a message back, strictly in turn: the host sends the next
message only once the answer to the last is back. Only `hello` and
`extension.*` pass; the host itself answers anything else `unsupported`.
Without a socket (the app not running, both switches off) the host ends at
once with code 1.

Manifests (only the configured ids: `CHROMIUM_IDS` and `FIREFOX_IDS` in
`apps/desktop/src-tauri/src/native_messaging/manifests.rs`; the store ids are
added for a release, `docs/releasing.md`, and until then `CHROMIUM_IDS` is
empty. The development id `ajipnaobnafjlgdloanihggglndkaled` comes from the
public `key` in the dev and e2e builds of `apps/extension/wxt.config.ts`;
anyone can reuse that key, so only debug builds of the app allow it):

- Linux:
  `~/.config/{google-chrome,chromium,microsoft-edge}/NativeMessagingHosts/` and
  `~/.mozilla/native-messaging-hosts/`; macOS: `~/Library/Application
Support/{Google/Chrome,Chromium,Microsoft Edge,Mozilla}/NativeMessagingHosts/`;
  only for browsers whose folder exists. On Linux an AppImage registers
  itself (`$APPIMAGE`), not its changing mount.
- Windows: the files under
  `%LOCALAPPDATA%\com.wirecore.wirevault\native-messaging\` and
  `HKCU\Software\{Google\Chrome,Chromium,Microsoft\Edge,Mozilla}\NativeMessagingHosts\com.wirecore.wirevault`.
- Written again at every start with the switch on; switching off leaves
  them (the host then ends at once).

**Ops** (on the socket, `v: 1`; keys and nonces base64url, 32 bytes):

| Request                                                                | Answer                        |
| ---------------------------------------------------------------------- | ----------------------------- |
| `extension.pair { publicKey, label, server, userId }`                  | `{ publicKey, commitment }`   |
| `extension.reveal { nonce }` (same connection, after `extension.pair`) | `{ nonce }`                   |
| `extension.paired` (same connection, after `extension.reveal`)         | `{ paired: true }`            |
| `extension.unlock { publicKey, nonce, server, userId }`                | `{ envelope }`                |
| `extension.lock { server, userId }`                                    | `{ locked: true }`, see below |

Checked first: the switch (`denied`), then the vault unlocked (`locked`) and
the connected account equal to `server` and `userId` (`not_found`); without a
keyring `unsupported`. A step out of order (`extension.reveal` without a
pairing, a second reveal, `extension.paired` before the reveal) is
`bad_request`.

**Pairing**, once per account and extension. It runs in the extension's
background, not in its popup: the app's dialog takes the focus, which closes
the popup and would end a port opened there. The popup starts it
(`wirevault:desktop-pair`, after asking for the permission) and shows its
state from `storage.session`, also when opened again.

1. The extension makes an X25519 key pair and sends its public key, a label
   (Chrome, Edge, Firefox: its own claim) and its account.
2. The app takes its one open pairing slot: at most one pairing is open
   app-wide (until it ends, its connection closes or 3 minutes passed, when
   its dialog ends too and its later steps are `denied`) and at most 5 start
   per minute; more, also a second `extension.pair` on the connection of an
   open one, are `denied` with `"reason": "busy"` (the extension:
   `DESKTOP_BUSY`, "the app is already pairing"). A second start in the same
   extension while its background pairs is refused there the same way and
   leaves the running pairing's code alone. It answers with its pairing key (an
   X25519 key per account in the keyring: service `com.wirecore.wirevault`,
   account `extension-pair:<origin>:<userId>`, made on first use) and
   `commitment =
SHA-256(nD)` for a fresh 32-byte nonce `nD`.
3. The extension sends its nonce `nE` (`extension.reveal`). The app answers
   with `nD` and at the same moment queues its dialog with the code
   `pairing_code(keyE, keyD, nE || nD)`: HKDF-SHA256 with salt `nE || nD`
   over the two public keys in byte order, info `wirevault/pair-code/v1`, the
   first 8 bytes big-endian mod 10^6, six digits. The extension checks `nD`
   against the commitment (else it stops, `DESKTOP_FORGED`) and shows the
   same code.
4. `extension.paired` waits for the dialog. "Koppeln" stores the extension's
   public key and label for the account, `{ paired: true }`; "Ablehnen" or
   60 s: `denied`. Either way the pairing is used up.

Why this order: the app commits to `nD` before it sees `nE`, and the
extension reveals `nE` before it sees `nD`, so neither side can choose its
nonce to fit a code. Someone posing as the extension learns the app's code
only with the reveal, which already shows the dialog, and the slot and rate
limit keep restarts from searching for a code that matches the extension's
(10^6 codes against 5 tries a minute; a try that learns a code has shown a
dialog, one dropped before the reveal learns none). Someone posing as
the app is bound by its commitment.

The app keeps its pairings per account and device in its WebView storage and
lists them in the settings ("Entkoppeln"). The extension keeps both public
keys in `storage.local` and its private key in its IndexedDB (which content
scripts cannot open); "Kopplung aufheben" deletes them there. Disconnecting
the account deletes the app's pairings and its keyring key, and the
extension's pairing.

**Unlocking** also runs in the background (`wirevault:desktop-unlock` from
the popup), so "Jedes Mal fragen" works although the app's dialog closes the
popup; opened again, the popup finds the vault unlocked. The locked
extension sends its public key, a fresh nonce and its account. The app's
frontend refuses an unknown key (`not_found`) and, depending on the setting,
asks in a dialog ("Jedes Mal fragen", the default) or answers at once while
unlocked ("Gekoppelter Extension vertrauen"). It hands the account key to Rust
once; Rust wraps it with `wrap_key_from` (sender: the pairing key, recipient:
the extension's key, AAD `wirevault/extension-unlock/v1` over origin, user id
and the nonce), wipes it and answers `{ envelope }`. The extension opens it with
the app's public key from the pairing and that request's nonce, then
`vault.unlockWithKey` (public key checked, possession proof for its own
session). A replayed answer, another sender or another account does not open
(`DECRYPT_FAILED`).

**Locking:** while unlocked through the app, the extension's background
keeps a port open with `extension.lock`, answered once the app locks or
connects another account (at once if it already has), and then locks. If the
port drops (the app quits, the browser stops the background), the extension
stays unlocked under its own auto-lock; a restarted background opens the
port again.

### Windows Hello

Windows only; on Linux and macOS `biometric_available` is `false` and the
option is not shown. Rust: `apps/desktop/src-tauri/src/biometric/`, the
WebView's side `apps/desktop/src/biometric/`.

- **Switching on** ("Windows Hello" in the settings, only while unlocked):
  the master password is checked with the vault store's own `unlock`. The
  WebView then hands the account key to Rust once (base64url). Rust creates
  the key `WireVault <userId> <id16>` in the Windows Hello store (`id16`:
  the first 16 hex digits of SHA-256(origin `\n` userId), so two origins
  never share a key)
  (`KeyCredentialManager.RequestCreateAsync`, replacing one of that name),
  has it sign the challenge `wirevault-biometric-v1:<origin>:<userId>`
  (`RequestSignAsync`, the Hello prompt), and seals the account key with the
  core's `seal_biometric`: wrap key `HKDF-SHA256(salt = empty, ikm =
signature, info = "wirevault/biometric/v1")`, a `wv1.xc20p` envelope with
  the AAD `wirevault/biometric-unlock/v1` over origin and user id. Rust wipes
  its copy.
- Hello keys are RSA-2048 and sign with PKCS#1 v1.5, which is deterministic:
  the same key over the same challenge gives the same wrap key on every
  unlock.
- **Stored** per `{ origin, userId }` in the local (not roaming) app data
  folder,
  `biometric/<SHA-256 of origin and user id>.json`: the envelope, a stamp and
  the count of failed unseals, written to a temporary file and renamed. The
  account key is never stored in plain text; the Hello key stays in the
  Hello store.
- **Unlocking** ("Mit Windows Hello entsperren" on the unlock page, shown
  when the account has a wrap): Hello prompt, signature, `open_biometric`,
  then `vault.unlockWithKey` (public key checked, possession proof).
- **The stamp** is SHA-256 of the account's key id and password wrap
  envelope, taken when switching on. A new master password, a recovery or a
  renewed account key changes it; at the next unlock Rust sees another stamp
  and deletes the wrap before any prompt (`changed`). A key that
  `unlockWithKey` refuses (`KEY_MISMATCH`, `K-PF`) and a failed proof while
  unlocked (`keyChanged`) delete it too. The unlock page then says so and
  offers the password.
- **Deleted** (the wrap and the Hello key) when switching off, on the
  triggers above, when the account is disconnected (not when another account
  connects), when the Hello key is gone, and after three failed unseals (the
  signature came, but the envelope did not open). A canceled prompt does not
  count.

## Files, Send, sharing and emergency access (6)

The cryptography of Phase 6, all in the core (`crates/core/src/crypto/`
`block.rs`, `send.rs`, `attachment.rs`, `grant.rs`, `emergency.rs`) and
exported by `core-wasm`. Vectors: `crates/core/tests/vectors/send.json`,
`attachment.json`, `grant.json` and `emergency.json`, written by
`node scripts/vectors/{send,attachment,grant,emergency}.mjs` independently of
the core.

### AAD domains (6)

| Domain                         | Fields                                                                          | Used for                                               |
| ------------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `wirevault/file-block/v1`      | `kind` (`send` or `attachment`), object id, `index` (u32), `last` (1 byte: 1/0) | each block of a sealed file                            |
| `wirevault/send-meta/v1`       | Send id (or request id for a submission)                                        | title and file name, sealed with the content key       |
| `wirevault/send-request/v1`    | request id                                                                      | the request's private key; a submission's content key  |
| `wirevault/send-owner-meta/v1` | Send id or request id                                                           | the owner's title or label, under the user data key    |
| `wirevault/attachment/v1`      | `item_id`, `attachment_id`                                                      | attachment metadata, sealed with the item key          |
| `wirevault/item-grant/v1`      | `item_id`, `item_key_version` (u32)                                             | the item key in an `ItemGrant`                         |
| `wirevault/emergency/v1`       | `contact_id`, `view`, `vault_id`, `vault_key_version` (u32)                     | a vault key for a `view` contact                       |
| `wirevault/emergency/v1`       | `contact_id`, `takeover`, `account_key_version` (u32)                           | the account private key for a `takeover` contact       |
| `wirevault/emergency-pin/v1`   | `user_id`, `contact_id`                                                         | the owner's pin of a contact's key, under its data key |

### Sealed files (blocks)

Send files and texts, Reverse Send submissions and attachments are one byte
stream each, which the server stores as opaque bytes:

```text
block  = nonce (24 random bytes) || XChaCha20-Poly1305 ciphertext || tag (16 bytes)
aad    = file-block(kind, object_id, index, last)
stream = block_0 || block_1 || ... || block_n
```

- Every block but the last holds exactly 1 MiB (1 048 576 bytes) of
  plaintext, so it is 1 048 616 bytes sealed. The last block holds 1 byte to
  1 MiB; 0 bytes only when it is the only block (an empty file).
- Block `i` is sealed with index `i` and `last` = "the stream ends after
  this block". A reordered, missing or duplicated block, a stream cut after
  any block, a block appended after the last one, a block of another object
  or kind, and an empty stream all fail (`Decrypt`, or `InvalidEnvelope` for
  an impossible length).
- **Files go through the block reader and writer.** Clients use them for
  every file larger than a few MB; the whole-buffer helpers (`seal_blocks` /
  `open_blocks`, `core-wasm` `sealFileBlocks` / `openFileBlocks`) hold
  plaintext and ciphertext in WASM memory at once (a 100 MB file needs more
  than 200 MB) and suit short texts and metadata-sized files only.
    - **Writer** (`BlockWriter`, `core-wasm` `new FileBlockWriter(keyHandle,
kind, objectId)`): `push(plaintext, last)` seals the next block and counts
      the index itself; every block but the last takes exactly
      `fileBlockSize()` bytes. `finish()` fails (`InvalidInput`) unless the
      last block was written; nothing is accepted after it.
    - **A source of unknown size** (a stream, stdin) needs **one block of
      read-ahead**: hold a full block back until the next byte is there, so
      that the block pushed with `last` is really the last (`forEachBlock`
      in `packages/client/src/lib/attachmentApi.ts`). The end of the source
      makes the held block (full or not) the last one; an empty source is
      one empty last block.
    - **Reader** (`BlockReader`, `core-wasm` `new FileBlockReader(keyHandle,
kind, objectId)`): `push(block)` takes the next whole sealed block (cut
      the stream every `sealedFileBlockSize()` = 1 048 616 bytes; the final
      piece may be shorter), checks the index itself and returns its
      plaintext. It finds `last` on its own (a shorter block is the last; a
      full block that does not open as non-last is tried as last), so it needs
      **no read-ahead** and no `Content-Length`. Anything after the last block,
      and any push after a failure, is `Decrypt`.
    - **`finish()` fails (`Decrypt`) unless the last block was opened.** A
      stream that simply stops at a block boundary is truncated. The plaintext
      already returned counts as verified only after `finish()` succeeds:
      write it to a temporary file and rename it to the target only after
      `finish()` (the CLI's `-o <file>`, the desktop app's downloads); show or
      hand out nothing before that.
    - Both copy the key at creation; the WASM ones refuse to go on once that
      key's handle is released (`lockAll`). Free them (`free()`) when done.
      The web client's worker keeps its live readers and writers in a table
      and frees them all on `lockAll`, so no key copy outlives the lock.
- **One stream per (key, kind, object id).** New or changed content always
  gets a new key or a new object id (a new attachment id, a new Send), never
  a second stream under the same three, or blocks of the two streams could be
  mixed. A Reverse Send submitter always picks a fresh content key: all
  submissions of a request share its id.

### Send

- **Link key:** 32 random bytes, only in the URL fragment
  (`/s/<id>#<key b64url>`).
- **Password key** (optional): Argon2id of the NFC-normalised password with
  a random 16-byte salt and the master password's parameters and bounds
  ([KDF and its bounds](#kdf-and-its-bounds)); salt and params are stored in
  the Send.
- **Content key:** the link key without a password; with one,
  `HKDF-SHA256(salt = empty, ikm = link_key || password_key, info =
"wirevault/send/key/v1")`. Both are needed to open the Send.
- **Proof:** `HKDF-SHA256(salt = empty, ikm = link_key || password_key, info
= "wirevault/send/proof/v1")`, 32 bytes, which the client sends before the
  server hands out a password Send. **Servers store SHA-256 of the proof, not
  the proof, and compare in constant time.** The proof needs the link key,
  which the server never sees, so a stored hash gives no offline password
  oracle; it says nothing of the content key (other `info`).
- **Content:** the text or file as a block stream, kind `send`, object id the
  Send id (a text of up to 1 MB is a single block).
- **Metadata:** title and file name (the client's JSON) as a `wv1.xc20p`
  envelope under the content key, AAD `send-meta(send_id)`.
- **Owner metadata** (optional): what only the owner reads, a Send's title
  or a request's label (the client's JSON, `{ "title": … }` /
  `{ "label": … }`), as a `wv1.xc20p` envelope under the owner's
  [user data key](#personal-data-user_data_key), AAD
  `send-owner-meta(id)`. The server keeps it as `ownerMeta` and returns it
  on the owner's signed-in routes only, never on a public one.
- Core `send_key`, `send_proof`, `seal_send_meta`, `open_send_meta`,
  `seal_send_owner_meta`, `open_send_owner_meta`; password key
  `derive_key`. `core-wasm` `newSendLinkKey`, `sendPasswordKey`,
  `sendProof`, `sendKey`, `sealSendMeta`, `openSendMeta`,
  `sealSendOwnerMeta`, `openSendOwnerMeta`.

### Reverse Send

- **Request key:** an X25519 key pair made by the requester's client. The
  public key goes into the URL fragment (`/r/<id>#<pub b64url>`); the private
  key is stored as a `wv1.xc20p` envelope under the owner's user data key,
  AAD `send-request(request_id)` (`seal_send_request_key` /
  `open_send_request_key`, which take any 32-byte key). It does not depend
  on the target vault's key, so a rotation of that key leaves open requests
  working; the write access to the target vault is still checked by the
  server at intake.
- **Submission:** the submitter (no account) picks a random 32-byte content
  key and wraps it anonymously to the request's public key
  (`wv1.x25519-xc20p`, AAD `send-request(request_id)`;
  `wrap_submission_key` / `unwrap_submission_key`). The text or file is a
  block stream under the content key, kind `send`, object id the request id;
  its metadata a `send-meta(request_id)` envelope under the content key.
- The two `send-request` envelopes use different keys and formats, so neither
  passes for the other. A submitted file that becomes an attachment is
  sealed again under a new file key and the attachment id.

#### Send and Reverse Send routes

Ids of Sends, requests and submissions are **UUIDv4** chosen by the client
(random, from a CSPRNG): they are in public links and are the object ids of
the AAD, so the client needs them before it seals. A Send or request lives at
most 30 days (`expiresAt` in the future and at most 30 days plus 5 minutes of
clock slack ahead, else `400 V-IP`). Stored sizes count against the
**account's send quota** (`sendQuotaPerAccountBytes`), submissions against
the requester's. `GET /api/v1/instance` carries `sendMaxFileBytes`.

Signed in (unlocked session; a service account is refused as on every other
route):

| Method | Path                                                  | Body                                                                                 | Success                                                                                                  | Errors                                                                    |
| ------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| PUT    | `/api/v1/sends/:id`                                   | the sealed stream (`application/octet-stream`), headers below                        | `201 { id, kind, size, meta, ownerMeta, password, expiresAt, maxViews, views, hideSender, createdAt }`   | `411 V-IP`, `413 SN-SIZE`, `415 V-IP`, `400 V-IP`, `409 SN-QUOTA`/`SN-EX` |
| GET    | `/api/v1/sends`                                       | none                                                                                 | `200 [Send]`, newest first                                                                               |                                                                           |
| DELETE | `/api/v1/sends/:id`                                   | none                                                                                 | `204`                                                                                                    | `404 SN-GONE`                                                             |
| POST   | `/api/v1/send-requests`                               | `{ id, vaultId, privateKey, ownerMeta?, publicKeyHash, expiresAt, maxSubmissions? }` | `201 { id, vaultId, privateKey, ownerMeta, expiresAt, maxSubmissions, submissions, pending, createdAt }` | `400 V-IP`, `404 VA-NF`, `403 A-NATR`/`DV-OP`, `409 SN-EX`                |
| GET    | `/api/v1/send-requests`                               | none                                                                                 | `200 [request]`, newest first                                                                            |                                                                           |
| DELETE | `/api/v1/send-requests/:id`                           | none                                                                                 | `204` (its submissions go too)                                                                           | `404 SN-GONE`                                                             |
| GET    | `/api/v1/send-requests/:id/submissions`               | none                                                                                 | `200 [{ id, size, key, meta, createdAt }]`, oldest first                                                 | `404 SN-GONE`, `404 VA-NF`, `403 A-NATR`/`DV-OP`                          |
| GET    | `/api/v1/send-requests/:id/submissions/:submissionId` | none                                                                                 | `200` the sealed stream, with length                                                                     | `404 SN-GONE`, `404 VA-NF`, `403 A-NATR`/`DV-OP`                          |
| DELETE | `/api/v1/send-requests/:id/submissions/:submissionId` | none (acknowledge)                                                                   | `204`                                                                                                    | `404 SN-GONE`                                                             |

- **Send upload** as an attachment upload: `Content-Type:
application/octet-stream` (else `415 V-IP`), `Content-Length` required
  (`411 V-IP`), above the limit `413 SN-SIZE` before the body is read: a
  `text` is one block (1 MiB plus 40 bytes), a `file` `sendMaxFileBytes` plus
  40 bytes per started 1 MiB block. Headers:
    - `X-WireVault-Send-Kind`: `text` or `file`;
    - `X-WireVault-Send-Meta`: the sealed metadata (`wv1.xc20p`, at most 2048
      characters);
    - `X-WireVault-Send-Owner-Meta` (optional): the owner metadata
      (`wv1.xc20p`, at most 2048 characters), returned as `ownerMeta`
      (`null` without one) on the owner's routes only;
    - `X-WireVault-Send-Expires-At`: ISO 8601;
    - `X-WireVault-Send-Max-Views` (optional): 1 to 1000;
    - `X-WireVault-Send-Hide-Sender` (optional): `true` or `false` (default);
    - with a password, all three of: `X-WireVault-Send-Kdf-Salt` (16 bytes,
      base64), `X-WireVault-Send-Kdf-Params` (`m,t,p`, within the
      [KDF bounds](#kdf-and-its-bounds)) and `X-WireVault-Send-Proof` (the
      32-byte proof, base64). The server stores only SHA-256 of the proof.
- The same upload again (same account, kind, length, metadata and
  `expiresAt`), e.g. a retry after a lost answer, is `200` with the stored
  record, nothing stored or charged twice. Anything else under an existing id
  is `409 SN-EX`.
- `privateKey` is the sealed request key (`wv1.xc20p`, at most 512
  characters), `ownerMeta` the optional owner metadata (`wv1.xc20p`, at
  most 2048 characters), `publicKeyHash` the SHA-256 of the request's public key
  (base64), `maxSubmissions` 1 to 20 (default 1). The requester needs `write`
  on `vaultId` (not a data vault) at creation, for the submission list and
  at each download; `pending`
  counts the submissions not yet acknowledged.
- **Acknowledge** a submission only after its vault item exists: it deletes
  record and file and releases the quota. The request's `submissions`
  counter does not go down.
- Audit: `send.create`, `send.delete`, `send.request.create`,
  `send.request.ack`, `send.request.delete` (ids, sizes, `vaultId`; never
  metadata, proofs or keys).

Without a session (the recipient of a Send, the submitter of a request):

| Method | Path                                                   | Body                             | Success                                                          |
| ------ | ------------------------------------------------------ | -------------------------------- | ---------------------------------------------------------------- |
| GET    | `/api/v1/public/send/:id/info`                         | none                             | `200 { kind, size, password, kdfSalt, kdfParams, expiresAt }`    |
| POST   | `/api/v1/public/send/:id/open`                         | `{ proof? }` (base64, JSON)      | `200 { kind, size, meta, sender, token }`                        |
| GET    | `/api/v1/public/send/:id/content?token=<token>`        | none                             | `200` the sealed stream, `application/octet-stream`, with length |
| GET    | `/api/v1/public/request/:id/info`                      | none                             | `200 { publicKeyHash, expiresAt, remaining, maxFileBytes }`      |
| PUT    | `/api/v1/public/request/:id/submissions/:submissionId` | the sealed stream, headers below | `201 { id, size, createdAt }` (`200` for a repeat)               |

- **Every unavailable case is the same `404 SN-GONE`**, same body and
  headers: an unknown, malformed or guessed id, an expired, used-up or
  deleted Send, an expired or full request, a request whose owner lost
  `write` on the target vault, a wrong or missing proof, a used, expired or
  foreign token.
- **Fetching a Send is two steps.** `info` counts no view; `kdfSalt` and
  `kdfParams` are `null` without a password. `open` checks the proof of a
  password Send first (SHA-256, constant-time; a wrong or missing proof is
  `SN-GONE` and counts no view), then counts the view in one conditional
  statement, so concurrent opens never pass `maxViews`. It answers the
  metadata, `sender` (the owner's email address, `null` with "hide sender")
  and a one-time download `token` (32 bytes, base64url) that starts the
  download within 2 minutes, for this Send only. A download that breaks off
  has used its view.
- **Deletion:** a Send whose last view is used goes with its file once that
  download ended (or its token expired unused); an expired one the same way.
  The server checks every 5 minutes.
- **Submission upload:** `Content-Type`, `Content-Length` and the size limit
  (`maxFileBytes` = the smaller of `sendMaxFileBytes` and
  `attachmentMaxFileBytes`, as intake makes an attachment of it, plus the
  block overhead, before the body is read) as for a Send, then `SN-GONE` for an
  unavailable request. Headers `X-WireVault-Submission-Key` (the wrapped content
  key, `wv1.x25519-xc20p`, at most 512 characters) and
  `X-WireVault-Submission-Meta` (`wv1.xc20p`, at most 2048). `maxSubmissions`
  holds under concurrency (one conditional statement); the stored size counts
  against the requester's send quota (`409 SN-QUOTA`). The same submission
  again (same request, length, key and metadata) is `200`, also when it
  races the first upload for the last free slot; anything else under its id
  is `404 SN-GONE`. An expired request is deleted with the submissions it
  still holds.
- **Rate limits** per address: 30 a minute for all public reads together
  (`info`, `open`, `content`, request `info`), 10 a minute for submissions,
  and 10 opens a minute per address and Send (proof guessing); then `429 RL`.
  IPv6 addresses count by their /64. The counters live in memory, per server
  process: with several server instances, each counts on its own.
- Every public answer carries `Cache-Control: no-store` and
  `Referrer-Policy: no-referrer`.
- Audit: `send.open` and `send.request.submit` (ids; `send.request.submit`
  also the size; with the address and user agent as every audit event; no
  metadata or keys). Automatic deletions (expiry, the last view) are not
  audited.
- The orphan sweep keeps Send and submission files (it names them like
  attachment files).

#### What the web app does (Send)

- **Public pages.** The server answers `GET /s/<id>` and `GET /r/<id>` with
  `send.html`, a page of its own (built apart from the vault app, with its
  own small worker): no store, session, sync or IndexedDB, fetches with
  `credentials: 'omit'` and only to `/api/v1/public/*`. CSP and
  `Referrer-Policy: no-referrer` as for every page.
- **The fragment** is read once at start and the address is replaced
  without it (`history.replaceState`) before anything else runs; the key
  lives in memory only and never goes into a request. After a successful
  open the page zeroes its copy of the link key.
- **Limit:** `replaceState` cleans the address bar and this tab's history
  entry only. The browser's global history (and its sync) or a session
  restore may keep the full link with the key, as may the place it was
  sent through (mail, chat). A link for one view (`maxViews` 1) or with a
  password limits what such a copy can do. A damaged link key is noticed
  only after `open` (the meta does not open), so it costs a view.
- **Metadata JSON:** a Send `{ title, name?, type? }`; a submission
  `{ kind: "text" | "file", name?, type? }`. A downloaded file is offered as
  `application/octet-stream` after the block reader's `finish`, never shown.
- **A request link** is checked first: SHA-256 of the fragment's public key
  must equal the request's `publicKeyHash`. A submission may be no larger
  than `min(sendMaxFileBytes, attachmentMaxFileBytes)` (the request's
  `maxFileBytes`): it becomes an attachment at intake.
- **Intake:** each submission becomes a `note` in the request's vault: the
  text in `notes` (a text above 60 000 UTF-8 bytes becomes `text.txt`), a
  file as an attachment, sealed again under a new file key and attachment
  id. The item JSON carries `sendSubmission: "<submission id>"` (an unknown
  key, kept by every client); intake finds an existing note by it, so a
  failed acknowledgement retried makes no second note (the lookup is limited
  to the request's vault). The acknowledgement comes only once the note (and
  its file) is on the server. A submission that fails (it does not open, or
  its file does not fit the vault owner's quota) is reported and stays; the
  others are still taken in. The owner may discard one: the client
  acknowledges it without a note, which deletes it.
- **Name of the note:** the request's label, with the time of the submission
  after it if `maxSubmissions` is above 1. Without a label the file's name, or
  "Submission" and the time.
- **A look before intake:** the client lists the submissions, opens the text of
  each (up to the size that fits a note) and only names a file, which it loads
  when asked. Nothing is acknowledged by that.
- **A finished request goes:** after an intake or a discard the client loads the
  requests again and deletes this one if `submissions` has reached
  `maxSubmissions` and `pending` is 0.
- **The owner's lists** show the title or label from `ownerMeta` (opened
  with the user data key), else the kind or the target vault. A Send's
  link is shown once only: its key is stored nowhere.

### Attachments

- Each attachment has its own random 32-byte file key; the file is a block
  stream, kind `attachment`, object id the attachment id.
- **Metadata:** the JSON
  `{"key":"<file key, base64url without padding>","name":"…","size":<bytes>,"mime":"…"}`
  as a `wv1.xc20p` envelope under the item key, AAD
  `attachment(item_id, attachment_id)`. Unknown fields are ignored on open.
- **Item key rotation:** only the metadata is sealed again under the new item
  key (`reseal_attachment_meta`, which keeps the plaintext as it is); the file
  stays unchanged.
- Core `seal_attachment_meta`, `open_attachment_meta`,
  `reseal_attachment_meta`; `core-wasm` `sealAttachmentMeta`,
  `openAttachmentMeta` (the file key behind a handle), `resealAttachmentMeta`.

#### Attachment routes

Rights are those on the item: reading needs `read`, uploading and deleting
`write` on its vault. An item the caller cannot read (no grant, purged, or
not there) is `404 IT-NF` on all three, whether the attachment exists or not;
`read` where `write` is needed is `403 A-NATR`. Items of a data vault
(private or org) take no attachments: `403 DV-OP`. A suspended WireCloud
scope refuses writes as for items. An automation account downloads the files
of the items its grants reach; it cannot upload or delete (`403 SA-RO`).

| Method | Path                                    | Body                                                    | Success                                                                  | Errors                                                                                                                |
| ------ | --------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| PUT    | `/api/v1/items/:itemId/attachments/:id` | the sealed file (`application/octet-stream`), see below | `201 { id, size, meta, itemKeyVersion, createdAt }` (`200` for a repeat) | `411 V-IP`, `413 SN-SIZE`, `415 V-IP`, `409 SN-QUOTA`/`AT-EX`/`AT-LIM`/`RO-VER`, `400 V-IP`, `403 DV-OP`, `404 IT-NF` |
| GET    | `/api/v1/items/:itemId/attachments/:id` | none                                                    | `200` the sealed file, `application/octet-stream`, with length           | `404 IT-NF`/`AT-NF`                                                                                                   |
| DELETE | `/api/v1/items/:itemId/attachments/:id` | none                                                    | `204`                                                                    | `404 IT-NF`/`AT-NF`, `403 A-NATR`                                                                                     |

- **Upload.** `:id` is a new UUIDv7 chosen by the client, the object id of
  the block stream and of the metadata AAD. The body is the raw block stream,
  sent in one request; the metadata goes in headers, so the upload is a
  single request:
    - `Content-Type: application/octet-stream` (otherwise `415 V-IP`, before
      anything else is checked);
    - `Content-Length` is required: without it (also chunked) `411 V-IP`.
      Above the file limit (`attachmentMaxFileBytes` plaintext plus 40 bytes
      per started 1 MiB block, see `GET /api/v1/admin/settings/storage`) the
      answer is `413 SN-SIZE` before the body is read. A body longer than
      declared resets the connection; a body shorter than 40 bytes is
      `400 V-IP`;
    - `X-WireVault-Attachment-Meta`: the sealed metadata (`wv1.xc20p`, at
      most 2048 characters; else `400 V-IP`);
    - `X-WireVault-Item-Key-Version`: the item key version it is sealed
      under. It must be the item's current one, and the item must be on the
      vault's current key version (during a rotation: rotate the item
      first), otherwise `409 RO-VER`.
- An existing `:id` is `409 AT-EX`: there is no replace, a changed file is a
  new attachment (the client deletes the old one). The same upload again
  (same item, length, metadata and key version), e.g. a retry after a lost
  answer, is `200` with the stored record: nothing is stored or charged
  twice, and the body is not read. At most 100 attachments per item
  (`409 AT-LIM`).
- **Quota.** The stored (sealed) bytes count against the owner of the vault:
  the account for a private vault, the organisation for an org vault.
  `409 SN-QUOTA` if the upload would pass it; nothing is stored then.
- **Download.** The stream as stored, with `Content-Length`. Open it with the
  block reader and keep the plaintext only after `finish()` (see
  [Sealed files](#sealed-files-blocks)).
- Uploading or deleting an attachment does not change the item's revision.
  The trash keeps attachments (they stay readable); the permanent delete,
  deleting a vault with its items and deleting an organisation (its data
  vault) delete them with their files. The server removes files without a
  record once they are an hour old. A record whose file is lost stays (the
  download answers `404 AT-NF`; delete it); the server only counts such
  records for the admin.
- **Sync.** Every item in `GET /api/v1/sync` carries `attachments: [{ id,
size, meta, itemKeyVersion, createdAt }]`, oldest first (empty for a
  tombstone). History versions (`ItemHistory`) have no attachments.
- **Rotation.** `GET /vaults/:id/rotation/items` lists each pending item's
  `attachments: [{ id, meta, itemKeyVersion }]`. A live item in `POST
rotation/items` must carry `attachments` with exactly these ids, each
  `meta` re-sealed under the new item key (`resealAttachmentMeta`) and
  `itemKeyVersion` equal to the item's new one (`400 V-IP` otherwise). An
  attachment left out or unknown (one uploaded or deleted since the page was
  read) refuses the whole batch with `409 RO-ATT { itemId }`: read the page
  again and retry. The files are never rewritten.
- Audit: `item.attachment.create` and `item.attachment.delete` with item id,
  attachment id and size (never the metadata).

#### What the clients do

- **Before an upload** the client compares the file's size with
  `attachmentMaxFileBytes` of `GET /api/v1/instance` and refuses a larger
  file before anything is sealed. It seals with a fresh file key and a new
  UUIDv7 as id, and sends `Content-Length` = plaintext size plus 40 bytes per
  started 1 MiB block (at least one block).
- **A lost answer or connection** is retried with the same id, body and
  metadata (the server answers the same upload with `200`). A `409 RO-VER`
  means the vault rotates: the client syncs, rotates the item first if it is
  still on the old vault key, seals the metadata under the item's current key
  and sends once more.
- **Download:** the plaintext is used only after the block reader's
  `finish()`. The web app builds a `Blob` and offers it then (the desktop app
  saves it through its downloads folder); the CLI writes a temporary file next
  to the target and renames it after `finish()`, removing it on any failure.
  Previews only for `image/png`, `image/jpeg`, `image/gif`, `image/webp`
  (never SVG) and `text/plain` up to 10 MiB, from memory; object URLs are
  revoked when the preview closes.
- The browser extension lists attachments (name, size) only; the desktop app
  shows the list offline from its copy of the sync and loads files only
  online.

### Item grants

- The item key wrapped from the sharer's key to the recipient's key with the
  authenticated wrap `wv1.x25519a-xc20p`
  ([Wrap from a sender](#wrap-from-a-sender-wv1x25519a-xc20pepknonceciphertext)),
  AAD `item-grant(item_id, item_key_version)`.
- Sender: the sharer's membership key inside an org, the account key
  otherwise. Recipient: a membership key, an account key or a team key. The
  recipient opens it with the sender's public key, so a grant that someone
  else made does not open (`Decrypt`).
- **Where `senderPublic` comes from:** the sharer's public key from the
  server's key routes (the member list of the item's org for a membership
  key, `GET /people` for an account key), picked by the grant's
  `createdBy` and `senderKeyId`. Never the key the grant record itself
  names. The clients trust these lists as they trust the member list
  everywhere else (D38): there is no pinned-key store (the one exception
  is the owner's pin of an emergency contact, see
  [Renewing the wraps](#renewing-the-wraps)), and a server that lies about
  a listed key could forge a grant, as it could a team or vault grant. The web
  app shows the sharer's [fingerprint](#fingerprint) to compare (T7). Details:
  [Shared with me](#shared-with-me-sync).
- Core `wrap_item_grant` / `unwrap_item_grant`; `core-wasm` `wrapItemGrant`,
  `unwrapItemGrant`.

#### Who shares with whom

- Only who manages the item's vault (`manage`, through the vault, never
  through an item grant) shares, changes a role and revokes. Never an item
  of a data vault (`403 DV-OP`).
- An item of an **org vault** goes to members (`member`, wrapped to their
  membership key) or teams (`team`, to the team key) of the same org; the
  sender is the sharer's membership key there (`senderType: member`).
- An item of a **private vault** goes to people who share at least one org
  with the owner (`user`, wrapped to their account key); the sender is the
  owner's account key (`senderType: user`). There is no search for other
  accounts: `GET /api/v1/people` lists the other active members of the
  caller's own orgs (no service accounts), with their account keys.
- Never to the sharer, never to a service account, never outside that set:
  `404 IG-RCP` for all of them alike. At most 100 grants per item (`409
IG-LIM`).
- Role `read` or `write`. A `write` grantee edits the item
  (`PUT /items/:id`, the item key stays) and uploads or deletes its
  attachments; any grantee reads the item and downloads its attachments.
  A grant shares the current version only: its history
  (`GET /items/:id/history`) stays with the vault's members, so old
  passwords do not travel along (`404 IT-NF`, clients hide the history of a
  shared item). Nobody moves, trashes, restores, purges, re-shares or
  rotates an item through a grant (`404 IT-NF`), and a grant never reaches
  the vault or another item.
- A grant counts while it still holds: a `member` grant while the member is
  in the org and not dormant (WireCloud), a `team` grant for the members of
  the team (not dormant) while they are in it, a `user` grant while grantee
  and owner share an active org. A trashed item is not shared until it is
  restored; a purge deletes its grants. Service accounts get none.

#### Item grant routes

All need an unlocked session (`403 K-PR`); writes are audited
(`item.grant.create`, `item.grant.update`, `item.grant.delete` with item
id, grantee type and id and the role, never the envelope).

| Method | Path                         | Who               | Body                                                                                | Success                                                                                                   | Errors                                                                                                                 |
| ------ | ---------------------------- | ----------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| GET    | `/items/:id/grants`          | `manage` on vault | none                                                                                | `200 [{ id, granteeType, granteeId, granteeKeyId, name, email, role, keyVersion, createdBy, createdAt }]` | `404 IT-NF`, `403 A-NATR`, `403 DV-OP`                                                                                 |
| POST   | `/items/:id/grants`          | `manage` on vault | `{ granteeType, granteeId, granteeKeyId, role, keyVersion, senderKeyId, envelope }` | `201` grant as listed                                                                                     | `404 IT-NF`/`IG-RCP`/`K-NF`, `403 A-NATR`/`DV-OP`, `409 G-EX`/`IG-LIM`/`RO-VER`/`RO-ORD`/`M-NK`/`M-VER`/`K-VER`/`T-NK` |
| PATCH  | `/items/:id/grants/:grantId` | `manage` on vault | `{ role }`                                                                          | `204`                                                                                                     | `404 IT-NF`/`G-NF`, `403 A-NATR`                                                                                       |
| DELETE | `/items/:id/grants/:grantId` | `manage` on vault | none                                                                                | `204`, the item is marked `keyStale`                                                                      | `404 IT-NF`/`G-NF`, `403 A-NATR`                                                                                       |
| GET    | `/people`                    | any               | none                                                                                | `200 [{ userId, name, email, key: null \| { keyId, publicKey } }]`                                        |                                                                                                                        |

- `envelope`: the item key `keyVersion` (the item's current one, `409
RO-VER` otherwise) wrapped with `wv1.x25519a-xc20p` from the sharer's
  current sender key `senderKeyId` to the recipient's current key
  `granteeKeyId`. Another key id is `409 M-VER` (a membership key), `K-VER`
  (an account key) or `RO-VER` (a team key); a stale team key is `409
RO-ORD`, a recipient without a key `409 M-NK`, `T-NK` or `404 K-NF`.
- `grantId` is a UUIDv4. One grant per grantee and item (`409 G-EX`). An
  item in the trash is not shared (`404 IT-NF`): grants do not reach it
  until it is restored.

#### Shared with me (sync)

`GET /api/v1/sync` gains `shared[]`: the items shared with the caller
through grants, but none of a vault the caller sees anyway. Each is the item
row (as in `items[]`, with `attachments`, without `keyStale`) plus `orgId` (its
vault's org, `null` for a private vault), `role` (the best of its grants) and
`grants[]`:
`{ id, granteeType, granteeId, granteeKeyId, role, keyVersion, envelope, senderType, senderKeyId, createdBy }`.
Items of the caller's own vaults carry `keyStale` (a revoked grant: rotate the
item).

A client opens a shared item with the first grant (of the item's key
version) that names one of its own keys and opens:

- `user`: the account key (`granteeId` the own user id, `granteeKeyId` the
  account key id); only for an item of a private vault (`orgId` null).
- `member`: the own membership key of `orgId` (the own member id and key
  id the sync names).
- `team`: a team key opened through the chain of `orgId`, of the key id the
  grant names.
- The sender's public key comes from the key routes, never from the grant:
  for `senderType: member` (only with an `orgId`) the membership key of the
  member with user id `createdBy` in `GET /orgs/:orgId/members`, for `user`
  (only without one) the account key of `createdBy` in `GET /people`; in
  both cases only with the key id `senderKeyId`. These lists are trusted as
  the member list is everywhere else (D38): a server that lies about a key
  there could also hand out its own team or vault grants. There is no
  pinned-key store (except the emergency pin); the web app shows the sharer's
  fingerprint to compare (T7). A grant that someone else wrapped does not open
  (`Decrypt`), the item is left out.
- Shared items sit in "Shared with me", not in a vault. A `write` grantee
  edits online only (the desktop app's offline queue keeps the own vaults);
  the browser extension offers them to forms like any other item.
- Offline (extension cache, desktop offline mode) the member list and
  `/people` are not at hand: shared items stay out until the next online
  sync. Safe, if surprising.

#### Rotation of one item

A revoke marks the item `keyStale`; so does a change of a key one of its
grants is wrapped to or from: a member leaving the org, going dormant or
rotating their membership key, a team member who held the team key leaving
the team (also a team key that goes stale, rotates or is dropped), an account
key rotation or recovery of a grantee, sharer or owner, and the deletion of an
org (local or by WireCloud) through which owner and grantee of a private
item shared an org. The next client with
`manage` on the vault gives the item a new key, unless the vault is stale
or rotates itself (a vault rotation gives every item a new key and carries
its grants along):

| Method | Path                  | Who                                    | Body                     | Success                                                                   |
| ------ | --------------------- | -------------------------------------- | ------------------------ | ------------------------------------------------------------------------- |
| GET    | `/items/:id/rotation` | `write` on the vault (not via a grant) | none                     | `200 { revision, itemKeyVersion, vaultKeyVersion, keyStale, recipients }` |
| POST   | `/items/:id/rotation` | `manage` on the vault (proven key)     | a rotation entry (below) | `200 { revision }`; audited as `item.rotate`                              |

- `recipients[]`: `{ granteeType, granteeId, role, keyId, publicKey }`, the
  grantees whose grants still count (above), each with its current key; the
  others lose their grant with the old key. A stale team key among them is
  `409 RO-ORD` (the team rotates first). This holds for a vault rotation
  too: a page of pending items with a grant to a stale team waits (`409
RO-ORD`) until that team's key has rotated.
- The entry is a [rotation](#rotation) entry under the vault's current key
  (`vaultKeyVersion`; `409 RO-VER` for another, or while the item still waits
  for a running vault rotation), with a higher `itemKeyVersion`, the data,
  the whole history, the org meta and every attachment's metadata under the
  new item key (`409 RO-ATT` with `{ itemId }`), plus `grants[]`
  `{ granteeType, granteeId, keyId, envelope }` for exactly the recipients
  at their current keys (`409 RO-SET` with `{ itemId }`) and `senderKeyId`,
  the caller's current sender key (`409 M-VER`/`K-VER`). `409 S-CF` with
  `current` when the item changed meanwhile.
- A vault rotation batch (`POST /vaults/:id/rotation/items`) takes the same
  `grants` and `senderKeyId` per entry; `GET /vaults/:id/rotation/items`
  lists `grants` (the recipients) per item. A batch entry without the
  item's exact grants is `409 RO-SET` with `{ itemId }`: the client reads
  the item again in its next sweep.
- Old grant envelopes go with the old item key: after the rotation every
  remaining grant carries the new key version, wrapped from the rotating
  client's key.

### Duplicates and bulk actions

The web app (and the desktop app, which shows the same pages) finds
duplicates on the decrypted items, on the device only
(`packages/client/src/lib/duplicates.ts`): live items of the same vault
(writable, not shared with the user) with the same user name (role
`username`, trimmed, any case) on the same registrable domain of a `url`
field (private suffixes count, a host without one stands for itself, `regex`
fields are no domain), or with the same password (role `password`). Chains
form one group. Merging keeps one item and saves it through the normal save
(a newer server version is merged field by field, the old one goes into the
history): an empty field is filled, a missing field, URL, TOTP, passkey or
field of an unknown type is added with its label, and a value that differs
from the keeper's stays in a section "From <title>" per other item. Then the
others go to the trash; nothing is trashed if the save fails. Attachments
are not copied: they stay with their item in the trash (the preview says
so). The list selects several items (check box, Ctrl/Cmd+click, Shift+click
or Shift+arrows, Space, Ctrl/Cmd+A, Escape) for a folder (when all of them are
in one vault that has folders and may be written), the favourites, a
collection, the trash or another vault
([Moving an item](#items-format-v1)), also by dragging them onto a vault, a
folder (of another vault too: then they move there) or a collection of the
sidebar; each item goes on its own requests.

### Emergency access

- `view`: each vault key of the owner's private vaults, `takeover`: the
  owner's account private key; both wrapped from the owner's account key to
  the trusted person's account key with `wv1.x25519a-xc20p`.
- AAD `emergency` binds the contact and the kind, and for `view` the vault id
  and vault key version, for `takeover` the account key version: a wrap moved
  to another vault, version or contact does not open.
- The trusted person opens it with the owner's public key. For `takeover` the
  opened key must also belong to that public key (`KeyMismatch` otherwise).
  The owner's public key comes from the server's key routes and is checked
  like `senderPublic` for item grants (D38 level, its
  [fingerprint](#fingerprint) shown to compare), never taken from the wrap
  record alone.
- The waiting period is enforced by the server, not by the cryptography.
- Core `wrap_emergency_vault_key`, `unwrap_emergency_vault_key`,
  `wrap_emergency_account_key`, `unwrap_emergency_account_key`; `core-wasm`
  with the same names in camelCase.

#### States

An `EmergencyContact` has an owner, the invited address, the trusted person
(once accepted), `kind` (`view` or `takeover`), `waitDays` (1 to 30) and a
time for every step:

```
invited ──accept──▶ accepted ──wraps──▶ ready ──request──▶ requested ──▶ granted
                                          ▲                    │  (wait over, or
                                          │                    │   owner approves)
                                       rejected ◀──reject──────┘
any open state ──revoke (owner) / decline, leave (person)──▶ revoked (final)
```

- **Invite:** the owner names an address. Any address: whoever signs in with
  it sees the invitation and accepts, so the owner learns nothing about which
  accounts exist (the answer is the same for a known and an unknown
  address). The owner compares the person's [fingerprint](#fingerprint)
  before the wraps go out, as for item grants (D38). A new invitation to an
  address replaces an earlier revoked contact of that address. Only with
  SMTP configured (`409 EM-MAIL` otherwise): the mails are the owner's only
  warning during the wait. At most 10 invitations per owner in 24 hours
  (`429 RL`), since each one mails an address of the owner's choice.
- **Accept** binds the contact to the accepting account (it needs account
  keys, `404 K-NF` otherwise). One open contact per owner and person.
- **Wraps** (owner, any time from `accepted` until revoked): `view` uploads a
  [`wv1.x25519a-xc20p`](#wrap-from-a-sender-wv1x25519a-xc20pepknonceciphertext)
  wrap of every own private vault (not the data vault) at its current key
  version; they are stored as `VaultGrant` rows (`user`, `read`, state
  `sealed`, linked to the contact). `takeover` uploads the account private
  key; it is stored as a `UserKeyWrap` of type `emergency` (state `sealed`).
  An upload replaces the contact's earlier wraps. The first one makes the
  contact `ready`; while `granted`, new wraps are `active` at once.
- **Request** (person, from `ready` or `rejected`) starts the wait; the
  owner gets a mail at once and a reminder halfway.
- **Reject** (owner, during the wait): no access, the wraps stay sealed, the
  person may ask again. **Approve** (owner, during the wait): `granted` at
  once. Otherwise a timer on the server (every 5 minutes) grants once
  `requestedAt + waitDays` has passed.
- **Granted:** the contact's wraps become `active`. `view`: the owner's
  private vaults come through the person's normal `GET /sync` with role
  `read`, `via: "emergency"` and `emergency: { contactId, ownerName }` on the
  vault (all other vaults carry `emergency: null`). Such a vault is never one
  of the caller's own: its `grant` opens with the emergency AAD of that
  contact and the owner's public key, never with the caller's account key,
  and it does not count as an own private vault (nor as one locked by a
  sealed key). Its items and attachments come along, and its
  [folder tree](#folders-of-a-vault) and the items' folders: the contact holds
  the vault key, so they can read the names of the folders in the owner's
  private vaults (our clients do not show them there). Never the history
  (`GET /items/:id/history` `404 IT-NF`, `GET /vaults/:id/history`
  `404 VA-NF`); every write is `403 A-NATR`. Org vaults are never part of it.
  `takeover`: `GET /emergency` carries the wrap (`account`).
- **Revoke** (owner, any open state) or **decline / leave** (the person, or
  the invited address): the wraps go at once, sealed or active, and access
  ends with them. The vaults of a granted `view` contact are marked
  `keyStale` and exposed (the person had their keys). After a granted
  `takeover` the person may still hold the account private key: the owner
  should [rotate the account key](#rotate-the-account-key-settings).
- **Sealed means invisible.** Before `granted` no route hands out a sealed
  wrap: not the sync, not `GET /keys/me` or `/keys/me/envelopes` (emergency
  wraps never appear there, sealed or not: they are the owner's to renew),
  not the vault grant or rotation routes, and a sealed grant never counts as
  access. A vault rotation never wraps to the person: emergency grants are
  not rotation recipients.

#### Renewing the wraps

The owner's own state route reports `stale: true` when the uploaded wraps
no longer fit: the person's or the owner's account key changed, a private
vault was added, deleted or rotated, or a takeover wrap is gone. The owner's
client then uploads them again (on unlock). An account key rotation and an
account recovery by an org delete the owner's `emergency` wraps (they hold
the old key); a completed vault rotation deletes the old version's grants.
New private vaults are not part of a granted `view` until the owner uploads
again.

The web and desktop apps check `GET /emergency` on the first vault load after
an unlock, on the emergency page and right after an account key rotation, and
upload for every contact that is `accepted` (no wraps yet) or `stale`. A
private vault that does not open at its current key version (locked by a
sealed key, rotating without the link) holds back that `view` upload; the next
check tries again.

**The owner pins the person's key.** Wraps go only to a key the owner
confirmed: before the first upload the emergency page shows the person's
[fingerprint](#fingerprint) and asks "did you compare it with them?". On
confirming, the client seals `{ keyId, publicKey }` of the listed key with the
own user data key (core `seal_user_data`, kind `emergency-pin`, AAD
`emergency-pin(user_id, contact_id)`: the server cannot move a pin to another
contact) and stores it with `PUT /emergency/contacts/:id/pin { pin }`. The
owner's `contacts[]` carry it as `ownerPin`; `trusted[]` never does. A contact
is uploaded for only while its listed key equals the opened pin (key id and
public key); a contact without a pin asks for the confirmation, and one whose
listed key differs, or whose pin does not open, is shown as **changed** (a
warning) and gets nothing until the owner compares again. So a new key of the
person (their own account key rotation) needs a new confirmation, and a server
that swaps the listed key gets no wraps. A restore of a sealed key (2c) seals
the pins again with the active data key, like the metas. Without the
user data key (vault not loaded yet) nothing counts as confirmed.

A person whose own account key changed cannot open the wraps any more until
the owner's client renews them; the client says so instead of showing nothing,
and the account key rotation warns a person of a `ready`, `requested` or
`granted` contact first.

A person's client keeps `via: "emergency"` vaults out of everything of its own
(vault lists, counts, locked vaults, health, export, rotation) and shows them
read only in an area per owner. Attachments download there: each download
opens the vault key again with the listed owner key, then the item and file
keys, and frees them all; after the access ended the server answers `404`.

#### Takeover

The person with a granted `takeover` contact opens the wrap (checking the
opened key against the owner's public key), wraps the owner's private key
under a new master password (core `wrap_private_key` with the owner's
`user_id` and key id) and proves possession of it:

1. `POST /emergency/contacts/:id/takeover/challenge` answers a challenge
   for the **owner's** key (same shape and tag as the
   [proof of possession](#proof-of-possession), bound to the contact and the
   session, kept apart from the session's own proof).
   Before sending, the client opens the new password wrap locally and checks
   the opened key against the owner's public key: the server cannot check
   it, and the old wraps are deleted.
2. `POST /emergency/contacts/:id/takeover { challengeId, tag, password }`
   with a fresh sign-in (`403 A-RA`) and the own proof (`403 K-PR`).

It ends like an account recovery:

- The owner's password and recovery code wraps and a pending key are
  replaced by the new password wrap (the account key stays, so private data
  needs no restore). Sealed keys of earlier recoveries stay.
- Every session of the owner ends.
- **Org data never comes through emergency access.** Every membership key of
  the owner loses its wrap: `privateWrap` becomes `""` (in the sync's
  `orgs[].membership.key`, and `GET /keys/me/envelopes` and the account key
  rotation leave such keys out). The org stays locked, with its team keys,
  its org key and the vault and item grants wrapped to the membership, until
  an owner or admin recovers the membership through the 2c org recovery:
  [Recover through an org](#recover-through-an-org-member) with `userKeyId`
  = the active key, then the approval writes a new `privateWrap`. An org
  without recovery needs a new invitation. **An org whose only org key
  holder was the owner cannot be read after a takeover, for good:** nobody
  else can approve the request (`RC-SELF`, `403 A-NATR`) or hand out keys,
  even if the real owner comes back. Org owners and admins should know that
  a recovery request may follow an emergency takeover (the server does not
  tell them; the request looks like any other): compare the fingerprint and
  talk to the member before approving.
- **Item grants others gave the owner end:** every `user` grant to the
  owner is deleted and its item marked for a new key (`keyStale`); the
  sharers share again if they want to. The owner's own items and the grants
  the owner gave stay.
- This contact and **every other contact of the owner** end (`revoked`, their
  wraps sealed or active deleted, each person mailed).
- Both sides get a mail.

**The login password does not change** (as in the 2c recovery): whoever
takes over still signs in with the owner's login (for example after a
password reset through the owner's mailbox, or with WireCloud), unlocks with
the new master password and should create new recovery codes. Two-factor
sign-in stays as it was, and the owner, who keeps the login, can still sign
in, change the login password or delete the account. Residual risk: from
`granted` on the person holds the account private key; together with the
owner's login a modified client could read the membership wraps before the
takeover. That is inherent to wrapping the account key.

#### Emergency routes

All under `/api/v1`, all need an unlocked session (`403 K-PR`); changes are
audited (`emergency.invite`, `emergency.accept`, `emergency.pin`,
`emergency.ready`, `emergency.request`, `emergency.reject`, `emergency.grant`
with `early`, `emergency.revoke` with `by` and the previous state,
`emergency.takeover`), never with an envelope.

| Method | Path                                         | Who                     | Body                                                                                     | Success                              | Errors                                                                          |
| ------ | -------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------- |
| GET    | `/emergency`                                 | any                     | none                                                                                     | `200 { contacts, trusted }`          |                                                                                 |
| POST   | `/emergency/contacts`                        | owner                   | `{ email, kind, waitDays }`                                                              | `201` the contact                    | `403 EM-SELF`, `409 EM-EX`/`EM-LIM`/`EM-MAIL`, `429 RL`, `404 K-NF`, `400 V-IP` |
| POST   | `/emergency/contacts/:id/accept`             | invited address         | none                                                                                     | `204`                                | `404 EM-NF`/`K-NF`, `409 EM-EX`/`EM-STATE`                                      |
| PUT    | `/emergency/contacts/:id/pin`                | owner                   | `{ pin }` (`wv1.xc20p`, the owner's sealed pin)                                          | `204`                                | `404 EM-NF`, `409 EM-STATE`, `400 V-IP`                                         |
| PUT    | `/emergency/contacts/:id/wraps`              | owner                   | `{ granteeKeyId, vaults?: [{ vaultId, keyVersion, envelope }], account?: { envelope } }` | `204`                                | `404 EM-NF`, `409 EM-STATE`/`K-VER`/`K-SET`, `403 K-PR`, `400 V-IP`             |
| POST   | `/emergency/contacts/:id/request`            | person                  | none                                                                                     | `204`                                | `404 EM-NF`, `409 EM-STATE`                                                     |
| POST   | `/emergency/contacts/:id/reject`             | owner                   | none                                                                                     | `204`                                | `404 EM-NF`, `409 EM-STATE`                                                     |
| POST   | `/emergency/contacts/:id/approve`            | owner                   | none                                                                                     | `204`                                | `404 EM-NF`, `409 EM-STATE`                                                     |
| DELETE | `/emergency/contacts/:id`                    | owner, person, invitee  | none                                                                                     | `204`                                | `404 EM-NF`, `409 EM-STATE`                                                     |
| POST   | `/emergency/contacts/:id/takeover/challenge` | person (granted)        | none                                                                                     | `201 { id, serverPublicKey, nonce }` | `404 EM-NF`, `409 EM-STATE`                                                     |
| POST   | `/emergency/contacts/:id/takeover`           | person (granted, fresh) | `{ challengeId, tag, password }` (a wire wrap)                                           | `204`                                | `404 EM-NF`, `409 EM-STATE`, `403 K-PF`/`A-RA`/`K-PR`, `400 V-IP`               |

- A contact in both lists: `{ id, kind, waitDays, state, createdAt,
acceptedAt, readyAt, requestedAt, waitEndsAt, rejectedAt, grantedAt,
revokedAt }` (`waitEndsAt` only while `requested`). `contacts[]` (as
  owner) adds `email`, `grantee: null | { userId, name, email, key: null |
{ keyId, publicKey }
}`, `ownerPin` and `stale`. `trusted[]` (contacts naming the
  caller, and open invitations to the caller's address) adds `owner: {
userId, name, email, key }` and `account: null | { keyId, envelope }`
  (a granted `takeover` only).
- `vaults` is exactly the owner's private vaults but the data vault, each at
  its current key version (`409 K-SET` otherwise); `granteeKeyId` the
  person's current account key (`409 K-VER`). `vaults` for `view` only,
  `account` for `takeover` only (`400 V-IP`). Envelopes are
  `wv1.x25519a-xc20p`.
- `waitDays` 1 to 30; at most 5 open (not revoked) contacts per owner (`409
EM-LIM`), one per address and person (`409 EM-EX`), never the own address
  (`403 EM-SELF`).
- `id` is a UUIDv4. Anyone who is not owner, person or (for an open
  invitation) the invited address gets `404 EM-NF`.
- **Mails**, names and dates only, to the side that has to act or be told:

    | Step                | To                                                                     |
    | ------------------- | ---------------------------------------------------------------------- |
    | invited             | the invited address                                                    |
    | accepted            | owner                                                                  |
    | ready               | person (may now ask)                                                   |
    | requested, reminder | owner (urgent, with the link to `/emergency` in the web app to reject) |
    | rejected            | person                                                                 |
    | granted             | both                                                                   |
    | revoked             | person (or the invited address), whoever ended it, also at a takeover  |
    | takeover completed  | both                                                                   |

- **Test hook:** with `WIREVAULT_TEST_ROUTES=1` (E2E only, never set in
  production images) `POST /test/emergency/:id/elapse` (owner or person)
  ends the wait of a request at once and runs the timer. Without the
  variable the route does not exist (`404 NF`); with it the server logs a
  warning at start.
- **WireCloud:** emergency access is per account and works in both modes,
  like the account recovery: a suspended owner's contacts keep going (the
  person reads through their own session); a deleted account takes its
  contacts with it (as owner and as person).
- **Honest limit:** the waiting period is enforced by the server, not by the
  cryptography. The sealed wraps are on the server from the upload on; a
  compromised server could hand them out early (as with Bitwarden).

### Security mails and the export notice

Mails to the account itself (needs SMTP; without it nothing is sent):

| Trigger                                                                      | Switch off  |
| ---------------------------------------------------------------------------- | ----------- |
| Sign-in from a new device: device family and network both unseen for 90 days | `newDevice` |
| A client reported an export                                                  | `export`    |
| Five failed key proofs (`K-PF`) within 15 minutes                            | never       |

- **Device family** is the client app (if any), browser and operating system
  without versions; **network** is the IPv4 /24 or IPv6 /64. The first
  sign-in of an account sends nothing. The server keeps only a hash of each
  (per account, 90 days), never the raw values.
- The same mail goes out at most once an hour per account; a failed send gives
  the slot back and never fails the action.
- `GET /api/v1/account/security-mails` answers `{ newDevice, export }`
  (booleans, default `true`); `PUT` with any of the two sets them. Switching
  one off needs a fresh sign-in (`403 A-RA`, as for other account-security
  changes; never a client session), switching on does not.
- **Export notice:** before it hands a file to the user, a client (the web
  app's exports of encrypted JSON, ZIP with attachments, CSV and SSH private
  keys; the desktop app uses the same pages) calls `POST /api/v1/audit/export`
  without a body. The server records the audit event `user.export`
  (no content), mails the owner unless switched off and answers `204` without
  waiting for the mail. Rate limit 10 per minute. A client sends it
  best-effort (a failure never blocks the export). The server cannot see what
  was exported, only that the client said so.

### SIEM webhooks

Audit events go to an `https` endpoint, signed. Scope: an organisation
(owners and admins) or the instance (instance admin, not in
`AUTH_MODE=wirecloud`). Payload, signature check, retries and the
`WEBHOOK_ALLOW_PRIVATE` rule are described for operators in
[docs/self-hosting.md](self-hosting.md#13-siem-webhooks).

| Method | Path                                    | Answer                                                                               |
| ------ | --------------------------------------- | ------------------------------------------------------------------------------------ |
| GET    | `/api/v1/orgs/:orgId/webhooks`          | `200 [Webhook]` with the last 20 deliveries each; never the secret                   |
| POST   | `/api/v1/orgs/:orgId/webhooks`          | `{ url }` (at most 2048 characters); fresh session; `201 Webhook` with `secret` once |
| PATCH  | `/api/v1/orgs/:orgId/webhooks/:id`      | `{ enabled }`; fresh session; `204` (switching on resets `failingSince`)             |
| DELETE | `/api/v1/orgs/:orgId/webhooks/:id`      | fresh session; `204`                                                                 |
| POST   | `/api/v1/orgs/:orgId/webhooks/:id/test` | `200 Delivery` of a `webhook.test` event sent at once; 10 per minute                 |
| \*     | `/api/v1/admin/webhooks[/:id[/test]]`   | the same for the instance, instance admin                                            |

`Webhook` is `{ id, url, enabled, failingSince, createdAt, deliveries }`,
`Delivery` is `{ id, kind, state: pending | done | failed, attempts, status,
error, lastAt, nextAt, createdAt }`. At most five webhooks per scope
(`409 WH-LIM`). The URL is checked when it is added and again at every
delivery: `400 WH-URL` (not `https`, credentials in the URL, not a URL),
`WH-PORT` (a port other than 443 or 1024 to 65535), `WH-DNS` (the name does
not resolve), `WH-PRIV` (a private, loopback, link-local or otherwise
non-public address); `404 WH-NF`. Audit actions: `webhook.create`,
`webhook.update`, `webhook.delete` and `webhook.disable` (the server switched
it off after three days of failures and mailed the admins).

## Endpoints

Organisation, member and invitation management is the better-auth
`organization` plugin under `/api/auth/organization/*` (`create`,
`update`, `delete`, `invite-member`, `cancel-invitation`, `accept-invitation`,
`update-member-role`, `remove-member`, `leave`, `list-members`, ...). Every
changing call there needs the [proof of possession](#proof-of-possession)
(`403 K-PR`, checked after `A-2FA`); only the reads (`list`,
`get-full-organization`, `get-invitation`, `list-invitations`, `check-slug`,
...) and `set-active` do not. Otherwise the login password alone would let
someone invite an address of theirs as admin, accept and receive the org key
from the next unlocked admin client. Ours, all under `/api/v1` and needing an
unlocked session:

| Method | Path                          | Who                  | Body or query                                                                           | Success                                                                                   |
| ------ | ----------------------------- | -------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| GET    | `/org-invitations/:id`        | public (no session)  | none                                                                                    | `200 { orgName, role, email, expiresAt, orgKey }`                                         |
| PUT    | `/orgs/:orgId/keys`           | owner, admin         | `{ keyId: 1, publicKey, membership?: { publicKey, privateWrap }, grant: { envelope } }` | `201`                                                                                     |
| PUT    | `/orgs/:orgId/membership-key` | any member (own key) | `{ keyId: 1, publicKey, privateWrap }`                                                  | `201`                                                                                     |
| GET    | `/orgs/:orgId/members`        | any member           | none                                                                                    | `200 [{ memberId, userId, name, email, role, joinedAt, key, orgKeyGranted }]`             |
| GET    | `/orgs/:orgId/invitations`    | owner, admin         | none                                                                                    | `200 [{ id, email, role, status, expiresAt, link }]`                                      |
| PATCH  | `/orgs/:orgId/policy`         | owner, admin (fresh) | `{ adminsSeeAllVaults?, recoveryEnabled? }` (2c)                                        | `204`                                                                                     |
| GET    | `/orgs/:orgId/audit`          | owner, admin         | query `before` (event id), `limit` 1 to 100 (50)                                        | `200 [{ id, action, actorUserId, targetType, targetId, data, ip, userAgent, createdAt }]` |
| GET    | `/key-requests`               | any                  | none                                                                                    | `200` what the caller can fulfil                                                          |
| POST   | `/key-requests/:id`           | see above            | `{ envelope }`                                                                          | `204`                                                                                     |
| POST   | `/vaults`                     | any member           | as before plus `orgId?`, `orgGrant?: { envelope }`                                      | `201` vault (`via: 'member'`)                                                             |
| GET    | `/vaults/:id/grants`          | `manage`             | none                                                                                    | `200` member grants and the org grant                                                     |
| POST   | `/vaults/:id/grants`          | `manage`             | `{ memberId, membershipKeyId, role, keyVersion, envelope }` (2c: `membershipKeyId`)     | `201` grant                                                                               |
| PATCH  | `/vaults/:id/grants/:grantId` | `manage`             | `{ role }`                                                                              | `204`                                                                                     |
| DELETE | `/vaults/:id/grants/:grantId` | `manage`             | none                                                                                    | `204` (sets `keyStale`)                                                                   |

- `POST /vaults` with `orgId`: `grant` is wrapped to the caller's membership
  key, `orgGrant` (wrapped to the org key) is required with D36 on and must be
  absent with D36 off (`400 V-IP`).
- Org grants cannot be changed through the grant routes (`400 V-IP`): they
  follow the policy. `PATCH` to the same role is a no-op.
- `DELETE /vaults/:id` on an org vault also deletes its `vault_org` requests.
- `GET /orgs/:orgId/audit` pages by event id: `before` is the id of the last
  event of the previous page (`400 V-IP` for an unknown id).

### Errors

| Code      | HTTP | Meaning                                                                   |
| --------- | ---- | ------------------------------------------------------------------------- |
| `O-NF`    | 404  | No such org, or the caller is not a member (also: target not a member)    |
| `O-NK`    | 409  | The org has no keys yet                                                   |
| `O-KE`    | 409  | The org keys exist already                                                |
| `O-LM`    | 409  | The change would leave a vault without a `manage` member (`vaultIds`)     |
| `O-LK`    | 409  | The member holds the only grant of the org key and others stay in the org |
| `O-VE`    | 409  | The org still has vaults                                                  |
| `M-NK`    | 409  | The member has no membership key (yet, or any more)                       |
| `M-KE`    | 409  | The member has a membership key already                                   |
| `G-EX`    | 409  | The member has a grant on this vault already                              |
| `G-NF`    | 404  | No such grant on this vault                                               |
| `KR-NF`   | 404  | No such key request, or the caller may not fulfil it                      |
| `KR-GONE` | 409  | The request is obsolete (member, vault or policy changed) and was deleted |

`I-IV` and `I-EM` (invitation invalid, wrong address), `A-2FA`, `A-RA`,
`K-PR`, `A-NATR` and `V-IP` apply as before.

## Endpoints

All under the instance's `PUBLIC_URL`. Sessions are cookies set by
better-auth; every `/api/v1` endpoint except `/instance` needs one. Errors are
JSON `{ "code": "<code>", "detail"?: "<text>" }` (see [Errors](#errors)).
`base64` is standard base64 with padding. A **wire wrap** is:

```json
{
	"kdfSalt": "<base64, 16 bytes>",
	"kdfParams": { "m": 65536, "t": 3, "p": 1 },
	"envelope": "wv1.xc20p.<nonce>.<ciphertext>"
}
```

A recovery wrap additionally carries `"label"` (1 to 16 characters).
Unknown properties are silently stripped (Ajv `removeAdditional`), not
rejected; a wrong type, a missing field or a value out of bounds is `400 V-IP`.

### Instance

| Method | Path               | Auth | Answer                                                                                                                                                                                                                                                                                                                                                                                           |
| ------ | ------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/v1/instance` | none | `200 { authMode: "local" \| "wirecloud", registration: "setup" \| "invite" \| "open" \| "closed", mail: boolean, require2fa: boolean, attachmentMaxFileBytes: number, version: string, minMobileVersion: string, publicUrl?, wirecloudUrl?, wirecloudAppUrl? }` (2e: [WireCloud mode](#wirecloud-mode-2e); 6: the plaintext limit per attachment file; 8: [mobile sessions](#mobile-sessions-8)) |
| GET    | `/health`          | none | `200 { status: "ok" }`                                                                                                                                                                                                                                                                                                                                                                           |

### Account (better-auth, `/api/auth/*`)

Provided by better-auth; the ones the web app uses: `POST sign-up/email`,
`POST sign-in/email` (`{ email, password }`; `{ twoFactorRedirect: true }`
with TOTP, `403 A-PK` for a passkey-only account, see
[Two-factor sign-in](#two-factor-sign-in-1c)), `POST sign-out`, `GET
get-session` (the user carries `instanceRole`: `admin` or `user`, and
`locale`), `POST reset-password` (`{ newPassword, token }`). Rate limit: three
sign-ins or sign-ups per ten seconds and address, answered with `429`
(better-auth's own body). The refusals of the sign-up pre-check (`I-RQ`,
`I-IV`, `I-EM`, all 403) and `R-BUSY` (503) come in the project format
`{ code, detail? }`. better-auth's own errors come as `{ code, message }`
(`USER_ALREADY_EXISTS`, `INVALID_EMAIL_OR_PASSWORD`, `EMAIL_NOT_VERIFIED`,
`PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`, `INVALID_TOKEN`), and so does an
`I-*` refusal that is only decided inside the registration transaction (a race).
A client reads `code` in both cases.

### Keys

| Method | Path                                | Auth  | Body                                   | Success | Errors                                                |
| ------ | ----------------------------------- | ----- | -------------------------------------- | ------- | ----------------------------------------------------- |
| GET    | `/api/v1/keys/me`                   | user  | none                                   | `200`   | `401 A-NA`, `404 K-NF`                                |
| POST   | `/api/v1/keys/me`                   | user  | `{ publicKey, password, recovery[8] }` | `201`   | `400 V-IP`, `401 A-NA`, `409 K-EX`                    |
| PUT    | `/api/v1/keys/me/password`          | fresh | `{ password }`                         | `204`   | `400 V-IP`, `401 A-NA`, `403 A-RA`/`K-PR`, `404 K-NF` |
| PUT    | `/api/v1/keys/me/recovery`          | fresh | `{ recovery[8] }`                      | `204`   | `400 V-IP`, `401 A-NA`, `403 A-RA`/`K-PR`, `404 K-NF` |
| POST   | `/api/v1/keys/me/recovery/:id/used` | proof | none                                   | `204`   | `401 A-NA`, `403 K-PR`, `404 K-NF`                    |
| POST   | `/api/v1/keys/me/proof/challenge`   | user  | none                                   | `201`   | `401 A-NA`, `403 K-PF`, `404 K-NF`                    |
| POST   | `/api/v1/keys/me/proof`             | user  | `{ id, tag }`                          | `204`   | `400 V-IP`, `401 A-NA`, `403 K-PF`                    |

- `publicKey`: base64 of exactly 32 bytes.
- `GET` answer: `{ keyId, algorithm, publicKey, wraps: [{ id, type:
"password" | "recovery_code", label, kdfSalt, kdfParams, envelope, usedAt }] }`,
  oldest first, active wraps only (2c adds `dataKeyWrap`, `pending` and
  `sealed`, see
  [Generations of the account key](#generations-of-the-account-key)). `label` is
  `null` for the password wrap, `usedAt` an ISO time or `null`.
- `PUT .../password` and `.../recovery` replace all wraps of that type in one
  transaction. The recovery list must hold exactly eight entries.
- `.../used` marks one active recovery wrap; `404 K-NF` for an unknown id, a
  foreign id, a non-recovery wrap or one that is not active.
- "proof" = the session has passed the possession proof; "fresh" routes need
  it as well.
- "fresh" = the session was created at most 10 minutes ago; otherwise `403
A-RA`.

### Vaults, items, folders, sync

All need an unlocked session (**proof**, else `403 K-PR`). `If-Match:
"<revision>"` is required where marked (missing: `428 S-PR`; stale: `409 S-CF`
with `{ code, current }`). Unknown body properties are silently stripped (not
rejected). Ids are UUIDv7 in lower case. Errors common to all: `400 V-IP`,
`401 A-NA`, `403 K-PR`.

| Method | Path                              | Body                                                                                             | If-Match                | Success                                                                | Errors                                                                                                                    |
| ------ | --------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/sync`                    | none                                                                                             |                         | `200 { image, vaults, items, folders, metas, orgMetas, shared, orgs }` |                                                                                                                           |
| POST   | `/api/v1/vaults`                  | `{ id, name, icon?, keyVersion: 1, grant: { envelope } }`                                        |                         | `201` vault                                                            | `409 VA-EX`                                                                                                               |
| PATCH  | `/api/v1/vaults/:id`              | `{ name?, icon? }`                                                                               | yes                     | `200 { revision }`                                                     | `404 VA-NF`, `403 A-NATR`, `409 S-CF`                                                                                     |
| PUT    | `/api/v1/vaults/:id/folders`      | `{ data, keyVersion }`, see [Folders of a vault](#folders-of-a-vault)                            | yes (`foldersRevision`) | `200 { revision }`                                                     | `404 VA-NF`, `403 A-NATR`/`DV-OP`, `409 S-CF`/`RO-VER`/`WC-SUS`                                                           |
| DELETE | `/api/v1/vaults/:id`              | none                                                                                             | yes                     | `204`                                                                  | `404 VA-NF`, `403 A-NATR`, `409 VA-NE`/`S-CF`                                                                             |
| POST   | `/api/v1/vaults/:id/items/import` | `{ items[≤100] }`, see [Import and history routes](#import-and-history-routes-1c)                |                         | `201 { imported }`                                                     | `404 VA-NF`, `403 A-NATR`, `409 IT-EX`                                                                                    |
| GET    | `/api/v1/vaults/:id/history`      | query `after?`, `limit` (1 to 500)                                                               |                         | `200 { entries, next }`                                                | `404 VA-NF`                                                                                                               |
| POST   | `/api/v1/vaults/:id/items`        | `{ id, itemKey, itemKeyVersion, vaultKeyVersion, schemaVersion, data }`                          |                         | `201 { revision: 1 }`                                                  | `404 VA-NF`, `403 A-NATR`, `409 IT-EX`                                                                                    |
| PUT    | `/api/v1/items/:id`               | `{ data, schemaVersion, itemKey?, itemKeyVersion?, vaultKeyVersion? }`                           | yes                     | `200 { revision }`                                                     | `404 IT-NF`, `403 A-NATR`, `409 S-CF`                                                                                     |
| POST   | `/api/v1/items/:id/trash`         | none                                                                                             | yes                     | `200 { revision }`                                                     | `403 A-NATR`, `404 IT-NF`, `409 S-CF`                                                                                     |
| POST   | `/api/v1/items/:id/restore`       | none                                                                                             | yes                     | `200 { revision }`                                                     | `403 A-NATR`, `404 IT-NF`, `409 S-CF`                                                                                     |
| DELETE | `/api/v1/items/:id`               | none (only from the trash)                                                                       | yes                     | `204`                                                                  | `403 A-NATR`, `404 IT-NF`, `409 IT-TR`/`S-CF`                                                                             |
| POST   | `/api/v1/items/:id/move`          | `{ vaultId, itemKey, itemKeyVersion, vaultKeyVersion }`, see [Moving an item](#items-format-v1)  | yes                     | `200 { revision }`                                                     | `400 V-IP`, `403 A-NATR`/`DV-OP`/`IT-EXP`, `404 IT-NF`/`VA-NF`, `409 S-CF`/`RO-VER`/`IT-DEL`/`SN-QUOTA`/`WC-SUS`/`WC-LIM` |
| GET    | `/api/v1/items/:id/history`       | none                                                                                             |                         | `200 [{ revision, itemKeyVersion, schemaVersion, data, createdAt }]`   | `404 IT-NF`                                                                                                               |
| PUT    | `/api/v1/items/:id/meta`          | `{ data }` (sealed meta)                                                                         | optional                | `200 { revision }`                                                     | `404 IT-NF`, `409 S-CF` (`current` may be `null`)                                                                         |
| PUT    | `/api/v1/items/:id/org-meta`      | `{ data, itemKeyVersion }`, see [`ItemOrgMeta`](#itemorgmeta)                                    | optional                | `200 { revision }`                                                     | `404 IT-NF`, `400 IOM-ORG`, `403 A-NATR`, `409 S-CF`/`RO-VER`/`WC-SUS`                                                    |
| DELETE | `/api/v1/folders/:id`             | none (marks a [former personal folder](#the-former-personal-folders) and its subfolders deleted) | yes                     | `204`                                                                  | `404 F-NF`, `409 S-CF`                                                                                                    |

- A vault the caller has no grant on is `404 VA-NF`; a weak role on a visible
  vault is `403 A-NATR`.
- Removing a vault locks its row first, so no item can be created between the
  emptiness check and the delete.
- `POST /api/v1/folders` and `PUT /api/v1/folders/:id` are gone (`404 NF`).
- Item `data` is at most 270000 characters, a folder tree 393216, a picture
  22000, `ItemUserMeta` and `ItemOrgMeta` 4096, names and item keys 512.
  Envelope patterns: see
  [Formats](#formats-wv1).

### Administration (instance admin only; `403 A-NATR` for everyone else)

| Method | Path                                     | Body                   | Answer                                                                                                                                      |
| ------ | ---------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/admin/users`                    | none                   | `200 [{ id, email, name, instanceRole, emailVerified, createdAt, hasKeys, twoFactor }]`                                                     |
| POST   | `/api/v1/admin/invites`                  | `{ email? }`           | `201 { id, link, expiresAt, mailed }`                                                                                                       |
| GET    | `/api/v1/admin/invites`                  | none                   | `200 [{ id, email, createdById, createdAt, expiresAt }]` (open ones; never the token)                                                       |
| DELETE | `/api/v1/admin/invites/:id`              | none                   | `204`, `404 NF` if unknown or already used                                                                                                  |
| POST   | `/api/v1/admin/users/:id/password-reset` | none                   | `200 { link, mailed }`, `404 NF`                                                                                                            |
| PUT    | `/api/v1/admin/settings/require-2fa`     | `{ enabled: boolean }` | fresh session; `204`, `400 V-IP`, `403 A-RA`, `409 A-2FS` (turning it on without an own second factor)                                      |
| POST   | `/api/v1/admin/users/:id/reset-2fa`      | none                   | fresh session; `204`, `403 A-RA`, `400 V-IP` on the admin's own id, `404 NF`; see [Two-factor sign-in](#two-factor-sign-in-1c)              |
| GET    | `/api/v1/admin/settings/storage`         | none                   | `200 { limits, max }`, both `{ sendMaxFileBytes, sendQuotaPerAccountBytes, attachmentMaxFileBytes, attachmentQuotaPerOwnerBytes }` in bytes |
| PUT    | `/api/v1/admin/settings/storage`         | `limits` (all four)    | fresh session; `204`, `403 A-RA`; `400 V-IP` unless each is a whole number from 1 MiB to its `max`                                          |
| GET    | `/api/v1/admin/storage/sweep`            | none                   | `200 { at, missingFiles }`: the last attachment sweep (`at` null before the first) and how many attachment records lack their file          |

`twoFactor` is `true` when the account has TOTP or at least one passkey.

The storage limits (6) bound Send files and attachments: defaults 25 MiB per
Send file (at most 100 MiB), 500 MiB Send storage per account (at most 1 GiB),
25 MiB per attachment (at most 100 MiB) and 1 GiB attachment storage per owner
(at most 1 TiB), where the owner is the account for private vaults and the
organisation for org vaults. A larger file is `413 SN-SIZE`, one past the
quota `409 SN-QUOTA`.

An invitation with an `email` only works for that address (`403 I-EM`
otherwise). `mailed` says whether the server sent the link by mail; without
it the admin hands the link on. The password reset resets the **login**
password only; the master password and the data stay as they are, so without
the master password or a recovery code the data stays locked.

### Leak check

| Method | Path                           | Auth | Answer                                                                                                                   |
| ------ | ------------------------------ | ---- | ------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/v1/breach/range/:prefix` | user | `200 text/plain` range of the Have-I-Been-Pwned list; `:prefix` is the first 5 hex characters of the SHA-1 (k-anonymity) |

Errors: `401 A-NA`, `400 V-IP` (not 5 hex characters), `503 B-OFF` (switched
off on this server), `502 B-UP` (upstream failed), `404 B-NF`. Limited to 600
requests per minute and user.

## Errors

| Code                    | HTTP               | Meaning                                                                                                                                                                            |
| ----------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NF`                    | 404                | Not found                                                                                                                                                                          |
| `V-IP`                  | 400, 411, 413, 415 | Invalid payload (schema, base64, KDF bounds; `detail` says what), a file upload without `Content-Length` (411), a body too large (413) or of a type the server does not take (415) |
| `RL`                    | 429                | Rate limited (`detail` says when to retry)                                                                                                                                         |
| `A-NA`                  | 401                | Not signed in                                                                                                                                                                      |
| `A-NATR`                | 403                | Signed in, but not allowed (not the instance admin)                                                                                                                                |
| `A-RA`                  | 403                | Session too old for this change: ask for the login password, sign in again, retry                                                                                                  |
| `A-PK`                  | 403                | Password sign-in refused: this account signs in with a passkey (no session)                                                                                                        |
| `A-OFF`                 | 403                | This better-auth route is switched off (`change-password`, `get-totp-uri`, `list-sessions`, `revoke-session(s)`, `revoke-other-sessions`)                                          |
| `A-2FA`                 | 403                | The instance requires a second factor and this account has none                                                                                                                    |
| `A-2FS`                 | 409                | An admin without his own second factor cannot require it for everyone                                                                                                              |
| `A-2FL`                 | 403                | The last second factor cannot be removed while it is required                                                                                                                      |
| `K-NF`                  | 404                | No keys for this account yet / no such recovery wrap                                                                                                                               |
| `K-EX`                  | 409                | Keys exist already                                                                                                                                                                 |
| `K-PR`                  | 403                | This session has not proven possession of the key yet                                                                                                                              |
| `K-PF`                  | 403                | Proof failed: wrong tag, expired, used or foreign challenge                                                                                                                        |
| `VA-NF`                 | 404                | No such vault, or no active grant on it                                                                                                                                            |
| `VA-NE`                 | 409                | Vault is not empty (items that are not purged)                                                                                                                                     |
| `VA-EX`                 | 409                | A vault with this id exists already                                                                                                                                                |
| `IT-NF`                 | 404                | No such item (or purged), or no grant on its vault                                                                                                                                 |
| `IT-EX`                 | 409                | An item with this id exists already                                                                                                                                                |
| `IT-TR`                 | 409                | Only an item in the trash can be deleted for good                                                                                                                                  |
| `IT-EXP`                | 403                | The org's export policy keeps a member from moving its items into a vault outside the org                                                                                          |
| `IT-DEL`                | 409                | The item is in the trash: restore it before moving it to another vault                                                                                                             |
| `F-NF`                  | 404                | No such [former personal folder](#the-former-personal-folders)                                                                                                                     |
| `S-PR`                  | 428                | `If-Match` header missing                                                                                                                                                          |
| `S-CF`                  | 409                | Revision stale; the body carries `current`                                                                                                                                         |
| `I-RQ`                  | 403                | Registration needs an invitation                                                                                                                                                   |
| `I-IV`                  | 403                | Invitation invalid, expired or already used                                                                                                                                        |
| `I-EM`                  | 403                | Invitation was issued for another email address                                                                                                                                    |
| `R-BUSY`                | 503                | Registration is busy, retry shortly                                                                                                                                                |
| `B-UP`, `B-OFF`, `B-NF` | 502, 503, 404      | Leak check: upstream failed, switched off, no such range                                                                                                                           |
| `DC-CODE`               | 400                | Desktop connect code unknown, expired, used or the verifier does not match; the code is used up either way                                                                         |
| `SN-SIZE`               | 413                | File larger than the instance limit (Send or attachment), see `GET /api/v1/admin/settings/storage`                                                                                 |
| `SN-QUOTA`              | 409                | The file would pass the storage quota of the account (Send) or of the account or organisation (attachments)                                                                        |
| `SN-GONE`               | 404                | Send or request unavailable: unknown, expired, used up, deleted, wrong proof or token; the same answer for all                                                                     |
| `SN-EX`                 | 409                | A Send or request with this id exists already (and this is not the same upload again); the public submission route answers `SN-GONE` instead                                       |
| `AT-NF`                 | 404                | No such attachment on this (readable) item                                                                                                                                         |
| `AT-EX`                 | 409                | An attachment with this id exists already                                                                                                                                          |
| `AT-LIM`                | 409                | The item has 100 attachments already                                                                                                                                               |
| `RO-ATT`                | 409                | A rotation batch does not name exactly the item's attachments (`itemId`): read the pending page again                                                                              |
| `RO-SET`                | 409                | The recipient set changed (see [Errors (2b)](#errors-2b)); with `itemId`: a rotated item does not carry exactly its item grants, read it again                                     |
| `IG-RCP`                | 404                | Not a recipient this item can be shared with: unknown, the sharer, a service account or outside the org (private items: outside the owner's orgs)                                  |
| `IG-LIM`                | 409                | The item has 100 grants already                                                                                                                                                    |
| `EM-NF`                 | 404                | No such emergency contact, or the caller is neither its owner, its person nor (for an open invitation) the invited address                                                         |
| `EM-LIM`                | 409                | The owner has 5 open emergency contacts already                                                                                                                                    |
| `EM-EX`                 | 409                | An open emergency contact of this owner has this address or person already                                                                                                         |
| `EM-SELF`               | 403                | Nobody is their own emergency contact                                                                                                                                              |
| `EM-STATE`              | 409                | The emergency contact is not in a state for this step (see [Emergency access](#emergency-access))                                                                                  |
| `EM-MAIL`               | 409                | Emergency access needs mail (SMTP): the owner must hear of a request during the wait                                                                                               |
| `WH-NF`                 | 404                | No such webhook in this scope                                                                                                                                                      |
| `WH-URL`, `WH-PORT`     | 400                | Webhook URL refused: not `https`, credentials in it, not a URL, or a port outside 443 and 1024 to 65535                                                                            |
| `WH-DNS`, `WH-PRIV`     | 400                | Webhook target does not resolve, or resolves to a private, loopback, link-local or otherwise non-public address                                                                    |
| `WH-LIM`                | 409                | The scope has five webhooks already                                                                                                                                                |
| `INTERNAL`              | 500                | Unexpected; no details on the wire                                                                                                                                                 |

Client-side errors of the core, worth mapping to the user: `Decrypt` (wrong
password, wrong code, or altered data: indistinguishable on purpose),
`InvalidEnvelope`, `KdfParams` (outside the bounds), `KeyMismatch` (the
server's public key does not belong to the opened private key),
`InvalidPublicKey`, `KeyLength`. Further core errors of 1b, raised before
anything is sent: `ITEM_INVALID` (format violation), `ITEM_TOO_LARGE` (limits
above), `TOTP_INVALID`, `GENERATOR_OPTIONS`, `SSH_GENERATE`, `SSH_EXPORT` (1c),
plus the SSH import errors (`SSH_WRONG_PASSPHRASE`, `SSH_UNKNOWN_FORMAT`,
`SSH_UNSUPPORTED`, `SSH_MALFORMED`, `SSH_TOO_LARGE`). A key or blob from another
vault, item or user opens as `Decrypt`; the web app shows that item as
unreadable instead of failing.

Codes our clients raise for folders and collections
(`packages/client/src/stores/`):

| Code                             | Meaning                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------- |
| `FOLDERS_UNREADABLE`             | The vault's folder tree does not open here; it is never overwritten                    |
| `FOLDER_CYCLE`                   | A folder would lie in itself or in one of its subfolders                               |
| `FOLDER_TOO_DEEP`                | A new or moved folder would lie deeper than 20 levels                                  |
| `COLLECTION_CYCLE`               | A collection would lie in itself or in one below it                                    |
| `ORG_META_UNREADABLE`            | The item's folder and org collections do not open here; they are never overwritten     |
| `ORGANIZE_OFFLINE`               | A change of folders, places or collections without the server                          |
| `MOVE_PLACE_FAILED`              | The item is in the other vault, but its folder was not stored                          |
| `ITEM_INVALID`, `ITEM_TOO_LARGE` | From the core, for a folder tree: over 1000 folders or a bad name; over 384 KiB sealed |

## Known limitations

- **The login password alone can no longer destroy the account key**: closed
  in 1b by the possession proof.
- **The revision is not authenticated** (it is not in the AAD, so the server can
  copy the history without the client). A tampered or compromised server can
  therefore serve an older revision of an item, or hold back items, and the
  client cannot tell.
- **Deletion by a compromised server cannot be prevented** (it can drop rows
  or tombstone items). Rollback protection would need signed revisions; it is
  not part of 1b.
- **The possession proof lasts for the whole session, also after the vault is
  locked in the client.** A locked tab with a valid cookie can still trash or
  purge items through the API (ciphertext only, it cannot read anything).
- **Copying a field writes `lastUsedAt`** to the encrypted per-user meta, so
  the server sees when an item was used (timing metadata).
- No delta sync; `GET /sync` returns everything. Offline editing exists
  only in the desktop app: item writes made while the server is unreachable
  wait, sealed, in a queue per account and go out in order later, merged as
  above on `409` (`packages/client/src/lib/pendingQueue.ts`). Folders, the
  folder of an item and collections cannot be changed offline.
- A waiting offline edit of an item whose vault was rotated elsewhere is
  sealed again under the new key only while the app still has the old key
  open (it ran through the rotation). After a restart the old key is gone:
  the edit stays in the queue marked as no longer sendable and can only be
  discarded.
- Desktop auto-lock: the system's idle time is read on Windows only; on
  Linux and macOS only use of the app counts. macOS does not lock on the
  system's lock or sleep (the idle limit still applies). A copy still in the
  clipboard when the app quits can stay there.
- Desktop SSH agent: the private key goes from the WebView to Rust as JSON
  for one signature; Rust zeroizes its copy, not the IPC buffers or the
  WebView's decrypted item. "Immer für diesen Host" covers logins to that
  host (a verified `session-bind@openssh.com` whose session the signed data
  names), so any local program that logs in there signs without a question;
  other signatures (git commits, `ssh-keygen -Y sign`) always ask. macOS
  shows only the process id, not its name and path.
- Desktop socket: an approval holds for the program's executable path, so
  every process of that executable (an interpreter running other scripts)
  shares "Bis zum Sperren". A value read goes from the WebView to Rust as
  JSON and out on the socket; Rust wipes its copy, not the IPC buffers or the
  client's. The SSH agent and the socket close a connection silent for 60 s;
  a client that keeps one open longer has to reconnect.
- Native messaging: the app's socket accepts the extension's ops from any
  local program of the same user; only the holder of the extension's private
  key opens the answer. That key is in the browser profile (the extension's
  IndexedDB), so a local program that reads the profile and the app's trust
  mode together unlock without a question. With "Jedes Mal fragen" every
  unlock needs the click in the app. The account key reaches Rust from the
  WebView as base64 text, which the WebView cannot wipe. A lock while the
  extension's port is down (the app quit) does not reach the extension.
- Windows Hello: the account key reaches Rust from the WebView as base64
  text when switching on and comes back the same way at each unlock; the
  WebView's string cannot be wiped. Whoever can use the Windows account's
  Hello key (its PIN included) and read the app data folder opens the
  vault. A master password changed in the web app is noticed at the next
  Hello unlock, not before.
  The prompt of a Win32 app opens behind its window; the app brings it to
  the front by its window class (as Chromium does).
- Sharing exists only for org vaults (2a) and goes to members and teams (2b).
  Temporary grants do not exist yet; the schema is prepared
  (`VaultGrant.state`).
- **The TOTP secret is stored on the server** (encrypted with a key derived
  from `BETTER_AUTH_SECRET`, as better-auth does it), so whoever holds the
  database and that secret can compute the codes. TOTP protects the login, not
  the vault.
- **The CSV export is plaintext** and may be read as a formula by a
  spreadsheet; it leaves out trash and history.
- **A stopped import can leave duplicates**: batches that are already saved
  stay, and importing the file again adds them a second time. No duplicate
  detection.
- **Converting personal folders works from the last load.** If another device
  moves an item to another vault while a run is under way, the item can end up at
  the top level of its new vault instead of in a folder, and an empty folder
  deleted there meanwhile can come back empty. No item is lost.
- **The history route is not a snapshot**: it pages by row id, so changes made
  while a client pages may be missed or seen twice in an export.
- **Very large Argon2 settings in a protected Bitwarden export** (up to 1024
  MiB) may not run in a browser: the web app then reports `KDF_FAILED`.
- The verify-attempt limit for the second step lives in memory, per process: a
  restart resets it and several server processes do not share it.
- Conflicts inside unknown keys of an item are not reported by the merge.

### Organisations (2a)

- **The org name is plaintext at the server.** The better-auth plugin needs it
  for invitation mails and later for WireCloud. Vault, item and folder names
  stay encrypted.
- **The server supplies the public keys** of the members and of the org, which
  the others wrap to (D38). Fingerprints (join page, member list, settings),
  the audit log and the mail to the admins when an org key is shared make a
  substitution visible; they do not prevent one. A malicious server can hand
  out its own public key, and a client that does not compare the fingerprint
  out of band wraps keys to it. Wraps are not authenticated either: a
  malicious server can generate a membership key pair itself and wrap the
  private half to the user's public account key. The client opens it, the
  public half matches, and it accepts the key; that a client compares with a
  key it opened says nothing about who made it.
- **A removed member keeps what they already decrypted.** Removal deletes
  their grants, but a vault or org key they have seen is still theirs and
  later changes stay readable to them. The rotation of 2b protects future
  changes only, see [Teams and rotation (2b)](#teams-and-rotation-2b-1).
- **Admins keep the vault keys they have seen when D36 is switched off.**
  Switching it off deletes the org grants, but not what an admin client
  already opened.
- **The invitation id is a bearer secret.** Whoever holds the link can read the
  org name, the role and the invited email address from the public lookup, and
  register with that address while it is pending.
- **`org.create` is audited after the plugin has committed**, so not
  atomically: if the audit insert fails, the organisation exists without the
  event. The other events are written in the transaction of the change.

### Teams and rotation (2b)

- **Team names are plaintext at the server**, like the org name (the plugin
  tables need them, and WireCloud later). Vault, item and folder names stay
  encrypted.
- **The rotation protects only future changes.** A removed member keeps
  what they saw: the old vault, team and org keys and everything they decrypted.
  After a rotation they cannot read what is changed or added afterwards, but a
  password they knew must be changed (the "Change after exit" list helps).
- **The server decides who the recipients are.** It names the grantees of a
  rotation and their public keys. A client checks them against the members list
  and the sync, but a malicious server can still add a real member or team
  (with their correct keys) to the set, and that grantee then reads what is
  rotated.
- **Outside a rotation a malicious server can substitute a vault grant.** Wraps
  are anonymous and keys are not pinned, so it can hand a client a vault key of
  its own. Existing items then become unreadable (visibly), but new items and
  renames would be sealed under its key. Accepted for 2b under D38; the real
  fix is signed grants or key pinning (later). The vault key link closes this
  inside a rotation, but not for someone who held the old key (collusion).
- **A rekey of the org key re-wraps at most 5000 vault grants**
  (`vaultOrgGrants` per request); more org vault versions than that cannot be
  rekeyed in one go.
- **A save with a stale local key version fails with `RO-VER`**: reload (sync)
  and save again.
- **Members added during a rotation cannot write** to the vault until it
  completes: they have no grant of the old version and so cannot open the key
  link. Reading what is already rotated works.
- **A rotation is taken over after 10 minutes** without a heartbeat of its
  client. Until then another client gets `RO-RUN` and waits.
- **Team and org rotation need an unlocked client of someone who holds the
  key** (a team member, or a manager with the org key). A team whose members all
  left only has the org wrap while D36 is on; with D36 off it loses its key and
  its vault grants, and the vaults must be shared with it again.
- **At most 1000 recipients per rotation request** (vault rotation grants,
  team key wraps, org rekey grants). An organisation with more than 1000
  members cannot rotate its all-members team key, and vaults shared with more
  than 1000 grantees cannot rotate.
- **A rare cycle can block a stale org rekey.** The rekey re-wraps the vault
  keys of every live version, also the old version of a vault that rotates. If
  the only holders of the stale org key reach such a vault only through a path
  made during that rotation (no grant of the old version), their client cannot
  open the old key (`ROTATION_KEY_MISSING`), while the vault rotation waits for
  the org key (`RO-ORD`). A manager who still has a path to the old version
  resolves it.

### Account recovery and key changes (2c)

- **The pending account key comes from the server.** The admin who approves
  wraps the membership key to the public key the server names (D38). The
  member's device shows the fingerprint of the key it generated itself, and
  the admin compares it with the one in the request; only that comparison
  catches a substituted key. On another device the member cannot show it.
- **The `sealed` list is not authenticated.** A malicious server can add a fake
  older entry, so that tampered data shows as "locked" instead of with the
  tamper warning (D38 residual).
- **Recovery opens every membership key of the org to whoever holds the org
  key.** That is why it needs D36. A removed holder of the org key could open
  every recovery wrap: all membership keys that were ever wrapped become
  stale. New org and team keys are never wrapped to a stale membership key:
  the org rekey and the team rotation leave it out, and creating a team key
  (`POST /orgs/:orgId/teams`, `PUT /teams/:teamId/keys`) answers 409 RO-ORD
  while the creator's own membership key is stale.
  New **vault** keys are: a vault rotated while a member is offline wraps its
  new key to that member's stale membership key, so whoever holds the old org
  key (and reads the database) can open that vault key until the member comes
  back and rotates; that rotation marks the vault `keyStale`, and one more
  rotation replaces the key. The same holds for the old envelopes of the
  offline member.
- **No recovery through an org between a rekey and the member's next
  unlock.** An org rekey deletes every recovery wrap to the old org key; only
  the member's own unlocked client wraps the membership key to the new one. A
  member who loses the master password in that window cannot recover through
  that org (the admin's members list shows who is not covered).
- **An account key rotation does not rotate membership keys.** They belong to
  the org and rotate through `stale` (when a holder of the org key leaves).
  Under suspicion of a compromised account key, org data stays readable with
  it until then.
- **The own wraps of a new team or org vault carry no membership `keyId`
  check.** An own wrap only races with the own second device.
- **Size limits:** more than 2000 own grants block an account rotation
  (`413`). A membership key rotation sends its vault grants in pages, but
  writes them all in one transaction of at most 60 s: a member with very
  many vault grants (not measured) may not be able to rotate.
- **Used recovery codes of a sealed key are not marked** during a restore; the
  sealed key and its wraps are deleted at its end.

### Types, collections, sessions and export (2d)

- **The export block is enforced by the web app only.** A member who can read
  an org vault can still copy its items (by hand, another client or the API).
- **The server does not check required fields** or that an item matches its
  template; only clients do.
- **Org templates and collections need a ready all-members team key.** While
  that key is missing or stale (as after every leave, until a holder rotates
  it), no client creates the org data vault, so the first org template or
  collection waits until the key is ready.
- **An org data vault is rotated only by owners and admins.** After a member
  leaves it stays `keyStale` (new records stay under the key the leaver saw)
  until an owner's or admin's client runs.
- **Collection ids of records purged elsewhere stay** in metas: a client drops
  only ids it knows to be dead. They are harmless, as nothing shows them.
- **Deleted templates and collections stay in the data vault's trash**; the
  web app does not empty it.
- **An org data vault created by a development build before it came with
  its all-members team grant** (before 6c837a8) has no team grant, and the
  API cannot add one (`403 DV-OP`). No release had that build, so no
  installation has such a vault.
- **"Last active" of a session can be up to a day behind**, as better-auth
  refreshes the row about once a day.

### Browser extension (3)

- **Firefox and Edge are tested by hand only** (checklist in
  `docs/spikes/extension.md`); the automatic tests load the extension into
  Chromium.
- **A covering element can still lure a click.** The overlay's click gate
  refuses an overlay the page has made transparent, filtered, clipped,
  masked, blended or shrunk, and one shown for less than 300 ms, but a page
  element with `pointer-events: none` laid over it is not caught. It needs a
  script on a matching site (XSS there); moving the list into an extension
  page in an iframe would close it and is not built.
- **A script on the server's own origin can connect the extension.** The
  checks of the handover (see "Handing the token over") keep out other
  origins and frames, not a script running in the web app itself: with an XSS
  there, it could post its own `wirevault:connect` while the user connects.
  Such a script already acts as the signed-in user; the server's CSP
  (`default-src 'self'`) is what keeps it out.
- **A page sees that the overlay is there.** Its content is in a closed
  shadow root, but the host element is in the page's DOM: a page learns that
  the extension runs, and that a passkey or save question was shown.
- **A page script can still test one password guess per keystroke.** A
  `keydown` or `beforeinput` listener can set the field just before the
  browser inserts the typed character; the recorder then takes the page's
  value plus that character as typed. If the page sends it, no question
  means the entry has that password. It needs a script on the entry's site
  while the user types there.
- **Passkeys:** the page gets a plain object, not a real
  `PublicKeyCredential` (`instanceof` is false); the UV flag is always set,
  although the extension asks for no PIN or biometric at that moment; the
  signature counter is always 0 (as with synced passkeys), so a relying party
  cannot spot a cloned passkey by its counter.
- **`regex` entries on an `http` page** always ask before filling and before
  an update from there.
