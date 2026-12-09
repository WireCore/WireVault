# WireVault protocol — what a client has to build

For the desktop app, the CLI and the browser extension, which build on this
later. Everything here is taken from the running code (Phase 1a: account,
keys, recovery) and has been played through in the browser; it is not a
statement of intent. Vault entries and sharing do not exist yet.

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
  Maximum length the server accepts: 512 characters.

### Wrap (asymmetric): `wv1.x25519-xc20p.<epk>.<nonce>.<ciphertext>`

Wraps a 32-byte key for the owner of a public key (sealed-box style; needs no
private key of the sender). Not used by the Phase 1a flows yet; it is part of
the core for item and vault keys.

- `epk`: 32-byte ephemeral X25519 public key. `nonce`: 24 bytes.
  `ciphertext`: 32 + 16 bytes exactly.
- Wrap key: `HKDF-SHA256(salt = empty, ikm = X25519(eph_private,
recipient_public), info = "wirevault/wrap/v1" || epk || recipient_public)`,
  32 bytes. A non-contributory (low-order) shared secret is rejected.
- Then XChaCha20-Poly1305 as above with the caller's AAD.

### AAD domains

Format: `domain || 0x00 || for each field: u32 big-endian length || bytes`.
Numbers (`key_id`, versions) are u32 big-endian, 4 bytes, as a field.

| Domain                   | Fields                                                                           | Used for                               |
| ------------------------ | -------------------------------------------------------------------------------- | -------------------------------------- |
| `wirevault/user-key/v1`  | `user_id` (UTF-8), `key_id` (u32), `kind` (`password` or `recovery_code`, UTF-8) | the wraps of the account's private key |
| `wirevault/item-key/v1`  | `vault_id`, `vault_key_version` (u32)                                            | reserved (Phase 1b)                    |
| `wirevault/item-blob/v1` | `item_id`, `item_key_version` (u32), `schema_version` (u32)                      | reserved (Phase 1b)                    |

Binding `user_id`, `key_id` and `kind` means a wrap moved to another account,
another key generation or another kind does not open. `key_id` is `1` for now.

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
4. `PUT /api/v1/keys/me/password`. Needs a **fresh session** (`403 A-RA` if the
   sign-in is older than 10 minutes): ask for the login password, sign in
   again, retry.
5. `POST /api/v1/keys/me/recovery/<id>/used` marks the code as spent (`id` is
   the wrap's `id`). The key is open at this point even if this call fails
   (the code may then still work once more; tell the user to create new
   codes soon).

### Change master password

Unlocked client, fresh session. Wrap the private key under the new password
as in step 3 above and `PUT /api/v1/keys/me/password`. The recovery wraps stay
valid.

### Regenerate recovery codes

Unlocked client, fresh session. Core `new_recovery_codes(user_id, key_id,
private_key)`; `PUT /api/v1/keys/me/recovery` with the eight new wraps (the old
ones are deleted in the same transaction). Show the new codes once.

### Lock

Drop the private key from memory (zeroize). The web app does it on reload, on
idle (default 15 minutes, 1 to 240 configurable) and when the tab was hidden
longer than that.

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
`InvalidPublicKey`, `KeyLength`.

## Known limitations

- **The login password alone can no longer destroy the account key**: closed
  in 1b by the possession proof. What remains: a tampered server can still
  delete data or serve old versions of it; the client cannot detect that.
