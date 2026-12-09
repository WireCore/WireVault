import prisma from 'database';
import { authRequest, record } from 'services/AuditService';
import { lastManagerViolations } from 'services/OrgService';
import { lockOrg, requireAccess, type Role } from 'services/VaultService';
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

export async function list(userId: string, vaultId: string) {
	await managedOrgVault(userId, vaultId);
	const grants = await prisma.vaultGrant.findMany({
		where: { vaultId, state: 'active' },
		orderBy: { createdAt: 'asc' },
	});
	const members = await prisma.member.findMany({
		where: { id: { in: grants.map((g) => g.granteeId) } },
		include: { user: { select: { name: true, email: true } } },
	});
	const byId = new Map(members.map((m) => [m.id, m]));
	return grants.map((g) =>
		g.granteeType === 'member'
			? memberDto(g, byId.get(g.granteeId))
			: {
					id: g.id,
					granteeType: g.granteeType,
					role: g.role,
					keyVersion: g.keyVersion,
				}
	);
}

/// The vault key, wrapped to the membership key of `memberId`, for a member
/// of the vault's organisation. The org lock comes first, so that a removal
/// either sees the new grant or is seen here (404 O-NF, 409 M-NK).
export async function create(
	userId: string,
	vaultId: string,
	input: {
		memberId: string;
		role: Role;
		keyVersion: number;
		envelope: string;
	}
) {
	const { orgId, vault } = await managedOrgVault(userId, vaultId);
	if (input.keyVersion !== vault.keyVersion) {
		throw new HttpError(400, ErrorCodes.INVALID_PAYLOAD, 'keyVersion');
	}
	const request = authRequest.getStore();
	return prisma.$transaction(async (tx) => {
		await lockOrg(tx, orgId);
		await managedOrgVault(userId, vaultId, tx);
		const member = await tx.member.findFirst({
			where: { id: input.memberId, organizationId: orgId },
			include: {
				membershipKey: true,
				user: { select: { name: true, email: true } },
			},
		});
		if (!member) throw new HttpError(404, ErrorCodes.ORG_NOT_FOUND);
		if (!member.membershipKey) {
			throw new HttpError(409, ErrorCodes.MEMBER_NO_KEY);
		}
		const exists = () => new HttpError(409, ErrorCodes.GRANT_EXISTS);
		if (
			await tx.vaultGrant.count({
				where: { vaultId, granteeType: 'member', granteeId: member.id },
			})
		) {
			throw exists();
		}
		const grant = await tx.vaultGrant
			.create({
				data: {
					vaultId,
					granteeType: 'member',
					granteeId: member.id,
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
			data: { memberId: member.id, role: input.role },
			request,
		});
		return memberDto(grant, member);
	});
}

/// A member grant of the vault (404 G-NF); org grants follow the policy and
/// are not changed here (400 V-IP).
async function memberGrant(tx: Tx, vaultId: string, grantId: string) {
	const grant = await tx.vaultGrant.findFirst({
		where: { id: grantId, vaultId, state: 'active' },
	});
	if (!grant) throw new HttpError(404, ErrorCodes.GRANT_NOT_FOUND);
	if (grant.granteeType !== 'member') {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			'org grants follow the policy'
		);
	}
	return grant;
}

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
		await managedOrgVault(userId, vaultId, tx);
		const grant = await memberGrant(tx, vaultId, grantId);
		if (grant.role === role) return;
		if (role !== 'manage') assertNotLast(vaultIds);
		await tx.vaultGrant.update({ where: { id: grantId }, data: { role } });
		await record(tx, {
			orgId,
			actorUserId: userId,
			action: 'vault.grant.update',
			targetType: 'vault',
			targetId: vaultId,
			data: { memberId: grant.granteeId, from: grant.role, to: role },
			request,
		});
	});
}

/// The grantee loses the vault at once; its key should then be rotated
/// (`keyStale`, which leaves the revision alone).
export async function revoke(userId: string, vaultId: string, grantId: string) {
	const { orgId } = await managedOrgVault(userId, vaultId);
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		const vaultIds = await lastManagerViolations(tx, orgId, {
			excludeGrantId: grantId,
		});
		await managedOrgVault(userId, vaultId, tx);
		const grant = await memberGrant(tx, vaultId, grantId);
		assertNotLast(vaultIds);
		await tx.vaultGrant.delete({ where: { id: grantId } });
		await tx.vault.update({
			where: { id: vaultId },
			data: { keyStale: true },
		});
		await record(tx, {
			orgId,
			actorUserId: userId,
			action: 'vault.grant.revoke',
			targetType: 'vault',
			targetId: vaultId,
			data: { memberId: grant.granteeId },
			request,
		});
	});
}
