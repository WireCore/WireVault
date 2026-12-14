import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { makeSignature } from 'better-auth/crypto';
import { FastifyRequest } from 'fastify';
import prisma from 'database';
import { auth } from 'lib/auth';
import { CLI_AGENT } from 'lib/clientSession';
import { authRequest, record } from 'services/AuditService';
import { join, requireMember } from 'services/OrgService';
import { assertOrgKeyId } from 'services/TeamKeyService';
import { exposeVaults, lockOrg } from 'services/VaultService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { fromBase64, HttpError, toBase64 } from 'utils/http';
import { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/// Automation accounts (phase 5): service accounts that read the vaults
/// granted to them (role `read` only) with a token `wvs_<tokenId>_<secret>`.
/// The client derives `authKey` and `wrapKey` from `secret`; the server keeps
/// `SHA-256(authKey)` and the account's private key sealed with `wrapKey`,
/// never the secret.

const MAX_ACCOUNTS = 50;
const MAX_TOKEN_MS = 365 * 24 * 60 * 60 * 1000;
/// Sessions kept per token: a CI job signs in on every run.
const MAX_TOKEN_SESSIONS = 5;

const notFound = () => new HttpError(404, ErrorCodes.SERVICE_ACCOUNT_NOT_FOUND);
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest();

const tokenDto = (t: {
	id: string;
	name: string | null;
	expiresAt: Date | null;
	revokedAt: Date | null;
	createdAt: Date;
}) => ({
	id: t.id,
	name: t.name,
	expiresAt: t.expiresAt,
	revokedAt: t.revokedAt,
	createdAt: t.createdAt,
});

/// The automation account `accountId` of `orgId`, its row locked (404 SA-NF).
async function lockAccount(tx: Tx, orgId: string, accountId: string) {
	const [found] = await tx.$queryRaw<{ id: string }[]>`
		SELECT id FROM User WHERE id = ${accountId} AND serviceOrgId = ${orgId}
		AND serviceKind = 'automation' FOR UPDATE`;
	if (!found) throw notFound();
}

/// A new automation account (owners and admins): a user without login data,
/// a member with role `member` (never in the all-members team), its account
/// key (`keyId` 1: the public half, and the private half wrapped to the
/// current org key, so that owners and admins can seal it to new tokens)
/// and its membership key (private half wrapped to the account key by the
/// creating client). 409 SA-LIM at 50 in the organisation; 409 O-NK without
/// org keys, RO-VER for a wrap to another than the current org key, RO-ORD
/// while it is stale (a holder who lost it could open the wrap).
export async function create(
	callerUserId: string,
	orgId: string,
	input: {
		name: string;
		publicKey: string;
		membership: { publicKey: string; privateWrap: string };
		orgWrap: { orgKeyId: number; envelope: string };
	}
) {
	await requireMember(callerUserId, orgId, true);
	const publicKey = fromBase64(input.publicKey, 'publicKey', 32);
	const membershipKey = fromBase64(
		input.membership.publicKey,
		'membership.publicKey',
		32
	);
	const id = randomUUID();
	const memberId = randomUUID();
	await prisma.$transaction(async (tx) => {
		// Parallel creates count one after the other, and a rekey either
		// waits for this wrap or is seen here.
		await lockOrg(tx, orgId);
		const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
		if (!orgKey) throw new HttpError(409, ErrorCodes.ORG_NO_KEYS);
		assertOrgKeyId(input.orgWrap.orgKeyId, orgKey.keyId);
		if (orgKey.stale) throw new HttpError(409, ErrorCodes.ROTATION_ORDER);
		const taken = await tx.user.count({
			where: { serviceOrgId: orgId, serviceKind: 'automation' },
		});
		if (taken >= MAX_ACCOUNTS) {
			throw new HttpError(409, ErrorCodes.SERVICE_ACCOUNT_LIMIT);
		}
		await tx.user.create({
			data: {
				id,
				name: input.name,
				email: `automation-${id}@service.invalid`,
				emailVerified: true,
				serviceOrgId: orgId,
				serviceKind: 'automation',
				keys: {
					create: {
						keyId: 1,
						publicKey,
						orgWrap: input.orgWrap.envelope,
						orgWrapKeyId: orgKey.keyId,
						createdById: callerUserId,
					},
				},
			},
		});
		const member = await tx.member.create({
			data: {
				id: memberId,
				organizationId: orgId,
				userId: id,
				role: 'member',
				createdAt: new Date(),
			},
		});
		await tx.membershipKey.create({
			data: {
				memberId,
				orgId,
				userId: id,
				keyId: 1,
				publicKey: membershipKey,
				privateWrap: input.membership.privateWrap,
			},
		});
		await join(tx, member, callerUserId);
		await record(tx, {
			orgId,
			actorUserId: callerUserId,
			action: 'service_account.create',
			targetType: 'user',
			targetId: id,
			data: { memberId },
			request: authRequest.getStore(),
		});
	});
	return { id, memberId, name: input.name };
}

/// The organisation's automation accounts with their tokens (owners and
/// admins); never a hash or a sealed key.
export async function list(callerUserId: string, orgId: string) {
	await requireMember(callerUserId, orgId, true);
	const accounts = await prisma.user.findMany({
		where: { serviceOrgId: orgId, serviceKind: 'automation' },
		include: {
			keys: true,
			memberships: {
				where: { organizationId: orgId },
				include: { membershipKey: true },
			},
			serviceTokens: {
				where: { kind: 'token' },
				orderBy: { createdAt: 'asc' },
			},
		},
		orderBy: { createdAt: 'asc' },
	});
	return accounts.map((a) => {
		const key = a.memberships[0]?.membershipKey;
		return {
			id: a.id,
			memberId: a.memberships[0]?.id ?? null,
			name: a.name,
			createdAt: a.createdAt,
			publicKey: a.keys && toBase64(a.keys.publicKey),
			// A manager who could open the key left: recreate the account.
			keyExposedAt: a.keys?.keyExposedAt ?? null,
			// The account key for sealing to a new token, while one exists.
			orgWrap: a.keys?.orgWrap
				? { orgKeyId: a.keys.orgWrapKeyId, envelope: a.keys.orgWrap }
				: null,
			membershipKey: key && {
				keyId: key.keyId,
				publicKey: toBase64(key.publicKey),
			},
			tokens: a.serviceTokens.map(tokenDto),
		};
	});
}

/// Deletes the account (owners and admins): its member row, keys, tokens and
/// sessions go with the user, its grants here. The vaults it could read count
/// as exposed: it may have kept their keys.
export async function remove(
	callerUserId: string,
	orgId: string,
	accountId: string
) {
	await requireMember(callerUserId, orgId, true);
	await prisma.$transaction(async (tx) => {
		// Grant changes and rotations wait for each other on the org lock.
		await lockOrg(tx, orgId);
		await lockAccount(tx, orgId, accountId);
		const members = await tx.member.findMany({
			where: { userId: accountId },
			select: { id: true },
		});
		const grants = {
			granteeType: 'member',
			granteeId: { in: members.map((m) => m.id) },
		};
		const vaults = await tx.vaultGrant.findMany({
			where: grants,
			select: { vaultId: true },
		});
		await tx.vaultGrant.deleteMany({ where: grants });
		await exposeVaults(tx, { id: { in: vaults.map((g) => g.vaultId) } });
		await tx.user.delete({ where: { id: accountId } });
		await record(tx, {
			orgId,
			actorUserId: callerUserId,
			action: 'service_account.delete',
			targetType: 'user',
			targetId: accountId,
			request: authRequest.getStore(),
		});
	});
}

/// A token the client made (owners and admins): `tokenId` (a UUID it chose),
/// `SHA-256(authKey)`, the account's private key sealed with `wrapKey`, and
/// an expiry in the future and at most 365 days ahead (400 V-IP otherwise).
export async function createToken(
	callerUserId: string,
	orgId: string,
	accountId: string,
	input: {
		tokenId: string;
		authKeyHash: string;
		wrappedKey: string;
		expiresAt: string;
		name?: string;
	}
) {
	await requireMember(callerUserId, orgId, true);
	const tokenHash = fromBase64(input.authKeyHash, 'authKeyHash', 32);
	const expiresAt = new Date(input.expiresAt);
	const left = expiresAt.getTime() - Date.now();
	// NaN for a date that does not parse: refused too.
	if (!(left > 0 && left <= MAX_TOKEN_MS)) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			'expiresAt must be in the future and at most 365 days ahead'
		);
	}
	return prisma.$transaction(async (tx) => {
		await lockAccount(tx, orgId, accountId);
		const token = await tx.serviceToken
			.create({
				data: {
					id: input.tokenId,
					userId: accountId,
					kind: 'token',
					tokenHash,
					expiresAt,
					wrappedKey: input.wrappedKey,
					name: input.name ?? null,
					createdById: callerUserId,
				},
			})
			.catch((error: unknown) => {
				if (
					error instanceof Prisma.PrismaClientKnownRequestError &&
					error.code === 'P2002'
				) {
					throw new HttpError(
						400,
						ErrorCodes.INVALID_PAYLOAD,
						'tokenId or authKeyHash is taken'
					);
				}
				throw error;
			});
		await record(tx, {
			orgId,
			actorUserId: callerUserId,
			action: 'service_account.token.create',
			targetType: 'user',
			targetId: accountId,
			data: { tokenId: token.id },
			request: authRequest.getStore(),
		});
		return tokenDto(token);
	});
}

/// Revokes the token (owners and admins; again: nothing changes) and ends
/// the sessions signed in with it. 404 SA-NF for a token not of this account.
export async function revokeToken(
	callerUserId: string,
	orgId: string,
	accountId: string,
	tokenId: string
) {
	await requireMember(callerUserId, orgId, true);
	await prisma.$transaction(async (tx) => {
		await lockAccount(tx, orgId, accountId);
		const token = await tx.serviceToken.findFirst({
			where: { id: tokenId, userId: accountId, kind: 'token' },
		});
		if (!token) throw notFound();
		if (token.revokedAt) return;
		await tx.serviceToken.update({
			where: { id: tokenId },
			data: { revokedAt: new Date() },
		});
		await tx.session.deleteMany({ where: { serviceTokenId: tokenId } });
		await record(tx, {
			orgId,
			actorUserId: callerUserId,
			action: 'service_account.token.revoke',
			targetType: 'user',
			targetId: accountId,
			data: { tokenId },
			request: authRequest.getStore(),
		});
	});
}

/// Neither revoked nor expired.
const live = (t: {
	kind: string;
	revokedAt: Date | null;
	expiresAt: Date | null;
}) =>
	t.kind === 'token' &&
	!t.revokedAt &&
	t.expiresAt !== null &&
	t.expiresAt > new Date();

const refused = () => new HttpError(401, ErrorCodes.SERVICE_ACCOUNT_TOKEN);

/// Signs the account in with the token: a bearer session (the signed form
/// the `bearer` plugin takes) that ends no later than the token, proven at
/// once (the token holds the key that opens the account key), and the
/// sealed private key. Unknown, wrong, expired and revoked are all 401
/// SA-TOK.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/// The rate-limit key of a token sign-in (before validation): the token for
/// a known id, so that one CI job's sign-ins do not count against another's
/// behind the same address; the address for an unknown or malformed one.
export async function signInLimitKey(request: FastifyRequest) {
	const { tokenId } = (request.body ?? {}) as { tokenId?: unknown };
	const known =
		typeof tokenId === 'string' &&
		UUID.test(tokenId) &&
		!!(await prisma.serviceToken.findFirst({
			where: { id: tokenId, kind: 'token' },
			select: { id: true },
		}));
	return known ? `token:${tokenId}` : `ip:${request.ip}`;
}

export async function openTokenSession(
	request: FastifyRequest,
	tokenId: string,
	authKey: string
) {
	const key = Buffer.from(authKey, 'base64url');
	if (key.length !== 32 || key.toString('base64url') !== authKey) {
		throw refused();
	}
	const token = await prisma.serviceToken.findUnique({
		where: { id: tokenId },
		include: {
			user: {
				select: { serviceOrgId: true, serviceKind: true, keys: true },
			},
		},
	});
	// Compared for an unknown id too, so that the timing does not tell.
	const matches = timingSafeEqual(
		sha256(key),
		token ? Buffer.from(token.tokenHash) : Buffer.alloc(32)
	);
	const { serviceOrgId: orgId, serviceKind, keys } = token?.user ?? {};
	if (
		!token ||
		!matches ||
		!live(token) ||
		serviceKind !== 'automation' ||
		!orgId ||
		!keys
	) {
		throw refused();
	}
	const ctx = await auth.$context;
	const browser = request.headers['user-agent'];
	// A CLI agent: never fresh, and it may end its own session.
	const created = await ctx.internalAdapter.createSession(
		token.userId,
		false,
		{
			userAgent: browser ? `${CLI_AGENT}; ${browser}` : CLI_AGENT,
			ipAddress: request.ip,
		}
	);
	const expiresAt = new Date(
		Math.min(
			new Date(created.expiresAt).getTime(),
			token.expiresAt!.getTime()
		)
	);
	try {
		await prisma.$transaction(async (tx) => {
			// Parallel sign-ins with one token trim one after the other.
			await tx.$queryRaw`SELECT id FROM ServiceToken WHERE id = ${tokenId} FOR UPDATE`;
			await tx.session.update({
				where: { id: created.id },
				data: { serviceTokenId: tokenId, expiresAt },
			});
			const older = await tx.session.findMany({
				where: { serviceTokenId: tokenId, id: { not: created.id } },
				orderBy: { createdAt: 'desc' },
				skip: MAX_TOKEN_SESSIONS - 1,
				select: { id: true },
			});
			if (older.length) {
				await tx.session.deleteMany({
					where: { id: { in: older.map((o) => o.id) } },
				});
			}
			await tx.sessionKeyProof.create({
				data: {
					sessionId: created.id,
					verifiedAt: new Date(),
					keyId: keys.keyId,
				},
			});
		});
	} catch (error) {
		await prisma.session.deleteMany({ where: { id: created.id } });
		// The account or the token went meanwhile.
		if (error instanceof Prisma.PrismaClientKnownRequestError) {
			throw refused();
		}
		throw error;
	}
	return {
		token: `${created.token}.${await makeSignature(created.token, ctx.secret)}`,
		// Its own id, to end it with `DELETE /sessions/:id`.
		sessionId: created.id,
		wrappedKey: token.wrappedKey,
		accountId: token.userId,
		orgId,
		expiresAt,
	};
}

/// An automation session lives only while its token does: better-auth would
/// otherwise refresh it past the token's expiry, and a revocation racing the
/// sign-in could miss it. A dead one is deleted, 401 SA-TOK.
export async function assertLiveTokenSession(sessionId: string) {
	const found = await prisma.session.findUnique({
		where: { id: sessionId },
		select: { serviceToken: true },
	});
	if (!found?.serviceToken || !live(found.serviceToken)) {
		await prisma.session.deleteMany({ where: { id: sessionId } });
		throw refused();
	}
}
