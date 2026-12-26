import { randomUUID } from 'node:crypto';
import prisma from 'database';
import app from 'index';
import type { Contract, ContractMembership } from 'lib/wirecloud';
import { record } from 'services/AuditService';
import {
	isManager,
	join,
	managerLeft,
	orgKeyLost,
	requestOrgKey,
} from 'services/OrgService';
import {
	addMember,
	departTeams,
	retireWraps,
	wrapsOutsideTeams,
} from 'services/TeamService';
import { memberGrants, userGrants } from 'services/ItemGrantService';
import { exposeItems, exposeVaults, lockOrg } from 'services/VaultService';
import { limitsOf, setPlan } from 'services/WireCloudPlanService';
import { Prisma } from '../generated/prisma/client';

/// The WireCloud contract (VERTRAG.md 8.2): companies become organisations,
/// tool roles member roles, WireCloud teams teams, each with an
/// `ExternalRef`. What WireCloud takes away becomes dormant, never deleted
/// (Global Constraints "Ruhend"): a dormant member counts as absent
/// everywhere, but keeps their rows and wraps, so that a return finds them
/// working. Wraps the member may no longer use become `DORMANT_WRAP`s. Every
/// change is audited without an actor and with `source: 'wirecloud'`.

type Tx = Prisma.TransactionClient;
type MemberRef = { id: string; organizationId: string; userId: string };
type Team = { id: string; organizationId: string };
/// What caused a change: an event (with its id and, for
/// `membership.revoked`, its `at`), a sign-in, or the end of the read-only
/// time (`reason`).
/// `temporary`: a dormancy that passes (`account.suspended`, the end of the
/// read-only time); it leaves automation tokens alone.
export type Source = {
	eventId?: string;
	at?: Date;
	reason?: string;
	temporary?: boolean;
};

const audited = (source: Source) => ({
	source: 'wirecloud',
	...(source.eventId && { eventId: source.eventId }),
	...(source.reason && { reason: source.reason }),
});

/// Drops a ref whose local row is gone. `orgId` only where the caller knows
/// a live organisation; without it the organisation may be the row that is
/// gone.
export async function dropRef(
	tx: Tx,
	ref: {
		id: number;
		entityType: string;
		localId: string;
		externalId: string;
	},
	source: Source,
	orgId: string | null = null
) {
	await tx.externalRef.delete({ where: { id: ref.id } });
	await record(tx, {
		orgId,
		actorUserId: null,
		action: 'wirecloud.ref.drop',
		targetType: ref.entityType,
		targetId: ref.localId,
		data: { externalId: ref.externalId, ...audited(source) },
	});
}

const findRef = (
	tx: Tx,
	entityType: 'org' | 'team',
	issuer: string,
	externalId: string
) =>
	tx.externalRef.findUnique({
		where: {
			entityType_issuer_externalId: { entityType, issuer, externalId },
		},
	});

/// The company's organisation, created (slug `wc-<company>`, with a suffix
/// when taken) or renamed, under its org lock. A ref to a deleted
/// organisation is dropped.
async function ensureOrg(
	tx: Tx,
	issuer: string,
	company: ContractMembership,
	source: Source
) {
	const ref = await findRef(tx, 'org', issuer, company.company);
	if (ref) {
		// The lock before the rename: a holder of the lock may insert rows
		// that point at the organisation, and they would wait for this row
		// while we wait for the lock.
		await lockOrg(tx, ref.localId);
		const org = await tx.organization.findUnique({
			where: { id: ref.localId },
		});
		if (org) {
			if (org.name !== company.name) {
				await tx.organization.update({
					where: { id: org.id },
					data: { name: company.name },
				});
				await record(tx, {
					orgId: org.id,
					actorUserId: null,
					action: 'org.update',
					targetType: 'org',
					targetId: org.id,
					data: audited(source),
				});
			}
			return org.id;
		}
		await dropRef(tx, ref, source);
	}
	const base = `wc-${company.company
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '')}`;
	const slug = (await tx.organization.findUnique({ where: { slug: base } }))
		? `${base}-${randomUUID().slice(0, 8)}`
		: base;
	const org = await tx.organization.create({
		data: {
			id: randomUUID(),
			name: company.name,
			slug,
			metadata: JSON.stringify({ kind: 'company' }),
			createdAt: new Date(),
		},
	});
	await tx.externalRef.create({
		data: {
			entityType: 'org',
			localId: org.id,
			issuer,
			externalId: company.company,
		},
	});
	await record(tx, {
		orgId: org.id,
		actorUserId: null,
		action: 'org.create',
		targetType: 'org',
		targetId: org.id,
		data: audited(source),
	});
	return org.id;
}

/// The WireCloud team in `orgId`, created (`custom`, without a key), woken
/// or renamed.
export async function ensureTeam(
	tx: Tx,
	issuer: string,
	orgId: string,
	team: { id: string; name: string },
	source: Source
): Promise<Team> {
	const audit = (id: string, action: 'team.create' | 'team.update') =>
		record(tx, {
			orgId,
			actorUserId: null,
			action,
			targetType: 'team',
			targetId: id,
			data: { teamId: id, ...audited(source) },
		});
	const ref = await findRef(tx, 'team', issuer, team.id);
	if (ref) {
		const found = await tx.team.findUnique({ where: { id: ref.localId } });
		if (found?.organizationId === orgId) {
			if (found.name !== team.name || found.dormantAt) {
				await tx.team.update({
					where: { id: found.id },
					data: {
						name: team.name,
						dormantAt: null,
						updatedAt: new Date(),
					},
				});
				await audit(found.id, 'team.update');
			}
			return found;
		}
		await dropRef(tx, ref, source, orgId);
	}
	const created = await tx.team.create({
		data: {
			id: randomUUID(),
			name: team.name,
			organizationId: orgId,
			createdAt: new Date(),
		},
	});
	await tx.externalRef.create({
		data: {
			entityType: 'team',
			localId: created.id,
			issuer,
			externalId: team.id,
		},
	});
	await audit(created.id, 'team.create');
	return created;
}

/// Into the team, with a `team_key` request or the dormant wraps back.
export const addToTeam = (
	tx: Tx,
	team: Team,
	member: MemberRef,
	source: Source
) => addMember(tx, team, member, null, audited(source));

/// Out of the team (no-op if not in it): the wraps stay, dormant, and the
/// team key becomes stale. Call it under the org lock.
export async function removeFromTeam(
	tx: Tx,
	team: Team,
	member: MemberRef,
	source: Source
) {
	if (
		(await tx.teamMember.count({
			where: { teamId: team.id, userId: member.userId },
		})) === 0
	) {
		return;
	}
	await departTeams(tx, member, [team.id]);
	await record(tx, {
		orgId: team.organizationId,
		actorUserId: null,
		action: 'team.member.remove',
		targetType: 'team',
		targetId: team.id,
		data: { teamId: team.id, memberId: member.id, ...audited(source) },
	});
}

/// The role WireCloud gives, also for the last key holder. A demotion keeps
/// what `demote` deletes, unusable: the org key grant (only managers use
/// one) and the wraps of teams outside their own become dormant, and those
/// keys stale. A promotion asks for the org key. Call it under the org lock.
export async function alignRole(
	tx: Tx,
	member: MemberRef & { role: string },
	role: string,
	source: Source
) {
	if (member.role === role) return;
	const orgId = member.organizationId;
	await tx.member.update({ where: { id: member.id }, data: { role } });
	if (isManager(member.role) && !isManager(role)) {
		const held = await tx.orgKeyGrant.count({
			where: { memberId: member.id },
		});
		if (held) await orgKeyLost(tx, orgId);
		await managerLeft(tx, member, held > 0);
		await retireWraps(tx, member, await wrapsOutsideTeams(tx, member));
	} else if (!isManager(member.role) && isManager(role)) {
		await requestOrgKey(tx, orgId, member.id);
	}
	await record(tx, {
		orgId,
		actorUserId: null,
		action: 'member.role.update',
		targetType: 'member',
		targetId: member.id,
		data: { from: member.role, to: role, ...audited(source) },
	});
}

/// The membership becomes dormant (no-op if it is): its key and recovery
/// requests go, it leaves every team of the organisation, and what it could
/// open is stale (the org key if it ever held it, the team keys it holds
/// wraps of, the vaults with a grant to it); grants and wraps stay. With
/// `source.at` it keeps that time and the teams it left for
/// `wakeMembership`. Call it under the org lock.
export async function revokeMembership(
	tx: Tx,
	member: MemberRef & { dormantAt: Date | null },
	source: Source
) {
	const orgId = member.organizationId;
	const held = await tx.orgKeyGrant.count({ where: { memberId: member.id } });
	// A manager who left for good, also one dormant already (a suspension
	// before): not for a suspension or the end of the read-only time, which
	// pass (and the org is unreadable meanwhile).
	const { role } = await tx.member.findUniqueOrThrow({
		where: { id: member.id },
	});
	if (isManager(role) && !source.temporary) {
		await managerLeft(tx, member, held > 0);
	}
	if (member.dormantAt) return;
	// Requests first, as in `revokeMember`.
	await tx.keyRequest.deleteMany({ where: { orgId, memberId: member.id } });
	await tx.recoveryRequest.deleteMany({ where: { memberId: member.id } });
	const left =
		source.at &&
		(
			await tx.teamMember.findMany({
				where: {
					userId: member.userId,
					team: { organizationId: orgId },
				},
				select: { teamId: true },
			})
		).map((t) => t.teamId);
	await tx.member.update({
		where: { id: member.id },
		data: {
			dormantAt: new Date(),
			revokedAt: source.at ?? null,
			revokedTeams: left ?? Prisma.DbNull,
		},
	});
	const teams = await tx.team.findMany({
		where: { organizationId: orgId },
		select: { id: true },
	});
	await departTeams(
		tx,
		member,
		teams.map((t) => t.id)
	);
	if (held) await orgKeyLost(tx, orgId);
	await exposeVaults(tx, {
		grants: { some: { granteeType: 'member', granteeId: member.id } },
	});
	// Its item grants stay but count as absent (`grantsFor`); the items get
	// new keys without them.
	await exposeItems(tx, {
		OR: [memberGrants(member), userGrants(member.userId)],
	});
	await record(tx, {
		orgId,
		actorUserId: null,
		action: 'member.dormant',
		targetType: 'member',
		targetId: member.id,
		data: audited(source),
	});
}

/// Wakes a membership the end of a booking made dormant: like a sign-in
/// does, but without the `members` limit (it was a member already), with
/// the all-members team and the teams it left back unless they are dormant
/// now. Audited once, as `member.wake`. Call it under the org lock.
export async function wakeMembership(
	tx: Tx,
	member: MemberRef & { revokedTeams: Prisma.JsonValue },
	source: { eventId: string; revokedBy?: string }
) {
	const orgId = member.organizationId;
	await tx.member.update({
		where: { id: member.id },
		data: { dormantAt: null, revokedAt: null, revokedTeams: Prisma.DbNull },
	});
	const teams = await tx.team.findMany({
		where: {
			organizationId: orgId,
			dormantAt: null,
			OR: [
				{ kind: 'all' },
				{ id: { in: (member.revokedTeams ?? []) as string[] } },
			],
		},
	});
	for (const team of teams) {
		await addMember(tx, team, member, null, {}, false);
	}
	await requestOrgKey(tx, orgId, member.id);
	await record(tx, {
		orgId,
		actorUserId: null,
		action: 'member.wake',
		targetType: 'member',
		targetId: member.id,
		data: {
			...audited(source),
			...(source.revokedBy && { revokedBy: source.revokedBy }),
		},
	});
}

/// The member's teams in line with the contract's: missing ones joined,
/// managed ones not named left, unless the list was truncated or the member
/// joined the team after the contract was issued (`issuedAt`, seconds). Teams
/// without a ref (the all-members team) stay as they are.
async function alignTeams(
	tx: Tx,
	issuer: string,
	member: MemberRef,
	teams: ContractMembership['teams'],
	truncated: boolean,
	issuedAt: number,
	source: Source
) {
	const named = new Set<string>();
	for (const t of teams) {
		const team = await ensureTeam(
			tx,
			issuer,
			member.organizationId,
			t,
			source
		);
		named.add(team.id);
		await addToTeam(tx, team, member, source);
	}
	if (truncated) return;
	const mine = await tx.team.findMany({
		where: {
			organizationId: member.organizationId,
			id: { notIn: [...named] },
			members: {
				some: {
					userId: member.userId,
					OR: [
						{ createdAt: null },
						{ createdAt: { lte: new Date(issuedAt * 1000) } },
					],
				},
			},
		},
	});
	const managed = new Set(
		(
			await tx.externalRef.findMany({
				where: {
					entityType: 'team',
					issuer,
					localId: { in: mine.map((t) => t.id) },
				},
				select: { localId: true },
			})
		).map((r) => r.localId)
	);
	for (const team of mine.filter((t) => managed.has(t.id))) {
		await removeFromTeam(tx, team, member, source);
	}
}

/// The org's seats taken: active members but service accounts. A locking
/// read sees the members committed meanwhile, not the transaction's
/// snapshot; call it under the locked plan row, which serializes it.
async function seatsTaken(tx: Tx, orgId: string) {
	const [row] = await tx.$queryRaw<{ n: bigint }[]>`
		SELECT COUNT(*) AS n FROM Member m JOIN User u ON u.id = m.userId
		WHERE m.organizationId = ${orgId} AND m.dormantAt IS NULL
		AND u.serviceOrgId IS NULL LOCK IN SHARE MODE`;
	return Number(row.n);
}

/// The `WcSeatRefusal` of `userId` in `orgId` was created or deleted.
const seatAudit = (
	tx: Tx,
	action: 'seat.refusal.create' | 'seat.refusal.delete',
	userId: string,
	orgId: string
) =>
	record(tx, {
		orgId,
		actorUserId: null,
		action,
		targetType: 'user',
		targetId: userId,
		data: audited({}),
	});

/// One company of the contract, under its org lock: organisation, plan,
/// membership (a new or woken one only with a free seat of `members`, else a
/// `WcSeatRefusal`; a dormant one only by a contract issued after it went
/// dormant), role and teams. The organisation's id.
async function applyCompany(
	tx: Tx,
	input: { userId: string; issuer: string; issuedAt: number },
	company: ContractMembership,
	truncated: boolean
) {
	const { userId, issuer, issuedAt } = input;
	const source: Source = {};
	// A new organisation has no keys yet: nothing to lock.
	const orgId = await ensureOrg(tx, issuer, company, source);
	await setPlan(tx, { orgId }, company.plan, issuedAt, audited(source));
	let member = await tx.member.findUnique({
		where: { organizationId_userId: { organizationId: orgId, userId } },
	});
	// A token from before the revocation must not undo it.
	if (member?.dormantAt && issuedAt * 1000 <= member.dormantAt.getTime()) {
		return orgId;
	}
	if (!member || member.dormantAt) {
		// lockOrg → WcPlan, the order of every writer of the plan row (the
		// snapshot and the org events write it under the org lock, without
		// locking it first): `lockOrg` locks nothing while the org has no
		// keys, and two first sign-ins must not share the last seat.
		await tx.$queryRaw`SELECT id FROM WcPlan WHERE orgId = ${orgId} FOR UPDATE`;
		const { members: seats } = await limitsOf(tx, { orgId });
		if (seats !== undefined && (await seatsTaken(tx, orgId)) >= seats) {
			const { count } = await tx.wcSeatRefusal.createMany({
				data: [{ userId, orgId }],
				skipDuplicates: true,
			});
			if (count > 0) {
				await seatAudit(tx, 'seat.refusal.create', userId, orgId);
			}
			return orgId;
		}
		member = member
			? await tx.member.update({
					where: { id: member.id },
					data: {
						dormantAt: null,
						revokedAt: null,
						revokedTeams: Prisma.DbNull,
					},
				})
			: await tx.member.create({
					data: {
						id: randomUUID(),
						organizationId: orgId,
						userId,
						role: company.toolRole,
						createdAt: new Date(),
					},
				});
		const { count } = await tx.wcSeatRefusal.deleteMany({
			where: { userId, orgId },
		});
		if (count > 0) {
			await seatAudit(tx, 'seat.refusal.delete', userId, orgId);
		}
		await join(tx, member, null, audited(source));
		await requestOrgKey(tx, orgId, member.id);
	}
	// Teams first: a demotion then retires only the wraps of teams the
	// member is really out of.
	await alignTeams(
		tx,
		issuer,
		member,
		company.teams,
		truncated,
		issuedAt,
		source
	);
	await alignRole(tx, member, company.toolRole, source);
	return orgId;
}

/// Prisma's code of `error`; a deadlock in a raw statement (P2010 with the
/// adapter's `TransactionWriteConflict`, such as the seat count) counts as
/// P2034, as one in a model query does.
function codeOf(error: Prisma.PrismaClientKnownRequestError) {
	const cause = (
		error.meta?.driverAdapterError as
			{ cause?: { kind?: string } } | undefined
	)?.cause;
	return error.code === 'P2010' && cause?.kind === 'TransactionWriteConflict'
		? 'P2034'
		: error.code;
}

/// Runs `run` once more after error `code`: two first sign-ins of one
/// company race for its organisation, teams or refs (unique, P2002), and the
/// loser finds them; a deadlock (P2034) with a concurrent snapshot or event.
async function retried<T>(run: () => Promise<T>, code = 'P2002') {
	try {
		return await run();
	} catch (error) {
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			codeOf(error) === code
		) {
			return run();
		}
		throw error;
	}
}

/// Brings the user's own memberships in line with a contract issued at
/// `issuedAt` (seconds), one transaction per company (VERTRAG.md 8.2: per
/// user, every member reconciles at their own sign-in). Active memberships
/// in organisations of `issuer` whose company the contract does not name (an
/// unknown role included: no access there) become dormant, unless the
/// organisation is suspended. The private plan comes from `privatePlan`. A
/// service account belongs to the tool and is never touched. A deadlock
/// (the seat count against a concurrent snapshot, say) runs it once more:
/// it only brings things in line, so a second run changes nothing twice.
export const applyContract = (input: ContractInput) =>
	retried(() => reconcile(input), 'P2034');

type ContractInput = {
	userId: string;
	issuer: string;
	issuedAt: number;
	contract: Contract;
};

async function reconcile(input: ContractInput): Promise<void> {
	const { userId, issuer, issuedAt, contract } = input;
	const user = await prisma.user.findUnique({ where: { id: userId } });
	if (!user || user.serviceOrgId !== null) return;
	for (const company of contract.unknownRoles) {
		app.log.warn({ code: 'WC-UR', company }, 'Unknown WireCloud tool role');
	}
	const named = new Set<string>();
	for (const company of contract.memberships) {
		named.add(
			await retried(() =>
				prisma.$transaction(
					(tx) =>
						applyCompany(
							tx,
							input,
							company,
							contract.teamsTruncated
						),
					{ timeout: 60_000 }
				)
			)
		);
	}

	// "No seat" holds only while the contract names the company.
	const refused = await prisma.wcSeatRefusal.findMany({
		where: { userId, orgId: { notIn: [...named] } },
	});
	for (const { orgId } of refused) {
		await prisma.$transaction(async (tx) => {
			const { count } = await tx.wcSeatRefusal.deleteMany({
				where: { userId, orgId },
			});
			if (count > 0) {
				await seatAudit(tx, 'seat.refusal.delete', userId, orgId);
			}
		});
	}

	// Dormant ones too: a manager the contract leaves out has left for good
	// (`revokeMembership`).
	const left = await prisma.member.findMany({
		where: { userId, organizationId: { notIn: [...named] } },
		select: { organizationId: true },
	});
	const missing = await prisma.externalRef.findMany({
		where: {
			entityType: 'org',
			issuer,
			localId: { in: left.map((m) => m.organizationId) },
		},
	});
	for (const { localId: orgId } of missing) {
		await prisma.$transaction(async (tx) => {
			await lockOrg(tx, orgId);
			const member = await tx.member.findUnique({
				where: {
					organizationId_userId: { organizationId: orgId, userId },
				},
			});
			const plan = await tx.wcPlan.findUnique({ where: { orgId } });
			// Review Focus 1: a suspended company stays readable.
			if (!member || plan?.suspendedAt) return;
			await revokeMembership(tx, member, {});
		});
	}

	await prisma.$transaction((tx) =>
		setPlan(tx, { userId }, contract.privatePlan, issuedAt, audited({}))
	);
}
