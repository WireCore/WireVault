import prisma from 'database';
import { SMTP_HOST } from 'globals';
import { toLocale } from 'lib/locale';
import { sendRecoveryMail } from 'lib/mails';
import { authRequest, record } from 'services/AuditService';
import { fingerprint } from 'services/KeyRequestService';
import { lockUserKey } from 'services/KeyService';
import { isManager, requireMember } from 'services/OrgService';
import { userGrants } from 'services/ItemGrantService';
import { exposeItems, lockOrg } from 'services/VaultService';
import { assertNotExpired, notExpired } from 'services/WireCloudPlanService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError, toBase64 } from 'utils/http';
import type { MembershipKey, OrgKey, Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;
type Request = {
	id: string;
	orgId: string;
	memberId: string;
	userKeyId: number;
	membershipKeyId: number;
	recoveryOrgKeyId: number;
	member: { userId: string; membershipKey: MembershipKey | null };
};

/// Account recovery by an org (phase 2c): a member who lost their master
/// password and recovery codes sets up a pending account key
/// (`KeyService.setPending`) and asks each org with recovery on; an owner or
/// admin holding the org key opens the member's recovery wrap and wraps the
/// membership key to the requested account key. The first approval makes the
/// pending key the active one.

const forbidden = () =>
	new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);

/// A recovery wrap of `key` to the current org key.
const hasWrap = (key: MembershipKey | null, orgKey: OrgKey | null) =>
	key?.recoveryWrap != null && key.recoveryOrgKeyId === orgKey?.keyId;

/// The account key a request for `userKeyId` targets: the pending key of that
/// id, else the active key of that id, else null.
async function targetKey(client: Tx, userId: string, userKeyId: number) {
	const pending = await client.inactiveUserKey.findUnique({
		where: { userId_keyId: { userId, keyId: userKeyId } },
	});
	if (pending?.state === 'pending') return { ...pending, pending: true };
	const active = await client.userKeys.findUnique({ where: { userId } });
	if (active?.keyId === userKeyId) return { ...active, pending: false };
	return null;
}

/// The target key of a request that still holds, or null (RC-GONE): recovery
/// on, the same membership key with a wrap to the same org key as at the
/// request, still the current one, and a target that waits or is active.
async function validTarget(
	client: Tx,
	request: Request,
	orgKey: OrgKey | null
) {
	const key = request.member.membershipKey;
	if (
		!orgKey?.recoveryEnabled ||
		key?.keyId !== request.membershipKeyId ||
		key.recoveryOrgKeyId !== request.recoveryOrgKeyId ||
		!hasWrap(key, orgKey)
	) {
		return null;
	}
	return targetKey(client, request.member.userId, request.userKeyId);
}

/// 403 A-NATR unless `caller` is an owner or admin holding the current org key.
async function assertKeyHolder(
	client: Tx,
	caller: { id: string; role: string },
	orgKey: OrgKey | null
) {
	if (!isManager(caller.role) || !orgKey) throw forbidden();
	const grant = await client.orgKeyGrant.findFirst({
		where: { memberId: caller.id, keyId: orgKey.keyId },
	});
	if (!grant) throw forbidden();
}

/// The caller's orgs that could recover their account: recovery on and an
/// own recovery wrap to the current org key; with the own open request.
export async function recoveryOrgs(userId: string) {
	const members = await prisma.member.findMany({
		where: { userId, dormantAt: null, ...notExpired() },
		include: {
			organization: { include: { orgKey: true } },
			membershipKey: true,
			recoveryRequests: true,
		},
		orderBy: { createdAt: 'asc' },
	});
	const out = [];
	for (const m of members) {
		const { orgKey } = m.organization;
		if (!orgKey?.recoveryEnabled || !hasWrap(m.membershipKey, orgKey)) {
			continue;
		}
		const [request] = m.recoveryRequests;
		// One that no longer holds (RC-GONE) is not open.
		const open =
			request &&
			(await validTarget(prisma, { ...request, member: m }, orgKey)) !==
				null;
		out.push({
			orgId: m.organizationId,
			name: m.organization.name,
			orgKey: {
				keyId: orgKey.keyId,
				publicKey: toBase64(orgKey.publicKey),
			},
			request: open
				? {
						id: request.id,
						userKeyId: request.userKeyId,
						createdAt: request.createdAt,
					}
				: null,
		});
	}
	return out;
}

/// Asks the org to wrap the caller's membership key to the account key
/// `userKeyId` (the pending one, else the active one; 409 K-VER otherwise).
/// 409 RC-OFF while recovery is off, RC-NW without a recovery wrap to the
/// current org key. Replaces an earlier request; mails the owners and admins
/// holding the org key.
export async function createRequest(
	userId: string,
	orgId: string,
	userKeyId: number
) {
	const request = authRequest.getStore();
	const created = await prisma.$transaction(async (tx) => {
		// The account key row before the org lock, as everywhere.
		await lockUserKey(tx, userId, false);
		await lockOrg(tx, orgId);
		// Plain reads only after the locks: their snapshot starts here.
		const member = await requireMember(userId, orgId, false, tx);
		const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
		if (!orgKey?.recoveryEnabled) {
			throw new HttpError(409, ErrorCodes.RECOVERY_OFF);
		}
		const key = await tx.membershipKey.findUnique({
			where: { memberId: member.id },
		});
		if (!key || !hasWrap(key, orgKey)) {
			throw new HttpError(409, ErrorCodes.RECOVERY_NO_WRAP);
		}
		const target = await targetKey(tx, userId, userKeyId);
		if (!target) throw new HttpError(409, ErrorCodes.KEY_VERSION);
		await tx.recoveryRequest.deleteMany({
			where: { orgId, memberId: member.id },
		});
		const { id } = await tx.recoveryRequest.create({
			data: {
				orgId,
				memberId: member.id,
				userKeyId,
				membershipKeyId: key.keyId,
				recoveryOrgKeyId: orgKey.keyId,
			},
		});
		await record(tx, {
			orgId,
			actorUserId: userId,
			action: 'member.recovery.request',
			targetType: 'member',
			targetId: member.id,
			data: { userKeyId },
			request,
		});
		return { id, memberId: member.id, orgKey, target };
	});
	await mailKeyHolders(orgId, created.orgKey.keyId, created.memberId, {
		fingerprint: fingerprint(created.target.publicKey),
	});
	return created.id;
}

/// The owners and admins holding org key `keyId`, but the asking member,
/// hear of a request. Without SMTP the audit log is all there is.
async function mailKeyHolders(
	orgId: string,
	keyId: number,
	memberId: string,
	data: { fingerprint: string }
) {
	if (!SMTP_HOST) return;
	const org = await prisma.organization.findUnique({
		where: { id: orgId },
		include: {
			members: {
				where: { dormantAt: null },
				include: { user: true, orgKeyGrants: { where: { keyId } } },
			},
		},
	});
	if (!org) return;
	const asking = org.members.find((m) => m.id === memberId);
	for (const m of org.members) {
		if (m.id === memberId || !isManager(m.role)) continue;
		if (m.orgKeyGrants.length === 0) continue;
		await sendRecoveryMail(
			'recovery-request',
			m.user.email,
			toLocale(m.user.locale) ?? 'en',
			{
				...data,
				organisation: org.name,
				member: asking?.user.name ?? '',
			}
		);
	}
}

/// The org's open requests that still hold, for an owner or admin holding the
/// org key (403 A-NATR otherwise): what the client needs to open the recovery
/// wrap, check it against the membership key and wrap it to `userKey`.
export async function listRequests(userId: string, orgId: string) {
	const caller = await requireMember(userId, orgId, true);
	const orgKey = await prisma.orgKey.findUnique({ where: { orgId } });
	await assertKeyHolder(prisma, caller, orgKey);
	const requests = await prisma.recoveryRequest.findMany({
		where: { orgId },
		include: {
			member: {
				include: {
					membershipKey: true,
					user: { select: { name: true, email: true } },
				},
			},
		},
		orderBy: { createdAt: 'asc' },
	});
	const out = [];
	for (const r of requests) {
		const target = await validTarget(prisma, r, orgKey);
		const key = r.member.membershipKey;
		if (!target || !key?.recoveryWrap) continue;
		out.push({
			id: r.id,
			memberId: r.memberId,
			userId: r.member.userId,
			name: r.member.user.name,
			email: r.member.user.email,
			createdAt: r.createdAt,
			userKey: {
				keyId: target.keyId,
				publicKey: toBase64(target.publicKey),
			},
			membershipKey: {
				keyId: key.keyId,
				publicKey: toBase64(key.publicKey),
			},
			recovery: {
				orgKeyId: key.recoveryOrgKeyId,
				envelope: key.recoveryWrap,
			},
		});
	}
	return out;
}

/// The pending key becomes the active one: the active key and its unused
/// wraps are sealed (kept for restoring its data; used codes go), the pending wraps become active, and
/// every session of the account must prove the new key.
async function activatePending(tx: Tx, userId: string, keyId: number) {
	const active = await tx.userKeys.findUniqueOrThrow({ where: { userId } });
	const pending = await tx.inactiveUserKey.findUniqueOrThrow({
		where: { userId_keyId: { userId, keyId } },
	});
	await tx.inactiveUserKey.create({
		data: {
			userId,
			keyId: active.keyId,
			state: 'sealed',
			publicKey: active.publicKey,
			dataKeyWrap: active.dataKeyWrap,
			createdAt: active.createdAt,
		},
	});
	// A spent recovery code must not open the sealed key again; emergency
	// wraps hold the old key, which takeover contacts must not get.
	await tx.userKeyWrap.deleteMany({
		where: {
			userId,
			OR: [{ keyId: active.keyId, state: 'used' }, { type: 'emergency' }],
		},
	});
	await tx.userKeyWrap.updateMany({
		where: { userId, keyId: active.keyId },
		data: { state: 'sealed' },
	});
	await tx.inactiveUserKey.delete({
		where: { userId_keyId: { userId, keyId } },
	});
	await tx.userKeyWrap.updateMany({
		where: { userId, keyId },
		data: { state: 'active' },
	});
	await tx.userKeys.update({
		where: { userId },
		data: {
			keyId,
			publicKey: pending.publicKey,
			dataKeyWrap: pending.dataKeyWrap,
			createdAt: pending.createdAt,
		},
	});
	// Item grants to the sealed account key or wrapped from it.
	await exposeItems(tx, userGrants(userId));
	await dropKeyProofs(tx, userId);
}

/// Every session of the account must prove its key again: the proofs go,
/// and the open challenges too (their tag was made for the old key). With
/// `sessions` the sessions themselves go as well.
export async function dropKeyProofs(tx: Tx, userId: string, sessions = false) {
	const sessionId = {
		in: (
			await tx.session.findMany({
				where: { userId },
				select: { id: true },
			})
		).map((s) => s.id),
	};
	await tx.sessionKeyProof.deleteMany({ where: { sessionId } });
	await tx.keyChallenge.deleteMany({ where: { sessionId } });
	if (sessions) await tx.session.deleteMany({ where: { userId } });
}

/// An owner or admin holding the current org key (403 A-NATR; 404 RC-NF
/// outside the org) approves another member's request (403 RC-SELF):
/// `privateWrap` is the membership key wrapped to the target account key. A
/// pending target becomes the active key. 409 RC-GONE for a request that no
/// longer holds (it is deleted). An unknown id is 404 RC-NF, like a request
/// of another org (nobody outside learns whether an id exists) or one a
/// concurrent approval took.
export async function approve(userId: string, id: string, privateWrap: string) {
	const request = authRequest.getStore();
	const found = await prisma.recoveryRequest.findUnique({
		where: { id },
		include: { member: true },
	});
	// Deleted by a cancel, a new pending key, a leave or recovery off.
	if (!found) throw new HttpError(404, ErrorCodes.RECOVERY_REQUEST_NOT_FOUND);
	const outcome = await prisma.$transaction(async (tx) => {
		// The target's account key row before the org lock, as everywhere.
		// It keeps a second org's approval from switching the key again.
		await lockUserKey(tx, found.member.userId, false);
		await lockOrg(tx, found.orgId);
		const [locked] = await tx.$queryRaw<{ id: string }[]>`
			SELECT id FROM RecoveryRequest WHERE id = ${id} FOR UPDATE`;
		// Plain reads only after the locks: their snapshot starts here.
		const caller = await tx.member.findUnique({
			where: {
				organizationId_userId: { organizationId: found.orgId, userId },
			},
			include: { organization: true },
		});
		if (!caller || caller.dormantAt) {
			throw new HttpError(404, ErrorCodes.RECOVERY_REQUEST_NOT_FOUND);
		}
		await assertNotExpired(tx, found.orgId);
		const orgKey = await tx.orgKey.findUnique({
			where: { orgId: found.orgId },
		});
		await assertKeyHolder(tx, caller, orgKey);
		if (caller.id === found.memberId) {
			throw new HttpError(403, ErrorCodes.RECOVERY_SELF);
		}
		// Deleted while this approval waited for the locks: as if before.
		if (!locked) {
			throw new HttpError(404, ErrorCodes.RECOVERY_REQUEST_NOT_FOUND);
		}
		const req = await tx.recoveryRequest.findUniqueOrThrow({
			where: { id },
			include: {
				member: { include: { membershipKey: true, user: true } },
			},
		});
		const target = await validTarget(tx, req, orgKey);
		await tx.recoveryRequest.delete({ where: { id } });
		if (!target) return 'gone';
		if (target.pending) {
			await activatePending(tx, req.member.userId, target.keyId);
		}
		await tx.membershipKey.update({
			where: { memberId: req.memberId },
			data: { privateWrap },
		});
		await record(tx, {
			orgId: req.orgId,
			actorUserId: userId,
			action: 'member.recovery.approve',
			targetType: 'member',
			targetId: req.memberId,
			data: { userKeyId: target.keyId, keySwitched: target.pending },
			request,
		});
		return { user: req.member.user, caller };
	});
	if (outcome === 'gone') {
		throw new HttpError(409, ErrorCodes.RECOVERY_REQUEST_GONE);
	}
	if (!SMTP_HOST) return;
	const approver = await prisma.user.findUnique({ where: { id: userId } });
	await sendRecoveryMail(
		'account-recovered',
		outcome.user.email,
		toLocale(outcome.user.locale) ?? 'en',
		{
			organisation: outcome.caller.organization.name,
			approver: approver?.name ?? '',
		}
	);
}

/// Deletes a request: the member themselves (`member.recovery.cancel`) or,
/// after `assertUnlocked`, an owner or admin holding the org key
/// (`member.recovery.reject`, 403 A-NATR otherwise). 404 RC-NF for an unknown
/// request or a caller outside the org, with or without the proof.
export async function deleteRequest(
	userId: string,
	id: string,
	assertUnlocked: () => Promise<unknown>
) {
	const request = authRequest.getStore();
	const notFound = () =>
		new HttpError(404, ErrorCodes.RECOVERY_REQUEST_NOT_FOUND);
	const found = await prisma.recoveryRequest.findUnique({
		where: { id },
		include: { member: true },
	});
	if (!found) throw notFound();
	const own = found.member.userId === userId;
	// Outside the org it is RC-NF like an unknown id, also without the
	// proof; a manager then needs it (K-PR).
	if (!own) {
		const caller = await prisma.member.findUnique({
			where: {
				organizationId_userId: { organizationId: found.orgId, userId },
			},
		});
		if (!caller || caller.dormantAt) throw notFound();
		await assertUnlocked();
	}
	await prisma.$transaction(async (tx) => {
		await lockOrg(tx, found.orgId);
		if (!own) {
			const caller = await tx.member.findUnique({
				where: {
					organizationId_userId: {
						organizationId: found.orgId,
						userId,
					},
				},
			});
			if (!caller || caller.dormantAt) throw notFound();
			const orgKey = await tx.orgKey.findUnique({
				where: { orgId: found.orgId },
			});
			await assertKeyHolder(tx, caller, orgKey);
		}
		const { count } = await tx.recoveryRequest.deleteMany({
			where: { id },
		});
		if (count === 0) throw notFound();
		await record(tx, {
			orgId: found.orgId,
			actorUserId: userId,
			action: own ? 'member.recovery.cancel' : 'member.recovery.reject',
			targetType: 'member',
			targetId: found.memberId,
			data: { userKeyId: found.userKeyId },
			request,
		});
	});
}
