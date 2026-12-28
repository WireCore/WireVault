import prisma from 'database';
import { deleteBlobs, dropVaultAttachments } from 'services/AttachmentService';
import { authRequest, record } from 'services/AuditService';
import { lockProvenKey, lockUserKey } from 'services/KeyService';
import { isManager, requireMember } from 'services/OrgService';
import { assertOrgKeyId } from 'services/TeamKeyService';
import {
	assertLimit,
	assertWritable,
	notExpired,
	scopeOf,
} from 'services/WireCloudPlanService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
import { vaultDto } from 'utils/dto';
import { conflict } from 'utils/revision';
import {
	Prisma,
	type Vault,
	type VaultGrant,
} from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

export type Role = 'read' | 'write' | 'manage';
export type Via = 'user' | 'member' | 'team' | 'org';
const RANKS: Record<Role, number> = { read: 1, write: 2, manage: 3 };
// A Map, so that a role string from the database never hits the prototype.
const RANK = new Map(Object.entries(RANKS) as [Role, number][]);
const rank = (role: string) => RANK.get(role as Role) ?? 0;
// On equal rank and key version the caller's own grant wins over a member
// grant, that over a team grant, and that over the org grant.
const VIA: Via[] = ['user', 'member', 'team', 'org'];

const notFound = () => new HttpError(404, ErrorCodes.VAULT_NOT_FOUND);

/// A vault without its folder tree, which only a few places need.
export type VaultRow = Omit<Vault, 'folders'>;

export type Access = {
	role: string;
	grant: VaultGrant;
	via: Via;
	orgId: string | null;
	vault: VaultRow;
	/// While the vault rotates: the same path's grant to the old version.
	fromGrant: VaultGrant | null;
};

/// For every vault `userId` reaches (only `vaultId`, if given) the best of
/// the paths: their own grant (`user`), a grant to one of their memberships
/// (`member`), a grant to a team they are in and hold the current team key of
/// through their own wrap (`team`) or, for an owner or admin who holds the
/// current org key while D36 is on, the organisation's grant (`org`). Best is
/// the highest rank, then the newest key, then the order of `VIA`. A
/// membership whose WireCloud read-only time has run out counts as dormant.
async function reachable(
	userId: string,
	vaultId?: string,
	client: Tx = prisma
) {
	const members = await client.member.findMany({
		where: { userId, dormantAt: null, ...notExpired() },
		include: {
			organization: { select: { orgKey: true } },
			orgKeyGrants: true,
		},
	});
	const viaOrg = members
		.filter((m) => {
			const key = m.organization.orgKey;
			return (
				isManager(m.role) &&
				key?.adminsSeeAllVaults &&
				m.orgKeyGrants.some((g) => g.keyId === key.keyId)
			);
		})
		.map((m) => m.organizationId);
	const memberIds = members.map((m) => m.id);
	const teams = memberIds.length
		? await client.team.findMany({
				where: {
					organizationId: {
						in: members.map((m) => m.organizationId),
					},
					dormantAt: null,
					members: { some: { userId } },
				},
				include: {
					key: true,
					keyGrants: {
						where: {
							granteeType: 'member',
							granteeId: { in: memberIds },
						},
					},
				},
			})
		: [];
	const viaTeam = teams.filter((t) =>
		t.keyGrants.some(
			(g) =>
				g.keyId === t.key?.keyId &&
				members.some(
					(m) =>
						m.id === g.granteeId &&
						m.organizationId === t.organizationId
				)
		)
	);
	// The organisation a member grant (by member id), a team grant (by team
	// id) or an org grant (by org id) must belong to.
	const orgOf = new Map([
		...members.map((m) => [m.id, m.organizationId] as const),
		...viaTeam.map((t) => [t.id, t.organizationId] as const),
		...viaOrg.map((id) => [id, id] as const),
	]);
	const grants = await client.vaultGrant.findMany({
		where: {
			state: 'active',
			...(vaultId && { vaultId }),
			OR: [
				{ granteeType: 'user', granteeId: userId },
				{ granteeType: 'member', granteeId: { in: memberIds } },
				{
					granteeType: 'team',
					granteeId: { in: viaTeam.map((t) => t.id) },
				},
				{ granteeType: 'org', granteeId: { in: viaOrg } },
			],
		},
		include: { vault: { omit: { folders: true } } },
	});
	const usable = grants.filter((g) =>
		g.granteeType === 'user'
			? g.vault.ownerOrgId === null
			: g.vault.ownerOrgId === orgOf.get(g.granteeId)
	);
	usable.sort(
		(a, b) =>
			rank(b.role) - rank(a.role) ||
			b.keyVersion - a.keyVersion ||
			VIA.indexOf(a.granteeType as Via) -
				VIA.indexOf(b.granteeType as Via)
	);
	const best = new Map<string, Access>();
	for (const g of usable) {
		if (best.has(g.vaultId)) continue;
		const from = g.vault.rotatingTo === null ? 0 : g.vault.rotatingTo - 1;
		best.set(g.vaultId, {
			role: g.role,
			grant: g,
			via: g.granteeType as Via,
			orgId: g.vault.ownerOrgId,
			vault: g.vault,
			fromGrant:
				usable.find(
					(o) =>
						o.vaultId === g.vaultId &&
						o.granteeType === g.granteeType &&
						o.granteeId === g.granteeId &&
						o.keyVersion === from
				) ?? null,
		});
	}
	return [...best.values()];
}

/// The caller's best path to the vault, or 404 VA-NF without one (so nothing
/// leaks about whether the vault exists), or 403 when its role is too weak
/// for `need` (unknown roles fail closed). Inside a transaction pass its
/// client, after `lockOrg`, so that what committed while waiting counts.
export async function requireAccess(
	userId: string,
	vaultId: string,
	need: Role,
	client: Tx = prisma
): Promise<Access> {
	const [access] = await reachable(userId, vaultId, client);
	if (!access) throw notFound();
	if (rank(access.role) < (RANK.get(need) ?? Infinity)) {
		throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
	}
	return access;
}

/// 403 DV-OP: not on a data vault.
export function assertNotDataVault(vault: { dataFor: string | null }) {
	if (vault.dataFor) {
		throw new HttpError(403, ErrorCodes.DATA_VAULT_OP);
	}
}

/// Only owners and admins write the items of an org data vault (403 DV-ROLE),
/// whatever their grant. Pass the transaction after the org lock.
export async function assertDataWriter(
	userId: string,
	access: Pick<Access, 'vault' | 'orgId'>,
	client: Tx = prisma
) {
	if (!access.vault.dataFor || !access.orgId) return;
	await requireDataManager(userId, access.orgId, client);
}

/// An owner or admin of the org (404 O-NF for others, 403 DV-ROLE for a
/// member): who creates, writes and rotates its data vault.
async function requireDataManager(
	userId: string,
	orgId: string,
	client: Tx = prisma
) {
	const member = await requireMember(userId, orgId, false, client);
	if (!isManager(member.role)) {
		throw new HttpError(403, ErrorCodes.DATA_VAULT_ROLE);
	}
	return member;
}

/// The org lock: the organisation's OrgKey row, as in `lastManagerViolations`.
/// Policy changes, removals and grant changes wait for each other on it;
/// take it first in the transaction. Undefined while the org has no keys.
export async function lockOrg(tx: Tx, orgId: string) {
	const [row] = await tx.$queryRaw<
		{ adminsSeeAllVaults: unknown; keyId: number }[]
	>`
		SELECT adminsSeeAllVaults, keyId FROM OrgKey WHERE orgId = ${orgId} FOR UPDATE`;
	return row;
}

/// Someone lost access to `where`: the vaults need a new key, and from now on
/// they count as exposed (`exposedAt` keeps the first time since the last
/// completed rotation).
export async function exposeVaults(tx: Tx, where: Prisma.VaultWhereInput) {
	await tx.vault.updateMany({
		where: {
			AND: [
				where,
				{
					OR: [
						{ exposedAt: null },
						{ exposedAt: { lt: prisma.vault.fields.rotatedAt } },
					],
				},
			],
		},
		data: { exposedAt: new Date() },
	});
	await tx.vault.updateMany({ where, data: { keyStale: true } });
}

/// Someone lost access to items through their item grants matching `where`
/// (or a key such a grant is wrapped to or from changed): those items need
/// a new item key (`keyStale`), rotated item by item.
export async function exposeItems(tx: Tx, where: Prisma.ItemGrantWhereInput) {
	await tx.item.updateMany({
		where: { grants: { some: where } },
		data: { keyStale: true },
	});
}

/// For an org vault: the org lock, then `need` checked again with `tx`. A
/// caller revoked while this request waited is refused here. The access as
/// it is now (for a private vault the one given).
export async function recheckLocked(
	tx: Tx,
	userId: string,
	access: Access,
	need: Role
) {
	if (!access.orgId) return access;
	await lockOrg(tx, access.orgId);
	return requireAccess(userId, access.vault.id, need, tx);
}

/// The live grants of one grantee across vaults, at each vault's key version
/// and, while it rotates, the old one: what a new org or team key must
/// re-wrap.
export async function liveGrants(
	tx: Tx,
	granteeType: 'org' | 'team',
	granteeId: string
) {
	const grants = await tx.vaultGrant.findMany({
		where: { granteeType, granteeId, state: 'active' },
		select: {
			vaultId: true,
			keyVersion: true,
			vault: { select: { keyVersion: true, rotatingTo: true } },
		},
		orderBy: [{ vaultId: 'asc' }, { keyVersion: 'asc' }],
	});
	return grants
		.filter(
			(g) =>
				g.keyVersion === g.vault.keyVersion ||
				(g.vault.rotatingTo !== null &&
					g.keyVersion === g.vault.keyVersion - 1)
		)
		.map((g) => ({ id: g.vaultId, keyVersion: g.keyVersion }));
}

/// The passwords to change after someone lost access are dealt with
/// (`manage`): the vault no longer counts as exposed.
export async function clearExposure(userId: string, id: string) {
	const access = await requireAccess(userId, id, 'manage');
	assertNotDataVault(access.vault);
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		await recheckLocked(tx, userId, access, 'manage');
		await tx.vault.update({ where: { id }, data: { exposedAt: null } });
		await record(tx, {
			orgId: access.orgId,
			actorUserId: userId,
			action: 'vault.exposure.clear',
			targetType: 'vault',
			targetId: id,
			data: { vaultId: id },
			request,
		});
	});
}

export async function listForUser(userId: string) {
	// One snapshot: a tree always comes with its own revision and key version.
	const [access, trees] = await prisma.$transaction(async (tx) => {
		const access = await reachable(userId, undefined, tx);
		const rows = await tx.vault.findMany({
			where: { id: { in: access.map((a) => a.vault.id) } },
			select: { id: true, folders: true },
		});
		return [access, new Map(rows.map((v) => [v.id, v.folders]))] as const;
	});
	// Granted emergency access: the contact and its owner's name.
	const ids = access.flatMap((a) => a.grant.emergencyContactId ?? []);
	const owners = new Map(
		ids.length
			? (
					await prisma.emergencyContact.findMany({
						where: { id: { in: ids } },
						select: { id: true, owner: { select: { name: true } } },
					})
				).map((c) => [c.id, c.owner.name])
			: []
	);
	return access.map((a) => {
		const contactId = a.grant.emergencyContactId;
		const folders = trees.get(a.vault.id) ?? null;
		return vaultDto(
			{ ...a.vault, folders },
			{
				...a,
				emergency: contactId
					? { contactId, ownerName: owners.get(contactId) ?? '' }
					: null,
			}
		);
	});
}

type CreateInput = {
	id: string;
	name: string;
	icon?: string;
	keyVersion: number;
	grant: { envelope: string };
	orgId?: string;
	orgGrant?: { envelope: string; orgKeyId: number };
	/// The hidden data vault of the caller or, with `orgId`, of the org.
	data?: boolean;
	/// An org data vault's grant to the all-members team (required for it,
	/// refused otherwise), wrapped to its current team key `keyId`.
	teamGrant?: { teamId: string; keyId: number; envelope: string };
};

/// `provenKeyId`: the account key the session proved; a private vault's
/// grant is wrapped to it (403 K-PR once another key is active).
export async function create(
	userId: string,
	provenKeyId: number,
	input: CreateInput
) {
	if (input.orgGrant && !input.orgId) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			'orgGrant needs orgId'
		);
	}
	if (Boolean(input.teamGrant) !== Boolean(input.data && input.orgId)) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			'teamGrant is for an org data vault, and it needs one'
		);
	}
	const exists = () => new HttpError(409, ErrorCodes.VAULT_EXISTS);
	const dataFor = input.data ? (input.orgId ?? userId) : null;
	const dataExists = async () =>
		dataFor !== null &&
		(await prisma.vault.count({ where: { dataFor } })) > 0;
	if (await prisma.vault.findUnique({ where: { id: input.id } })) {
		throw exists();
	}
	// Who may not create one learns nothing about whether it exists.
	if (dataFor !== null && input.orgId) {
		await requireDataManager(userId, input.orgId);
	}
	if (await dataExists()) {
		throw new HttpError(409, ErrorCodes.DATA_VAULT_EXISTS);
	}
	try {
		return await (input.orgId
			? createOrgRows(userId, input.orgId, input, dataFor)
			: createRows(userId, provenKeyId, input, dataFor));
	} catch (error) {
		// A parallel create of the same id or data vault won the race.
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === 'P2002'
		) {
			if (await dataExists()) {
				throw new HttpError(409, ErrorCodes.DATA_VAULT_EXISTS);
			}
			throw exists();
		}
		throw error;
	}
}

function createRows(
	userId: string,
	provenKeyId: number,
	input: CreateInput,
	dataFor: string | null
) {
	return prisma.$transaction(async (tx) => {
		await lockProvenKey(tx, userId, provenKeyId, false);
		await assertWritable(tx, { userId });
		if (dataFor === null) await assertLimit(tx, { userId }, 'vaults', 1);
		const vault = await tx.vault.create({
			data: {
				id: input.id,
				ownerUserId: userId,
				name: input.name,
				icon: input.icon,
				keyVersion: input.keyVersion,
				dataFor,
			},
		});
		const grant = await tx.vaultGrant.create({
			data: {
				vaultId: input.id,
				granteeType: 'user',
				granteeId: userId,
				role: 'manage',
				keyVersion: input.keyVersion,
				envelope: input.grant.envelope,
			},
		});
		return vaultDto(vault, { role: 'manage', via: 'user', grant });
	});
}

/// An organisation vault: `grant` is wrapped to the caller's membership key
/// and becomes their member grant `manage`; `orgGrant` (wrapped to the
/// current org key, 409 RO-VER for an older one) is required while D36 is on
/// and refused while it is off. A data vault is only for owners and admins
/// (403 DV-ROLE) and never takes an org grant (403 DV-OP): it is shared with the
/// all-members team in the same transaction (`teamGrant`, as checked by
/// `teamGrantee`, 409 RO-VER for another than the current team key), so that
/// it never exists without that grant.
function createOrgRows(
	userId: string,
	orgId: string,
	input: CreateInput,
	dataFor: string | null
) {
	const request = authRequest.getStore();
	return prisma.$transaction(async (tx) => {
		// The policy cannot change meanwhile.
		const orgKey = await lockOrg(tx, orgId);
		const member =
			dataFor === null
				? await requireMember(userId, orgId, false, tx)
				: await requireDataManager(userId, orgId, tx);
		if (!orgKey) throw new HttpError(409, ErrorCodes.ORG_NO_KEYS);
		const key = await tx.membershipKey.findUnique({
			where: { memberId: member.id },
		});
		if (!key) throw new HttpError(409, ErrorCodes.MEMBER_NO_KEY);
		if (dataFor !== null) {
			if (input.orgGrant) {
				throw new HttpError(403, ErrorCodes.DATA_VAULT_OP);
			}
		} else if (
			Boolean(orgKey.adminsSeeAllVaults) !== Boolean(input.orgGrant)
		) {
			throw new HttpError(
				400,
				ErrorCodes.INVALID_PAYLOAD,
				orgKey.adminsSeeAllVaults
					? 'orgGrant is required'
					: 'orgGrant must be absent'
			);
		}
		if (input.orgGrant) {
			assertOrgKeyId(input.orgGrant.orgKeyId, Number(orgKey.keyId));
		}
		const team =
			input.teamGrant &&
			(await teamGrantee(tx, orgId, input.teamGrant.teamId, true)).team;
		if (team && team.key.keyId !== input.teamGrant?.keyId) {
			throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
		}
		// After the request's own checks: a malformed one is 400 either way.
		await assertWritable(tx, { orgId });
		if (dataFor === null) await assertLimit(tx, { orgId }, 'vaults', 1);
		const vault = await tx.vault.create({
			data: {
				id: input.id,
				ownerOrgId: orgId,
				name: input.name,
				icon: input.icon,
				keyVersion: input.keyVersion,
				dataFor,
			},
		});
		const grant = await tx.vaultGrant.create({
			data: {
				vaultId: input.id,
				granteeType: 'member',
				granteeId: member.id,
				role: 'manage',
				keyVersion: input.keyVersion,
				envelope: input.grant.envelope,
			},
		});
		if (team && input.teamGrant) {
			await tx.vaultGrant.create({
				data: {
					vaultId: input.id,
					granteeType: 'team',
					granteeId: team.id,
					role: 'manage',
					keyVersion: input.keyVersion,
					envelope: input.teamGrant.envelope,
				},
			});
		}
		if (input.orgGrant) {
			await tx.vaultGrant.create({
				data: {
					vaultId: input.id,
					granteeType: 'org',
					granteeId: orgId,
					role: 'manage',
					keyVersion: input.keyVersion,
					envelope: input.orgGrant.envelope,
				},
			});
		}
		await record(tx, {
			orgId,
			actorUserId: userId,
			action: 'vault.create',
			targetType: 'vault',
			targetId: input.id,
			data: { vaultId: input.id },
			request,
		});
		if (team) {
			await record(tx, {
				orgId,
				actorUserId: userId,
				action: 'vault.grant',
				targetType: 'vault',
				targetId: input.id,
				data: { teamId: team.id, role: 'manage' },
				request,
			});
		}
		return vaultDto(vault, { role: 'manage', via: 'member', grant });
	});
}

/// Team `teamId` of `orgId` with its key (404 O-NF, 409 T-NK without a key,
/// 409 RO-ORD while it is stale); with `allOnly` any other team than the
/// all-members one is 403 DV-OP first, whatever its key.
export async function teamGrantee(
	tx: Tx,
	orgId: string,
	teamId: string,
	allOnly = false
) {
	const team = await tx.team.findFirst({
		where: { id: teamId, organizationId: orgId, dormantAt: null },
		include: { key: true },
	});
	if (!team) throw new HttpError(404, ErrorCodes.ORG_NOT_FOUND);
	// An org data vault is shared with the all-members team only.
	if (allOnly && team.kind !== 'all') {
		throw new HttpError(403, ErrorCodes.DATA_VAULT_OP);
	}
	if (!team.key) throw new HttpError(409, ErrorCodes.TEAM_NO_KEY);
	// A former holder could open a stale key: share only after it rotated.
	if (team.key.stale) throw new HttpError(409, ErrorCodes.ROTATION_ORDER);
	return {
		type: 'team',
		id: team.id,
		team: { ...team, key: team.key },
	} as const;
}

async function currentOrGone(id: string, access: Access) {
	const current = await prisma.vault.findUnique({ where: { id } });
	return current ? conflict(vaultDto(current, access)) : notFound();
}

export async function update(
	userId: string,
	id: string,
	revision: number,
	change: { name?: string; icon?: string | null }
) {
	const access = await requireAccess(userId, id, 'manage');
	assertNotDataVault(access.vault);
	const { count } = await prisma.$transaction(async (tx) => {
		await recheckLocked(tx, userId, access, 'manage');
		await assertWritable(tx, scopeOf(access.vault));
		return tx.vault.updateMany({
			where: { id, revision },
			data: { ...change, revision: { increment: 1 } },
		});
	});
	if (count === 0) throw await currentOrGone(id, access);
	return { revision: revision + 1 };
}

/// Stores the vault's folder tree (`write`), sealed with the vault key
/// `keyVersion` (409 RO-VER unless it is the vault's). `expected` is the
/// tree's own revision, 0 while there never was one; the vault's stays.
export async function putFolders(
	userId: string,
	id: string,
	expected: number,
	input: { data: string; keyVersion: number }
) {
	const access = await requireAccess(userId, id, 'write');
	assertNotDataVault(access.vault);
	return prisma.$transaction(async (tx) => {
		// The locks of a rotation, in its order: the org lock, or the
		// account key row and then the vault row of a private vault.
		if (!access.orgId) {
			await lockUserKey(tx, userId, false);
			await tx.$queryRaw`SELECT id FROM Vault WHERE id = ${id} FOR UPDATE`;
		}
		// Both read the vault under these locks.
		const { vault } = access.orgId
			? await recheckLocked(tx, userId, access, 'write')
			: await requireAccess(userId, id, 'write', tx);
		await assertWritable(tx, scopeOf(vault));
		if (input.keyVersion !== vault.keyVersion) {
			throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
		}
		if (vault.foldersRevision !== expected) {
			const current = await tx.vault.findUniqueOrThrow({
				where: { id },
				select: { folders: true },
			});
			throw conflict({
				data: current.folders,
				revision: vault.foldersRevision,
			});
		}
		await tx.vault.update({
			where: { id },
			data: { folders: input.data, foldersRevision: expected + 1 },
			// Not the whole row back.
			select: { id: true },
		});
		return { revision: expected + 1 };
	});
}

/// Only an empty vault goes: every item must be a tombstone. Its `vault_org`
/// requests and the membership rewraps sent ahead for it go with it (they
/// have no foreign key; a rewrap left behind fails the rotation, K-SET).
/// With `withItems` the caller's own private vault goes with its items and
/// their history (one the account key can no longer open, phase 2c).
export async function remove(
	userId: string,
	id: string,
	revision: number,
	withItems = false
) {
	const access = await requireAccess(userId, id, 'manage');
	// Only the owner gives up their own private data vault, with its items.
	if (!(withItems && access.vault.dataFor === userId)) {
		assertNotDataVault(access.vault);
	}
	const { orgId } = access;
	const mustBeEmpty = !(withItems && access.vault.ownerUserId === userId);
	const request = authRequest.getStore();
	const blobIds = await prisma.$transaction(async (tx) => {
		// The org lock first, as in `create`: a policy switched on meanwhile
		// cannot ask for an org grant on the vault going away. For a private
		// vault the account key row, in the order of a key rotation.
		if (!orgId) await lockUserKey(tx, userId, false);
		await recheckLocked(tx, userId, access, 'manage');
		await assertWritable(tx, scopeOf(access.vault));
		// Before the vault row: a fulfilment locks the request, then the vault.
		if (orgId) {
			await tx.keyRequest.deleteMany({
				where: { orgId, kind: 'vault_org', vaultId: id },
			});
		}
		// Lock the row first: an item insert takes a shared lock on it through
		// its foreign key, so none can commit between the count and the delete.
		// Items, their history and metas go by cascade.
		await tx.$queryRaw`SELECT id FROM Vault WHERE id = ${id} FOR UPDATE`;
		if (
			mustBeEmpty &&
			(await tx.item.count({ where: { vaultId: id, purgedAt: null } }))
		) {
			throw new HttpError(409, ErrorCodes.VAULT_NOT_EMPTY);
		}
		// The cascade would leave their files and usage behind.
		const dropped = await dropVaultAttachments(tx, access.vault);
		const { count } = await tx.vault.deleteMany({
			where: { id, revision },
		});
		if (count === 0) throw await currentOrGone(id, access);
		await tx.membershipRewrap.deleteMany({ where: { vaultId: id } });
		if (orgId) {
			await record(tx, {
				orgId,
				actorUserId: userId,
				action: 'vault.delete',
				targetType: 'vault',
				targetId: id,
				data: { vaultId: id },
				request,
			});
		}
		return dropped;
	});
	await deleteBlobs(blobIds);
}
