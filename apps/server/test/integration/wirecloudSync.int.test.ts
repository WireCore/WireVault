import { randomUUID } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import prisma from '../../src/database';
import { Prisma } from '../../src/generated/prisma/client';
import type {
	Contract,
	ContractMembership,
	Plan,
	RoleKey,
} from '../../src/lib/wirecloud';
import { requestOrgKey } from '../../src/services/OrgService';
import { requestTeamKey } from '../../src/services/TeamKeyService';
import {
	addToTeam,
	applyContract,
} from '../../src/services/WireCloudSyncService';
import { waitForStatement } from '../helpers/locks';
import {
	WRAP,
	type Who,
	account,
	api,
	auth,
	createOrgVault,
	grantOrgKeys,
	memberId,
	pub,
	resetDatabase,
	setKeys,
	setMembershipKey,
} from '../helpers/org';
import {
	createServiceAccount,
	createToken,
	newToken,
} from '../helpers/serviceAccount';

/// The WireCloud contract (phase 2e, task 2): `applyContract` turns
/// companies into organisations, tool roles into member roles and WireCloud
/// teams into teams, and a membership WireCloud took away becomes dormant:
/// its rows and wraps stay, but nothing reaches it any more. The tests call
/// `applyContract` directly and check the effect through the ordinary
/// routes, so they run in `local` mode.

const ISSUER = 'https://cloud.example.com';
const T1 = { id: 'team-1', name: 'Ops' };
const T2 = { id: 'team-2', name: 'Dev' };

// Strictly increasing `iat`s ahead of the clock: every contract is newer
// than whatever the one before wrote.
let clock = Math.floor(Date.now() / 1000);
const iat = () => (clock += 10);

const membership = (
	company: string,
	toolRole: RoleKey,
	teams: { id: string; name: string }[] = [],
	plan: Plan | null = null
): ContractMembership => ({
	company,
	name: `Company ${company}`,
	toolRole,
	teams,
	plan,
});

const contract = (
	memberships: ContractMembership[],
	extra: Partial<Contract> = {}
): Contract => ({
	memberships,
	unknownRoles: [],
	privateAccess: true,
	privatePlan: null,
	teamsTruncated: false,
	image: null,
	error: null,
	...extra,
});

const apply = (who: { id: string }, c: Contract, issuedAt = iat()) =>
	applyContract({ userId: who.id, issuer: ISSUER, issuedAt, contract: c });

const refOf = (entityType: 'org' | 'team', externalId: string) =>
	prisma.externalRef.findUnique({
		where: {
			entityType_issuer_externalId: {
				entityType,
				issuer: ISSUER,
				externalId,
			},
		},
	});
const orgOf = async (company: string) => (await refOf('org', company))!.localId;
const teamOf = async (team: { id: string }) =>
	(await refOf('team', team.id))!.localId;

const memberRow = (orgId: string, who: { id: string }) =>
	prisma.member.findUnique({
		where: {
			organizationId_userId: { organizationId: orgId, userId: who.id },
		},
	});
/// The seat refusal events of `who` in `orgId`, oldest first.
const seatAudits = async (orgId: string, who: { id: string }) =>
	(
		await prisma.auditEvent.findMany({
			where: {
				orgId,
				targetId: who.id,
				action: { startsWith: 'seat.refusal.' },
			},
			orderBy: { createdAt: 'asc' },
		})
	).map((e) => e.action);
const inTeam = async (teamId: string, who: { id: string }) =>
	(await prisma.teamMember.count({ where: { teamId, userId: who.id } })) > 0;

type SyncTeam = {
	id: string;
	key: null | { stale: boolean; grant: { envelope: string } | null };
};
type SyncOrg = {
	id: string;
	role: string;
	orgKey: null | { stale: boolean; grant: { envelope: string } | null };
	keyHeldByActive?: boolean;
	teams: SyncTeam[];
};
const sync = async (who: Who) => {
	const response = await api('GET', '/api/v1/sync', who);
	expect(response.statusCode).toBe(200);
	return response.json<{ orgs: SyncOrg[]; vaults: { id: string }[] }>();
};
const syncOrg = async (who: Who, orgId: string) =>
	(await sync(who)).orgs.find((o) => o.id === orgId);

const requestsOf = async (who: Who) => {
	const response = await api('GET', '/api/v1/key-requests', who);
	expect(response.statusCode).toBe(200);
	return response.json<{ id: string; kind: string }[]>();
};

/// Fulfils every request `by` can.
async function fulfilAll(by: Who) {
	for (const req of await requestsOf(by)) {
		const done = await api('POST', `/api/v1/key-requests/${req.id}`, by, {
			envelope: WRAP,
			orgKeyId: 1,
		});
		expect(done.statusCode).toBe(204);
	}
}

/// The first key of a team, by `who`: their own wrap and the org wrap.
async function setTeamKey(who: Who, orgId: string, teamId: string) {
	const response = await api('PUT', `/api/v1/teams/${teamId}/keys`, who, {
		keyId: 1,
		publicKey: pub(7),
		grants: [
			{
				granteeType: 'member',
				granteeId: await memberId(orgId, who),
				envelope: WRAP,
			},
			{
				granteeType: 'org',
				granteeId: orgId,
				envelope: WRAP,
				orgKeyId: 1,
			},
		],
	});
	expect(response.statusCode).toBe(201);
}

const wrapsOf = (teamId: string, member: string) =>
	prisma.teamKeyGrant.count({ where: { teamId, granteeId: member } });

/// A company with keys: alice its owner (org key, membership key) in T1, bob
/// with `role` in `teams` and a membership key; an admin bob holds the org
/// key.
async function company(role: RoleKey = 'admin', teams = [T1]) {
	const c = randomUUID();
	const alice = await account('alice');
	const bob = await account('bob');
	await apply(alice, contract([membership(c, 'owner', [T1])]));
	const orgId = await orgOf(c);
	await setKeys(alice, orgId);
	await apply(bob, contract([membership(c, role, teams)]));
	const bobId = await memberId(orgId, bob);
	await setMembershipKey(bob, orgId, pub(4));
	if (role !== 'member') await grantOrgKeys(alice);
	return { c, alice, bob, orgId, bobId };
}

/// `company` with a key for T1 that bob holds a wrap of.
async function companyWithTeamKey(role: RoleKey = 'admin') {
	const found = await company(role);
	const t1 = await teamOf(T1);
	await setTeamKey(found.alice, found.orgId, t1);
	await fulfilAll(found.alice);
	expect(await wrapsOf(t1, found.bobId)).toBe(1);
	return { ...found, t1 };
}

beforeEach(async () => {
	await resetDatabase();
	await prisma.externalRef.deleteMany();
});

test('creates org, membership, teams and refs on first contract', async () => {
	const alice = await account('alice');
	const c = randomUUID();
	await apply(
		alice,
		contract(
			[
				membership(c, 'owner', [T1], {
					key: 'pro',
					limits: { members: 5 },
				}),
			],
			{ privatePlan: { key: 'free', limits: { vaults: 3 } } }
		)
	);

	const orgId = await orgOf(c);
	const org = await prisma.organization.findUniqueOrThrow({
		where: { id: orgId },
	});
	expect(org.name).toBe(`Company ${c}`);
	expect(org.slug).toBe(`wc-${c}`);
	expect(JSON.parse(org.metadata!)).toEqual({ kind: 'company' });
	const member = await memberRow(orgId, alice);
	expect(member).toMatchObject({ role: 'owner', dormantAt: null });
	const teamId = await teamOf(T1);
	const team = await prisma.team.findUniqueOrThrow({ where: { id: teamId } });
	expect(team).toMatchObject({
		name: 'Ops',
		kind: 'custom',
		organizationId: orgId,
		memberCount: 1,
	});
	expect(await inTeam(teamId, alice)).toBe(true);
	expect(
		await prisma.wcPlan.findUniqueOrThrow({ where: { orgId } })
	).toMatchObject({ planKey: 'pro', limits: { members: 5 }, userId: null });
	expect(
		await prisma.wcPlan.findUniqueOrThrow({ where: { userId: alice.id } })
	).toMatchObject({ planKey: 'free', limits: { vaults: 3 }, orgId: null });
	const created = await prisma.auditEvent.findFirstOrThrow({
		where: { orgId, action: 'org.create' },
	});
	expect(created.actorUserId).toBeNull();
	expect(created.data).toMatchObject({ source: 'wirecloud' });

	// A taken slug gets a suffix.
	await prisma.organization.create({
		data: {
			id: randomUUID(),
			name: 'Other',
			slug: 'wc-taken-co',
			createdAt: new Date(),
		},
	});
	await apply(
		alice,
		contract([membership(c, 'owner'), membership('Taken Co', 'member')])
	);
	const other = await prisma.organization.findUniqueOrThrow({
		where: { id: await orgOf('Taken Co') },
	});
	expect(other.slug).toMatch(/^wc-taken-co-[0-9a-f]{8}$/);

	// The ordinary routes see the organisation.
	expect((await syncOrg(alice, orgId))?.role).toBe('owner');
});

test('second contract aligns name, role and teams', async () => {
	const alice = await account('alice');
	const bob = await account('bob');
	const c = randomUUID();
	await apply(alice, contract([membership(c, 'owner')]));
	await apply(bob, contract([membership(c, 'admin', [T1, T2])]));
	const orgId = await orgOf(c);
	const [t1, t2] = [await teamOf(T1), await teamOf(T2)];

	const T3 = { id: 'team-3', name: 'Sales' };
	await apply(
		bob,
		contract([
			{
				...membership(c, 'member', [
					{ ...T2, name: 'Development' },
					T3,
				]),
				name: 'Renamed',
			},
		])
	);
	const t3 = await teamOf(T3);
	expect(
		(await prisma.organization.findUniqueOrThrow({ where: { id: orgId } }))
			.name
	).toBe('Renamed');
	expect((await memberRow(orgId, bob))?.role).toBe('member');
	expect(await inTeam(t1, bob)).toBe(false);
	expect(await inTeam(t2, bob)).toBe(true);
	expect(await inTeam(t3, bob)).toBe(true);
	// A team nobody's contract names any more stays.
	expect(await prisma.team.count({ where: { id: t1 } })).toBe(1);
	expect(
		(await prisma.team.findUniqueOrThrow({ where: { id: t2 } })).name
	).toBe('Development');
	const role = await prisma.auditEvent.findFirstOrThrow({
		where: { orgId, action: 'member.role.update' },
	});
	expect(role.actorUserId).toBeNull();
	expect(role.data).toMatchObject({
		from: 'admin',
		to: 'member',
		source: 'wirecloud',
	});
});

test('removed company makes the membership dormant', async () => {
	const { alice, bob, orgId, bobId, t1 } = await companyWithTeamKey();
	const vault = await createOrgVault(alice, orgId);
	expect(vault.statusCode).toBe(201);
	expect((await sync(bob)).vaults).toHaveLength(1);

	await apply(bob, contract([]));

	expect((await memberRow(orgId, bob))?.dormantAt).not.toBeNull();
	const members = await api('GET', `/api/v1/orgs/${orgId}/members`, bob);
	expect(members.statusCode).toBe(404);
	const seen = await sync(bob);
	expect(seen.orgs.map((o) => o.id)).not.toContain(orgId);
	expect(seen.vaults).toEqual([]);
	// The owner's member list no longer names bob.
	const listed = await api('GET', `/api/v1/orgs/${orgId}/members`, alice);
	expect(
		listed.json<{ memberId: string }[]>().map((m) => m.memberId)
	).not.toContain(bobId);
	// No key request to or from bob, not even for a team key he lacks in a
	// team that still lists him (written past the routes).
	expect(await requestsOf(bob)).toEqual([]);
	expect(await prisma.keyRequest.count({ where: { memberId: bobId } })).toBe(
		0
	);
	const t2 = await prisma.team.create({
		data: {
			id: randomUUID(),
			name: 'Extra',
			organizationId: orgId,
			createdAt: new Date(),
		},
	});
	await prisma.teamMember.create({
		data: { id: randomUUID(), teamId: t2.id, userId: bob.id },
	});
	await prisma.teamKey.create({
		data: { teamId: t2.id, keyId: 1, publicKey: Buffer.alloc(32, 7) },
	});
	await requestTeamKey(prisma, t2);
	await requestOrgKey(prisma, orgId);
	expect(await prisma.keyRequest.count({ where: { memberId: bobId } })).toBe(
		0
	);
	// The wraps stay; what bob could open is stale.
	expect(await wrapsOf(t1, bobId)).toBe(1);
	expect(await prisma.orgKeyGrant.count({ where: { memberId: bobId } })).toBe(
		1
	);
	expect(
		(await prisma.teamKey.findUniqueOrThrow({ where: { teamId: t1 } }))
			.stale
	).toBe(true);
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(true);
	expect(await inTeam(t1, bob)).toBe(false);
	const dormant = await prisma.auditEvent.findFirstOrThrow({
		where: { orgId, action: 'member.dormant' },
	});
	expect(dormant.actorUserId).toBeNull();
	expect(dormant.data).toMatchObject({ source: 'wirecloud' });
});

test('dormant sole team key holder: team shows keyHeldByActive false to admins', async () => {
	const { alice, bob, c, orgId } = await company('admin', [T2]);
	const carol = await account('carol');
	await apply(carol, contract([membership(c, 'member')]));
	// Bob, not alice, sets the key of T2: his and the org wrap.
	const t2 = await teamOf(T2);
	await setTeamKey(bob, orgId, t2);
	type Listed = { id: string; keyHeldByActive?: boolean };
	const listed = async (who: Who) => {
		const response = await api('GET', `/api/v1/orgs/${orgId}/teams`, who);
		expect(response.statusCode).toBe(200);
		return response.json<Listed[]>().find((t) => t.id === t2);
	};
	expect((await listed(alice))?.keyHeldByActive).toBe(true);
	expect((await syncOrg(alice, orgId))?.keyHeldByActive).toBe(true);

	await apply(bob, contract([]));

	expect((await listed(alice))?.keyHeldByActive).toBe(false);
	// Only for owners and admins.
	expect(await listed(carol)).not.toHaveProperty('keyHeldByActive');
	expect(await syncOrg(carol, orgId)).not.toHaveProperty('keyHeldByActive');
	// The org key: alice holds it.
	expect((await syncOrg(alice, orgId))?.keyHeldByActive).toBe(true);
	await apply(alice, contract([]));
	await apply(carol, contract([membership(c, 'admin')]));
	expect((await syncOrg(carol, orgId))?.keyHeldByActive).toBe(false);
});

test('returning company revives the membership and its old wraps work', async () => {
	const { alice, bob, c, orgId, bobId, t1 } = await companyWithTeamKey();
	const all = await prisma.team.findFirstOrThrow({
		where: { organizationId: orgId, kind: 'all' },
	});
	await setTeamKey(alice, orgId, all.id);
	await fulfilAll(alice);
	expect(await wrapsOf(all.id, bobId)).toBe(1);
	await apply(bob, contract([]));
	expect(await inTeam(all.id, bob)).toBe(false);

	await apply(bob, contract([membership(c, 'admin', [T1])]));

	expect((await memberRow(orgId, bob))?.dormantAt).toBeNull();
	expect(await inTeam(t1, bob)).toBe(true);
	expect(await inTeam(all.id, bob)).toBe(true);
	const org = await syncOrg(bob, orgId);
	expect(org?.orgKey?.grant).toEqual({ envelope: WRAP });
	expect(org?.teams.find((t) => t.id === t1)?.key?.grant).toEqual({
		envelope: WRAP,
	});
	expect(org?.teams.find((t) => t.id === all.id)?.key?.grant).toEqual({
		envelope: WRAP,
	});
	// Bob holds everything again: nothing to ask for.
	expect(await prisma.keyRequest.count({ where: { memberId: bobId } })).toBe(
		0
	);
	const joined = await prisma.auditEvent.findMany({
		where: { orgId, action: 'member.join', targetId: bobId },
	});
	expect(joined).toHaveLength(2);
	expect(joined.every((e) => e.actorUserId === null)).toBe(true);
});

test('older contract does not revive a dormant membership', async () => {
	const { bob, c, orgId } = await company();
	await apply(bob, contract([]));
	const { dormantAt } = (await memberRow(orgId, bob))!;

	// Issued before the revocation.
	await apply(
		bob,
		contract([membership(c, 'admin', [T1])]),
		Math.floor(dormantAt!.getTime() / 1000) - 60
	);

	expect((await memberRow(orgId, bob))?.dormantAt).toEqual(dormantAt);
	expect((await sync(bob)).orgs.map((o) => o.id)).not.toContain(orgId);
});

test('missing company of a suspended org keeps the membership', async () => {
	const { bob, orgId } = await company();
	await prisma.wcPlan.create({ data: { orgId, suspendedAt: new Date() } });

	await apply(bob, contract([]));

	expect((await memberRow(orgId, bob))?.dormantAt).toBeNull();
	expect((await syncOrg(bob, orgId))?.role).toBe('admin');
});

test('team left via contract keeps the wrap but sync no longer delivers it', async () => {
	const { bob, c, orgId, bobId, t1 } = await companyWithTeamKey('admin');
	expect(
		(await syncOrg(bob, orgId))?.teams.find((t) => t.id === t1)?.key?.grant
	).toEqual({ envelope: WRAP });

	await apply(bob, contract([membership(c, 'admin', [])]));

	expect(await inTeam(t1, bob)).toBe(false);
	expect(await wrapsOf(t1, bobId)).toBe(1);
	const team = (await syncOrg(bob, orgId))?.teams.find((t) => t.id === t1);
	// Not even to an admin, who otherwise gets wraps of teams outside his own.
	expect(team?.key).toMatchObject({ stale: true, grant: null });
	const envelopes = await api(
		'GET',
		`/api/v1/orgs/${orgId}/membership-key/envelopes`,
		bob
	);
	expect(
		envelopes.json<{ teamKeyGrants: { teamId: string }[] }>().teamKeyGrants
	).toEqual([]);
	// Back in the team, the wrap works again.
	await apply(bob, contract([membership(c, 'admin', [T1])]));
	expect(
		(await syncOrg(bob, orgId))?.teams.find((t) => t.id === t1)?.key?.grant
	).toEqual({ envelope: WRAP });
});

test('demotion via contract keeps foreign team wraps but stops delivering them', async () => {
	const { alice, bob, c, orgId, bobId } = await company('admin', []);
	// Alice brings T2 along; bob sets its key without being in it.
	await apply(alice, contract([membership(c, 'owner', [T1, T2])]));
	const t2 = await teamOf(T2);
	await setTeamKey(bob, orgId, t2);
	expect(
		(await syncOrg(bob, orgId))?.teams.find((t) => t.id === t2)?.key?.grant
	).toEqual({ envelope: WRAP });

	await apply(bob, contract([membership(c, 'member')]));

	expect((await memberRow(orgId, bob))?.role).toBe('member');
	expect(await wrapsOf(t2, bobId)).toBe(1);
	expect(await prisma.orgKeyGrant.count({ where: { memberId: bobId } })).toBe(
		1
	);
	const org = await syncOrg(bob, orgId);
	expect(org?.orgKey).toMatchObject({ stale: true, grant: null });
	expect(org?.teams.find((t) => t.id === t2)?.key).toMatchObject({
		stale: true,
		grant: null,
	});
});

test('demotion together with joining a team keeps that team key fresh', async () => {
	const { alice, bob, c, orgId, bobId } = await company('admin', []);
	await apply(alice, contract([membership(c, 'owner', [T1, T2])]));
	const t2 = await teamOf(T2);
	await setTeamKey(bob, orgId, t2);
	// Without the org key, whose loss would make T2's key stale anyway.
	await prisma.orgKeyGrant.deleteMany({ where: { memberId: bobId } });

	await apply(bob, contract([membership(c, 'member', [T2])]));

	expect(await inTeam(t2, bob)).toBe(true);
	expect(
		(await prisma.teamKey.findUniqueOrThrow({ where: { teamId: t2 } }))
			.stale
	).toBe(false);
	expect(
		await prisma.teamKeyGrant.count({
			where: { teamId: t2, granteeType: 'member', granteeId: bobId },
		})
	).toBe(1);
});

test('an older contract keeps a team membership a later event added', async () => {
	const { bob, c, orgId, bobId } = await company('member', []);
	const t1 = await teamOf(T1);
	const before = Math.floor(Date.now() / 1000) - 60;
	await prisma.$transaction((tx) =>
		addToTeam(
			tx,
			{ id: t1, organizationId: orgId },
			{ id: bobId, organizationId: orgId, userId: bob.id },
			{ eventId: randomUUID() }
		)
	);

	await apply(bob, contract([membership(c, 'member', [])]), before);
	expect(await inTeam(t1, bob)).toBe(true);

	await apply(bob, contract([membership(c, 'member', [])]));
	expect(await inTeam(t1, bob)).toBe(false);
});

test('a deadlock runs the sign-in once more', async () => {
	const alice = await account('alice');
	const c = randomUUID();
	const spy = vi.spyOn(prisma, '$transaction').mockImplementationOnce(() =>
		Promise.reject(
			new Prisma.PrismaClientKnownRequestError('Deadlock found', {
				code: 'P2034',
				clientVersion: 'test',
			})
		)
	);
	try {
		await apply(alice, contract([membership(c, 'owner', [T1])]));
	} finally {
		spy.mockRestore();
	}

	expect((await memberRow(await orgOf(c), alice))?.role).toBe('owner');
	expect(await inTeam(await teamOf(T1), alice)).toBe(true);
});

test('a real deadlock with a concurrent transaction runs the sign-in once more', async () => {
	const alice = await account('alice');
	const bob = await account('bob');
	const c = randomUUID();
	const plan = { key: 'team', limits: { members: 2 } };
	await apply(alice, contract([membership(c, 'owner', [], plan)]));
	const orgId = await orgOf(c);
	const aliceId = (await memberRow(orgId, alice))!.id;

	let signedIn: Promise<void> | undefined;
	await prisma.$transaction(
		async (tx) => {
			// More rows written than the sign-in has: InnoDB rolls the
			// sign-in back, not this one.
			await tx.auditEvent.createMany({
				data: Array.from({ length: 50 }, () => ({ action: 'test' })),
			});
			await tx.$queryRaw`SELECT id FROM Member WHERE id = ${aliceId} FOR UPDATE`;
			// Bob's seat count waits on Alice's row, holding the plan row ...
			signedIn = apply(
				bob,
				contract([membership(c, 'member', [], plan)])
			);
			await waitForStatement(
				tx,
				'FROM Member m JOIN User u%serviceOrgId IS NULL LOCK IN SHARE MODE'
			);
			// ... which this takes now: a deadlock. It gets the row only once
			// the sign-in's transaction is rolled back.
			await tx.$queryRaw`SELECT id FROM WcPlan WHERE orgId = ${orgId} FOR UPDATE`;
		},
		{ timeout: 20_000 }
	);
	await signedIn;

	expect(await memberRow(orgId, bob)).toMatchObject({ dormantAt: null });
});

test('teams_truncated never removes teams', async () => {
	const alice = await account('alice');
	const c = randomUUID();
	await apply(alice, contract([membership(c, 'owner', [T1, T2])]));

	await apply(
		alice,
		contract([membership(c, 'owner', [])], { teamsTruncated: true })
	);

	expect(await inTeam(await teamOf(T1), alice)).toBe(true);
	expect(await inTeam(await teamOf(T2), alice)).toBe(true);
});

test('members limit refuses a new member and records a refusal; a seat freed later admits them', async () => {
	const alice = await account('alice');
	const bob = await account('bob');
	const c = randomUUID();
	const plan = { key: 'solo', limits: { members: 1 } };
	await apply(alice, contract([membership(c, 'owner', [], plan)]));
	const orgId = await orgOf(c);
	// A service account takes no seat.
	const service = await prisma.user.create({
		data: {
			id: randomUUID(),
			name: 'Provisioner',
			email: 'provisioner@example.com',
			serviceOrgId: orgId,
		},
	});
	await prisma.member.create({
		data: {
			id: randomUUID(),
			organizationId: orgId,
			userId: service.id,
			role: 'member',
			createdAt: new Date(),
		},
	});
	const other = randomUUID();

	await apply(
		bob,
		contract([
			membership(c, 'member', [T1], plan),
			membership(other, 'member'),
		])
	);

	expect(await memberRow(orgId, bob)).toBeNull();
	expect(
		await prisma.wcSeatRefusal.count({ where: { userId: bob.id, orgId } })
	).toBe(1);
	// Recorded once, also when the next sign-in is refused again.
	await apply(bob, contract([membership(c, 'member', [T1], plan)]));
	expect(await seatAudits(orgId, bob)).toEqual(['seat.refusal.create']);
	// Only that company: the other one admitted bob.
	expect(await memberRow(await orgOf(other), bob)).not.toBeNull();

	// Alice leaves: her dormant membership frees the seat.
	await apply(alice, contract([]));
	await apply(bob, contract([membership(c, 'member', [T1], plan)]));

	expect((await memberRow(orgId, bob))?.dormantAt).toBeNull();
	expect(await inTeam(await teamOf(T1), bob)).toBe(true);
	expect(
		await prisma.wcSeatRefusal.count({ where: { userId: bob.id } })
	).toBe(0);
	expect(await seatAudits(orgId, bob)).toEqual([
		'seat.refusal.create',
		'seat.refusal.delete',
	]);
});

test('simultaneous first sign-ins before the org has keys take no seat past the limit', async () => {
	const alice = await account('alice');
	const c = randomUUID();
	const plan = { key: 'duo', limits: { members: 2 } };
	await apply(alice, contract([membership(c, 'owner', [], plan)]));
	const others = await Promise.all(
		['bob', 'carol', 'dave'].map((name) => account(name))
	);

	await Promise.all(
		others.map((who) =>
			apply(who, contract([membership(c, 'member', [], plan)]))
		)
	);

	expect(
		await prisma.member.count({
			where: { organizationId: await orgOf(c), dormantAt: null },
		})
	).toBe(2);
	expect(await prisma.wcSeatRefusal.count()).toBe(2);
});

test('a refusal goes once the contract no longer names its company', async () => {
	const alice = await account('alice');
	const bob = await account('bob');
	const c = randomUUID();
	const plan = { key: 'solo', limits: { members: 1 } };
	await apply(alice, contract([membership(c, 'owner', [], plan)]));
	await apply(bob, contract([membership(c, 'member', [], plan)]));
	expect(
		await prisma.wcSeatRefusal.count({ where: { userId: bob.id } })
	).toBe(1);

	await apply(bob, contract([]));

	expect(
		await prisma.wcSeatRefusal.count({ where: { userId: bob.id } })
	).toBe(0);
	expect(await seatAudits(await orgOf(c), bob)).toEqual([
		'seat.refusal.create',
		'seat.refusal.delete',
	]);
});

test('a ref to a deleted organisation or team is dropped, with an audit event', async () => {
	const alice = await account('alice');
	const c = randomUUID();
	await apply(alice, contract([membership(c, 'owner', [T1])]));
	const oldOrg = await orgOf(c);
	const oldTeam = await teamOf(T1);
	await prisma.team.delete({ where: { id: oldTeam } });
	await apply(alice, contract([membership(c, 'owner', [T1])]));
	const nextTeam = await teamOf(T1);
	// Takes the new team with it.
	await prisma.organization.delete({ where: { id: oldOrg } });
	await apply(alice, contract([membership(c, 'owner', [T1])]));

	expect(await orgOf(c)).not.toBe(oldOrg);
	const drops = await prisma.auditEvent.findMany({
		where: { action: 'wirecloud.ref.drop' },
		select: {
			orgId: true,
			actorUserId: true,
			targetType: true,
			targetId: true,
			data: true,
		},
	});
	const drop = (
		targetType: string,
		targetId: string,
		externalId: string,
		orgId: string | null = null
	) => ({
		orgId,
		actorUserId: null,
		targetType,
		targetId,
		data: { externalId, source: 'wirecloud' },
	});
	// The last two come from one transaction: their order is not known.
	expect(drops).toHaveLength(3);
	expect(drops).toEqual(
		expect.arrayContaining([
			drop('team', oldTeam, T1.id, oldOrg),
			drop('org', oldOrg, c),
			drop('team', nextTeam, T1.id, await orgOf(c)),
		])
	);
});

test('removing a member deletes their dormant wraps too', async () => {
	const { c, alice, bob, orgId, bobId, t1 } = await companyWithTeamKey();
	// Out of T1 through WireCloud: the wrap becomes dormant.
	await apply(bob, contract([membership(c, 'admin', [])]));
	expect(
		await prisma.teamKeyGrant.findMany({
			where: { teamId: t1, granteeId: bobId },
			select: { granteeType: true },
		})
	).toEqual([{ granteeType: 'dormant' }]);

	const removed = await auth('organization/remove-member', alice, {
		memberIdOrEmail: bobId,
		organizationId: orgId,
	});
	expect(removed.statusCode).toBe(200);
	expect(
		await prisma.teamKeyGrant.count({ where: { granteeId: bobId } })
	).toBe(0);
});

test('removing a member whose dormant wrap was the last of a team key drops the key', async () => {
	const { c, alice, bob, orgId, bobId, t1 } = await companyWithTeamKey();
	await apply(bob, contract([membership(c, 'admin', [])]));
	// Nobody else could open the key: the dormant wrap alone holds it.
	await prisma.teamKeyGrant.deleteMany({
		where: { teamId: t1, NOT: { granteeType: 'dormant' } },
	});

	const removed = await auth('organization/remove-member', alice, {
		memberIdOrEmail: bobId,
		organizationId: orgId,
	});
	expect(removed.statusCode).toBe(200);
	expect(await prisma.teamKey.count({ where: { teamId: t1 } })).toBe(0);
	expect(await prisma.teamKeyGrant.count({ where: { teamId: t1 } })).toBe(0);
});

test('unknown role skips only that company', async () => {
	const alice = await account('alice');
	const [c1, c2, c3] = [randomUUID(), randomUUID(), randomUUID()];
	await apply(
		alice,
		contract([membership(c1, 'owner'), membership(c2, 'member')])
	);

	await apply(
		alice,
		contract([membership(c1, 'admin')], { unknownRoles: [c2, c3] })
	);

	expect((await memberRow(await orgOf(c1), alice))?.role).toBe('admin');
	// No access in c2, no organisation for c3.
	expect((await memberRow(await orgOf(c2), alice))?.dormantAt).not.toBeNull();
	expect(await refOf('org', c3)).toBeNull();
});

test('rotation after revocation excludes the dormant member', async () => {
	const { alice, bob, orgId, bobId } = await company('member', []);
	const created = await createOrgVault(alice, orgId);
	expect(created.statusCode).toBe(201);
	const vaultId = created.json<{ id: string }>().id;
	const shared = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/grants`,
		alice,
		{
			memberId: bobId,
			membershipKeyId: 1,
			role: 'write',
			keyVersion: 1,
			envelope: WRAP,
		}
	);
	expect(shared.statusCode).toBe(201);

	await apply(bob, contract([]));

	expect(
		(await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } }))
			.keyStale
	).toBe(true);
	const info = await api('GET', `/api/v1/vaults/${vaultId}/rotation`, alice);
	expect(info.statusCode).toBe(200);
	type Recipient = {
		granteeType: string;
		granteeId: string;
		role: string;
		keyId: number;
	};
	const { recipients } = info.json<{ recipients: Recipient[] }>();
	expect(recipients.map((r) => r.granteeId)).not.toContain(bobId);
	const started = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation`,
		alice,
		{
			fromVersion: 1,
			toVersion: 2,
			name: 'wv1.xc20p.CCCC.DDDD',
			link: 'wv1.xc20p.EEEE.FFFF',
			grants: recipients.map((r) => ({
				granteeType: r.granteeType,
				granteeId: r.granteeId,
				role: r.role,
				keyId: r.keyId,
				envelope: WRAP,
			})),
		}
	);
	expect(started.statusCode).toBe(204);
	const done = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation/complete`,
		alice,
		{ toVersion: 2 }
	);
	expect(done.statusCode).toBe(204);
	expect(
		await prisma.vaultGrant.count({
			where: { vaultId, granteeType: 'member', granteeId: bobId },
		})
	).toBe(0);
});

test('an automation account takes no seat of the members limit', async () => {
	const alice = await account('alice');
	const bob = await account('bob');
	const c = randomUUID();
	const plan = { key: 'duo', limits: { members: 2 } };
	await apply(alice, contract([membership(c, 'owner', [], plan)]));
	const orgId = await orgOf(c);
	await setKeys(alice, orgId);
	await createServiceAccount(alice, orgId);

	await apply(bob, contract([membership(c, 'member', [], plan)]));

	expect(await memberRow(orgId, bob)).toMatchObject({ dormantAt: null });
	expect(await prisma.wcSeatRefusal.count()).toBe(0);
});

test('service account is never made dormant by a contract', async () => {
	const alice = await account('alice');
	const c = randomUUID();
	await apply(alice, contract([membership(c, 'owner')]));
	const orgId = await orgOf(c);
	const service = await prisma.user.create({
		data: {
			id: randomUUID(),
			name: 'Provisioner',
			email: 'provisioner@example.com',
			serviceOrgId: orgId,
		},
	});
	await prisma.member.create({
		data: {
			id: randomUUID(),
			organizationId: orgId,
			userId: service.id,
			role: 'member',
			createdAt: new Date(),
		},
	});

	await apply(service, contract([]));
	await apply(service, contract([membership(c, 'owner')]));

	expect(await memberRow(orgId, service)).toMatchObject({
		role: 'member',
		dormantAt: null,
	});
	expect(await prisma.wcPlan.count({ where: { userId: service.id } })).toBe(
		0
	);
});

test('a contract that leaves out a dormant admin ends the automation tokens they made', async () => {
	const alice = await account('alice');
	const bob = await account('bob');
	const c = randomUUID();
	await apply(alice, contract([membership(c, 'owner')]));
	const orgId = await orgOf(c);
	await setKeys(alice, orgId);
	await apply(bob, contract([membership(c, 'admin')]));
	const service = await createServiceAccount(alice, orgId);
	const token = newToken();
	expect(
		(await createToken(bob, orgId, service.id, token.body)).statusCode
	).toBe(201);
	// Dormant for a while (a suspension, the read-only end): tokens stay.
	await prisma.member.update({
		where: {
			organizationId_userId: { organizationId: orgId, userId: bob.id },
		},
		data: { dormantAt: new Date() },
	});

	await apply(bob, contract([]));

	expect(
		await prisma.serviceToken.findUniqueOrThrow({ where: { id: token.id } })
	).toMatchObject({ revokedAt: expect.any(Date) });
});
