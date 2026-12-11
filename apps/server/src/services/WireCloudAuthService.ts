import { APIError } from 'better-auth/api';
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
import { applyContract } from 'services/WireCloudSyncService';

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
	const part = token?.split('.')[1];
	if (!part) return {};
	try {
		return JSON.parse(
			Buffer.from(part, 'base64url').toString('utf8')
		) as Record<string, unknown>;
	} catch {
		return {};
	}
}

/// No session (the plugin created it before this hook: every session of the
/// account goes, as with `account.suspended`), and an account made by this
/// sign-in that holds nothing goes too.
async function deny(
	userId: string,
	reason: string,
	fresh: boolean
): Promise<never> {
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
	app.log.info({ userId, reason }, 'wirecloud sign-in refused');
	throw refusal(reason);
}

/// `subscription_required`, `no_grant` or an empty contract still lets in whoever has an
/// active membership in a suspended org or a suspended private space:
/// read-only.
const hasSuspended = async (userId: string) =>
	(await prisma.wcPlan.count({
		where: {
			suspendedAt: { not: null },
			OR: [
				{ userId },
				{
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
		await prisma.externalRef.delete({ where: { id: bySub.id } });
	}
	await prisma.externalRef.create({ data: { ...key, localId: userId } });
	return true;
}

/// The plugin's `provisionUser`, on every sign-in through WireCloud.
export async function provisionUser(data: {
	user: { id: string };
	token?: { idToken?: string };
}): Promise<void> {
	const userId = data.user.id;
	const payload = jwtPayload(data.token?.idToken);
	const fresh = !(await prisma.externalRef.count({
		where: { entityType: 'user', localId: userId },
	}));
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
}
