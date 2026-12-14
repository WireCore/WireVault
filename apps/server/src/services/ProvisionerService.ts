import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { makeSignature } from 'better-auth/crypto';
import prisma from 'database';
import { auth } from 'lib/auth';
import { authRequest, record } from 'services/AuditService';
import { lockProvenKey } from 'services/KeyService';
import { joined, requireMember } from 'services/OrgService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { fromBase64, HttpError, toBase64 } from 'utils/http';

const SETUP_TTL_MS = 24 * 60 * 60 * 1000;

/// A new token `<prefix>` + 32 random bytes (base64url) and the SHA-256 that
/// is stored instead of it.
function newToken(prefix: string) {
	const token = prefix + randomBytes(32).toString('base64url');
	return { token, tokenHash: hashToken(token) };
}

const hashToken = (token: string) =>
	new Uint8Array(createHash('sha256').update(token).digest());

/// The organisation's provisioner (owners and admins only): a service account
/// without login data, a member with role `member` (joined like anyone else),
/// and a one-time setup token that only this answer carries. 409 PV-EX if
/// the organisation has one.
export async function create(
	callerUserId: string,
	provenKeyId: number,
	orgId: string
) {
	await requireMember(callerUserId, orgId, true);
	const userId = randomUUID();
	// The org row lock keeps parallel calls to one provisioner
	// (`serviceOrgId` is shared with automation accounts, so not unique).
	const insert = () =>
		prisma.$transaction(async (tx) => {
			await lockProvenKey(tx, callerUserId, provenKeyId, false);
			await tx.$queryRaw`SELECT id FROM Organization WHERE id = ${orgId} FOR UPDATE`;
			// A locking read: it sees what a create before this one committed.
			const [existing] = await tx.$queryRaw<{ id: string }[]>`
				SELECT id FROM User WHERE serviceOrgId = ${orgId}
				AND serviceKind = 'provisioner' FOR UPDATE`;
			if (existing) {
				throw new HttpError(409, ErrorCodes.PROVISIONER_EXISTS);
			}
			await tx.user.create({
				data: {
					id: userId,
					name: 'Provisioner',
					email: `provisioner-${userId}@service.invalid`,
					emailVerified: true,
					serviceOrgId: orgId,
					serviceKind: 'provisioner',
				},
			});
		});
	try {
		await insert();
	} catch (error) {
		if (
			!(error instanceof HttpError) ||
			error.code !== ErrorCodes.PROVISIONER_EXISTS
		) {
			throw error;
		}
		// A service user without its member row is left from a create that
		// died before `addMember`; nothing else could ever remove it.
		const orphan = await prisma.user.deleteMany({
			where: {
				serviceOrgId: orgId,
				serviceKind: 'provisioner',
				memberships: { none: { organizationId: orgId } },
			},
		});
		if (orphan.count === 0) throw error;
		await insert();
	}
	try {
		// Through the plugin, so that a member row looks like any other.
		const member = await auth.api.addMember({
			body: { userId, role: 'member', organizationId: orgId },
		});
		await joined(member, callerUserId);
		const { token, tokenHash } = newToken('wvsetup_');
		await prisma.$transaction(async (tx) => {
			await tx.serviceToken.create({
				data: {
					userId,
					kind: 'setup',
					tokenHash,
					expiresAt: new Date(Date.now() + SETUP_TTL_MS),
				},
			});
			await record(tx, {
				orgId,
				actorUserId: callerUserId,
				action: 'provisioner.create',
				targetType: 'member',
				targetId: member.id,
				request: authRequest.getStore(),
			});
		});
		return { memberId: member.id, setupToken: token };
	} catch (error) {
		// Takes the member row with it. Failing, it must not hide `error`; an
		// orphan left behind is dropped by the next create.
		const removed = await prisma.user
			.deleteMany({ where: { id: userId } })
			.catch(() => null);
		// Already gone: a parallel create took this service user for an orphan
		// before its member row existed, and made its own provisioner.
		if (removed?.count === 0) {
			throw new HttpError(409, ErrorCodes.PROVISIONER_EXISTS);
		}
		throw error;
	}
}

/// The provisioner of the organisation (owners and admins only), 404 PV-NF
/// without one. `setUp` once its key pair exists; `setupExpired` while it is
/// not and its setup token has run out; `lastSeenAt` from its newest session.
export async function status(callerUserId: string, orgId: string) {
	await requireMember(callerUserId, orgId, true);
	const user = await prisma.user.findFirst({
		where: { serviceOrgId: orgId, serviceKind: 'provisioner' },
		select: {
			keys: { select: { userId: true } },
			serviceTokens: {
				where: { kind: 'setup', expiresAt: { gt: new Date() } },
				select: { id: true },
			},
			memberships: {
				where: { organizationId: orgId },
				include: { membershipKey: true },
			},
			sessions: {
				select: { updatedAt: true },
				orderBy: { updatedAt: 'desc' },
				take: 1,
			},
		},
	});
	const member = user?.memberships[0];
	if (!user || !member) {
		throw new HttpError(404, ErrorCodes.PROVISIONER_NOT_FOUND);
	}
	return {
		memberId: member.id,
		setUp: user.keys !== null,
		setupExpired: user.keys === null && user.serviceTokens.length === 0,
		membershipPublicKey: member.membershipKey
			? toBase64(member.membershipKey.publicKey)
			: null,
		lastSeenAt: user.sessions[0]?.updatedAt ?? null,
	};
}

/// Exchanges the setup token, once and within 24 h, for the account key
/// (`keyId` 1, the public half only, no wraps) and an API token. Anything
/// else is 401 PV-TOK. Deleting the token in the same transaction as the key
/// is what makes it single use: a parallel setup deletes nothing and fails.
export async function setup(token: string, publicKey: string) {
	const key = fromBase64(publicKey, 'publicKey', 32);
	const refused = new HttpError(401, ErrorCodes.PROVISIONER_TOKEN);
	const api = newToken('wvapi_');
	return prisma.$transaction(async (tx) => {
		const found = await tx.serviceToken.findUnique({
			where: { tokenHash: hashToken(token) },
			include: {
				user: {
					select: { serviceOrgId: true, memberships: true },
				},
			},
		});
		const orgId = found?.user.serviceOrgId;
		const member = found?.user.memberships.find(
			(m) => m.organizationId === orgId
		);
		if (
			!found ||
			found.kind !== 'setup' ||
			!found.expiresAt ||
			found.expiresAt <= new Date() ||
			!orgId ||
			!member
		) {
			throw refused;
		}
		// The removal of the provisioner deletes this user: it waits for this
		// commit (and takes the new key with it), or it is done and this is
		// 401. Without the lock the key insert below could deadlock with it.
		const [user] = await tx.$queryRaw<{ id: string }[]>`
			SELECT id FROM User WHERE id = ${found.userId} FOR UPDATE`;
		if (!user) throw refused;
		const deleted = await tx.serviceToken.deleteMany({
			where: { id: found.id },
		});
		if (deleted.count !== 1) throw refused;
		await tx.userKeys.create({
			data: { userId: found.userId, keyId: 1, publicKey: key },
		});
		await tx.serviceToken.create({
			data: {
				userId: found.userId,
				kind: 'api',
				tokenHash: api.tokenHash,
			},
		});
		await record(tx, {
			orgId,
			actorUserId: found.userId,
			action: 'provisioner.setup',
			targetType: 'member',
			targetId: member.id,
			request: authRequest.getStore(),
		});
		return {
			userId: found.userId,
			orgId,
			memberId: member.id,
			apiToken: api.token,
		};
	});
}

/// Exchanges the API token for a better-auth session of the service account.
/// `sessionToken` is the signed form the `bearer` plugin takes in the
/// `Authorization` header. 401 PV-TOK for anything but a live API token.
export async function openSession(token: string) {
	const found = await prisma.serviceToken.findUnique({
		where: { tokenHash: hashToken(token) },
		include: {
			user: {
				select: {
					serviceOrgId: true,
					memberships: true,
					keys: { select: { keyId: true } },
				},
			},
		},
	});
	const orgId = found?.user.serviceOrgId;
	const member = found?.user.memberships.find(
		(m) => m.organizationId === orgId
	);
	const keyId = found?.user.keys?.keyId;
	if (found?.kind !== 'api' || !orgId || !member || keyId === undefined) {
		throw new HttpError(401, ErrorCodes.PROVISIONER_TOKEN);
	}
	const ctx = await auth.$context;
	const { token: raw } = await ctx.internalAdapter.createSession(
		found.userId
	);
	return {
		sessionToken: `${raw}.${await makeSignature(raw, ctx.secret)}`,
		userId: found.userId,
		orgId,
		memberId: member.id,
		keyId,
	};
}
