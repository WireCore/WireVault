# WireCloud mode

With `AUTH_MODE=wirecloud` a WireVault instance is a tool of WireCloud:
people sign in with their WireCloud account, and WireCloud decides who
belongs to which company, with which role and in which teams. WireVault keeps
the keys and the encrypted data as in `local` mode; the server still never
sees a plaintext. The contract between the two is
`WireCloud/backend/docs/VERTRAG.md` (sections 6.2, 7 and 10.4).

`AUTH_MODE=local` (the default) is not affected by anything here: the routes
below do not exist there (404).

`wirecloud` mode is for new instances. Switching an existing `local` instance
to it is not supported, and nothing migrates: the local ways in are off, a
WireCloud sign-in with the address of an existing local account is refused
with `email_conflict` (accounts are never linked by email), and so the data
of the local accounts cannot be reached.

## Settings

| Name                           | Required | Default                                    | Meaning                                                                                        |
| ------------------------------ | -------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `AUTH_MODE`                    | no       | `local`                                    | `local` or `wirecloud`; any other value stops the start                                        |
| `WIRECLOUD_URL`                | yes      | –                                          | Where WireCloud is, as browsers reach it                                                       |
| `WIRECLOUD_APP_URL`            | no       | `WIRECLOUD_URL`                            | Where WireCloud's app is; the web app links to it                                              |
| `WIRECLOUD_ISSUER`             | no       | `WIRECLOUD_URL`                            | Issuer of the admin tokens; only differs where the server reaches WireCloud under another name |
| `WIRECLOUD_JWKS_URL`           | no       | `<WIRECLOUD_ISSUER>/.well-known/jwks.json` | Keys of the admin tokens                                                                       |
| `WIRECLOUD_AUDIENCE`           | no       | `PUBLIC_URL`                               | This instance's audience in WireCloud (`aud` of the admin tokens)                              |
| `WIRECLOUD_OIDC_ISSUER`        | no       | `<WIRECLOUD_URL>/api/auth`                 | The OIDC provider of WireCloud                                                                 |
| `WIRECLOUD_OIDC_CLIENT_ID`     | yes      | –                                          | The OIDC client of this instance                                                               |
| `WIRECLOUD_OIDC_CLIENT_SECRET` | yes      | –                                          | Its secret, also as `WIRECLOUD_OIDC_CLIENT_SECRET_FILE`                                        |

All URLs are given without a trailing slash (one is removed). A missing
required value stops the start with `<NAME> is missing (AUTH_MODE=wirecloud)`.
With `docker-compose.prod.yml` the values go into `.env` (commented block in
`.env.example`); the client secret goes into a file under `./secrets/`, named
by `WIRECLOUD_OIDC_CLIENT_SECRET_PATH`.

`GET /api/v1/instance` answers `authMode: 'wirecloud'`, `wirecloudUrl`,
`wirecloudAppUrl`, `registration: 'closed'` and `require2fa: false`
(WireCloud asks for the second factor).
`GET /.well-known/wirecloud-tool.json` describes the tool to WireCloud:
contract version 1, `tool: 'wirevault'`, the audience, the role keys `owner`,
`admin` and `member`, `capabilities: { teams, events, limits }`,
`project_shares: 'tool'`, `admin_api: '/wc/v1'` and the event types.

## Setting up WireCloud

A platform admin of WireCloud sets the instance up (console or admin API of
WireCloud, see `WireCloud/backend/docs/BETRIEB.md` and its routes in
`src/routes/catalog.route.ts` and `src/routes/oidcClients.route.ts`):

1. **Tool instance** for the WireVault tool of the catalogue,
   `POST /v1/admin/tool-instances` with
    - `audience`: the value of `WIRECLOUD_AUDIENCE` (by default `PUBLIC_URL`),
    - `baseUrl`: `PUBLIC_URL`,
    - `adminApiUrl`: `<PUBLIC_URL>/wc/v1` (WireCloud's default without it is
      `<baseUrl>/wc/v1`, the same),
    - `roleKeys`: `["owner", "admin", "member"]`.
2. **OIDC client**, `POST /v1/admin/oidc-clients` with a name and the redirect
   URI `<PUBLIC_URL>/api/auth/sso/callback/wirecloud`. The answer holds the
   client id and the secret, the secret only this once: they become
   `WIRECLOUD_OIDC_CLIENT_ID` and `WIRECLOUD_OIDC_CLIENT_SECRET`. A local
   test instance under `http://localhost` or `http://127.0.0.1` needs
   `"applicationType": "native"`: a `web` client (the default) accepts only
   `https` redirect URIs on hosts other than loopback.
   For signing out at WireCloud too (see [Signing out](#signing-out)) the
   client needs `enableEndSession`. WireCloud's console and admin API do not
   set it yet; in WireCloud's database:
   `UPDATE oauth_client SET enableEndSession = 1 WHERE clientId = '<client id>';`
   Without it the ID token has no `sid`, and signing out stays local.
   If WireVault and WireCloud share a site, add WireVault's origin to
   WireCloud's `BETTER_AUTH_TRUSTED_ORIGINS` too, for ID tokens too long for
   a GET address (see [Signing out](#signing-out)).
3. **Link the client to the instance**, `PATCH /v1/admin/tool-instances/:id`
   with `{ "oidcClientId": "<client id>" }` ("Anmeldung (OIDC)" at the
   instance in the console). Only a linked client gets the `wc` claim in its
   ID token.
4. **Book the instance** for the companies (and private accounts) that may
   use it, and give the people a tool role. WireVault knows the roles
   `owner`, `admin` and `member`; it maps them one to one to its own.

Events reach WireVault at `<adminApiUrl>/events` with an admin token of
WireCloud (`typ: wc-admin`, scope `events:write`, `aud` = the audience).

## Sign-in

The web app shows only "Sign in with WireCloud". It starts the OIDC sign-in
(`POST /api/auth/sign-in/sso` with `providerId: 'wirecloud'`), WireCloud
signs the person in and sends them back to
`/api/auth/sso/callback/wirecloud`. The provider comes from the settings;
WireVault reads WireCloud's discovery document on every sign-in.

At every sign-in WireVault reads the `wc` claim of the verified ID token:

1. A claim it cannot read is refused (`invalid_contract`).
2. The WireCloud account (`sub`) is bound to the WireVault account at the
   first sign-in (`ExternalRef`). An existing account with the same email that
   is not bound to this `sub`, or a `sub` bound to another account, is refused
   (`email_conflict`). Accounts are never linked by email.
3. `wc.error` refuses the sign-in with that reason, with one exception:
   `subscription_required` and `no_grant` let in someone who still has an
   active membership in an organisation suspended less than 30 days ago, or
   whose private area is suspended (read only, see
   [Suspension](#suspension)).
4. Without any company and without private access the sign-in is refused
   (with the same exception): `unknown_role` if only companies with an
   unknown role were left out, otherwise `no_grant`.
5. Otherwise the contract is applied, one company at a time
   ([Reconciliation](#reconciliation-at-sign-in)).

The account picture (`wc.images.account`) is taken over at every such sign-in and
shown instead of the initials.

A refusal sends the browser to `/login?wc_error=<reason>`, and the login
page shows a text for it. The reasons are the keys of VERTRAG 6.3
(`no_grant`, `mfa_required`, `account_suspended`, `subscription_required`,
`app_not_available`, `unknown_audience`) and `email_conflict`,
`unknown_role` and `invalid_contract`. Other failures of the OIDC sign-in
come back as `/login?error=<code>`.

After the first sign-in the person sets a master password and stores the
recovery codes, as after a local registration. Every later sign-in ends on
the unlock page.

### Signing out

Signing out of the web app ends the WireCloud session too (OIDC RP-initiated
logout): before it ends its own session the web app asks
`GET /api/v1/wirecloud/end-session` for `{ endpoint, params }`. The endpoint
is the `end_session_endpoint` of WireCloud's discovery, the fields are
`id_token_hint` (the ID token of the account's newest sign-in) and
`client_id`. WireCloud ends its session and shows that it did; there is no
`post_logout_redirect_uri`, since WireCloud only follows one registered at
the client. The answer is `{ endpoint: null }`, and the sign-out stays local,
when the discovery names no endpoint (or one on another origin), when
WireCloud cannot be reached, or when the ID token has no `sid` (the client
lacks `enableEndSession`, see [Setting up WireCloud](#setting-up-wirecloud)).

The ID token carries the `wc` claim's images (thumbnails up to 12 KB each),
so the web app goes two ways:

- **Up to 8000 characters** it goes to the GET address with the fields in the
  query. The browser sends WireCloud's cookie along. If the person signed in
  at WireCloud again since, WireCloud asks before it ends that newer session.
- **A longer address** would pass Node's 16 KiB header limit (`431`), so the
  web app posts the fields as a hidden form. When WireVault and WireCloud
  share a site (subdomains of one domain, or both on `localhost`), the
  browser sends WireCloud's cookie with the form, and WireCloud checks the
  form's origin: WireVault's origin must then be in WireCloud's
  `BETTER_AUTH_TRUSTED_ORIGINS`, or it answers `403` and its session stays.
  Across sites the browser leaves the cookie out (`SameSite=Lax`): WireCloud
  asks nothing and ends only the session the token's `sid` names; a newer
  WireCloud session stays.

There is a ceiling either way: WireCloud's form parser takes at most 65,536
bytes for the whole body, so the token gets that minus the other fields (`id_token_hint=` and `&client_id=<id>` are about 35 bytes with the usual
client id, the endpoint's own query adds to them): about 65,500 bytes. WireVault keeps the ID token in
a 65,535-byte `TEXT` column, so the form's limit is the tighter one. An
account picture and two logos at the largest thumbnail size pass that, and
such a token can neither be stored at sign-in nor posted.

The browser extension never ends the WireCloud session.

### Good to know

- **A refused sign-in ends every session of the account**, not only the new
  one. An account that this very sign-in created is deleted again, unless it
  already has keys or a membership.
- **A sign-in counts for at most 12 hours** (from `session.createdAt`). After
  that the API answers `401` and deletes the session, `/api/auth/get-session`
  answers `null` (signed out), and the other `/api/auth` routes find no
  session; the person signs in again. Sessions of a provisioner are exempt.
- **WireVault sends no verification mail** to accounts from WireCloud;
  WireCloud has checked the address.
- A change that needs a fresh sign-in (the "sign in again" prompt) sends the
  person to WireCloud and back to the unlock page.
- The local ways in are off and answer `403 A-OFF`: sign-up, sign-in with
  email or passkey, password reset and change, email change, two-factor and
  passkey setup, verification mails, better-auth's organisation routes
  (`/api/auth/organization/*`), the SSO provider management, and the instance
  administration (`/api/v1/admin/*`).

### Browser extension

The extension needs nothing from WireCloud (no client of its own there). It
connects through the web app: the user enters the instance's address in the
popup, the extension opens the web app's page `/connect-extension`, the
person signs in there with "Sign in with WireCloud" as usual (no input while
the WireCloud session runs) and confirms; the web app then creates a session
for the extension and hands its token over (protocol in
[CLIENT.md](CLIENT.md#browser-extension-3)). The master password is entered
in the extension.

- **The 12-hour limit applies to the extension's session too,** counted from
  when it was connected. After that the popup says the connection has ended
  and offers "Connect again", which goes through the web app once more
  (usually without input, through WireCloud's sign-in).
- Everything that ends an account's sessions ends the extension's too: a
  refused sign-in, `org.resumed` (see [End of a booking](#end-of-a-booking)),
  or ending it in the web app's session list.
- The extension's session is never fresh: changes that need a fresh sign-in
  are made in the web app.

## Reconciliation at sign-in

For each company in the contract, under the organisation's lock:

- **Organisation:** created at the first sign-in of anyone from the company
  (name from WireCloud, slug `wc-<company>`), renamed when WireCloud renames
  the company. Such an organisation is **managed**.
- **Plan:** the company's `plan` is stored (`WcPlan`), unless a newer plan
  was stored already. A contract without `plan` removes the stored one.
- **Membership:** created, or woken if it was dormant, with WireCloud's role.
  A contract issued before the membership went dormant (`iat` earlier than
  `dormantAt`) does not wake it. A new or woken membership needs a free seat
  under the `members` limit; without one the person is not let in there and
  sees "No room in organisation …" (`WcSeatRefusal`).
- **Role:** set to the contract's. A promotion asks for the org key; a
  demotion makes what only managers use (the org key grant, wraps of teams
  outside their own) dormant and those keys stale.
- **Teams:** WireCloud teams become teams of the organisation (by id),
  created without a key, renamed or woken. The member joins the teams the
  contract names and leaves the managed teams it does not name (not when
  WireCloud marks the list as truncated). The all-members team is
  WireVault's own and stays.

Afterwards every active membership of the account in a managed organisation
whose company the contract does not name becomes dormant, unless that
organisation is suspended. The private plan comes from `private_plan`.

Organisations created in WireVault itself (none of WireCloud's) are left
alone.

## Events

`POST /wc/v1/events` (admin token with `events:write`, otherwise `401` or
`403`), body `{ events: [...] }` with 1 to 100 events, answer
`{ applied, ignored, rejected }`:

- An event whose `id` was seen, or whose `sequence` is not above the last one
  of its scope (the company; for account events and `org.*` with `account`
  the account; `membership.snapshot` has a scope `snapshot` of its own), is
  `ignored`. So is an event whose company, account or team
  WireVault does not know.
- A malformed event (unknown type, missing or wrong field, unknown role) is
  `rejected` and acknowledged, never retried.
- Each event runs in its own transaction. An unexpected error answers `500`;
  the events before it stay applied and are `ignored` when WireCloud
  delivers the batch again.

| Event                                  | Fields                                           | Effect                                                                                            |
| -------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `membership.revoked`                   | `company`, `account`                             | The membership becomes dormant                                                                    |
| `membership.role_changed`              | `company`, `account`, `role`                     | The role changes (as at sign-in); a dormant membership gets it when it wakes                      |
| `team.member_added`                    | `company`, `account`, `team`, `team_name`        | Into the team (created if needed); an active membership only, a dormant one is skipped            |
| `team.member_removed`                  | `company`, `account`, `team`                     | Out of the team; the team key becomes stale if the person held a wrap of it                       |
| `team.deleted`                         | `company`, `team`                                | The team becomes dormant and its members leave it                                                 |
| `org.deleted`                          | `company`                                        | Every membership of the organisation becomes dormant; the organisation and its data stay          |
| `account.suspended`, `account.deleted` | `account`                                        | Every membership in managed organisations becomes dormant, every session ends; the account stays  |
| `org.suspended`, `org.resumed`         | `company` or `account`                           | Suspends or frees the organisation or the private area; see [End of a booking](#end-of-a-booking) |
| `membership.snapshot`                  | `memberships`, `companies?`, `private_accounts?` | The target state, see below                                                                       |

Every change by an event or a sign-in is in the audit log with no actor and
`data.source: 'wirecloud'`; events also carry `data.eventId`. A sign-in
refused for lack of a seat records `seat.refusal.create` once (target the
account), and `seat.refusal.delete` when the refusal goes. A ref to a deleted
account, organisation or team is dropped with `wirecloud.ref.drop` (without
organisation, target the deleted row, `data.externalId`).

### Target state (`membership.snapshot`)

WireCloud sends daily (and on request) every valid membership of the
companies that book the instance. In every managed organisation that is not
suspended, an active membership the snapshot does not list becomes dormant,
and a listed one gets its role. A dormant manager it does not list has left
for good: the tokens they made are revoked (as for a departing manager, see
[CLIENT.md](CLIENT.md#service-accounts-5)). Nobody is created or woken: that
comes with a sign-in. `companies[].plan` sets the plans. `private_accounts` changes
nothing. A provisioner is never touched. One malformed row rejects the whole
snapshot.

## Dormant memberships

Events and reconciliation never delete a membership or a key copy: they make
it **dormant** (`Member.dormantAt`, `Team.dormantAt`). A dormant membership
counts as absent everywhere (member lists, sync, key requests, rotation
recipients, recovery, limits, teams), but its rows and wrapped key copies
stay. No route hands out a copy the person may no longer use. The keys the
person could open become **stale**, so that the next unlocked client that
may rotate them does so, as after a local removal (2b).

When the person comes back with a newer sign-in, the membership wakes up.
The old wraps work again only if no rotation replaced them in between. The
stale marking usually has triggered one by then: the person's direct vault
grants went with the old vault key version (those vaults need to be shared
again), and the org key (owners and admins) and the team keys come back
through key requests, as for a new member.

An owner or admin may hold wraps of team keys of teams they are not in (a
manager who set a team's key). A revocation or a demotion makes those dormant
too, and a return as owner or admin does not wake them: they work again only
when the person joins the team, and the next rotation of the team key deletes
them. Accepted: the team's members and the org wrap still hold the key.

A dormant team is hidden too. Its grants on vaults stay, and owners and
admins keep reading those vaults through the org key (with "admins see all
vaults" on). A vault rotation leaves a dormant team out: its grant goes with
the old version, and its stale team key does not hold the rotation back.

Owners and admins of a managed organisation see "Nobody in this
organisation holds the key" or "Nobody in this team holds the key" when only
dormant members hold the current key. **With "admins see all vaults"
switched off and only dormant holders left**, the team key stays, but no
active member can give the team a new key (`409 T-KE`) until a holder
returns.

## Managed organisations

In a managed organisation WireCloud owns members, roles and teams:

- Creating, renaming and deleting teams and adding or removing team members
  answer `403 WC-MG`. The organisation's provisioner is the exception: it is
  added to and removed from teams in WireVault.
- Invitations, role changes, removing members, leaving and deleting the
  organisation go through better-auth's organisation routes, which are off
  (`403 A-OFF`). The web app hides them and links to WireCloud instead.
- Org keys, policies, vault grants, team keys, rotation, recovery and the
  provisioner work as in `local` mode.

## Suspension

`org.suspended` with `company` suspends an organisation, with `account` the
private area of an account (`WcPlan.suspendedAt`); `org.resumed` frees it.
A suspended area stays **readable and exportable**. These writes answer
`409 WC-SUS` with `details.scope` `org` or `private`: creating, renaming
and deleting vaults, changing their folders, creating, changing, trashing,
restoring and purging items, imports, putting an item into a folder or an org
collection, and vault grants. Key routes, rotation, key requests, recovery,
personal item data and policies keep working. The web app shows a banner per suspended area and offers no
change there.

While an organisation is suspended, neither a sign-in nor the target state
makes its members dormant, and a sign-in with `subscription_required` or
`no_grant` (or without any company) still lets them in (read only), for 30
days. The sync names the end of that time (`readOnlyUntil`), and the web
app's banner shows it ("read-only until …").

### End of the read-only time

An organisation stays readable for **30 days** (`READ_ONLY_DAYS`, no
setting) after `org.suspended`. A check makes every active member of an
organisation suspended at or before 30 days ago (exactly 30 days counts)
dormant, like a revocation: they leave their teams, and the keys they held
become stale. The audit log has `member.dormant` without actor and with
`data: { source: 'wirecloud', reason: 'read-only-expired' }`. `revokedAt`
stays empty, so no later booking end wakes them. A provisioner is never
touched. The check runs at the start of the server, once a day and after
every target state (once that is taken: a failing check does not fail it);
a second run changes nothing.

Between the end of the 30 days and the check, the organisation is gone for
its members already: it is missing from the sync with its vaults, from the
key requests and from the recovery organisations; its
`/api/v1/orgs/:orgId/*` routes, fulfilling its key requests and approving its
recovery requests answer `403 WC-END` (its vaults `404`, as for a dormant
member), and the read-only sign-in no longer counts it. An
organisation freed by `org.resumed` before the 30 days changes nothing.

A new booking brings the access back the usual way: WireCloud sends
`org.resumed` (it never reports gained access), which also ends the sessions
of the members the check made dormant, and their next sign-in, whose contract
names the company again, wakes them (with the `members` limit, like any
returning member) and brings their teams back from the contract.

### End of a booking

When a company's booking of the instance ends, WireCloud sends one
`membership.revoked` for each person who loses access, then `org.suspended`
for the company (`unbook()` in WireCloud's `SubscriptionService`). The next
sign-in of these people carries `wc.error: 'no_grant'`.

WireVault keeps the organisation readable for them: `membership.revoked`
stores its `at` (`Member.revokedAt`) and the teams the person left
(`Member.revokedTeams`). An `org.suspended` for the company wakes every
membership made dormant by a revocation whose `at` lies at most **60
seconds** before the suspension's `at`. The person gets the teams back, the
audit log has `member.wake` with the event ids, and the organisation is
suspended, so they read and export but change nothing. Waking writes only
`member.wake`, not `member.join` or `team.member.add`. An event delivered
twice (same `id`) wakes nobody a second time. A membership that
`account.suspended`, `account.deleted` or `org.deleted` reached after its
revocation forgets the revocation and is never woken. Recovery requests the
revocation deleted do not come back with the wake: the person asks again
(accepted). A revocation with a later `at`
than the suspension, or one more than 60 seconds before it, stays. The end of
a private area (`org.suspended` with `account`) comes without revocations and
changes no membership.

While the booking has ended, WireCloud tells the instance nothing about the
company: someone removed from it then keeps read access until the booking
resumes. Deleting the company does not end it either, since WireCloud sends
`org.deleted` only to the instances a company books.

`org.resumed` for a company ends the sessions of all its active members and
of those the [end of the read-only time](#end-of-the-read-only-time) made
dormant (not those of the provisioner; audit `org.resume` with
`data.sessionsEnded`). Everyone signs in once more ("Sign in with
WireCloud", without typing anything while their WireCloud session lasts)
and unlocks with the master password. That sign-in brings a fresh contract:
someone removed in the meantime becomes dormant, everyone else goes on.

The window has a cost: someone really removed less than 60 seconds before a
booking end is woken too and can read the organisation again while it is
suspended. They cannot write again: `org.resumed` ends their session, and
their next sign-in makes the membership dormant. WireCloud writes one event
per person, so in a very large company the first revocation can lie more than
60 seconds before the suspension; those people stay dormant.

The revocations already marked the keys stale (see
[Dormant memberships](#dormant-memberships)), and waking does not undo that:
the org key, the team keys wrapped to it and the members' vaults show
"Rotation recommended". Rotation is allowed in a suspended organisation, so
the next unlocked client of an owner or admin rotates once. Until then new
team grants wait (`409 RO-ORD`), and so does the organisation's data vault
(its item types and collections).

## Limits

A plan's `limits` may hold non-negative whole numbers under `vaults`,
`items` and `members`; anything else is ignored, and a missing key means no
limit. Organisations count against the company's plan, private vaults
against the account's `private_plan`.

- `vaults`: vaults without the hidden data vaults. Creating one over the
  limit answers `409 WC-LIM` with `details: { limit: 'vaults', max }`.
- `items`: items outside the trash and outside data vaults. Creating,
  importing (the whole batch at once), moving into the area (creating there)
  and restoring from the trash count.
- `members`: active members without the provisioner, checked when a
  membership is created or woken at sign-in (see
  [Reconciliation](#reconciliation-at-sign-in)).

A lowered limit deletes nothing; only growth is refused. The web app names
the limit ("This plan’s limit for vaults is reached: 1.").

## Limits of revocation

A revocation through WireCloud cuts the person off at once: their sessions
lose the organisation and its keys at the next request. But what they have
seen stays known to them, and copies they made stay theirs; no password
manager can take that back. WireVault therefore marks the affected keys
stale, the next unlocked client that may rotate them does so, and the
security report lists the passwords to change ("Rotation recommended",
"Change after exit"). Change those passwords.
