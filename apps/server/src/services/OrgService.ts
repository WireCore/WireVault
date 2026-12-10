import prisma from 'database';
import { PUBLIC_URL } from 'globals';
import { authRequest, record } from 'services/AuditService';
import { lockOrg } from 'services/VaultService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError, toBase64 } from 'utils/http';
import type { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;
type MemberRef = { id: string; organizationId: string };

/// Owners and admins hold the org key and manage the organisation. A role is
/// always exactly one of `owner`, `admin` and `member` (see `lib/auth.ts`).
export const isManager = (role: string) => role === 'owner' || role === 'admin';

export const invitationLink = (id: string) =>
	`${(PUBLIC_URL ?? '').replace(/\/+$/, '')}/invite/org/${id}`;

/// The caller's membership: 404 O-NF for everyone who is not a member (it
/// tells nothing about the organisation), 403 A-NATR for a plain member where
/// `managersOnly`.
export async function requireMember(
	userId: string,
	orgId: string,
	managersOnly = false,
	client: Tx = prisma
) {
	const member = await client.member.findUnique({
		where: { organizationId_userId: { organizationId: orgId, userId } },
	});
	if (!member) throw new HttpError(404, ErrorCodes.ORG_NOT_FOUND);
	if (managersOnly && !isManager(member.role)) {
		throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
	}
	return member;
}

/// The org vaults that would be left without anyone who manages them: no
/// active member grant `manage` (not counting the grants of `excludeMemberId`
/// and the grant `excludeGrantId`) and, while D36 is on (unless `policyOff`),
/// no org grant either. A vault whose org grant is still a pending `vault_org`
/// request counts as without one. With an exclusion only vaults the excluded
/// grants manage are reported. Locks the org key row first, so that two
/// changes cannot each leave the other as last manager; call it at the start
/// of the transaction that makes the change.
export async function lastManagerViolations(
	tx: Tx,
	orgId: string,
	opts: {
		excludeMemberId?: string;
		excludeGrantId?: string;
		policyOff?: boolean;
	} = {}
): Promise<string[]> {
	const [orgKey] = await tx.$queryRaw<{ adminsSeeAllVaults: unknown }[]>`
		SELECT adminsSeeAllVaults FROM OrgKey WHERE orgId = ${orgId} FOR UPDATE`;
	// Without keys there are no org vaults.
	if (!orgKey) return [];
	const policyOn = Boolean(orgKey.adminsSeeAllVaults) && !opts.policyOff;
	const exclude = [
		...(opts.excludeMemberId ? [{ granteeId: opts.excludeMemberId }] : []),
		...(opts.excludeGrantId ? [{ id: opts.excludeGrantId }] : []),
	];
	const vaults = await tx.vault.findMany({
		where: {
			ownerOrgId: orgId,
			AND: [
				{
					grants: {
						none: {
							granteeType: 'member',
							role: 'manage',
							state: 'active',
							...(exclude.length > 0 ? { NOT: exclude } : {}),
						},
					},
				},
				// Only what the excluded grants actually manage: an unrelated
				// vault never blocks a removal.
				...(exclude.length > 0
					? [
							{
								grants: {
									some: {
										granteeType: 'member',
										role: 'manage',
										state: 'active',
										OR: exclude,
									},
								},
							},
						]
					: []),
				...(policyOn
					? [
							{
								grants: {
									none: {
										granteeType: 'org',
										granteeId: orgId,
										state: 'active',
									},
								},
							},
						]
					: []),
			],
		},
		select: { id: true },
		orderBy: { id: 'asc' },
	});
	return vaults.map((v) => v.id);
}

/// `org_key` requests for the owners and admins of the organisation that have
/// a membership key but no grant of the org key (only for `memberId`, if
/// given). The unique index drops duplicates.
export async function requestOrgKey(tx: Tx, orgId: string, memberId?: string) {
	const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
	if (!orgKey) return;
	const members = await tx.member.findMany({
		where: {
			organizationId: orgId,
			...(memberId ? { id: memberId } : {}),
			role: { in: ['owner', 'admin'] },
			membershipKey: { isNot: null },
			orgKeyGrants: { none: { keyId: orgKey.keyId } },
		},
		select: { id: true },
	});
	await tx.keyRequest.createMany({
		data: members.map((m) => ({
			orgId,
			kind: 'org_key',
			memberId: m.id,
			keyId: orgKey.keyId,
		})),
		skipDuplicates: true,
	});
}

/// `vault_org` requests for the org vaults without an org grant.
async function requestVaultOrg(tx: Tx, orgId: string, keyId: number) {
	const vaults = await tx.vault.findMany({
		where: {
			ownerOrgId: orgId,
			grants: { none: { granteeType: 'org', granteeId: orgId } },
		},
		select: { id: true },
	});
	await tx.keyRequest.createMany({
		data: vaults.map((v) => ({
			orgId,
			kind: 'vault_org',
			vaultId: v.id,
			keyId,
		})),
		skipDuplicates: true,
	});
}

/// 409 O-LK: the member holds the only grant of the current org key while
/// others stay in the organisation, who could then never open it again.
export async function assertNotSoleKeyHolder(
	tx: Tx,
	orgId: string,
	memberId: string
) {
	const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
	if (!orgKey) return;
	const holders = await tx.orgKeyGrant.findMany({
		where: { orgId, keyId: orgKey.keyId },
		select: { memberId: true },
	});
	if (holders.length !== 1 || holders[0].memberId !== memberId) return;
	const others = await tx.member.count({
		where: { organizationId: orgId, id: { not: memberId } },
	});
	if (others > 0) throw new HttpError(409, ErrorCodes.ORG_LAST_KEY_HOLDER);
}

/// Deletes the member's requests, vault grants, org key grant and membership
/// key, and marks what they could read as stale.
async function revokeMember(tx: Tx, orgId: string, memberId: string) {
	// Requests first: a fulfilment holding the lock on one commits
	// before the grants below are read.
	await tx.keyRequest.deleteMany({
		where: { orgId, kind: 'org_key', memberId },
	});
	const grants = await tx.$queryRaw<{ vaultId: string }[]>`
		SELECT vaultId FROM VaultGrant
		WHERE granteeType = 'member' AND granteeId = ${memberId} FOR UPDATE`;
	await tx.vaultGrant.deleteMany({
		where: { granteeType: 'member', granteeId: memberId },
	});
	await tx.vault.updateMany({
		where: { id: { in: grants.map((g) => g.vaultId) } },
		data: { keyStale: true },
	});
	const revoked = await tx.orgKeyGrant.deleteMany({ where: { memberId } });
	if (revoked.count > 0) {
		await tx.orgKey.updateMany({ where: { orgId }, data: { stale: true } });
	}
	await tx.membershipKey.deleteMany({ where: { memberId } });
}

/// Removing or leaving, before the plugin deletes the member row: refuses with
/// 409 O-LM under D36 off and 409 O-LK for the only holder of the org key,
/// else revokes everything of the member in one transaction. Done before the
/// delete because the cascade of the member row would take the org key grant
/// without a trace, and in the same transaction as the check so that the next
/// removal sees it.
export async function release(member: MemberRef) {
	const orgId = member.organizationId;
	await prisma.$transaction(async (tx) => {
		const vaultIds = await lastManagerViolations(tx, orgId, {
			excludeMemberId: member.id,
		});
		if (vaultIds.length > 0) {
			throw new HttpError(409, ErrorCodes.ORG_LAST_MANAGER, undefined, {
				vaultIds,
			});
		}
		await assertNotSoleKeyHolder(tx, orgId, member.id);
		await revokeMember(tx, orgId, member.id);
	});
}

/// After the plugin deleted the member: `release` again, for what an open
/// client of theirs created in between. The cascade has taken a new org key
/// grant by then; its audit event still tells that the org key is stale.
export async function releaseAfter(member: MemberRef) {
	const orgId = member.organizationId;
	await prisma.$transaction(async (tx) => {
		await lockOrg(tx, orgId);
		await revokeMember(tx, orgId, member.id);
		// shortcut: any grant ever, not only of the current keyId; enough
		// while there is no rotation, filter by `data.keyId` with 2b.
		const granted = await tx.auditEvent.count({
			where: { orgId, action: 'orgkey.grant', targetId: member.id },
		});
		if (granted > 0) {
			await tx.orgKey.updateMany({
				where: { orgId },
				data: { stale: true },
			});
		}
	});
}

/// After a role change: a demoted owner or admin loses the org key grant (and
/// the org key becomes stale), a promoted member gets an `org_key` request.
export async function roleChanged(
	member: MemberRef & { role: string },
	previousRole: string,
	actorUserId: string | null
) {
	const orgId = member.organizationId;
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		await lockOrg(tx, orgId);
		if (isManager(previousRole) && !isManager(member.role)) {
			const revoked = await tx.orgKeyGrant.deleteMany({
				where: { memberId: member.id },
			});
			if (revoked.count > 0) {
				await tx.orgKey.updateMany({
					where: { orgId },
					data: { stale: true },
				});
				await record(tx, {
					orgId,
					actorUserId,
					action: 'orgkey.revoke',
					targetType: 'member',
					targetId: member.id,
					request,
				});
			}
		}
		if (!isManager(previousRole) && isManager(member.role)) {
			await requestOrgKey(tx, orgId, member.id);
		}
		await record(tx, {
			orgId,
			actorUserId,
			action: 'member.role.update',
			targetType: 'member',
			targetId: member.id,
			data: { from: previousRole, to: member.role },
			request,
		});
	});
}

/// The organisation cannot be deleted while it owns vaults (409 O-VE): the
/// plugin deletes members and invitations before the vault foreign key would
/// stop it.
export async function assertNoVaults(orgId: string) {
	if ((await prisma.vault.count({ where: { ownerOrgId: orgId } })) > 0) {
		throw new HttpError(409, ErrorCodes.ORG_HAS_VAULTS);
	}
}

export async function listMembers(userId: string, orgId: string) {
	const caller = await requireMember(userId, orgId);
	const orgKey = await prisma.orgKey.findUnique({ where: { orgId } });
	const members = await prisma.member.findMany({
		where: { organizationId: orgId },
		include: {
			user: { select: { name: true, email: true } },
			membershipKey: true,
			orgKeyGrants: { where: { keyId: orgKey?.keyId ?? -1 } },
		},
		orderBy: { createdAt: 'asc' },
	});
	return members.map((m) => ({
		memberId: m.id,
		userId: m.userId,
		name: m.user.name,
		email: m.user.email,
		role: m.role,
		joinedAt: m.createdAt,
		key: m.membershipKey && {
			keyId: m.membershipKey.keyId,
			publicKey: toBase64(m.membershipKey.publicKey),
		},
		orgKeyGranted: isManager(caller.role) && m.orgKeyGrants.length > 0,
	}));
}

export async function listInvitations(userId: string, orgId: string) {
	await requireMember(userId, orgId, true);
	const invitations = await prisma.invitation.findMany({
		where: { organizationId: orgId },
		orderBy: { createdAt: 'desc' },
	});
	return invitations.map((i) => ({
		id: i.id,
		email: i.email,
		role: i.role,
		status: i.status,
		expiresAt: i.expiresAt,
		link: invitationLink(i.id),
	}));
}

/// D36. Off deletes the org grants (409 O-LM with `vaultIds` if a vault would
/// be left without a member who manages it), on asks for an org grant on every
/// org vault without one.
export async function setPolicy(
	userId: string,
	orgId: string,
	adminsSeeAllVaults: boolean
) {
	const caller = await requireMember(userId, orgId, true);
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		const vaultIds = await lastManagerViolations(tx, orgId, {
			policyOff: !adminsSeeAllVaults,
		});
		const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
		if (!orgKey) throw new HttpError(409, ErrorCodes.ORG_NO_KEYS);
		if (!adminsSeeAllVaults && vaultIds.length > 0) {
			throw new HttpError(409, ErrorCodes.ORG_LAST_MANAGER, undefined, {
				vaultIds,
			});
		}
		if (adminsSeeAllVaults) {
			await requestVaultOrg(tx, orgId, orgKey.keyId);
		} else {
			// Requests first, as in `release`.
			await tx.keyRequest.deleteMany({
				where: { orgId, kind: 'vault_org' },
			});
			await tx.vaultGrant.deleteMany({
				where: { granteeType: 'org', granteeId: orgId },
			});
		}
		if (orgKey.adminsSeeAllVaults === adminsSeeAllVaults) return;
		await tx.orgKey.update({
			where: { orgId },
			data: { adminsSeeAllVaults },
		});
		await record(tx, {
			orgId,
			actorUserId: caller.userId,
			action: 'org.policy.update',
			targetType: 'org',
			targetId: orgId,
			data: { adminsSeeAllVaults },
			request,
		});
	});
}

/// Newest first, `before` an event id of this organisation.
export async function listAudit(
	userId: string,
	orgId: string,
	before: string | undefined,
	limit: number
) {
	await requireMember(userId, orgId, true);
	const cursor = before
		? await prisma.auditEvent.findFirst({ where: { id: before, orgId } })
		: null;
	if (before && !cursor) {
		throw new HttpError(400, ErrorCodes.INVALID_PAYLOAD, 'unknown before');
	}
	const events = await prisma.auditEvent.findMany({
		where: {
			orgId,
			...(cursor
				? {
						OR: [
							{ createdAt: { lt: cursor.createdAt } },
							{
								createdAt: cursor.createdAt,
								id: { lt: cursor.id },
							},
						],
					}
				: {}),
		},
		orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
		take: limit,
	});
	return events.map((e) => ({
		id: e.id,
		action: e.action,
		actorUserId: e.actorUserId,
		targetType: e.targetType,
		targetId: e.targetId,
		data: e.data,
		ip: e.ip,
		userAgent: e.userAgent,
		createdAt: e.createdAt,
	}));
}

/// What the invitation page shows before anyone is signed in: only for a
/// `pending`, unexpired invitation, otherwise 404 I-IV (it says nothing about
/// why). The invitation id is the secret; nothing else leaves here.
export async function invitationLookup(id: string) {
	const invitation = await prisma.invitation.findUnique({
		where: { id },
		include: {
			organization: { include: { orgKey: true } },
		},
	});
	if (
		!invitation ||
		invitation.status !== 'pending' ||
		invitation.expiresAt <= new Date()
	)
		throw new HttpError(404, ErrorCodes.INVITE_INVALID);
	const key = invitation.organization.orgKey;
	return {
		orgName: invitation.organization.name,
		role: invitation.role,
		email: invitation.email,
		expiresAt: invitation.expiresAt,
		orgKey: key && {
			keyId: key.keyId,
			publicKey: toBase64(key.publicKey),
		},
	};
}
