# WireVault protocol — what a client has to build

For the desktop app, the CLI and the browser extension, which build on this
later. Everything here is taken from the running code (Phase 1a: account,
keys, recovery) and 1b (vaults, items, folders, sync) and has been played
through in the browser; it is not a statement of intent. Sharing with other
users and teams does not exist yet (the schema is prepared, see
[Vaults and grants](#vaults-and-grants)).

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
- [Personal data (`user_data_key`)](#personal-data-user_data_key)
- [Sync](#sync)
- [Merging](#merging)
- [The flows](#the-flows)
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
- A page load / process start always begins locked: the private key lives
  only in memory.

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
- Server pattern: `^wv1\.x25519-xc20p\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$`,
  at most 512 characters.

### AAD domains

Format: `domain || 0x00 || for each field: u32 big-endian length || bytes`.
Numbers (`key_id`, versions) are u32 big-endian, 4 bytes, as a field.

| Domain                    | Fields                                                                           | Used for                                        |
| ------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------- |
| `wirevault/user-key/v1`   | `user_id` (UTF-8), `key_id` (u32), `kind` (`password` or `recovery_code`, UTF-8) | the wraps of the account's private key          |
| `wirevault/vault-key/v1`  | `vault_id`, `vault_key_version` (u32)                                            | X25519 wrap of the vault key in `VaultGrant`    |
| `wirevault/vault-name/v1` | `vault_id`, `vault_key_version` (u32)                                            | vault name, sealed with the vault key           |
| `wirevault/item-key/v1`   | `vault_id`, `vault_key_version` (u32)                                            | item key, sealed with the vault key             |
| `wirevault/item-blob/v1`  | `item_id`, `item_key_version` (u32), `schema_version` (u32)                      | item content, sealed with the item key          |
| `wirevault/folder/v1`     | `user_id`, `folder_id`                                                           | folder name, sealed with the `user_data_key`    |
| `wirevault/item-meta/v1`  | `user_id`, `item_id`                                                             | `ItemUserMeta`, sealed with the `user_data_key` |

(`vault_id`, `item_id`, `folder_id` and `user_id` are their UTF-8 text.)

Binding `user_id`, `key_id` and `kind` means a wrap moved to another account,
another key generation or another kind does not open. `key_id` is `1` for now.
The same holds for the vault domains: a key, blob, name or folder moved to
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
   work for this session (without the proof: `403 K-PR`). The proof lives and
   dies with the session.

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
  encrypted name (vault key, AAD `vault-name/v1`), a `keyVersion` (always `1`
  for now) and a `revision`.
- A **`VaultGrant`** carries the vault key wrapped for one user (`wv1.x25519-xc20p`,
  AAD `vault-key/v1`), a role (`read`, `write`, `manage`) and `keyVersion`. The
  schema also has `granteeType` and `state` so that team grants and emergency
  access need no data migration later; the web app and the endpoints know only
  users, and in 1b the creator is the only user and gets `manage`.
- The web app shows **one private vault per user** (created on the first
  unlock after sign-up: a fresh random vault key wrapped to the _verified_
  public key, never to one the server supplied). The API and the schema allow
  several vaults.
- Without an active grant a vault and its items do not exist for the caller:
  `404 VA-NF`, never `403`. A role that is too weak for a vault the caller
  can see is `403 A-NATR`. Writing items needs `write` or `manage`; renaming
  and deleting the vault needs `manage`.
- A vault can only be deleted when every item is purged (`409 VA-NE`).
  Creating a vault with a taken id is `409 VA-EX`.
- `TemporaryGrant`, team keys and organisation keys do not exist yet (Phase 2
  and later); adding them is a new migration, not a change of stored data.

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

**Field types and values**

| Type                                                                                                          | Value                                                                                                |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `text`, `concealed`, `url`, `email`, `phone`, `number`, `multiline` (Markdown), `totp`, `reference` (item id) | string                                                                                               |
| `date`                                                                                                        | `YYYY-MM-DD`; `""` means no value                                                                    |
| `monthYear`                                                                                                   | `YYYY-MM`; `""` means no value                                                                       |
| `boolean`                                                                                                     | bool                                                                                                 |
| `select`                                                                                                      | string, plus `options: string[]` on the field                                                        |
| `address`                                                                                                     | `{ street, city, postalCode, region, country }`                                                      |
| `sshKey`                                                                                                      | `{ privateKey: string \| null, publicKey, fingerprint, keyType, comment }` (unencrypted OpenSSH PEM) |
| `file`, `passkey`                                                                                             | reserved for later clients; kept, not editable in 1b                                                 |

**Unknown content is preserved.** An unknown field type (for example `file` or
`passkey` written by a later client) is valid and stays unchanged on read,
edit and merge. It may lack `value` (absence is kept; an explicit `null` is
kept, too). Unknown keys on the item, on a section and on a field are
preserved as well. A client must never delete data it does not understand.

**Ids.** Template sections and fields have fixed ids (`main`, `username`,
`password`, ...); custom ones get a UUIDv7. Field ids and section ids share
one namespace within an item, so each id is unique. `label: null` on a
template field means the client translates by `templates.<type>.fields.<id>`.

**Limits** (checked by the core before sealing; `parse` and `to_json` give the same
code). Length limits are `ITEM_TOO_LARGE`: plaintext JSON at most 196608 bytes
(192 KiB), title at most 1000 characters, a value at most 65536 characters.
Count and shape limits are `ITEM_INVALID`: at most 50 sections and 500
fields, unique ids, correct value shapes. The server only sees the sealed size: `data` at most 270000
characters (body limit 300 KiB); `itemKey`, grant envelope and vault name at
most 512.

**Templates** (`templateVersion` 1, data in the core, so every client shows
the same). All fields are in the section `main`, except `apiCredential.env`:

| Type            | Fields (id: type)                                                                                                                                    |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `login`         | username: text (role `username`), password: concealed (role `password`), url: url, totp: totp, notes: multiline                                      |
| `note`          | notes: multiline                                                                                                                                     |
| `card`          | cardholder: text, number: concealed, expiry: monthYear, cvv: concealed, pin: concealed, notes: multiline                                             |
| `identity`      | firstName, lastName: text; email: email; phone: phone; address: address; birthDate: date; company: text; notes: multiline                            |
| `sshKey`        | key: sshKey, notes: multiline                                                                                                                        |
| `apiCredential` | token: concealed, username: text, url: url, expires: date, notes: multiline; section `env` (empty; custom `concealed` fields, label = variable name) |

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
`data` and `itemKey` to `null`, sets `purgedAt`, deletes the history and the
item's `ItemUserMeta` rows. The row stays as a **tombstone** so that other
clients learn about the deletion. The trash is never emptied automatically.

**History.** Every change of `data` stores the previous state as `ItemHistory`
(at most 100 per item, the oldest drops). The server copies the ciphertext; it
works because the AAD does not contain the revision. `GET /items/:id/history`
returns `[{ revision, itemKeyVersion, schemaVersion, data, createdAt }]`.
Restoring a version means: open it, write it as the new current version (the
current one goes into the history).

## Personal data (`user_data_key`)

Folders and per-user item metadata belong to one user, not to a vault, so they
are not sealed with a vault key:

```
user_data_key = HKDF-SHA256(ikm = user_private, salt = empty,
                            info = "wirevault/user-data/v1", L = 32)
```

It is symmetric and **derived, never stored**: accounts from 1a need no
migration and nothing more is wrapped. It seals folder names (AAD
`folder/v1`) and `ItemUserMeta` (AAD `item-meta/v1`).

- **Folder**: `{ id, parentId, name (sealed), revision, deletedAt }`, nested,
  per user. Deleting a folder marks it and all its subfolders deleted; items
  keep their meta and show without a folder. A move into the folder itself or
  one of its subfolders is `400 F-CY`.
- **`ItemUserMeta`**: per user and item, sealed JSON
  `{ folderId, tags, favorite, lastUsedAt }` (at most 4096 characters sealed).
  **Tags are plain strings in this meta** (there is no tag table); renaming a
  tag rewrites the metas of the affected items. Other vault members see
  nothing of it, and the item's own revision does not change. `PUT
/items/:id/meta` without `If-Match` creates the row (only while none exists),
  with `If-Match` it replaces it.

## Sync

`GET /api/v1/sync` returns everything the user can see in one answer:
`{ vaults, items, folders, metas }`. There is no delta sync in 1b (`?since=`
comes with the desktop app); the web app keeps nothing offline.

- `vaults[]`: `{ id, name, keyVersion, revision, role, grant: { envelope,
keyVersion }, travelSafe, approvalRequired }`.
- `items[]`: the item row (`data` and `itemKey` are `null` for a tombstone).
- `folders[]`: `{ id, parentId, name, revision, deletedAt }`.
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
   `token: null`, the server mails a link that lands on `<PUBLIC_URL>/login?verified=1`,
   and `POST /api/auth/sign-in/email` answers `403 EMAIL_NOT_VERIFIED` until the
   link has been used.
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
app does it on reload, on the Lock button, on idle (default 15 minutes, 1 to
240 configurable) and when the tab was hidden longer than that. Lock always
wins: no decrypted item, draft or dialog stays in the store or the DOM, an open
editor is dropped without asking about unsaved edits.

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

| Method | Path               | Auth | Answer                                                               |
| ------ | ------------------ | ---- | -------------------------------------------------------------------- |
| GET    | `/api/v1/instance` | none | `200 { registration: "setup" \| "invite" \| "open", mail: boolean }` |
| GET    | `/health`          | none | `200 { status: "ok" }`                                               |

### Account (better-auth, `/api/auth/*`)

Provided by better-auth; the ones the web app uses: `POST sign-up/email`,
`POST sign-in/email` (`{ email, password }`), `POST sign-out`, `GET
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
  oldest first, active wraps only. `label` is `null` for the password wrap,
  `usedAt` an ISO time or `null`.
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

| Method | Path                        | Body                                                                                 | If-Match | Success                                                              | Errors                                            |
| ------ | --------------------------- | ------------------------------------------------------------------------------------ | -------- | -------------------------------------------------------------------- | ------------------------------------------------- |
| GET    | `/api/v1/sync`              | none                                                                                 |          | `200 { vaults, items, folders, metas }`                              |                                                   |
| POST   | `/api/v1/vaults`            | `{ id, name, keyVersion: 1, grant: { envelope } }`                                   |          | `201` vault                                                          | `409 VA-EX`                                       |
| PATCH  | `/api/v1/vaults/:id`        | `{ name }`                                                                           | yes      | `200 { revision }`                                                   | `404 VA-NF`, `403 A-NATR`, `409 S-CF`             |
| DELETE | `/api/v1/vaults/:id`        | none                                                                                 | yes      | `204`                                                                | `404 VA-NF`, `403 A-NATR`, `409 VA-NE`/`S-CF`     |
| POST   | `/api/v1/vaults/:id/items`  | `{ id, itemKey, itemKeyVersion, vaultKeyVersion, schemaVersion, data }`              |          | `201 { revision: 1 }`                                                | `404 VA-NF`, `403 A-NATR`, `409 IT-EX`            |
| PUT    | `/api/v1/items/:id`         | `{ data, schemaVersion, itemKey?, itemKeyVersion?, vaultKeyVersion? }`               | yes      | `200 { revision }`                                                   | `404 IT-NF`, `403 A-NATR`, `409 S-CF`             |
| POST   | `/api/v1/items/:id/trash`   | none                                                                                 | yes      | `200 { revision }`                                                   | `403 A-NATR`, `404 IT-NF`, `409 S-CF`             |
| POST   | `/api/v1/items/:id/restore` | none                                                                                 | yes      | `200 { revision }`                                                   | `403 A-NATR`, `404 IT-NF`, `409 S-CF`             |
| DELETE | `/api/v1/items/:id`         | none (only from the trash)                                                           | yes      | `204`                                                                | `403 A-NATR`, `404 IT-NF`, `409 IT-TR`/`S-CF`     |
| GET    | `/api/v1/items/:id/history` | none                                                                                 |          | `200 [{ revision, itemKeyVersion, schemaVersion, data, createdAt }]` | `404 IT-NF`                                       |
| PUT    | `/api/v1/items/:id/meta`    | `{ data }` (sealed meta)                                                             | optional | `200 { revision }`                                                   | `404 IT-NF`, `409 S-CF` (`current` may be `null`) |
| POST   | `/api/v1/folders`           | `{ id, parentId?, name }` (sealed name)                                              |          | `201 { revision: 1 }`                                                | `409 F-EX`, `404 F-NF`                            |
| PUT    | `/api/v1/folders/:id`       | `{ parentId?, name }` (omitted `parentId` keeps the parent, `null` moves to the top) | yes      | `200 { revision }`                                                   | `404 F-NF`, `400 F-CY`, `409 S-CF`                |
| DELETE | `/api/v1/folders/:id`       | none (marks the folder and its subfolders deleted)                                   | yes      | `204`                                                                | `404 F-NF`, `409 S-CF`                            |

- A vault the caller has no grant on is `404 VA-NF`; a weak role on a visible
  vault is `403 A-NATR`.
- Removing a vault locks its row first, so no item can be created between the
  emptiness check and the delete.
- Item `data` is at most 270000 characters, the other sealed values at most 512
  (names and folder names and meta: 4096). Envelope patterns: see
  [Formats](#formats-wv1).

### Administration (instance admin only; `403 A-NATR` for everyone else)

| Method | Path                                     | Body         | Answer                                                                                |
| ------ | ---------------------------------------- | ------------ | ------------------------------------------------------------------------------------- |
| GET    | `/api/v1/admin/users`                    | none         | `200 [{ id, email, name, instanceRole, emailVerified, createdAt, hasKeys }]`          |
| POST   | `/api/v1/admin/invites`                  | `{ email? }` | `201 { id, link, expiresAt, mailed }`                                                 |
| GET    | `/api/v1/admin/invites`                  | none         | `200 [{ id, email, createdById, createdAt, expiresAt }]` (open ones; never the token) |
| DELETE | `/api/v1/admin/invites/:id`              | none         | `204`, `404 NF` if unknown or already used                                            |
| POST   | `/api/v1/admin/users/:id/password-reset` | none         | `200 { link, mailed }`, `404 NF`                                                      |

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

| Code                    | HTTP          | Meaning                                                                           |
| ----------------------- | ------------- | --------------------------------------------------------------------------------- |
| `NF`                    | 404           | Not found                                                                         |
| `V-IP`                  | 400           | Invalid payload (schema, base64, KDF bounds); `detail` says what                  |
| `RL`                    | 429           | Rate limited (`detail` says when to retry)                                        |
| `A-NA`                  | 401           | Not signed in                                                                     |
| `A-NATR`                | 403           | Signed in, but not allowed (not the instance admin)                               |
| `A-RA`                  | 403           | Session too old for this change: ask for the login password, sign in again, retry |
| `K-NF`                  | 404           | No keys for this account yet / no such recovery wrap                              |
| `K-EX`                  | 409           | Keys exist already                                                                |
| `K-PR`                  | 403           | This session has not proven possession of the key yet                             |
| `K-PF`                  | 403           | Proof failed: wrong tag, expired, used or foreign challenge                       |
| `VA-NF`                 | 404           | No such vault, or no active grant on it                                           |
| `VA-NE`                 | 409           | Vault is not empty (items that are not purged)                                    |
| `VA-EX`                 | 409           | A vault with this id exists already                                               |
| `IT-NF`                 | 404           | No such item (or purged), or no grant on its vault                                |
| `IT-EX`                 | 409           | An item with this id exists already                                               |
| `IT-TR`                 | 409           | Only an item in the trash can be deleted for good                                 |
| `F-NF`                  | 404           | No such folder                                                                    |
| `F-EX`                  | 409           | A folder with this id exists already                                              |
| `F-CY`                  | 400           | The move would put a folder into itself or its own subfolders                     |
| `S-PR`                  | 428           | `If-Match` header missing                                                         |
| `S-CF`                  | 409           | Revision stale; the body carries `current`                                        |
| `I-RQ`                  | 403           | Registration needs an invitation                                                  |
| `I-IV`                  | 403           | Invitation invalid, expired or already used                                       |
| `I-EM`                  | 403           | Invitation was issued for another email address                                   |
| `R-BUSY`                | 503           | Registration is busy, retry shortly                                               |
| `B-UP`, `B-OFF`, `B-NF` | 502, 503, 404 | Leak check: upstream failed, switched off, no such range                          |
| `INTERNAL`              | 500           | Unexpected; no details on the wire                                                |

Client-side errors of the core, worth mapping to the user: `Decrypt` (wrong
password, wrong code, or altered data: indistinguishable on purpose),
`InvalidEnvelope`, `KdfParams` (outside the bounds), `KeyMismatch` (the
server's public key does not belong to the opened private key),
`InvalidPublicKey`, `KeyLength`. Further core errors of 1b, raised before
anything is sent: `ITEM_INVALID` (format violation), `ITEM_TOO_LARGE` (limits
above), `TOTP_INVALID`, `GENERATOR_OPTIONS`, `SSH_GENERATE`, plus the SSH import
errors (`SSH_WRONG_PASSPHRASE`, `SSH_UNKNOWN_FORMAT`, `SSH_UNSUPPORTED`,
`SSH_MALFORMED`, `SSH_TOO_LARGE`). A key or blob from another vault, item or
user opens as `Decrypt`; the web app shows that item as unreadable instead of
failing.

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
- No delta sync and no offline editing yet (Phase 4); `GET /sync` returns
  everything.
- Sharing with other users, teams and temporary grants do not exist yet; the
  schema is prepared (`VaultGrant.granteeType`, `state`).
