import { createHash, randomUUID } from 'node:crypto';
import prisma from 'database';
import { isWireCloud } from 'globals';
import { authRequest, record, type AuditAction } from 'services/AuditService';
import {
	isManager,
	keepingManagers,
	managed,
	requireMember,
} from 'services/OrgService';
import {
	assertRecipients,
	createTeamKey,
	requestTeamKey,
	type TeamKeyInput,
} from 'services/TeamKeyService';
import {
	exposeItems,
	exposeVaults,
	liveGrants,
	lockOrg,
} from 'services/VaultService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { fromBase64, HttpError, toBase64 } from 'utils/http';
import { Prisma, type Team } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;
type MemberRef = { id: string; organizationId: string; userId: string };

/// The name the server gives the all-members team; clients translate it.
export const ALL_MEMBERS = 'All members';

const notFound = () => new HttpError(404, ErrorCodes.TEAM_NOT_FOUND);
const allMembers = () => new HttpError(409, ErrorCodes.TEAM_ALL_MEMBERS);

/// 403 WC-MG: WireCloud manages the teams of its organisations, their names
/// and members (`wirecloud` mode only).
async function assertUnmanaged(orgId: string) {
	if (isWireCloud() && (await managed(orgId))) {
		throw new HttpError(403, ErrorCodes.WIRECLOUD_MANAGED);
	}
}

/// What the plugin keeps in `membershipKey`, so that its own reads and
/// uniqueness work on our rows too.
export const membershipKeyOf = (teamId: string, userId: string) =>
	createHash('sha256')
		.update(JSON.stringify([teamId, userId]))
		.digest('base64url');

const audit = (
	tx: Tx,
	team: { id: string; organizationId: string },
	actorUserId: string | null,
	action: AuditAction,
	data: Record<string, unknown> = {}
) =>
	record(tx, {
		orgId: team.organizationId,
		actorUserId,
		action,
		targetType: 'team',
		targetId: team.id,
		data: { teamId: team.id, ...data },
		request: authRequest.getStore(),
	});

/// `memberCount` is the plugin's; kept equal to the rows.
const recount = (tx: Tx, teamIds: string[]) =>
	teamIds.length === 0
		? Promise.resolve(0)
		: tx.$executeRaw`UPDATE Team SET memberCount =
			(SELECT COUNT(*) FROM TeamMember WHERE TeamMember.teamId = Team.id)
			WHERE id IN (${Prisma.join(teamIds)})`;

const insertMembers = async (tx: Tx, teamId: string, userIds: string[]) => {
	await tx.teamMember.createMany({
		data: userIds.map((userId) => ({
			id: randomUUID(),
			teamId,
			userId,
			membershipKey: membershipKeyOf(teamId, userId),
			createdAt: new Date(),
		})),
	});
	await recount(tx, [teamId]);
};

/// The one all-members team of the organisation, with every member but the
/// provisioner, unless it exists. Call it under the org lock.
export async function ensureAllMembersTeam(
	tx: Tx,
	orgId: string,
	actorUserId: string
) {
	if (
		await tx.team.findFirst({
			where: { organizationId: orgId, kind: 'all' },
		})
	) {
		return;
	}
	const team = await tx.team.create({
		data: {
			id: randomUUID(),
			name: ALL_MEMBERS,
			kind: 'all',
			organizationId: orgId,
			createdAt: new Date(),
		},
	});
	// A locking read: a member who joined meanwhile is seen, and one joining
	// now waits until the team exists (and is then added by `joined`).
	const members = await tx.$queryRaw<{ userId: string }[]>`
		SELECT m.userId FROM Member m JOIN User u ON u.id = m.userId
		WHERE m.organizationId = ${orgId} AND u.serviceOrgId IS NULL
		AND m.dormantAt IS NULL
		LOCK IN SHARE MODE`;
	await insertMembers(
		tx,
		team.id,
		members.map((m) => m.userId)
	);
	await audit(tx, team, actorUserId, 'team.create', { kind: 'all' });
}

/// A custom team with its first key; the creator becomes its member.
export async function createTeam(
	tx: Tx,
	caller: MemberRef,
	input: { id: string; name: string; key: TeamKeyInput }
) {
	const team = await tx.team
		.create({
			data: {
				id: input.id,
				name: input.name,
				organizationId: caller.organizationId,
				createdAt: new Date(),
			},
		})
		.catch((error: unknown) => {
			throw error instanceof Prisma.PrismaClientKnownRequestError &&
				error.code === 'P2002'
				? new HttpError(409, ErrorCodes.TEAM_EXISTS)
				: error;
		});
	await audit(tx, team, caller.userId, 'team.create', { kind: 'custom' });
	await addMember(tx, team, caller, caller.userId);
	await createTeamKey(tx, team, caller, input.key);
	return team;
}

/// Only a team without vault or item grants (409 T-VG); never the
/// all-members team. Its requests go with it, its key and wraps by the
/// cascade.
export async function deleteTeam(tx: Tx, team: Team, actorUserId: string) {
	if (team.kind === 'all') throw allMembers();
	const grantee = { granteeType: 'team', granteeId: team.id };
	if (
		(await tx.vaultGrant.count({ where: grantee })) ||
		(await tx.itemGrant.count({ where: grantee }))
	) {
		throw new HttpError(409, ErrorCodes.TEAM_HAS_VAULTS);
	}
	await tx.keyRequest.deleteMany({ where: { teamId: team.id } });
	await tx.team.delete({ where: { id: team.id } });
	await audit(tx, team, actorUserId, 'team.delete');
}

/// Adds a member of the team's organisation (no-op if already in it); their
/// dormant wraps of the team key work again (`retireWraps`), without one but
/// with a membership key they get a `team_key` request. `data` goes into the
/// audit event; none with `audited` false (the caller audits the change).
export async function addMember(
	tx: Tx,
	team: { id: string; organizationId: string },
	member: MemberRef,
	actorUserId: string | null,
	data: Record<string, unknown> = {},
	audited = true
) {
	if (
		await tx.teamMember.findFirst({
			where: { teamId: team.id, userId: member.userId },
		})
	) {
		return;
	}
	await insertMembers(tx, team.id, [member.userId]);
	await tx.teamKeyGrant.updateMany({
		where: {
			teamId: team.id,
			granteeType: DORMANT_WRAP,
			granteeId: member.id,
		},
		data: { granteeType: 'member' },
	});
	await requestTeamKey(tx, team, member.id);
	if (!audited) return;
	await audit(tx, team, actorUserId, 'team.member.add', {
		memberId: member.id,
		...data,
	});
}

/// The `granteeType` of a member wrap its member may no longer use (WireCloud
/// took them out of the team, demoted or revoked them): kept, never
/// delivered, counted nowhere; `addMember` turns it back into a member wrap,
/// the team key's next rotation deletes it.
export const DORMANT_WRAP = 'dormant';

/// `leaveTeams` for WireCloud, which never deletes a wrap: the member's
/// `team_key` requests and membership of `teamIds` go, their wraps become
/// dormant (`retireWraps`). No O-LM or T-LK: WireCloud decides. Call it
/// under the org lock.
export async function departTeams(
	tx: Tx,
	member: MemberRef,
	teamIds: string[]
) {
	if (teamIds.length === 0) return;
	// Requests first, as in `leaveTeams`.
	await tx.keyRequest.deleteMany({
		where: {
			kind: 'team_key',
			memberId: member.id,
			teamId: { in: teamIds },
		},
	});
	await tx.teamMember.deleteMany({
		where: { userId: member.userId, teamId: { in: teamIds } },
	});
	await recount(tx, teamIds);
	await retireWraps(tx, member, teamIds);
}

/// What WireCloud does instead of `leaveTeams`' delete: the member's wraps of
/// `teamIds` become dormant, and a team key they held becomes stale with its
/// vaults (`teamKeysLost`).
export async function retireWraps(
	tx: Tx,
	member: { id: string },
	teamIds: string[]
) {
	if (teamIds.length === 0) return;
	const held = await tx.teamKeyGrant.findMany({
		where: {
			granteeType: 'member',
			granteeId: member.id,
			teamId: { in: teamIds },
		},
		select: { teamId: true },
		distinct: ['teamId'],
	});
	await tx.teamKeyGrant.updateMany({
		where: {
			granteeType: 'member',
			granteeId: member.id,
			teamId: { in: teamIds },
		},
		data: { granteeType: DORMANT_WRAP },
	});
	await teamKeysLost(
		tx,
		held.map((h) => h.teamId)
	);
}

/// 409 T-LK: the member holds the only wrap of the current team key (an org
/// wrap counts only while D36 is on) while others stay in the team.
export async function assertNotSoleTeamKeyHolder(
	tx: Tx,
	teamId: string,
	member: MemberRef
) {
	const key = await tx.teamKey.findUnique({ where: { teamId } });
	if (!key) return;
	const orgKey = await tx.orgKey.findUnique({
		where: { orgId: member.organizationId },
	});
	const holders = await tx.teamKeyGrant.findMany({
		where: {
			teamId,
			keyId: key.keyId,
			granteeType: orgKey?.adminsSeeAllVaults
				? { in: ['member', 'org'] }
				: 'member',
		},
		select: { granteeType: true, granteeId: true },
	});
	if (
		holders.length !== 1 ||
		holders[0].granteeType !== 'member' ||
		holders[0].granteeId !== member.id
	) {
		return;
	}
	const others = await tx.teamMember.count({
		where: { teamId, userId: { not: member.userId } },
	});
	if (others > 0) throw new HttpError(409, ErrorCodes.TEAM_LAST_KEY_HOLDER);
}

/// The teams with members but no member wrap of their current key: only the
/// org wrap holds them.
export async function heldOnlyByOrg(tx: Tx, orgId: string) {
	const keys = await tx.teamKey.findMany({
		where: { team: { organizationId: orgId, members: { some: {} } } },
		include: {
			team: {
				select: {
					keyGrants: {
						where: { granteeType: 'member' },
						select: { keyId: true },
					},
				},
			},
		},
		orderBy: { teamId: 'asc' },
	});
	return keys
		.filter((k) => !k.team.keyGrants.some((g) => g.keyId === k.keyId))
		.map((k) => k.teamId);
}

/// The teams whose key the member holds a wrap of without being in them (a
/// manager who set a key, or someone taken out of the team past our routes).
export async function wrapsOutsideTeams(tx: Tx, member: MemberRef) {
	const wraps = await tx.teamKeyGrant.findMany({
		where: {
			granteeType: 'member',
			granteeId: member.id,
			team: { members: { none: { userId: member.userId } } },
		},
		select: { teamId: true },
		distinct: ['teamId'],
	});
	return wraps.map((w) => w.teamId);
}

/// Takes the member out of `teamIds`: their `team_key` requests, their wraps
/// of the team keys and their membership. A team key they held becomes stale,
/// and with it every vault shared with that team; one nobody holds any more
/// is dropped (`dropUnheldKeys`).
export async function leaveTeams(tx: Tx, member: MemberRef, teamIds: string[]) {
	if (teamIds.length === 0) return;
	// Requests first: a fulfilment holding the lock on one commits before the
	// wraps below are read.
	await tx.keyRequest.deleteMany({
		where: {
			kind: 'team_key',
			memberId: member.id,
			teamId: { in: teamIds },
		},
	});
	const held = await tx.$queryRaw<{ teamId: string }[]>`
		SELECT teamId FROM TeamKeyGrant
		WHERE granteeType = 'member' AND granteeId = ${member.id}
		AND teamId IN (${Prisma.join(teamIds)}) FOR UPDATE`;
	await tx.teamKeyGrant.deleteMany({
		where: {
			granteeType: 'member',
			granteeId: member.id,
			teamId: { in: teamIds },
		},
	});
	await tx.teamMember.deleteMany({
		where: { userId: member.userId, teamId: { in: teamIds } },
	});
	await recount(tx, teamIds);
	const lost = [...new Set(held.map((h) => h.teamId))];
	await teamKeysLost(tx, lost);
	if (lost.length > 0) await dropUnheldKeys(tx, member.organizationId, lost);
}

/// The team keys of the organisation (only `teamIds`, if given) without a
/// wrap of their current key that anyone could still open: no member wrap,
/// no dormant wrap (WireCloud may bring its member back) and no org wrap or
/// D36 off. Nobody can rotate them, so their vault grants
/// (exposed already where a holder left) and the key with its wraps and
/// requests go; a manager sets a new key with `PUT /teams/:id/keys`. Callers
/// guard the vaults' last managers (O-LM).
export async function dropUnheldKeys(
	tx: Tx,
	orgId: string,
	teamIds?: string[]
) {
	const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
	const keys = await tx.teamKey.findMany({
		where: {
			team: { organizationId: orgId },
			...(teamIds && { teamId: { in: teamIds } }),
		},
		include: { team: { select: { keyGrants: true } } },
		orderBy: { teamId: 'asc' },
	});
	for (const key of keys) {
		const held = key.team.keyGrants.some(
			(g) =>
				g.keyId === key.keyId &&
				(g.granteeType === 'member' ||
					g.granteeType === DORMANT_WRAP ||
					(g.granteeType === 'org' && !!orgKey?.adminsSeeAllVaults))
		);
		if (held) continue;
		const team = { id: key.teamId, organizationId: orgId };
		const vaults = await tx.vaultGrant.findMany({
			where: { granteeType: 'team', granteeId: team.id },
			select: { vaultId: true },
			distinct: ['vaultId'],
		});
		await tx.keyRequest.deleteMany({ where: { teamId: team.id } });
		await tx.vaultGrant.deleteMany({
			where: { granteeType: 'team', granteeId: team.id },
		});
		// Its item grants open no more either; their items get new keys.
		const itemGrants = { granteeType: 'team', granteeId: team.id };
		await exposeItems(tx, itemGrants);
		await tx.itemGrant.deleteMany({ where: itemGrants });
		await tx.teamKeyGrant.deleteMany({ where: { teamId: team.id } });
		await tx.teamKey.delete({ where: { teamId: team.id } });
		await audit(tx, team, null, 'team.keys.drop', {
			keyId: key.keyId,
			vaultIds: vaults.map((v) => v.vaultId),
		});
	}
}

/// Someone who could open these team keys lost access: rotate them and the
/// vaults shared with the teams.
export async function teamKeysLost(tx: Tx, teamIds: string[]) {
	if (teamIds.length === 0) return;
	await tx.teamKey.updateMany({
		where: { teamId: { in: teamIds } },
		data: { stale: true },
	});
	await exposeVaults(tx, {
		grants: { some: { granteeType: 'team', granteeId: { in: teamIds } } },
	});
	await exposeItems(tx, { granteeType: 'team', granteeId: { in: teamIds } });
}

/// Removes a member from a custom team (409 T-LK for the last key holder,
/// 409 O-LM if a vault the team manages would be left without a manager).
export async function removeMember(
	tx: Tx,
	team: Team,
	member: MemberRef,
	actorUserId: string
) {
	if (team.kind === 'all') throw allMembers();
	await assertNotSoleTeamKeyHolder(tx, team.id, member);
	await keepingManagers(tx, team.organizationId, () =>
		leaveTeams(tx, member, [team.id])
	);
	await audit(tx, team, actorUserId, 'team.member.remove', {
		memberId: member.id,
	});
}

// ---- Routes -----------------------------------------------------------------

const teamInclude = (userId: string) => ({
	key: true,
	members: { where: { userId }, select: { id: true } },
	_count: { select: { members: true } },
});

const teamDto = (
	t: Team & {
		key: { keyId: number; publicKey: Uint8Array; stale: boolean } | null;
		members: unknown[];
		_count: { members: number };
	}
) => ({
	id: t.id,
	name: t.name,
	kind: t.kind,
	isMember: t.members.length > 0,
	memberCount: t._count.members,
	key: t.key && {
		keyId: t.key.keyId,
		publicKey: toBase64(t.key.publicKey),
		stale: t.key.stale,
	},
});

/// The team and the caller's membership of its organisation: 404 T-NF for
/// everyone outside it, 403 A-NATR for a plain member where `managersOnly`.
async function requireTeam(
	userId: string,
	teamId: string,
	managersOnly: boolean,
	client: Tx = prisma
) {
	const team = await client.team.findUnique({ where: { id: teamId } });
	if (!team || team.dormantAt) throw notFound();
	const caller = await requireMember(
		userId,
		team.organizationId,
		managersOnly,
		client
	).catch((error: unknown) => {
		throw error instanceof HttpError && error.status === 404
			? notFound()
			: error;
	});
	return { team, caller };
}

/// A change to a team: the org lock first, then the team and the caller's
/// rights checked again with the transaction.
async function changeTeam<T>(
	userId: string,
	teamId: string,
	managersOnly: boolean,
	change: (
		tx: Tx,
		found: Awaited<ReturnType<typeof requireTeam>>
	) => Promise<T>
) {
	const { team } = await requireTeam(userId, teamId, managersOnly);
	return prisma.$transaction(
		async (tx) => {
			await lockOrg(tx, team.organizationId);
			return change(
				tx,
				await requireTeam(userId, teamId, managersOnly, tx)
			);
		},
		// A rotation may re-wrap thousands of vault grants.
		{ timeout: 60_000 }
	);
}

/// For owners and admins of an organisation from WireCloud also
/// `keyHeldByActive`: false for a team key without any member wrap (only
/// dormant ones are left, or the org wrap).
export async function list(userId: string, orgId: string) {
	const caller = await requireMember(userId, orgId);
	const held = isManager(caller.role) && (await managed(orgId));
	const fromWireCloud = isWireCloud() && (await managed(orgId));
	const teams = await prisma.team.findMany({
		where: { organizationId: orgId, dormantAt: null },
		include: {
			...teamInclude(userId),
			keyGrants: {
				where: { granteeType: 'member' },
				select: { keyId: true },
			},
		},
		orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
	});
	return teams.map((t) => ({
		...teamDto(t),
		// `wirecloud` mode: names and members are WireCloud's (403 WC-MG).
		...(isWireCloud() && { managed: fromWireCloud }),
		...(held && {
			keyHeldByActive:
				!t.key || t.keyGrants.some((g) => g.keyId === t.key!.keyId),
		}),
	}));
}

export async function create(
	userId: string,
	orgId: string,
	input: { id: string; name: string; key: TeamKeyInput }
) {
	await requireMember(userId, orgId, true);
	await assertUnmanaged(orgId);
	return prisma.$transaction(async (tx) => {
		await lockOrg(tx, orgId);
		const caller = await requireMember(userId, orgId, true, tx);
		const team = await createTeam(tx, caller, input);
		return {
			...teamDto(
				await tx.team.findUniqueOrThrow({
					where: { id: team.id },
					include: teamInclude(userId),
				})
			),
			// As in `list`; a managed organisation got 403 WC-MG above.
			...(isWireCloud() && { managed: false }),
		};
	});
}

export const rename = (userId: string, teamId: string, name: string) =>
	changeTeam(userId, teamId, true, async (tx, { team }) => {
		if (team.kind === 'all') throw allMembers();
		await assertUnmanaged(team.organizationId);
		await tx.team.update({
			where: { id: teamId },
			data: { name, updatedAt: new Date() },
		});
		await audit(tx, team, userId, 'team.update');
	});

export const remove = (userId: string, teamId: string) =>
	changeTeam(userId, teamId, true, async (tx, { team }) => {
		await assertUnmanaged(team.organizationId);
		await deleteTeam(tx, team, userId);
	});

export const setKey = (userId: string, teamId: string, input: TeamKeyInput) =>
	changeTeam(userId, teamId, true, (tx, { team, caller }) =>
		createTeamKey(tx, team, caller, input)
	);

export const addMemberById = (
	userId: string,
	teamId: string,
	memberId: string
) =>
	changeTeam(userId, teamId, true, async (tx, { team }) => {
		if (team.kind === 'all') throw allMembers();
		const member = await tx.member.findFirst({
			where: {
				id: memberId,
				organizationId: team.organizationId,
				dormantAt: null,
			},
			include: {
				user: { select: { serviceOrgId: true, serviceKind: true } },
			},
		});
		if (!member) throw new HttpError(409, ErrorCodes.TEAM_NOT_ORG_MEMBER);
		// An automation account reads only the vaults granted to it itself.
		if (member.user.serviceKind === 'automation') {
			throw new HttpError(403, ErrorCodes.SERVICE_ACCOUNT_READ_ONLY);
		}
		// The provisioner is WireVault's own: owners and admins place it.
		if (!member.user.serviceOrgId) {
			await assertUnmanaged(team.organizationId);
		}
		await addMember(tx, team, member, userId);
	});

/// Managers remove anyone; a member may leave a custom team.
export const removeMemberById = (
	userId: string,
	teamId: string,
	memberId: string
) =>
	changeTeam(userId, teamId, false, async (tx, { team, caller }) => {
		if (team.kind === 'all') throw allMembers();
		if (caller.id !== memberId && !isManager(caller.role)) {
			throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
		}
		const member = await tx.member.findFirst({
			where: {
				id: memberId,
				organizationId: team.organizationId,
				user: { teamMemberships: { some: { teamId } } },
			},
			include: { user: { select: { serviceOrgId: true } } },
		});
		if (!member) throw notFound();
		if (!member.user.serviceOrgId) {
			await assertUnmanaged(team.organizationId);
		}
		await removeMember(tx, team, member, userId);
	});

/// For the team's members and the org managers.
export async function listMembers(userId: string, teamId: string) {
	const { team, caller } = await requireTeam(userId, teamId, false);
	const users = await prisma.teamMember.findMany({
		where: { teamId },
		select: { userId: true },
	});
	if (!isManager(caller.role) && !users.some((u) => u.userId === userId)) {
		throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
	}
	const key = await prisma.teamKey.findUnique({ where: { teamId } });
	const granted = new Set(
		(
			await prisma.teamKeyGrant.findMany({
				where: {
					teamId,
					granteeType: 'member',
					keyId: key?.keyId ?? -1,
				},
				select: { granteeId: true },
			})
		).map((g) => g.granteeId)
	);
	const members = await prisma.member.findMany({
		where: {
			organizationId: team.organizationId,
			userId: { in: users.map((u) => u.userId) },
			dormantAt: null,
		},
		include: {
			user: { select: { name: true, email: true } },
			membershipKey: true,
		},
		orderBy: { createdAt: 'asc' },
	});
	return members.map((m) => ({
		memberId: m.id,
		userId: m.userId,
		name: m.user.name,
		email: m.user.email,
		key: m.membershipKey && {
			keyId: m.membershipKey.keyId,
			publicKey: toBase64(m.membershipKey.publicKey),
		},
		teamKeyGranted: granted.has(m.id),
	}));
}

// ---- Rotation ---------------------------------------------------------------

export type TeamRotationInput = {
	fromKeyId: number;
	toKeyId: number;
	publicKey: string;
	grants: {
		granteeType: string;
		granteeId: string;
		keyId: number;
		envelope: string;
	}[];
	vaultGrants?: { vaultId: string; keyVersion: number; envelope: string }[];
};

/// The current team key, for a caller who can open it (409 T-NK without one,
/// 403 A-NATR otherwise): through their own wrap (in the team, or a manager)
/// or, as a manager holding the org key while D36 is on, the org wrap. Then
/// who gets the new key: every team member with a membership key that is not
/// stale and, while D36 is on, the org key (409 RO-ORD while that is stale,
/// while the caller's own membership key is, or when only stale ones are
/// left); and the team's vault grants of each live key version, to re-wrap.
async function teamRotation(
	tx: Tx,
	team: Team,
	caller: MemberRef & { role: string }
) {
	const orgId = team.organizationId;
	const key = await tx.teamKey.findUnique({ where: { teamId: team.id } });
	if (!key) throw new HttpError(409, ErrorCodes.TEAM_NO_KEY);
	const orgKey = await tx.orgKey.findUniqueOrThrow({ where: { orgId } });
	const d36 = orgKey.adminsSeeAllVaults;
	const wraps = await tx.teamKeyGrant.findMany({
		where: {
			teamId: team.id,
			keyId: key.keyId,
			OR: [
				{ granteeType: 'member', granteeId: caller.id },
				{ granteeType: 'org', granteeId: orgId },
			],
		},
	});
	const manager = isManager(caller.role);
	const own =
		wraps.some((w) => w.granteeType === 'member') &&
		(manager ||
			(await tx.teamMember.count({
				where: { teamId: team.id, userId: caller.userId },
			})) > 0);
	const viaOrg =
		d36 &&
		manager &&
		wraps.some((w) => w.granteeType === 'org') &&
		(await tx.orgKeyGrant.count({
			where: { memberId: caller.id, keyId: orgKey.keyId },
		})) > 0;
	if (!own && !viaOrg) {
		throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
	}
	if (d36 && orgKey.stale)
		throw new HttpError(409, ErrorCodes.ROTATION_ORDER);
	const users = await tx.teamMember.findMany({
		where: { teamId: team.id },
		select: { userId: true },
	});
	const keyed = await tx.member.findMany({
		where: {
			organizationId: orgId,
			userId: { in: users.map((u) => u.userId) },
			dormantAt: null,
			membershipKey: { isNot: null },
		},
		include: { membershipKey: true },
		orderBy: { createdAt: 'asc' },
	});
	// A departed org key holder could open a stale membership key: its
	// member gets a `team_key` request, fulfilled once they rotated it.
	const members = keyed.filter((m) => !m.membershipKey!.stale);
	const ownKey = await tx.membershipKey.findUnique({
		where: { memberId: caller.id },
	});
	// The caller rotates first; nor may the new key end up with nobody.
	if (
		ownKey?.stale ||
		(members.length < keyed.length && members.length === 0 && !d36)
	) {
		throw new HttpError(409, ErrorCodes.ROTATION_ORDER);
	}
	const recipients = [
		...members.map((m) => ({
			granteeType: 'member',
			granteeId: m.id,
			keyId: m.membershipKey!.keyId,
			publicKey: m.membershipKey!.publicKey,
		})),
		...(d36
			? [
					{
						granteeType: 'org',
						granteeId: orgId,
						keyId: orgKey.keyId,
						publicKey: orgKey.publicKey,
					},
				]
			: []),
	];
	return { key, recipients, vaults: await liveGrants(tx, 'team', team.id) };
}

/// What a new team key needs: the key ids, the recipients and the vault
/// grants to re-wrap.
export async function rotationInfo(userId: string, teamId: string) {
	const { team, caller } = await requireTeam(userId, teamId, false);
	const { key, recipients, vaults } = await teamRotation(
		prisma,
		team,
		caller
	);
	return {
		fromKeyId: key.keyId,
		toKeyId: key.keyId + 1,
		recipients: recipients.map((r) => ({
			...r,
			publicKey: toBase64(r.publicKey),
		})),
		vaults,
	};
}

/// A new team key `keyId + 1` (409 RO-VER otherwise), wrapped to exactly the
/// recipients (409 RO-SET, RO-VER for a wrap to another key). Every old wrap
/// of the team goes, older keys and org wraps included: a leftover org wrap
/// would mark the team stale again when the org key goes. The team's vault
/// grants move to the new key (`vaultGrants`, exactly the live ones, 409
/// RO-SET), so that no vault is lost with the old one.
export const rotate = (
	userId: string,
	teamId: string,
	input: TeamRotationInput
) =>
	changeTeam(userId, teamId, false, async (tx, { team, caller }) => {
		const { key, recipients, vaults } = await teamRotation(
			tx,
			team,
			caller
		);
		if (input.fromKeyId !== key.keyId || input.toKeyId !== key.keyId + 1) {
			throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
		}
		assertRecipients(recipients, input.grants);
		const vaultGrants = input.vaultGrants ?? [];
		const given = new Set(
			vaultGrants.map((g) => `${g.vaultId}:${g.keyVersion}`)
		);
		if (
			given.size !== vaultGrants.length ||
			given.size !== vaults.length ||
			!vaults.every((v) => given.has(`${v.id}:${v.keyVersion}`))
		) {
			throw new HttpError(409, ErrorCodes.ROTATION_SET);
		}
		const publicKey = fromBase64(input.publicKey, 'publicKey', 32);
		// Vaults shared with the team while its key was stale were wrapped to
		// a key a former holder can open: they rotate too. The ones shared
		// before are marked already (and keep a cleared exposure cleared).
		if (key.stale) {
			await exposeVaults(tx, {
				keyStale: false,
				grants: { some: { granteeType: 'team', granteeId: team.id } },
			});
		}
		// Item grants to the old team key no longer open: new item keys.
		await exposeItems(tx, { granteeType: 'team', granteeId: team.id });
		await tx.keyRequest.deleteMany({
			where: { teamId: team.id, kind: { in: ['team_key', 'team_org'] } },
		});
		await tx.teamKeyGrant.deleteMany({ where: { teamId: team.id } });
		await tx.teamKey.update({
			where: { teamId: team.id },
			data: { keyId: input.toKeyId, publicKey, stale: false },
		});
		await tx.teamKeyGrant.createMany({
			data: input.grants.map((g) => ({
				teamId: team.id,
				granteeType: g.granteeType,
				granteeId: g.granteeId,
				keyId: input.toKeyId,
				envelope: g.envelope,
			})),
		});
		for (const g of vaultGrants) {
			await tx.vaultGrant.updateMany({
				where: {
					vaultId: g.vaultId,
					granteeType: 'team',
					granteeId: team.id,
					keyVersion: g.keyVersion,
				},
				data: { envelope: g.envelope },
			});
		}
		// For the members left out with a stale membership key.
		await requestTeamKey(tx, team);
		await audit(tx, team, userId, 'teamkey.rotate', {
			fromKeyId: key.keyId,
			keyId: input.toKeyId,
		});
	});
