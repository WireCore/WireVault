import { betterAuth } from 'better-auth';
import type { AuthContext } from '@better-auth/core';
import { tryGetCurrentAuthEndpointContext } from '@better-auth/core/context';
import {
	APIError,
	createAuthMiddleware,
	getSessionFromCtx,
	isAPIError,
} from 'better-auth/api';
import { bearer, organization, twoFactor } from 'better-auth/plugins';
import { passkey } from '@better-auth/passkey';
import { sso } from '@better-auth/sso';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { deleteSessionCookie } from 'better-auth/cookies';
import prisma from 'database';
import { sendOrgInvitationMail, sendVerificationMail } from 'lib/mails';
import { toLocale } from 'lib/locale';
import { provenKeyId } from 'services/KeyProofService';
import { onResetPassword } from 'services/PasswordResetService';
import { attachUser } from 'services/InviteService';
import { decideRole, registrationScope } from 'services/InstanceService';
import {
	BETTER_AUTH_SECRET,
	PUBLIC_URL,
	SMTP_HOST,
	WIRECLOUD_OIDC_ISSUER,
	isWireCloud,
	pastWireCloudCap,
} from 'globals';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
import { takeVerifyAttempt } from 'lib/verifyLimit';
import { noteSignIn } from 'services/SecurityMailService';
import { FRESH_MS, passkeyOptions } from 'lib/passkey';
import { isClientSession } from 'lib/clientSession';
import { hasSecondFactor, isRequired } from 'services/TwoFactorPolicyService';
import { authRequest, record } from 'services/AuditService';
import {
	provisionUser,
	refusal,
	wirecloudProvider,
} from 'services/WireCloudAuthService';
import {
	assertNotSoleKeyHolder,
	assertDemotionKeepsTeamKeys,
	invitationLink,
	isManager,
	joined,
	prepareOrgDelete,
	release,
	releaseAfter,
	roleChanged,
} from 'services/OrgService';

/// The client better-auth talks to. During a sign-up it is the transaction of
/// `inRegistration` (which holds the registration lock), otherwise the plain
/// client, so the role decision and the account land in one commit.
const scopedClient = new Proxy(prisma, {
	get(target, property): unknown {
		const client = registrationScope.getStore()?.tx ?? target;
		const value = Reflect.get(client, property) as unknown;
		return typeof value === 'function'
			? (value as (...args: unknown[]) => unknown).bind(client)
			: value;
	},
});

/// Where the link in the verification mail lands: the sign-in page, which
/// says the address is confirmed, instead of a bare `{"status":true}`.
function toLoginPage(url: string): string {
	const link = new URL(url);
	link.searchParams.set('callbackURL', `${PUBLIC_URL}/login?verified=1`);
	return link.toString();
}

/// The account a verify request is for: the session's user, or the one the
/// sign-in challenge cookie belongs to. Unknown: the endpoint refuses it itself.
async function verifyingUserId(ctx: {
	context: AuthContext;
	getSignedCookie: (
		name: string,
		secret: string
	) => Promise<string | false | null>;
}): Promise<string | null> {
	const session = await getSessionFromCtx(ctx as never);
	if (session) return session.user.id;
	const cookie = ctx.context.createAuthCookie('two_factor');
	const identifier = await ctx.getSignedCookie(
		cookie.name,
		ctx.context.secret
	);
	if (!identifier) return null;
	const found =
		await ctx.context.internalAdapter.findVerificationValue(identifier);
	return found?.value ?? null;
}

/// Under `require-2fa` the last second factor of an account cannot be removed
/// (A-2FL): deleting the last passkey while TOTP is off, or switching TOTP off
/// without a passkey. An unknown session or passkey is left to the endpoint.
async function keepLastFactor(ctx: {
	path: string;
	body?: unknown;
	context: AuthContext;
}): Promise<void> {
	if (!(await isRequired())) return;
	const session = await getSessionFromCtx(ctx as never);
	if (!session) return;
	const userId = session.user.id;
	const deleting = ctx.path === '/passkey/delete-passkey';
	const id = (ctx.body as { id?: unknown } | undefined)?.id;
	const passkeys = await prisma.passkey.count({
		where: {
			userId,
			...(deleting && typeof id === 'string' ? { id: { not: id } } : {}),
		},
	});
	const totpLeft = deleting
		? Boolean(
				(
					await prisma.user.findUnique({
						where: { id: userId },
						select: { twoFactorEnabled: true },
					})
				)?.twoFactorEnabled
			)
		: false;
	if (passkeys === 0 && !totpLeft) {
		throw new APIError('FORBIDDEN', {
			code: ErrorCodes.TWO_FACTOR_LAST,
			message: ErrorCodes.TWO_FACTOR_LAST,
		});
	}
}

/// Like the A-RA rule of the API: the session must be at most 10 minutes old
/// (better-auth's own limit is a day). No session: the endpoint refuses it.
async function requireFreshSession(ctx: { context: AuthContext }) {
	const session = await getSessionFromCtx(ctx as never);
	if (
		session &&
		Date.now() - new Date(session.session.createdAt).getTime() > FRESH_MS
	) {
		throw new APIError('FORBIDDEN', {
			code: ErrorCodes.AUTH_REAUTH_REQUIRED,
			message: ErrorCodes.AUTH_REAUTH_REQUIRED,
		});
	}
}

/// Adding a passkey is adding a permanent second factor: the session must be
/// fresh, and the registration may not open a session of its own.
async function guardPasskeyRegistration(ctx: {
	path: string;
	body?: unknown;
	context: AuthContext;
}): Promise<void> {
	await requireFreshSession(ctx);
	if ((ctx.body as { createSession?: unknown } | undefined)?.createSession) {
		throw new APIError('BAD_REQUEST', {
			message: 'createSession is not supported',
		});
	}
}

/// A sign-in ends the session this browser had before, named by the session
/// cookie of the request (never by the body), if it belongs to the same
/// account and is not the new one: a re-login does not leave it valid until it
/// expires. With TOTP this happens at the password step, where the plugin
/// drops the cookie anyway; the verify step then has no old cookie to name.
async function revokePreviousSession(ctx: {
	context: AuthContext;
	getSignedCookie: (
		name: string,
		secret: string
	) => Promise<string | false | null>;
}): Promise<void> {
	const fresh = ctx.context.newSession;
	if (!fresh) return;
	const token = await ctx.getSignedCookie(
		ctx.context.authCookies.sessionToken.name,
		ctx.context.secret
	);
	if (!token || token === fresh.session.token) return;
	const old = await ctx.context.internalAdapter.findSession(token);
	if (old?.session.userId !== fresh.user.id) return;
	await ctx.context.internalAdapter.deleteSession(token);
}

/// Our services speak `HttpError`; inside better-auth it has to be an
/// `APIError` to reach the client with its status, code and body.
async function asApiError(run: () => Promise<void>): Promise<void> {
	try {
		await run();
	} catch (error) {
		if (error instanceof HttpError) {
			throw new APIError(error.status as 409, {
				...error.body,
				code: error.code,
				message: error.code,
			});
		}
		throw error;
	}
}

/// Who made the current better-auth call: the plugin's member hooks are not
/// given it.
async function actorId(): Promise<string | null> {
	const ctx = tryGetCurrentAuthEndpointContext();
	if (!ctx) return null;
	return (await getSessionFromCtx(ctx as never))?.user.id ?? null;
}

/// The organisation endpoints (plugin 1.7.30) that change nothing but the
/// session's active organisation or team; every other one needs the
/// possession proof.
const ORG_READS = new Set([
	'/organization/get-invitation',
	'/organization/list-invitations',
	'/organization/list-user-invitations',
	'/organization/check-slug',
	'/organization/get-organization',
	'/organization/get-full-organization',
	'/organization/set-active',
	'/organization/list',
	'/organization/list-members',
	'/organization/get-active-member',
	'/organization/get-active-member-role',
	'/organization/list-roles',
	'/organization/get-role',
	'/organization/list-teams',
	'/organization/list-user-teams',
	'/organization/list-team-members',
	'/organization/set-active-team',
]);

/// Sessions are listed and ended only through `/api/v1/sessions`: these hand
/// out the session tokens and end sessions without proof or audit event.
const SESSION_ROUTES = new Set([
	'/list-sessions',
	'/revoke-session',
	'/revoke-sessions',
	'/revoke-other-sessions',
]);

/// Teams change only through our routes (`routes/teams.route.ts`), in one
/// transaction with their keys and audit events.
const TEAM_WRITES = new Set([
	'/organization/create-team',
	'/organization/update-team',
	'/organization/remove-team',
	'/organization/add-team-member',
	'/organization/remove-team-member',
]);

/// In `wirecloud` mode accounts, passwords, second factors and organisations
/// belong to WireCloud. Of the sign-in paths only `/sign-in/sso`,
/// `/sso/callback/*`, `/get-session` and `/sign-out` stay; the other `/sso/*`
/// paths would manage providers. WireCloud has checked the address: no
/// verification mail.
const WIRECLOUD_OFF = [
	'/sign-up/',
	'/sign-in/email',
	'/sign-in/passkey',
	'/request-password-reset',
	'/reset-password',
	'/change-password',
	'/change-email',
	'/send-verification-email',
	'/two-factor/',
	'/passkey/',
	'/organization/',
	'/sso/',
];
const offInWireCloud = (path: string) =>
	!path.startsWith('/sso/callback/') &&
	WIRECLOUD_OFF.some((prefix) => path.startsWith(prefix));

const serviceRefusal = () =>
	new APIError('FORBIDDEN', {
		code: ErrorCodes.PROVISIONER_ROUTE,
		message: ErrorCodes.PROVISIONER_ROUTE,
	});

const isServiceSession = (
	found: { session: object; user: object } | null | undefined
) =>
	Boolean(
		(found?.user as { serviceOrgId?: string | null } | undefined)
			?.serviceOrgId
	) || isClientSession(found?.session);

/// A service account gets nothing from /api/auth (PV-SVC): no leaving the
/// org, no role change, no passkey or second factor. Bearer sessions go to
/// service accounts, the browser extension and the desktop app only, and the
/// plugin turns the header into the cookie after this hook, so the header
/// itself is refused: otherwise the checks below would not see the session.
/// The extension's and the desktop app's tokens are refused as a cookie too:
/// they are meant for /api/v1 only. The session is read once per request:
/// `getSessionFromCtx` keeps it for the endpoint and the checks below.
/// `/get-session` reads it anew, so its answer is checked instead (`after`).
/// The session, if read.
async function refuseServiceSession(ctx: {
	path: string;
	request?: Request;
	context: AuthContext;
}) {
	if (/^bearer /i.test(ctx.request?.headers.get('authorization') ?? '')) {
		throw serviceRefusal();
	}
	if (ctx.path === '/get-session') return null;
	const found = await getSessionFromCtx(ctx as never);
	if (isServiceSession(found)) throw serviceRefusal();
	return found;
}

/// `wirecloud` mode: the session `found` (by `refuseServiceSession`) past
/// the 12 hours (`pastWireCloudCap`) ends on /api/auth too, not only at the
/// next /api/v1 call, and the endpoint then finds none. `/get-session` is
/// checked on its answer (`after`). True if it ended.
async function endPastCap(
	ctx: { context: AuthContext },
	found: { session: { id: string; createdAt: Date } } | null
): Promise<boolean> {
	if (!found || !pastWireCloudCap(found.session)) return false;
	await prisma.session.deleteMany({ where: { id: found.session.id } });
	ctx.context.session = null;
	return true;
}

/// The sign-out and better-auth's sensitive endpoints read the session anew
/// (`findSession`, `getAuthoritativeSessionFromCtx`). Without a cookie cache
/// the hook's read (in `read`) is as fresh: the next read of that token in
/// this request takes it, once, instead of the database. `drop` forgets it
/// (the session ended meanwhile).
async function shareSessionRead<T>(
	context: AuthContext,
	read: () => Promise<T>
): Promise<{ found: T; drop: () => void }> {
	const adapter = context.internalAdapter;
	type Found = ReturnType<typeof adapter.findSession>;
	let reading = true;
	let kept: { token: string; found: Found } | undefined;
	context.internalAdapter = Object.create(adapter, {
		findSession: {
			value: (token: string): Found => {
				if (reading) {
					kept = { token, found: adapter.findSession(token) };
					return kept.found;
				}
				const shared = kept?.token === token ? kept.found : undefined;
				kept = undefined;
				return shared ?? adapter.findSession(token);
			},
		},
	}) as typeof adapter;
	try {
		return { found: await read(), drop: () => (kept = undefined) };
	} finally {
		reading = false;
	}
}

/// The requests that fetch from WireCloud (discovery, token, keys,
/// userinfo): the start of the sign-in and its callback.
const fetchesFromWireCloud = (request?: Request) => {
	const path = request ? new URL(request.url).pathname : '';
	return (
		path === '/api/auth/sign-in/sso' ||
		path.startsWith('/api/auth/sso/callback/')
	);
};

/// `/organization/leave` runs none of the plugin's member hooks (1.7.30), so
/// this does what `beforeRemoveMember` does, unless the plugin is about to
/// refuse anyway (not a member, the last owner).
async function beforeLeave(userId: string, body: unknown): Promise<void> {
	const organizationId = (body as { organizationId?: unknown } | undefined)
		?.organizationId;
	if (typeof organizationId !== 'string') return;
	const member = await prisma.member.findUnique({
		where: { organizationId_userId: { organizationId, userId } },
	});
	if (!member) return;
	if (
		member.role === 'owner' &&
		(await prisma.member.count({
			where: { organizationId, role: 'owner' },
		})) <= 1
	) {
		return;
	}
	await asApiError(() => release(member));
}

export const auth = betterAuth({
	// Given explicitly rather than left to better-auth's own reading of the
	// environment, so that the secret can also come from a file (`_FILE`).
	secret: BETTER_AUTH_SECRET,
	baseURL: PUBLIC_URL,
	// The sso plugin takes the discovery document, and the endpoints it
	// names, from trusted origins only (endpoints configured directly may be
	// on any public host). A trusted origin also passes the CSRF and redirect
	// checks of every request, so WireCloud's is trusted only for the
	// requests that fetch from it.
	...(isWireCloud()
		? {
				trustedOrigins: (request?: Request) =>
					fetchesFromWireCloud(request)
						? [new URL(WIRECLOUD_OIDC_ISSUER!).origin]
						: [],
			}
		: {}),
	// Three attempts per ten seconds for sign-in and sign-up, three per minute
	// for mails. Enabled regardless of `NODE_ENV`. `routes/auth.route.ts` sets
	// the address from `request.ip`; the counter lives in memory.
	rateLimit: {
		enabled: true,
		// Per address and path; replaces the plugin's own 3 per 10 s. The
		// per-account limit is the `before` hook below.
		customRules: {
			'/two-factor/verify-totp': { window: 60, max: 5 },
			'/two-factor/verify-backup-code': { window: 60, max: 5 },
			// Sends a mail with a name the inviter chose.
			'/organization/invite-member': { window: 60, max: 10 },
			// Read on every page load: under steady traffic from one address
			// (users behind one NAT) the default 100 per 10 s answers 429, and
			// the web app takes that for signed out.
			'/get-session': false,
		},
	},
	hooks: {
		// 5 verify attempts per minute and account, whatever the address.
		before: createAuthMiddleware(async (ctx) => {
			// Only requests through the route: our own `auth.api` calls (the
			// session lookup of `AuthService`) have none.
			if (ctx.request) {
				if (isWireCloud() && offInWireCloud(ctx.path)) {
					throw new APIError('FORBIDDEN', {
						code: ErrorCodes.AUTH_ROUTE_DISABLED,
						message: ErrorCodes.AUTH_ROUTE_DISABLED,
					});
				}
				const { found, drop } = await shareSessionRead(
					ctx.context,
					() => refuseServiceSession(ctx)
				);
				if (isWireCloud() && (await endPastCap(ctx, found))) drop();
			}
			// The A-2FA rule of the API (`AuthService.session`) also covers
			// the organisation endpoints; the rest of /api/auth stays open so
			// that the second factor can be set up.
			if (ctx.path.startsWith('/organization/')) {
				const session = await getSessionFromCtx(ctx as never);
				if (
					session &&
					(await isRequired()) &&
					!(await hasSecondFactor(session.user.id))
				) {
					throw new APIError('FORBIDDEN', {
						code: ErrorCodes.TWO_FACTOR_REQUIRED,
						message: ErrorCodes.TWO_FACTOR_REQUIRED,
					});
				}
				// An invitation into a team would add the member to it on
				// acceptance, past our routes.
				if (
					TEAM_WRITES.has(ctx.path) ||
					(ctx.path === '/organization/invite-member' &&
						(ctx.body as { teamId?: unknown } | undefined)?.teamId)
				) {
					throw new APIError('FORBIDDEN', {
						code: ErrorCodes.AUTH_ROUTE_DISABLED,
						message: ErrorCodes.AUTH_ROUTE_DISABLED,
					});
				}
				// Changes need the possession proof like the /api/v1 key
				// routes (K-PR): the login password alone must not let anyone
				// invite themselves in and receive the org key. Reads stay open.
				if (session && !ORG_READS.has(ctx.path)) {
					const proven = await provenKeyId(
						session.user.id,
						session.session.id
					);
					if (proven === null) {
						throw new APIError('FORBIDDEN', {
							code: ErrorCodes.KEY_PROOF_REQUIRED,
							message: ErrorCodes.KEY_PROOF_REQUIRED,
						});
					}
				}
				if (ctx.path === '/organization/leave' && session) {
					await beforeLeave(session.user.id, ctx.body);
				}
				return;
			}
			// Both hand out with the password alone what needs the second
			// factor: a new fresh session (revokeOtherSessions) or the TOTP
			// secret. The web app uses neither, nor the session routes.
			if (
				ctx.path === '/change-password' ||
				ctx.path === '/two-factor/get-totp-uri' ||
				SESSION_ROUTES.has(ctx.path)
			) {
				throw new APIError('FORBIDDEN', {
					code: ErrorCodes.AUTH_ROUTE_DISABLED,
					message: ErrorCodes.AUTH_ROUTE_DISABLED,
				});
			}
			if (
				ctx.path === '/passkey/generate-register-options' ||
				ctx.path === '/passkey/verify-registration'
			) {
				await guardPasskeyRegistration(ctx);
				return;
			}
			if (
				ctx.path === '/two-factor/enable' ||
				ctx.path === '/two-factor/generate-backup-codes'
			) {
				await requireFreshSession(ctx);
				return;
			}
			if (ctx.path === '/two-factor/disable') {
				await requireFreshSession(ctx);
				await keepLastFactor(ctx);
				return;
			}
			if (ctx.path === '/passkey/delete-passkey') {
				await keepLastFactor(ctx);
				return;
			}
			if (
				ctx.path !== '/two-factor/verify-totp' &&
				ctx.path !== '/two-factor/verify-backup-code'
			) {
				return;
			}
			// "Trust this device" would let later sign-ins (and the A-RA
			// re-login) skip the second step; the plugin has no switch for it.
			if (
				(ctx.body as { trustDevice?: unknown } | undefined)?.trustDevice
			) {
				throw new APIError('BAD_REQUEST', {
					message: 'trustDevice is not supported',
				});
			}
			const userId = await verifyingUserId(ctx);
			if (userId && !takeVerifyAttempt(userId)) {
				throw new APIError('TOO_MANY_REQUESTS', {
					message: 'Too many requests. Please try again later.',
				});
			}
		}),
		// Runs before the plugins' after hooks. A sign-in ends the previous
		// session. A passkey counts as second factor, but the twoFactor plugin
		// only stops a password sign-in when TOTP is on: an account with a passkey
		// and without TOTP signs in with the passkey only (A-PK).
		after: createAuthMiddleware(async (ctx) => {
			if (ctx.request && ctx.path === '/get-session') {
				const returned = ctx.context.returned;
				if (isAPIError(returned)) return;
				const found = returned as {
					session: { id: string; createdAt: Date };
					user: object;
				} | null;
				if (isServiceSession(found)) throw serviceRefusal();
				// As `endPastCap`: signed out.
				if (isWireCloud() && found && pastWireCloudCap(found.session)) {
					await prisma.session.deleteMany({
						where: { id: found.session.id },
					});
					deleteSessionCookie(ctx);
					return null;
				}
				return;
			}
			// The plugin sends an address taken by a local account back as
			// `error=account not linked`; it is never linked by address.
			if (ctx.path.startsWith('/sso/callback/')) {
				const returned = ctx.context.returned;
				const location = isAPIError(returned)
					? new Headers(
							returned.headers as ConstructorParameters<
								typeof Headers
							>[0]
						).get('location')
					: null;
				if (
					location &&
					new URL(location, PUBLIC_URL).searchParams.get('error') ===
						'account not linked'
				) {
					throw refusal('email_conflict');
				}
				return;
			}
			if (ctx.path === '/organization/leave') {
				const left = ctx.context.returned as
					| { id: string; organizationId: string; userId: string }
					| undefined;
				if (left && !isAPIError(left)) {
					await releaseAfter(left, {
						action: 'member.leave',
						actorUserId: left.userId,
					});
				}
				return;
			}
			if (
				ctx.path === '/sign-in/email' ||
				ctx.path === '/passkey/verify-authentication' ||
				ctx.path.startsWith('/two-factor/verify-')
			) {
				await revokePreviousSession(ctx);
			}
			if (ctx.path !== '/sign-in/email') return;
			const data = ctx.context.newSession;
			if (
				!data ||
				(data.user as { twoFactorEnabled?: boolean }).twoFactorEnabled
			) {
				return;
			}
			if (
				(await prisma.passkey.count({
					where: { userId: data.user.id },
				})) === 0
			) {
				return;
			}
			deleteSessionCookie(ctx);
			await ctx.context.internalAdapter.deleteSession(data.session.token);
			ctx.context.setNewSession(null);
			throw new APIError('FORBIDDEN', {
				code: ErrorCodes.AUTH_PASSKEY_ONLY,
				message: ErrorCodes.AUTH_PASSKEY_ONLY,
			});
		}),
	},
	database: prismaAdapter(scopedClient, { provider: 'mysql' }),
	user: {
		additionalFields: {
			// Set by the registration rule only, never by the client.
			instanceRole: {
				type: 'string',
				required: false,
				input: false,
				defaultValue: 'user',
			},
			// Set for a service account only (`ProvisionerService`,
			// `ServiceAccountService`), never by the client.
			serviceOrgId: {
				type: 'string',
				required: false,
				input: false,
			},
			// `provisioner` or `automation` with `serviceOrgId`; their
			// sessions reach different routes (`AuthService`).
			serviceKind: {
				type: 'string',
				required: false,
				input: false,
			},
			// The language of this account's mails.
			locale: {
				type: 'string',
				required: false,
				input: true,
				defaultValue: 'en',
			},
		},
	},
	databaseHooks: {
		session: {
			create: {
				// Not awaited: a slow mail server must not delay a sign-in.
				after: async (created) => {
					void noteSignIn(
						created.userId,
						created.ipAddress,
						created.userAgent
					);
				},
			},
		},
		user: {
			create: {
				// The registration rule (D39). Runs inside the transaction of
				// `inRegistration`; without one nothing may create an account.
				before: async (user) => {
					const scope = registrationScope.getStore();
					// `wirecloud` mode: accounts come from the sign-in through
					// WireCloud only.
					if (
						!scope &&
						isWireCloud() &&
						tryGetCurrentAuthEndpointContext()?.path?.startsWith(
							'/sso/callback/'
						)
					) {
						return { data: user };
					}
					try {
						if (!scope) {
							throw new HttpError(
								403,
								ErrorCodes.INVITE_REQUIRED
							);
						}
						const instanceRole = await decideRole(
							user.email,
							scope.inviteToken,
							scope.tx,
							scope.orgInvitationId
						);
						return {
							data: {
								...user,
								instanceRole,
								locale:
									toLocale(
										(user as { locale?: unknown }).locale
									) ?? 'en',
							},
						};
					} catch (error) {
						if (error instanceof HttpError) {
							throw new APIError('FORBIDDEN', {
								code: error.code,
								message: error.code,
							});
						}
						throw error;
					}
				},
				after: async (user) => {
					const scope = registrationScope.getStore();
					if (scope?.inviteToken) {
						await attachUser(scope.inviteToken, user.id, scope.tx);
					}
				},
			},
		},
	},
	emailAndPassword: {
		enabled: true,
		// Without SMTP nobody can confirm an address, so only then is it not required.
		requireEmailVerification: Boolean(SMTP_HOST),
		// A reset is usually a response to a compromise.
		revokeSessionsOnPasswordReset: true,
		// Resets the *login password*, not the master password: whoever loses
		// that one needs a recovery code. Always set, since better-auth refuses to
		// create a token without it; without SMTP only the admin gets a link.
		sendResetPassword: (data) => onResetPassword(data),
	},
	plugins: [
		// The provisioner's session (`POST /api/v1/service/session`) comes in
		// the `Authorization` header, in the signed form of the cookie.
		bearer({ requireSignature: true }),
		twoFactor({ issuer: 'WireVault' }),
		passkey(passkeyOptions(PUBLIC_URL ?? '')),
		// Organisations, members and invitations come from the plugin; keys,
		// grants, team changes and the rest live in our own routes. Anyone
		// signed in may create an organisation (no `organizationLimit`) and
		// becomes owner.
		organization({
			teams: { enabled: true, defaultTeam: { enabled: false } },
			// The plugin's 100 members count people only: service accounts
			// (the provisioner, up to 50 automation accounts) come on top.
			membershipLimit: async (_user, org) =>
				100 +
				(await prisma.member.count({
					where: {
						organizationId: org.id,
						user: { serviceOrgId: { not: null } },
					},
				})),
			schema: {
				team: {
					additionalFields: {
						// `custom` or `all`; set by our routes only.
						kind: {
							type: 'string',
							required: false,
							input: false,
							defaultValue: 'custom',
						},
					},
				},
			},
			invitationExpiresIn: 604_800,
			// Without SMTP nothing is sent: the web app shows the link to copy.
			sendInvitationEmail: async ({
				id,
				email,
				organization: org,
				inviter,
			}) => {
				if (!SMTP_HOST) return;
				const invitee = await prisma.user.findUnique({
					where: { email },
					select: { locale: true },
				});
				await sendOrgInvitationMail(
					email,
					toLocale(
						invitee?.locale ??
							(inviter.user as { locale?: unknown }).locale
					) ?? 'en',
					{
						invitelink: invitationLink(id),
						organisation: org.name,
						inviter: inviter.user.name,
					}
				);
			},
			organizationHooks: {
				// The plugin creates the organisation without a transaction, so
				// the event follows its commit.
				afterCreateOrganization: async ({ organization: org, user }) =>
					record(prisma, {
						orgId: org.id,
						actorUserId: user.id,
						action: 'org.create',
						targetType: 'org',
						targetId: org.id,
						request: authRequest.getStore(),
					}),
				// Exactly one role, `admin` or `member`: owner only by a role
				// change from an owner, never by invitation.
				beforeCreateInvitation: async ({ invitation }) => {
					if (!['admin', 'member'].includes(invitation.role)) {
						throw new APIError('BAD_REQUEST', {
							code: ErrorCodes.INVALID_PAYLOAD,
							message: ErrorCodes.INVALID_PAYLOAD,
						});
					}
				},
				// Without the email: the id leads to it while the invitation exists.
				afterCreateInvitation: async ({ invitation, inviter }) =>
					record(prisma, {
						orgId: invitation.organizationId,
						actorUserId: inviter.id,
						action: 'member.invite',
						targetType: 'invitation',
						targetId: invitation.id,
						data: {
							invitationId: invitation.id,
							role: invitation.role,
						},
						request: authRequest.getStore(),
					}),
				afterCancelInvitation: async ({ invitation, cancelledBy }) =>
					record(prisma, {
						orgId: invitation.organizationId,
						actorUserId: cancelledBy.id,
						action: 'member.invite.cancel',
						targetType: 'invitation',
						targetId: invitation.id,
						data: {
							invitationId: invitation.id,
							role: invitation.role,
						},
						request: authRequest.getStore(),
					}),
				afterAcceptInvitation: async ({ member, user }) =>
					joined(member, user.id),
				// The same rule for a role change: exactly one role. A demotion
				// of the only holder of the org key (O-LK) or of a team key of
				// a team they are not in (T-LK) is refused here; the after hook
				// cannot refuse.
				beforeUpdateMemberRole: async ({ member, newRole }) => {
					// A provisioner stays a plain member: it never holds the
					// org key.
					if (
						await prisma.user.count({
							where: {
								id: member.userId,
								serviceOrgId: { not: null },
							},
						})
					) {
						throw new APIError('CONFLICT', {
							code: ErrorCodes.PROVISIONER_ROLE,
							message: ErrorCodes.PROVISIONER_ROLE,
						});
					}
					if (!['owner', 'admin', 'member'].includes(newRole)) {
						throw new APIError('BAD_REQUEST', {
							code: ErrorCodes.INVALID_PAYLOAD,
							message: ErrorCodes.INVALID_PAYLOAD,
						});
					}
					if (isManager(member.role) && !isManager(newRole)) {
						await asApiError(async () => {
							await assertNotSoleKeyHolder(
								prisma,
								member.organizationId,
								member.id
							);
							await assertDemotionKeepsTeamKeys(member);
						});
					}
				},
				// Checks again under the org lock and reverts the role with
				// 409 O-LK or T-LK when a parallel demotion got there first.
				afterUpdateMemberRole: async ({ member, previousRole }) => {
					const actor = await actorId();
					await asApiError(() =>
						roleChanged(member, previousRole, actor)
					);
				},
				// Runs after the plugin's own checks (rights, last owner).
				beforeRemoveMember: async ({ member }) =>
					asApiError(() => release(member)),
				// A removed provisioner's service account goes with it: its
				// sessions and tokens die by the cascade.
				afterRemoveMember: async ({ member }) => {
					try {
						await releaseAfter(member, {
							action: 'member.remove',
							actorUserId: await actorId(),
						});
					} finally {
						await prisma.user.deleteMany({
							where: {
								id: member.userId,
								serviceOrgId: member.organizationId,
							},
						});
					}
				},
				// Mandatory: the plugin deletes members and invitations before
				// the vault foreign key would stop it, without a transaction.
				beforeDeleteOrganization: async ({ organization: org }) =>
					asApiError(() => prepareOrgDelete(org.id)),
				// Without `orgId`, so that the event outlives the organisation.
				afterDeleteOrganization: async ({ organization: org, user }) =>
					record(prisma, {
						orgId: null,
						actorUserId: user.id,
						action: 'org.delete',
						targetType: 'org',
						targetId: org.id,
						request: authRequest.getStore(),
					}),
			},
		}),
		// Sign-in through WireCloud, only in that mode. Organisations come
		// from the contract (`provisionUser`), never from the plugin; nobody
		// registers a provider (`providersLimit: 0`); an account is never
		// linked by its address (`trustEmailVerified` stays off).
		...(isWireCloud()
			? [
					sso({
						organizationProvisioning: { disabled: true },
						providersLimit: 0,
						provisionUserOnEveryLogin: true,
						provisionUser,
						defaultSSO: [wirecloudProvider()],
					}),
				]
			: []),
	],
	emailVerification: {
		// WireCloud owns the address there: its accounts get no mail from here.
		sendOnSignUp: Boolean(SMTP_HOST) && !isWireCloud(),
		sendVerificationEmail: async ({ user, url }, request) => {
			await sendVerificationMail(
				user.email,
				toLocale((user as { locale?: unknown }).locale) ?? 'en',
				toLoginPage(url),
				Boolean(request?.url.includes('/sign-up/'))
			);
		},
	},
});
