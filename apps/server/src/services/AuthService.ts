import { FastifyRequest } from 'fastify';
import { auth } from 'lib/auth';
import { provenKeyId } from 'services/KeyProofService';
import { assertSecondFactor } from 'services/TwoFactorPolicyService';
import { FRESH_MS } from 'lib/passkey';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

export async function session(request: FastifyRequest) {
	const found = await auth.api.getSession({
		headers: new Headers(request.headers as Record<string, string>),
	});
	if (!found?.user?.id) {
		throw new HttpError(401, ErrorCodes.AUTH_NOT_AUTHENTICATED);
	}
	// Every variant goes through here; `/api/auth/*` and `GET /instance` do
	// not, which keeps the 2fa setup reachable.
	await assertSecondFactor(found.user.id);
	return found;
}

/// Who is making the request: the session from the cookie (no API keys in
/// phase 1a).
export async function requireUser(request: FastifyRequest): Promise<string> {
	return (await session(request)).user.id;
}

/// Like `requireUser`, but the sign-in must be at most 10 minutes old.
export async function requireFreshUser(
	request: FastifyRequest
): Promise<string> {
	const { user, session: current } = await session(request);
	if (Date.now() - new Date(current.createdAt).getTime() > FRESH_MS) {
		throw new HttpError(403, ErrorCodes.AUTH_REAUTH_REQUIRED);
	}
	return user.id;
}

/// The user, the session and the account key id it has proven (see
/// KeyProofService): 403 K-PR without a proof of the active key, so after a
/// key switch a proof of the old key no longer counts.
export async function requireUnlocked(request: FastifyRequest) {
	const { user, session: current } = await session(request);
	const keyId = await provenKeyId(user.id, current.id);
	if (keyId === null) throw new HttpError(403, ErrorCodes.KEY_PROOF_REQUIRED);
	return { userId: user.id, keyId, sessionId: current.id };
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
