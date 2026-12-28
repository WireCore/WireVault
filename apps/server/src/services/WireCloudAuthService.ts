import { APIError } from 'better-auth/api';
import { decodeJwt } from 'jose';
import prisma from 'database';
import { app } from 'index';
import {
	PUBLIC_URL,
	WIRECLOUD_ISSUER,
	WIRECLOUD_OIDC_CLIENT_ID,
	WIRECLOUD_OIDC_CLIENT_SECRET,
	WIRECLOUD_OIDC_ISSUER,
} from 'globals';
import { parseContract } from 'lib/wirecloud';
import { readOnlyCutoff } from 'services/WireCloudPlanService';
import { applyContract, dropRef } from 'services/WireCloudSyncService';

/// Sign-in through WireCloud (OIDC, `@better-auth/sso`): the provider and
/// the plugin's `provisionUser`, which applies the `wc` claim of the ID token
/// on every sign-in (VERTRAG.md 6).

export const PROVIDER_ID = 'wirecloud';

/// The provider, from the settings. The endpoints come from WireCloud's
/// discovery on each sign-in, so nothing is stored.
export const wirecloudProvider = () => ({
	providerId: PROVIDER_ID,
	domain: new URL(WIRECLOUD_OIDC_ISSUER!).hostname,
	oidcConfig: {
		issuer: WIRECLOUD_OIDC_ISSUER!,
		discoveryEndpoint: `${WIRECLOUD_OIDC_ISSUER}/.well-known/openid-configuration`,
		clientId: WIRECLOUD_OIDC_CLIENT_ID!,
		clientSecret: WIRECLOUD_OIDC_CLIENT_SECRET!,
		tokenEndpointAuthentication: 'client_secret_basic' as const,
		pkce: true,
		scopes: ['openid', 'email', 'profile'],
		overrideUserInfo: false,
	},
});

/// Where a refused sign-in lands: the sign-in page with the reason.
export const refusal = (reason: string) =>
	new APIError('FOUND', undefined, {
		Location: `${(PUBLIC_URL ?? '').replace(/\/+$/, '')}/login?wc_error=${encodeURIComponent(reason)}`,
	});

/// The claims of a JWT, unchecked: the plugin verified the ID token in the
/// same request (signature, issuer, audience) before `provisionUser`.
function jwtPayload(token: string | undefined): Record<string, unknown> {
	try {
		return token ? decodeJwt(token) : {};
	} catch {
		return {};
	}
}

/// What a sign-in leaves when it does not go through: every session of the
/// account (the plugin created one before this hook; all go, as with
/// `account.suspended`), and an account made by this sign-in that holds
/// nothing, with its ref.
async function clear(userId: string, fresh: boolean): Promise<void> {
	await prisma.session.deleteMany({ where: { userId } });
	if (
		fresh &&
		!(await prisma.user.count({
			where: {
				id: userId,
				OR: [{ keys: { isNot: null } }, { memberships: { some: {} } }],
			},
		}))
	) {
		await prisma.user.delete({ where: { id: userId } });
		await prisma.externalRef.deleteMany({
			where: { entityType: 'user', localId: userId },
		});
	}
}

/// A refused sign-in: nothing left (`clear`), back to the sign-in page.
async function deny(
	userId: string,
	reason: string,
	fresh: boolean
): Promise<never> {
	await clear(userId, fresh);
	app.log.info({ userId, reason }, 'wirecloud sign-in refused');
	throw refusal(reason);
}

/// Read-only access despite a refusal: a suspended private area, or an
/// active membership in an org suspended less than 30 days ago.
const hasSuspended = async (userId: string) =>
	(await prisma.wcPlan.count({
		where: {
			OR: [
				{ userId, suspendedAt: { not: null } },
				{
					suspendedAt: { gt: readOnlyCutoff() },
					org: {
						members: { some: { userId, dormantAt: null } },
					},
				},
			],
		},
	})) > 0;

/// The account's `ExternalRef('user', issuer, sub)`: created on the first
/// sign-in. False if the sub or the account is bound elsewhere.
async function bindAccount(userId: string, sub: string): Promise<boolean> {
	const key = {
		entityType: 'user',
		issuer: WIRECLOUD_ISSUER!,
		externalId: sub,
	};
	const [bySub, mine] = await Promise.all([
		prisma.externalRef.findUnique({
			where: { entityType_issuer_externalId: key },
		}),
		prisma.externalRef.findUnique({
			where: {
				entityType_localId: { entityType: 'user', localId: userId },
			},
		}),
	]);
	if (mine) return mine.id === bySub?.id;
	if (bySub) {
		if (await prisma.user.count({ where: { id: bySub.localId } })) {
			return false;
		}
		// Points to a deleted account.
		await prisma.$transaction((tx) => dropRef(tx, bySub, {}));
	}
	await prisma.externalRef.create({ data: { ...key, localId: userId } });
	return true;
}

/// The plugin's `provisionUser`, on every sign-in through WireCloud. An
/// unexpected error leaves nothing behind either (`clear`).
export async function provisionUser(data: {
	user: { id: string };
	token?: { idToken?: string };
}): Promise<void> {
	const userId = data.user.id;
	const fresh = !(await prisma.externalRef.count({
		where: { entityType: 'user', localId: userId },
	}));
	try {
		await provision(userId, jwtPayload(data.token?.idToken), fresh);
	} catch (error) {
		// A refusal has cleared up already. A failing clean-up must not
		// hide the error.
		if (!(error instanceof APIError)) {
			await clear(userId, fresh).catch((cleanup: unknown) =>
				app.log.error(cleanup, 'wirecloud sign-in clean-up failed')
			);
		}
		throw error;
	}
}

async function provision(
	userId: string,
	payload: Record<string, unknown>,
	fresh: boolean
): Promise<void> {
	const contract = parseContract(payload.wc);
	if (!contract || typeof payload.sub !== 'string') {
		return deny(userId, 'invalid_contract', fresh);
	}
	if (!(await bindAccount(userId, payload.sub))) {
		app.log.warn(
			{ userId, sub: payload.sub },
			'wirecloud account is bound to another local account'
		);
		return deny(userId, 'email_conflict', fresh);
	}
	if (contract.error) {
		if (
			(contract.error !== 'subscription_required' &&
				contract.error !== 'no_grant') ||
			!(await hasSuspended(userId))
		) {
			return deny(userId, contract.error, fresh);
		}
	} else if (
		contract.memberships.length === 0 &&
		!contract.privateAccess &&
		!(await hasSuspended(userId))
	) {
		return deny(
			userId,
			contract.unknownRoles.length > 0 ? 'unknown_role' : 'no_grant',
			fresh
		);
	}
	await applyContract({
		userId,
		issuer: WIRECLOUD_ISSUER!,
		issuedAt: payload.iat as number,
		contract,
	});
	// A refusal with read-only access carries no pictures: the known one stays.
	if (!contract.error)
		await prisma.user.update({
			where: { id: userId },
			data: { image: contract.image },
		});
}

/// Where the browser ends its WireCloud session after signing out here
/// (RP-initiated logout): the discovery's `end_session_endpoint` and the
/// form fields the web app posts there, the account's newest ID token and the
/// client id. A form POST, not a GET address: the ID token carries the
/// `wc` claim's images and can pass the 16 KiB header limit (431). Without a
/// `post_logout_redirect_uri`: WireCloud takes only registered ones. Null
/// without an endpoint on WireCloud's origin or without `sid` in the token
/// (WireCloud's client lacks `enableEndSession` and would refuse).
export async function endSession(
	userId: string
): Promise<{ endpoint: string; params: Record<string, string> } | null> {
	const account = await prisma.account.findFirst({
		where: { userId, providerId: PROVIDER_ID },
		select: { idToken: true },
	});
	const idToken = account?.idToken ?? undefined;
	if (typeof jwtPayload(idToken).sid !== 'string') return null;
	const discovery = await fetch(
		`${WIRECLOUD_OIDC_ISSUER}/.well-known/openid-configuration`,
		{ signal: AbortSignal.timeout(5_000) }
	);
	const endpoint: unknown = discovery.ok
		? ((await discovery.json()) as { end_session_endpoint?: unknown })
				.end_session_endpoint
		: undefined;
	if (typeof endpoint !== 'string' || !URL.canParse(endpoint)) return null;
	if (new URL(endpoint).origin !== new URL(WIRECLOUD_OIDC_ISSUER!).origin)
		return null;
	return {
		endpoint,
		params: {
			id_token_hint: idToken!,
			client_id: WIRECLOUD_OIDC_CLIENT_ID!,
		},
	};
}
