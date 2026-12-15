import { FastifyRequest } from 'fastify';
import prisma from 'database';
import { isWireCloud, pastWireCloudCap } from 'globals';
import { auth } from 'lib/auth';
import { isClientSession } from 'lib/clientSession';
import { provenKeyId } from 'services/KeyProofService';
import { assertLiveTokenSession } from 'services/ServiceAccountService';
import { assertSecondFactor } from 'services/TwoFactorPolicyService';
import { FRESH_MS } from 'lib/passkey';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

/// The only routes (method and Fastify route pattern) a provisioner's
/// session reaches; everything else is 403 PV-SVC.
const SERVICE_ROUTES = new Set([
	'GET /api/v1/keys/me',
	'POST /api/v1/keys/me/proof/challenge',
	'POST /api/v1/keys/me/proof',
	'GET /api/v1/sync',
	'PUT /api/v1/orgs/:orgId/membership-key',
	'GET /api/v1/key-requests',
	'POST /api/v1/key-requests/:id',
]);

/// An automation account's session (proven at its token sign-in) reads only
/// these (attachment files through its grants, like any reader); any other
/// write is 403 SA-RO, any other read 403 PV-SVC. It ends itself through
/// `DELETE /sessions/:id`, which needs no session check.
const AUTOMATION_ROUTES = new Set([
	'GET /api/v1/sync',
	'GET /api/v1/keys/me',
	'GET /api/v1/items/:itemId/attachments/:attachmentId',
]);

/// One lookup per request, however many checks and rate limit keys ask.
function perRequest<T>(load: (request: FastifyRequest) => Promise<T>) {
	const loaded = new WeakMap<FastifyRequest, Promise<T>>();
	return (request: FastifyRequest) => {
		let found = loaded.get(request);
		if (!found) loaded.set(request, (found = load(request)));
		return found;
	};
}

/// The session from the cookie or the bearer header, before any rule; 401
/// A-NA without one.
export const signedIn = perRequest(async (request) => {
	const found = await auth.api.getSession({
		headers: new Headers(request.headers as Record<string, string>),
	});
	if (!found?.user?.id) {
		throw new HttpError(401, ErrorCodes.AUTH_NOT_AUTHENTICATED);
	}
	return found;
});

export const session = perRequest(async (request) => {
	const found = await signedIn(request);
	if (found.user.serviceOrgId) {
		const route = `${request.method} ${request.routeOptions.url}`;
		if (found.user.serviceKind === 'automation') {
			await assertLiveTokenSession(found.session.id);
			if (!AUTOMATION_ROUTES.has(route)) {
				const read =
					request.method === 'GET' || request.method === 'HEAD';
				throw new HttpError(
					403,
					read
						? ErrorCodes.PROVISIONER_ROUTE
						: ErrorCodes.SERVICE_ACCOUNT_READ_ONLY
				);
			}
		} else if (!SERVICE_ROUTES.has(route)) {
			throw new HttpError(403, ErrorCodes.PROVISIONER_ROUTE);
		}
		// A service account has no second factor to give.
		return found;
	}
	// The second factor is WireCloud's business there.
	if (isWireCloud()) {
		if (pastWireCloudCap(found.session)) {
			await prisma.session.deleteMany({
				where: { id: found.session.id },
			});
			throw new HttpError(401, ErrorCodes.AUTH_NOT_AUTHENTICATED);
		}
		return found;
	}
	// Every variant goes through here; `/api/auth/*` and `GET /instance` do
	// not, which keeps the 2fa setup reachable.
	await assertSecondFactor(found.user.id);
	return found;
});

/// Who is making the request: the session from the cookie or the bearer
/// header.
export async function requireUser(request: FastifyRequest): Promise<string> {
	return (await session(request)).user.id;
}

/// Like `requireUser`, but the sign-in must be at most 10 minutes old. An
/// extension or desktop session was opened, not signed in: it never counts
/// as fresh.
export async function requireFreshUser(
	request: FastifyRequest
): Promise<string> {
	const { user, session: current } = await session(request);
	if (
		isClientSession(current) ||
		Date.now() - new Date(current.createdAt).getTime() > FRESH_MS
	) {
		throw new HttpError(403, ErrorCodes.AUTH_REAUTH_REQUIRED);
	}
	return user.id;
}

/// The user and the account key id this session has proven (see
/// KeyProofService): 403 K-PR without a proof of the active key, so after a
/// key switch a proof of the old key no longer counts.
export async function requireUnlocked(request: FastifyRequest) {
	const { user, session: current } = await session(request);
	const keyId = await provenKeyId(user.id, current.id);
	if (keyId === null) throw new HttpError(403, ErrorCodes.KEY_PROOF_REQUIRED);
	return { userId: user.id, keyId };
}

/// Like `requireUser`, but this session must have passed the possession proof
/// for the active account key.
export async function requireUnlockedUser(
	request: FastifyRequest
): Promise<string> {
	return (await requireUnlocked(request)).userId;
}

/// Like `requireUser`, for the instance admin only.
export async function requireAdmin(request: FastifyRequest): Promise<string> {
	const { user } = await session(request);
	if ((user as { instanceRole?: string }).instanceRole !== 'admin') {
		throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
	}
	return user.id;
}

/// The rate limit key of a route limited per account; requests without a
/// session (refused by the route) count per address.
export const userOrIp = (request: FastifyRequest) =>
	requireUser(request).catch(() => request.ip);
