import prisma from 'database';
import { PUBLIC_URL } from 'globals';
import { authRequest, record } from 'services/AuditService';
import { requestTeamOrg } from 'services/TeamKeyService';
import {
	addMember,
	DORMANT_WRAP,
	assertNotSoleTeamKeyHolder,
	dropUnheldKeys,
	heldOnlyByOrg,
	leaveTeams,
	wrapsOutsideTeams,
} from 'services/TeamService';
import { deleteBlobs, dropVaultAttachments } from 'services/AttachmentService';
import { memberGrants, userGrants } from 'services/ItemGrantService';
import { exposeItems, exposeVaults, lockOrg } from 'services/VaultService';
import { assertNotExpired } from 'services/WireCloudPlanService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError, toBase64 } from 'utils/http';
import type { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;
type MemberRef = { id: string; organizationId: string; userId: string };

/// Owners and admins hold the org key and manage the organisation. A role is
/// always exactly one of `owner`, `admin` and `member` (see `lib/auth.ts`).
export const isManager = (role: string) => role === 'owner' || role === 'admin';

export const invitationLink = (id: string) =>
	`${(PUBLIC_URL ?? '').replace(/\/+$/, '')}/invite/org/${id}`;

/// The caller's membership: 404 O-NF for everyone who is not a member (it
/// tells nothing about the organisation), a dormant member included, 403
/// WC-END once WireCloud's read-only time has run out, 403 A-NATR for a
/// plain member where `managersOnly`.
export async function requireMember(
	userId: string,
	orgId: string,
	managersOnly = false,
	client: Tx = prisma
) {
	const member = await client.member.findUnique({
		where: { organizationId_userId: { organizationId: orgId, userId } },
	});
	if (!member || member.dormantAt) {
		throw new HttpError(404, ErrorCodes.ORG_NOT_FOUND);
	}
	await assertNotExpired(client, orgId);
	if (managersOnly && !isManager(member.role)) {
		throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
	}
	return member;
}

/// The org vaults that would be left without anyone who manages them: no
/// active member grant `manage` (not counting the grants of `excludeMemberId`
/// and the grant `excludeGrantId`), no team grant `manage` of a team with a
/// holder of its current key (a member wrap, not counting `excludeMemberId`'s,
/// or the org wrap while D36 is on) and, while D36 is on (unless `policyOff`),
/// no org grant either. A vault whose org grant is still a pending `vault_org`
/// request counts as without one. With an exclusion only vaults the excluded
/// grants manage (directly or through a team that loses its last holder) are
/// reported. Data vaults never count: their all-members team grant keeps them
/// shared, and a hidden vault must not block a leave or removal. Locks the
/// org key row first, so that two changes cannot each
/// leave the other as last manager; call it at the start of the transaction
/// that makes the change.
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
	// An excluded grant stands for its grantee's grants of every key version
	// of the vault (a rotation keeps two).
	const grant =
		opts.excludeGrantId &&
		((await tx.vaultGrant.findUnique({
			where: { id: opts.excludeGrantId },
			select: { vaultId: true, granteeType: true, granteeId: true },
		})) ?? { id: opts.excludeGrantId });
	const exclude = [
		...(opts.excludeMemberId ? [{ granteeId: opts.excludeMemberId }] : []),
		...(grant ? [grant] : []),
	];
	// A dormant member manages nothing.
	const dormant = (
		await tx.member.findMany({
			where: { organizationId: orgId, dormantAt: { not: null } },
			select: { id: true },
		})
	).map((m) => m.id);
	const teamKeys = await tx.teamKey.findMany({
		where: { team: { organizationId: orgId, dormantAt: null } },
		include: { team: { select: { keyGrants: true } } },
	});
	const heldTeams = (without?: string) =>
		teamKeys
			.filter((k) =>
				k.team.keyGrants.some(
					(g) =>
						g.keyId === k.keyId &&
						(g.granteeType === 'org'
							? policyOn
							: g.granteeType === 'member' &&
								g.granteeId !== without)
				)
			)
			.map((k) => k.teamId);
	const held = heldTeams(opts.excludeMemberId);
	const heldBefore = heldTeams();
	const lostTeams = heldBefore.filter((id) => !held.includes(id));
	const vaults = await tx.vault.findMany({
		where: {
			ownerOrgId: orgId,
			dataFor: null,
			AND: [
				{
					grants: {
						none: {
							granteeType: 'member',
							role: 'manage',
							state: 'active',
							...(dormant.length > 0 && {
								granteeId: { notIn: dormant },
							}),
							...(exclude.length > 0 ? { NOT: exclude } : {}),
						},
					},
				},
				{
					grants: {
						none: {
							granteeType: 'team',
							granteeId: { in: held },
							role: 'manage',
							state: 'active',
							...(grant ? { NOT: grant } : {}),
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
										role: 'manage',
										state: 'active',
										OR: [
											{
												granteeType: 'member',
												OR: exclude,
											},
											{
												granteeType: 'team',
												granteeId: { in: heldBefore },
												OR: [
													...exclude,
													{
														granteeId: {
															in: lostTeams,
														},
													},
												],
											},
										],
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

/// Runs `change` and refuses it with 409 O-LM and `vaultIds` if it leaves
/// vaults without a manager that had one (a team losing the last holder of
/// its key, for example). Call it under the org lock; the error rolls the
/// transaction back.
export async function keepingManagers<T>(
	tx: Tx,
	orgId: string,
	change: () => Promise<T>
) {
	const before = new Set(await lastManagerViolations(tx, orgId));
	const result = await change();
	const vaultIds = (await lastManagerViolations(tx, orgId)).filter(
		(id) => !before.has(id)
	);
	if (vaultIds.length > 0) {
		throw new HttpError(409, ErrorCodes.ORG_LAST_MANAGER, undefined, {
			vaultIds,
		});
	}
	return result;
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
			dormantAt: null,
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
export async function requestVaultOrg(tx: Tx, orgId: string, keyId: number) {
	const vaults = await tx.vault.findMany({
		where: {
			ownerOrgId: orgId,
			// A data vault never takes an org grant.
			dataFor: null,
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

/// The organisation comes from WireCloud (has an `ExternalRef`): only there
/// can memberships and wraps be dormant.
export const managed = async (orgId: string) =>
	(await prisma.externalRef.count({
		where: { entityType: 'org', localId: orgId },
	})) > 0;

/// Who may use an org key grant: an owner or admin who is not dormant (a
/// WireCloud demotion or revocation keeps the grant, see
/// `WireCloudSyncService`).
export const activeManager = {
	dormantAt: null,
	role: { in: ['owner', 'admin'] },
};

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
		// Not by role: a demotion is checked again after the plugin wrote it.
		where: { orgId, keyId: orgKey.keyId, member: { dormantAt: null } },
		select: { memberId: true },
	});
	if (holders.length !== 1 || holders[0].memberId !== memberId) return;
	const others = await tx.member.count({
		where: {
			organizationId: orgId,
			id: { not: memberId },
			dormantAt: null,
		},
	});
	if (others > 0) throw new HttpError(409, ErrorCodes.ORG_LAST_KEY_HOLDER);
}

/// Someone who held the org key lost it: the org key is stale, and so is
/// every team key with an org wrap, while D36 is on every org vault with an
/// org grant and every membership key ever wrapped to an org key (whatever
/// the policy now: the holder could open the wrap while it existed).
export async function orgKeyLost(tx: Tx, orgId: string) {
	const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
	if (!orgKey) return;
	await tx.orgKey.update({ where: { orgId }, data: { stale: true } });
	await tx.membershipKey.updateMany({
		where: { orgId, recoveryOrgKeyId: { not: null } },
		data: { stale: true },
	});
	await tx.teamKey.updateMany({
		where: {
			team: {
				organizationId: orgId,
				keyGrants: { some: { granteeType: 'org', granteeId: orgId } },
			},
		},
		data: { stale: true },
	});
	if (orgKey.adminsSeeAllVaults) {
		await exposeVaults(tx, {
			ownerOrgId: orgId,
			grants: { some: { granteeType: 'org', granteeId: orgId } },
		});
	}
}

/// An owner or admin left the organisation or was demoted (whether or not
/// they held the org key): the automation tokens they made end (they saw
/// the secrets), and the account keys they could open count as exposed:
/// those they created and, with `heldOrgKey`, every one with an org wrap.
/// Managers then mint new tokens or recreate the accounts.
export async function managerLeft(
	tx: Tx,
	member: MemberRef,
	heldOrgKey: boolean
) {
	const { organizationId: orgId, userId } = member;
	const automation = { serviceOrgId: orgId, serviceKind: 'automation' };
	const tokens = await tx.serviceToken.findMany({
		where: {
			createdById: userId,
			kind: 'token',
			revokedAt: null,
			user: automation,
		},
		select: { id: true, userId: true },
	});
	if (tokens.length > 0) {
		const ids = tokens.map((t) => t.id);
		await tx.serviceToken.updateMany({
			where: { id: { in: ids } },
			data: { revokedAt: new Date() },
		});
		await tx.session.deleteMany({ where: { serviceTokenId: { in: ids } } });
		for (const t of tokens) {
			await record(tx, {
				orgId,
				actorUserId: null,
				action: 'service_account.token.revoke',
				targetType: 'user',
				targetId: t.userId,
				data: { tokenId: t.id, reason: 'creator-left' },
			});
		}
	}
	await tx.userKeys.updateMany({
		where: {
			keyExposedAt: null,
			user: automation,
			OR: [
				{ createdById: userId },
				...(heldOrgKey ? [{ orgWrap: { not: null } }] : []),
			],
		},
		data: { keyExposedAt: new Date() },
	});
}

/// 409 T-LK if the member is the last holder of any team key of the
/// organisation, team member or not.
async function assertNoSoleTeamKey(tx: Tx, member: MemberRef) {
	const teams = await tx.team.findMany({
		where: { organizationId: member.organizationId },
		select: { id: true },
	});
	for (const { id } of teams) {
		await assertNotSoleTeamKeyHolder(tx, id, member);
	}
}

/// Deletes the member's requests (key and recovery), vault grants, team
/// memberships and wraps (dormant ones too), org key grant and membership
/// key, and marks what they could read as stale.
async function revokeMember(tx: Tx, member: MemberRef) {
	const { id: memberId, organizationId: orgId } = member;
	// Requests first: a fulfilment holding the lock on one commits
	// before the grants below are read.
	await tx.keyRequest.deleteMany({
		where: { orgId, kind: 'org_key', memberId },
	});
	await tx.recoveryRequest.deleteMany({ where: { memberId } });
	const grants = await tx.$queryRaw<{ vaultId: string }[]>`
		SELECT vaultId FROM VaultGrant
		WHERE granteeType = 'member' AND granteeId = ${memberId} FOR UPDATE`;
	await tx.vaultGrant.deleteMany({
		where: { granteeType: 'member', granteeId: memberId },
	});
	await exposeVaults(tx, { id: { in: grants.map((g) => g.vaultId) } });
	// Item grants to the member, those they wrapped in the org and those of
	// their account key (the people they share an org with may change): the
	// items get new keys, without the grants that no longer count.
	await exposeItems(tx, {
		OR: [memberGrants(member), userGrants(member.userId)],
	});
	await tx.itemGrant.deleteMany({
		where: { granteeType: 'member', granteeId: memberId },
	});
	const teams = await tx.team.findMany({
		where: { organizationId: orgId },
		select: { id: true },
	});
	await leaveTeams(
		tx,
		member,
		teams.map((t) => t.id)
	);
	// Dormant wraps (WireCloud) wait for a return that cannot come now; a
	// team key only they held goes as in `leaveTeams`.
	const dormant = await tx.teamKeyGrant.findMany({
		where: { granteeType: DORMANT_WRAP, granteeId: memberId },
		select: { teamId: true },
		distinct: ['teamId'],
	});
	if (dormant.length > 0) {
		await tx.teamKeyGrant.deleteMany({
			where: { granteeType: DORMANT_WRAP, granteeId: memberId },
		});
		await dropUnheldKeys(
			tx,
			orgId,
			dormant.map((d) => d.teamId)
		);
	}
	const revoked = await tx.orgKeyGrant.deleteMany({ where: { memberId } });
	if (revoked.count > 0) await orgKeyLost(tx, orgId);
	// Gone already when `releaseAfter` runs: `release` did this before.
	const row = await tx.member.findUnique({ where: { id: memberId } });
	if (row && isManager(row.role)) {
		await managerLeft(tx, member, revoked.count > 0);
	}
	await tx.membershipKey.deleteMany({ where: { memberId } });
}

/// Removing or leaving, before the plugin deletes the member row: refuses with
/// 409 O-LM under D36 off, 409 O-LK for the only holder of the org key and
/// 409 T-LK for the only holder of a team key, else revokes everything of the
/// member in one transaction. Done before the delete because the cascade of
/// the member row would take the org key grant without a trace, and in the
/// same transaction as the check so that the next removal sees it.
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
		await assertNoSoleTeamKey(tx, member);
		await revokeMember(tx, member);
	});
}

/// After the plugin deleted the member: `release` again, for what an open
/// client of theirs created in between. The cascade has taken a new org key
/// grant by then; its audit event still tells that the org key is stale.
/// `audit` (`member.remove` or `member.leave`) is written even if this fails:
/// the member is gone either way.
export async function releaseAfter(
	member: MemberRef,
	audit?: {
		action: 'member.remove' | 'member.leave';
		actorUserId: string | null;
	}
) {
	try {
		await releaseRest(member);
	} finally {
		if (audit) {
			await record(prisma, {
				orgId: member.organizationId,
				actorUserId: audit.actorUserId,
				action: audit.action,
				targetType: 'member',
				targetId: member.id,
				request: authRequest.getStore(),
			});
		}
	}
}

async function releaseRest(member: MemberRef) {
	const orgId = member.organizationId;
	await prisma.$transaction(async (tx) => {
		await lockOrg(tx, orgId);
		await revokeMember(tx, member);
		const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
		const granted =
			orgKey &&
			(await tx.auditEvent.count({
				where: {
					orgId,
					action: 'orgkey.grant',
					targetId: member.id,
					data: { path: '$.keyId', equals: orgKey.keyId },
				},
			}));
		if (granted) await orgKeyLost(tx, orgId);
	});
}

/// After the plugin added the member: `join` under the org lock.
export async function joined(member: MemberRef, actorUserId: string) {
	await prisma.$transaction(async (tx) => {
		await lockOrg(tx, member.organizationId);
		await join(tx, member, actorUserId);
	});
}

/// A new (or woken) member: into the all-members team, in the transaction of
/// its audit event (with `data`). Never the provisioner: it gets only the
/// teams an admin adds it to. Call it under the org lock.
export async function join(
	tx: Tx,
	member: MemberRef,
	actorUserId: string | null,
	data?: Record<string, unknown>
) {
	const orgId = member.organizationId;
	const all = await tx.team.findFirst({
		where: { organizationId: orgId, kind: 'all' },
	});
	const service = await tx.user.count({
		where: { id: member.userId, serviceOrgId: { not: null } },
	});
	if (all && !service) await addMember(tx, all, member, actorUserId, data);
	await record(tx, {
		orgId,
		actorUserId,
		action: 'member.join',
		targetType: 'member',
		targetId: member.id,
		data,
		request: authRequest.getStore(),
	});
}

/// Before a demotion: 409 T-LK if the member holds the only wrap of a team
/// they are not in (the after hook drops those wraps).
export async function assertDemotionKeepsTeamKeys(member: MemberRef) {
	for (const teamId of await wrapsOutsideTeams(prisma, member)) {
		await assertNotSoleTeamKeyHolder(prisma, teamId, member);
	}
}

/// A demoted owner or admin loses the org key grant (the org key becomes
/// stale) and the wraps of teams they are not in.
async function demote(tx: Tx, member: MemberRef, actorUserId: string | null) {
	const orgId = member.organizationId;
	const revoked = await tx.orgKeyGrant.deleteMany({
		where: { memberId: member.id },
	});
	await managerLeft(tx, member, revoked.count > 0);
	if (revoked.count > 0) {
		await orgKeyLost(tx, orgId);
		await record(tx, {
			orgId,
			actorUserId,
			action: 'orgkey.revoke',
			targetType: 'member',
			targetId: member.id,
			request: authRequest.getStore(),
		});
	}
	await leaveTeams(tx, member, await wrapsOutsideTeams(tx, member));
}

/// The O-LK and T-LK refusals of a demotion, or null.
async function demotionRefusal(tx: Tx, member: MemberRef) {
	try {
		await assertNotSoleKeyHolder(tx, member.organizationId, member.id);
		for (const teamId of await wrapsOutsideTeams(tx, member)) {
			await assertNotSoleTeamKeyHolder(tx, teamId, member);
		}
		return null;
	} catch (error) {
		if (error instanceof HttpError && error.status === 409) return error;
		throw error;
	}
}

/// After a role change: a demoted owner or admin loses the org key grant (and
/// the org key becomes stale) and the wraps of teams they are not in (those
/// team keys become stale), a promoted member gets an `org_key` request.
/// The before hook refuses a demotion of the last key holder, but two
/// demotions can pass it together: under the org lock the check runs again,
/// and a demotion that would now take the last holder of the org key (O-LK)
/// or of a team key (T-LK), or leave a vault without a manager because a
/// dropped wrap was a team's last (O-LM), is undone and reverted to
/// `previousRole` (audit `member.role.revert`) and answered with that 409.
export async function roleChanged(
	member: MemberRef & { role: string },
	previousRole: string,
	actorUserId: string | null
) {
	const orgId = member.organizationId;
	const request = authRequest.getStore();
	const refused = await prisma.$transaction(async (tx) => {
		await lockOrg(tx, orgId);
		const demoted = isManager(previousRole) && !isManager(member.role);
		let refusal = demoted ? await demotionRefusal(tx, member) : null;
		if (demoted && !refusal) {
			await tx.$executeRaw`SAVEPOINT demotion`;
			refusal = await keepingManagers(tx, orgId, () =>
				demote(tx, member, actorUserId)
			).then(
				() => null,
				async (error: unknown) => {
					if (
						!(error instanceof HttpError) ||
						error.code !== ErrorCodes.ORG_LAST_MANAGER
					) {
						throw error;
					}
					await tx.$executeRaw`ROLLBACK TO SAVEPOINT demotion`;
					return error;
				}
			);
		}
		if (refusal) {
			await tx.member.update({
				where: { id: member.id },
				data: { role: previousRole },
			});
			await record(tx, {
				orgId,
				actorUserId,
				action: 'member.role.revert',
				targetType: 'member',
				targetId: member.id,
				data: { from: member.role, to: previousRole },
				request,
			});
			return refusal;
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
		return null;
	});
	if (refused) throw refused;
}

/// The organisation cannot be deleted while it owns vaults other than its
/// data vault (409 O-VE): the plugin deletes members and invitations before
/// the vault foreign key would stop it. The data vault goes first, with the
/// files of its attachments and the org's storage usage.
export async function prepareOrgDelete(orgId: string) {
	if (
		(await prisma.vault.count({
			where: { ownerOrgId: orgId, dataFor: null },
		})) > 0
	) {
		throw new HttpError(409, ErrorCodes.ORG_HAS_VAULTS);
	}
	// Not in one transaction with the plugin's delete: if that fails now, the
	// data vault is gone already (accepted; the foreign key is Restrict).
	const blobIds = await prisma.$transaction(async (tx) => {
		const vaults = await tx.$queryRaw<
			{
				id: string;
				ownerUserId: string | null;
				ownerOrgId: string | null;
			}[]
		>`SELECT id, ownerUserId, ownerOrgId FROM Vault WHERE dataFor = ${orgId} FOR UPDATE`;
		const dropped = [];
		for (const vault of vaults) {
			dropped.push(...(await dropVaultAttachments(tx, vault)));
		}
		await tx.vault.deleteMany({ where: { dataFor: orgId } });
		// The plugin deletes the members without `revokeMember`: items of
		// private vaults shared through this org get new keys (as there).
		const members = await tx.member.findMany({
			where: { organizationId: orgId },
			select: { userId: true },
		});
		if (members.length) {
			await exposeItems(tx, {
				OR: members.map((m) => userGrants(m.userId)),
			});
		}
		await tx.storageUsage.deleteMany({
			where: { ownerType: 'org', ownerId: orgId },
		});
		return dropped;
	});
	await deleteBlobs(blobIds);
}

export async function listMembers(userId: string, orgId: string) {
	const caller = await requireMember(userId, orgId);
	const orgKey = await prisma.orgKey.findUnique({ where: { orgId } });
	const members = await prisma.member.findMany({
		where: { organizationId: orgId, dormantAt: null },
		include: {
			user: {
				select: {
					name: true,
					email: true,
					serviceOrgId: true,
					serviceKind: true,
				},
			},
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
		// A service account: the provisioner or an automation account.
		service: m.user.serviceOrgId !== null,
		serviceKind: m.user.serviceKind,
		joinedAt: m.createdAt,
		key: m.membershipKey && {
			keyId: m.membershipKey.keyId,
			publicKey: toBase64(m.membershipKey.publicKey),
			stale: m.membershipKey.stale,
		},
		orgKeyGranted: isManager(caller.role) && m.orgKeyGrants.length > 0,
		// Recoverable: a recovery wrap to the current org key.
		recovery:
			isManager(caller.role) &&
			m.membershipKey?.recoveryWrap != null &&
			m.membershipKey.recoveryOrgKeyId === orgKey?.keyId,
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

/// D36, account recovery and `exportAllowed` (client-side only), each only if given. D36 off deletes the org
/// grants and the org wraps of team keys (409 O-LM with `vaultIds` if a vault
/// would be left without a member who manages it, 409 T-LK with `teamIds` if
/// a team key would be left without a holder), on asks for an org grant on
/// every org vault and an org wrap of every team key without one. Recovery
/// needs D36 (409 RC-D36); off deletes every recovery wrap (the org key ids
/// stay, see `orgKeyLost`) and every open recovery request.
export async function setPolicy(
	userId: string,
	orgId: string,
	input: {
		adminsSeeAllVaults?: boolean;
		recoveryEnabled?: boolean;
		exportAllowed?: boolean;
	}
) {
	const caller = await requireMember(userId, orgId, true);
	const request = authRequest.getStore();
	const { adminsSeeAllVaults } = input;
	await prisma.$transaction(async (tx) => {
		const vaultIds = await lastManagerViolations(tx, orgId, {
			policyOff: adminsSeeAllVaults === false,
		});
		const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
		if (!orgKey) throw new HttpError(409, ErrorCodes.ORG_NO_KEYS);
		const next = {
			adminsSeeAllVaults: adminsSeeAllVaults ?? orgKey.adminsSeeAllVaults,
			recoveryEnabled: input.recoveryEnabled ?? orgKey.recoveryEnabled,
			exportAllowed: input.exportAllowed ?? orgKey.exportAllowed,
		};
		if (next.recoveryEnabled && !next.adminsSeeAllVaults) {
			throw new HttpError(409, ErrorCodes.RECOVERY_NEEDS_D36);
		}
		if (adminsSeeAllVaults === false && vaultIds.length > 0) {
			throw new HttpError(409, ErrorCodes.ORG_LAST_MANAGER, undefined, {
				vaultIds,
			});
		}
		// Without the org wrap nobody could open these team keys any more.
		const teamIds =
			adminsSeeAllVaults === false && orgKey.adminsSeeAllVaults
				? await heldOnlyByOrg(tx, orgId)
				: [];
		if (teamIds.length > 0) {
			throw new HttpError(
				409,
				ErrorCodes.TEAM_LAST_KEY_HOLDER,
				undefined,
				{
					teamIds,
				}
			);
		}
		if (adminsSeeAllVaults === true) {
			await requestVaultOrg(tx, orgId, orgKey.keyId);
			await requestTeamOrg(tx, orgId);
		} else if (adminsSeeAllVaults === false) {
			// Requests first, as in `release`.
			await tx.keyRequest.deleteMany({
				where: { orgId, kind: { in: ['vault_org', 'team_org'] } },
			});
			await tx.teamKeyGrant.deleteMany({
				where: { granteeType: 'org', granteeId: orgId },
			});
			await tx.vaultGrant.deleteMany({
				where: { granteeType: 'org', granteeId: orgId },
			});
			// A team without members held only by the org wrap is lost.
			await dropUnheldKeys(tx, orgId);
		}
		if (input.recoveryEnabled === false) {
			await tx.recoveryRequest.deleteMany({ where: { orgId } });
			await tx.membershipKey.updateMany({
				where: { orgId, recoveryWrap: { not: null } },
				data: { recoveryWrap: null },
			});
		}
		const data = Object.fromEntries(
			Object.entries(next).filter(
				([field, value]) => orgKey[field as keyof typeof next] !== value
			)
		);
		if (Object.keys(data).length === 0) return;
		await tx.orgKey.update({ where: { orgId }, data });
		await record(tx, {
			orgId,
			actorUserId: caller.userId,
			action: 'org.policy.update',
			targetType: 'org',
			targetId: orgId,
			data,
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
