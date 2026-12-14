import prisma from 'database';
import { authRequest, record } from 'services/AuditService';
import { lastManagerViolations } from 'services/OrgService';
import {
	assertNotDataVault,
	exposeVaults,
	lockOrg,
	requireAccess,
	teamGrantee,
	type Role,
} from 'services/VaultService';
import { assertWritable } from 'services/WireCloudPlanService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
import { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/// The grants of an organisation vault, for whoever manages it (by any
/// path). Private vaults take no grants: 400 V-IP. Changes call it again with
/// their transaction after the org lock, so that a caller revoked, demoted or
/// cut off by the policy while waiting for the lock is refused.
async function managedOrgVault(userId: string, vaultId: string, client?: Tx) {
	const access = await requireAccess(userId, vaultId, 'manage', client);
	if (!access.orgId) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			'private vaults take no grants'
		);
	}
	return { ...access, orgId: access.orgId };
}

const memberDto = (
	g: { id: string; granteeId: string; role: string; keyVersion: number },
	m?: { user: { name: string; email: string } }
) => ({
	id: g.id,
	granteeType: 'member',
	memberId: g.granteeId,
	name: m?.user.name,
	email: m?.user.email,
	role: g.role,
	keyVersion: g.keyVersion,
});

const teamDto = (
	g: { id: string; granteeId: string; role: string; keyVersion: number },
	t?: { name: string }
) => ({
	id: g.id,
	granteeType: 'team',
	teamId: g.granteeId,
	teamName: t?.name,
	role: g.role,
	keyVersion: g.keyVersion,
});

export async function list(userId: string, vaultId: string) {
	await managedOrgVault(userId, vaultId);
	const all = await prisma.vaultGrant.findMany({
		where: { vaultId, state: 'active' },
		orderBy: { createdAt: 'asc' },
	});
	// During a rotation a grantee has a grant per version: the newest stands
	// for all (changes apply to every version).
	const grants = all.filter(
		(g) =>
			!all.some(
				(o) =>
					o.granteeType === g.granteeType &&
					o.granteeId === g.granteeId &&
					o.keyVersion > g.keyVersion
			)
	);
	const ids = grants.map((g) => g.granteeId);
	const members = await prisma.member.findMany({
		where: { id: { in: ids } },
		include: { user: { select: { name: true, email: true } } },
	});
	const teams = await prisma.team.findMany({ where: { id: { in: ids } } });
	const byId = new Map(members.map((m) => [m.id, m]));
	const teamById = new Map(teams.map((t) => [t.id, t]));
	return grants.map((g) =>
		g.granteeType === 'member'
			? memberDto(g, byId.get(g.granteeId))
			: g.granteeType === 'team'
				? teamDto(g, teamById.get(g.granteeId))
				: {
						id: g.id,
						granteeType: g.granteeType,
						role: g.role,
						keyVersion: g.keyVersion,
					}
	);
}

/// The vault key, wrapped to the membership key `membershipKeyId` of
/// `memberId` (a member of the vault's organisation, 404 O-NF, 409 M-NK, 409
/// M-VER for another than its current one) or to the team key of
/// `teamId` (a team of that organisation, 404 O-NF, 409 T-NK, 409 RO-ORD
/// while its key is stale). The org lock
/// comes first, so that a removal either sees the new grant or is seen here;
/// `keyVersion` is checked against the vault as read after it. A data vault
/// takes no grant here (403 DV-OP): its team grant comes with its creation.
export async function create(
	userId: string,
	vaultId: string,
	input: {
		memberId?: string;
		membershipKeyId?: number;
		teamId?: string;
		role: Role;
		keyVersion: number;
		envelope: string;
	}
) {
	const { orgId } = await managedOrgVault(userId, vaultId);
	const request = authRequest.getStore();
	return prisma.$transaction(async (tx) => {
		await lockOrg(tx, orgId);
		const { vault } = await managedOrgVault(userId, vaultId, tx);
		await assertWritable(tx, { orgId });
		if (vault.dataFor) throw new HttpError(403, ErrorCodes.DATA_VAULT_OP);
		if (input.keyVersion !== vault.keyVersion) {
			throw new HttpError(400, ErrorCodes.INVALID_PAYLOAD, 'keyVersion');
		}
		const grantee = input.teamId
			? await teamGrantee(tx, orgId, input.teamId)
			: await memberGrantee(
					tx,
					orgId,
					input.memberId ?? '',
					input.membershipKeyId
				);
		if (grantee.type === 'member') {
			assertReadOnly(grantee.member.user.serviceKind, input.role);
		}
		const exists = () => new HttpError(409, ErrorCodes.GRANT_EXISTS);
		if (
			await tx.vaultGrant.count({
				where: {
					vaultId,
					granteeType: grantee.type,
					granteeId: grantee.id,
				},
			})
		) {
			throw exists();
		}
		const grant = await tx.vaultGrant
			.create({
				data: {
					vaultId,
					granteeType: grantee.type,
					granteeId: grantee.id,
					role: input.role,
					keyVersion: input.keyVersion,
					envelope: input.envelope,
				},
			})
			.catch((error: unknown) => {
				if (error instanceof Prisma.PrismaClientKnownRequestError) {
					if (error.code === 'P2002') throw exists();
					// The vault was deleted after the access check.
					if (error.code === 'P2003') {
						throw new HttpError(404, ErrorCodes.VAULT_NOT_FOUND);
					}
				}
				throw error;
			});
		await record(tx, {
			orgId,
			actorUserId: userId,
			action: 'vault.grant',
			targetType: 'vault',
			targetId: vaultId,
			data: { ...granteeData(grant), role: input.role },
			request,
		});
		return grantee.type === 'team'
			? teamDto(grant, grantee.team)
			: memberDto(grant, grantee.member);
	});
}

async function memberGrantee(
	tx: Tx,
	orgId: string,
	memberId: string,
	membershipKeyId?: number
) {
	const member = await tx.member.findFirst({
		where: { id: memberId, organizationId: orgId, dormantAt: null },
		include: {
			membershipKey: true,
			user: { select: { name: true, email: true, serviceKind: true } },
		},
	});
	if (!member) throw new HttpError(404, ErrorCodes.ORG_NOT_FOUND);
	if (!member.membershipKey) {
		throw new HttpError(409, ErrorCodes.MEMBER_NO_KEY);
	}
	// A member list from before a membership rotation names the old key.
	if (membershipKeyId !== member.membershipKey.keyId) {
		throw new HttpError(409, ErrorCodes.MEMBER_KEY_VERSION);
	}
	return { type: 'member', id: member.id, member } as const;
}

/// An automation account reads only: 403 SA-RO for `write` and `manage`.
function assertReadOnly(serviceKind: string | null, role: string) {
	if (serviceKind === 'automation' && role !== 'read') {
		throw new HttpError(403, ErrorCodes.SERVICE_ACCOUNT_READ_ONLY);
	}
}

/// Who a grant is for, in audit data.
const granteeData = (g: { granteeType: string; granteeId: string }) =>
	g.granteeType === 'team'
		? { teamId: g.granteeId }
		: { memberId: g.granteeId };

/// A member or team grant of the vault (404 G-NF); org grants follow the
/// policy and are not changed here (400 V-IP). Changes apply to the
/// grantee's grants of every key version (`ofGrantee`).
async function memberGrant(tx: Tx, vaultId: string, grantId: string) {
	const grant = await tx.vaultGrant.findFirst({
		where: { id: grantId, vaultId, state: 'active' },
	});
	if (!grant) throw new HttpError(404, ErrorCodes.GRANT_NOT_FOUND);
	if (grant.granteeType !== 'member' && grant.granteeType !== 'team') {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			'org grants follow the policy'
		);
	}
	return grant;
}

const ofGrantee = (g: {
	vaultId: string;
	granteeType: string;
	granteeId: string;
}) => ({
	vaultId: g.vaultId,
	granteeType: g.granteeType,
	granteeId: g.granteeId,
});

/// 409 O-LM when the grant is the vault's last manager.
function assertNotLast(vaultIds: string[]) {
	if (vaultIds.length > 0) {
		throw new HttpError(409, ErrorCodes.ORG_LAST_MANAGER, undefined, {
			vaultIds,
		});
	}
}

export async function update(
	userId: string,
	vaultId: string,
	grantId: string,
	role: Role
) {
	const { orgId } = await managedOrgVault(userId, vaultId);
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		// Takes the org lock: first in the transaction.
		const vaultIds = await lastManagerViolations(tx, orgId, {
			excludeGrantId: grantId,
		});
		const { vault } = await managedOrgVault(userId, vaultId, tx);
		await assertWritable(tx, { orgId });
		// The grants of a data vault change only when its members do.
		assertNotDataVault(vault);
		const grant = await memberGrant(tx, vaultId, grantId);
		if (grant.role === role) return;
		if (grant.granteeType === 'member') {
			const member = await tx.member.findUnique({
				where: { id: grant.granteeId },
				select: { user: { select: { serviceKind: true } } },
			});
			assertReadOnly(member?.user.serviceKind ?? null, role);
		}
		if (role !== 'manage') assertNotLast(vaultIds);
		await tx.vaultGrant.updateMany({
			where: ofGrantee(grant),
			data: { role },
		});
		await record(tx, {
			orgId,
			actorUserId: userId,
			action: 'vault.grant.update',
			targetType: 'vault',
			targetId: vaultId,
			data: { ...granteeData(grant), from: grant.role, to: role },
			request,
		});
	});
}

/// The grantee loses the vault at once; its key should then be rotated
/// (`keyStale` and `exposedAt`, which leave the revision alone).
export async function revoke(userId: string, vaultId: string, grantId: string) {
	const { orgId } = await managedOrgVault(userId, vaultId);
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		const vaultIds = await lastManagerViolations(tx, orgId, {
			excludeGrantId: grantId,
		});
		const { vault } = await managedOrgVault(userId, vaultId, tx);
		await assertWritable(tx, { orgId });
		// The grants of a data vault change only when its members do.
		assertNotDataVault(vault);
		const grant = await memberGrant(tx, vaultId, grantId);
		assertNotLast(vaultIds);
		await tx.vaultGrant.deleteMany({ where: ofGrantee(grant) });
		await exposeVaults(tx, { id: vaultId });
		await record(tx, {
			orgId,
			actorUserId: userId,
			action: 'vault.grant.revoke',
			targetType: 'vault',
			targetId: vaultId,
			data: granteeData(grant),
			request,
		});
	});
}
