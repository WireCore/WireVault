import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { call } from '../helpers/app';
import {
	WRAP,
	type Who,
	account,
	api,
	auth,
	createOrg,
	createOrgVault,
	grantOrgKeys,
	join,
	memberId,
	pub,
	removeMember,
	resetDatabase,
	setKeys,
	setMembershipKey,
	setPolicy,
	uuid7,
} from '../helpers/org';

/// Teams (phase 2b, task 2): the plugin tables changed only through our
/// routes, team keys and their grants, the all-members team, `team_key`
/// requests and the stale marks of removals.

type Team = {
	id: string;
	name: string;
	kind: string;
	isMember: boolean;
	memberCount: number;
	key: null | { keyId: number; publicKey: string; stale: boolean };
};
type Request = {
	id: string;
	kind: string;
	keyId: number;
	team?: { id: string; keyId: number; publicKey: string };
	member?: { memberId: string };
};

const memberGrant = (granteeId: string) => ({
	granteeType: 'member',
	granteeId,
	envelope: WRAP,
});
const orgGrant = (orgId: string) => ({
	granteeType: 'org',
	granteeId: orgId,
	envelope: WRAP,
	orgKeyId: 1,
});

/// POST /orgs/:orgId/teams by `who` (member id `mid`), with the org wrap
/// unless `org` is false.
const postTeam = (
	who: Who,
	orgId: string,
	mid: string,
	opts: { org?: boolean; grants?: unknown[]; id?: string } = {}
) =>
	api('POST', `/api/v1/orgs/${orgId}/teams`, who, {
		id: opts.id ?? uuid7(),
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: opts.grants ?? [
				memberGrant(mid),
				...(opts.org === false ? [] : [orgGrant(orgId)]),
			],
		},
	});

async function createTeam(
	who: Who,
	orgId: string,
	opts: { org?: boolean } = {}
) {
	const response = await postTeam(who, orgId, await memberId(orgId, who), {
		org: opts.org,
	});
	expect(response.statusCode).toBe(201);
	return response.json<Team>().id;
}

const addToTeam = (by: Who, teamId: string, member: string) =>
	api('POST', `/api/v1/teams/${teamId}/members`, by, { memberId: member });
const removeFromTeam = (by: Who, teamId: string, member: string) =>
	api('DELETE', `/api/v1/teams/${teamId}/members/${member}`, by);

const teamsOf = async (who: Who, orgId: string) => {
	const response = await api('GET', `/api/v1/orgs/${orgId}/teams`, who);
	expect(response.statusCode).toBe(200);
	return response.json<Team[]>();
};
const allTeam = (orgId: string) =>
	prisma.team.findFirstOrThrow({
		where: { organizationId: orgId, kind: 'all' },
	});
const teamUsers = async (teamId: string) =>
	(
		await prisma.teamMember.findMany({
			where: { teamId },
			select: { userId: true },
		})
	)
		.map((m) => m.userId)
		.sort();

const requestsOf = async (who: Who) => {
	const response = await api('GET', '/api/v1/key-requests', who);
	expect(response.statusCode).toBe(200);
	return response.json<Request[]>();
};
const fulfil = (who: Who, id: string) =>
	api('POST', `/api/v1/key-requests/${id}`, who, {
		envelope: WRAP,
		orgKeyId: 1,
	});
const teamRequest = (teamId: string, member: string) =>
	prisma.keyRequest.findFirst({
		where: { kind: 'team_key', teamId, memberId: member },
	});
const holds = async (teamId: string, member: string) =>
	(await prisma.teamKeyGrant.count({
		where: { teamId, granteeType: 'member', granteeId: member },
	})) > 0;

/// A team grant on an org vault, as task 3 will create them.
async function teamVault(
	owner: Who,
	orgId: string,
	teamId: string,
	orgGrant = true
) {
	const created = await createOrgVault(owner, orgId, { orgGrant });
	expect(created.statusCode).toBe(201);
	const vaultId = created.json<{ id: string }>().id;
	await prisma.vaultGrant.create({
		data: {
			vaultId,
			granteeType: 'team',
			granteeId: teamId,
			role: 'write',
			keyVersion: 1,
			envelope: WRAP,
		},
	});
	return vaultId;
}

const unprove = (who: Who) =>
	prisma.sessionKeyProof.deleteMany({
		where: { session: { userId: who.id } },
	});

beforeEach(async () => {
	await resetDatabase();
});

test('an org manager creates a team with its key; the creator is a team member; with D36 on the org grant is required', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const stranger = await account('stranger');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId);

	// D36 on: the org wrap is required, and nothing but the caller's own
	// member grant and the org wrap is taken.
	expect(
		(await postTeam(owner, orgId, ownerId, { org: false })).json().code
	).toBe('V-IP');
	expect(
		(
			await postTeam(owner, orgId, ownerId, {
				grants: [
					memberGrant(ownerId),
					orgGrant(orgId),
					memberGrant(bobId),
				],
			})
		).json().code
	).toBe('V-IP');
	expect(
		(
			await postTeam(owner, orgId, ownerId, {
				grants: [orgGrant(orgId)],
			})
		).statusCode
	).toBe(400);

	const id = uuid7();
	const created = await postTeam(owner, orgId, ownerId, { id });
	expect(created.statusCode).toBe(201);
	expect(created.json()).toEqual({
		id,
		name: 'Ops',
		kind: 'custom',
		isMember: true,
		memberCount: 1,
		key: { keyId: 1, publicKey: pub(7), stale: false },
	});
	expect(await teamUsers(id)).toEqual([owner.id]);
	expect(
		await prisma.teamKeyGrant.findMany({
			where: { teamId: id },
			select: { granteeType: true, granteeId: true, keyId: true },
			orderBy: { granteeType: 'asc' },
		})
	).toEqual([
		{ granteeType: 'member', granteeId: ownerId, keyId: 1 },
		{ granteeType: 'org', granteeId: orgId, keyId: 1 },
	]);
	// The same id again.
	const taken = await postTeam(owner, orgId, ownerId, { id });
	expect([taken.statusCode, taken.json().code]).toEqual([409, 'T-EX']);

	// A plain member and a stranger.
	const byBob = await postTeam(bob, orgId, bobId);
	expect([byBob.statusCode, byBob.json().code]).toEqual([403, 'A-NATR']);
	const byStranger = await postTeam(stranger, orgId, ownerId);
	expect([byStranger.statusCode, byStranger.json().code]).toEqual([
		404,
		'O-NF',
	]);

	// D36 off: the org wrap is refused.
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	expect((await postTeam(owner, orgId, ownerId)).json().code).toBe('V-IP');
	expect(
		(await postTeam(owner, orgId, ownerId, { org: false })).statusCode
	).toBe(201);

	// Everyone in the org sees the teams; isMember is per caller.
	const seen = await teamsOf(bob, orgId);
	expect(seen.map((t) => [t.kind, t.isMember]).sort()).toEqual([
		['all', true],
		['custom', false],
		['custom', false],
	]);
	expect(
		(await api('GET', `/api/v1/orgs/${orgId}/teams`, stranger)).statusCode
	).toBe(404);
});

test('a caller whose membership key is stale cannot create a team key (RO-ORD) on either route; with a fresh key it works', async () => {
	const owner = await account('owner');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const all = await allTeam(orgId);
	const putKey = () =>
		api('PUT', `/api/v1/teams/${all.id}/keys`, owner, {
			keyId: 1,
			publicKey: pub(8),
			grants: [memberGrant(ownerId), orgGrant(orgId)],
		});
	await prisma.membershipKey.update({
		where: { memberId: ownerId },
		data: { stale: true },
	});

	const created = await postTeam(owner, orgId, ownerId);
	expect([created.statusCode, created.json().code]).toEqual([409, 'RO-ORD']);
	const put = await putKey();
	expect([put.statusCode, put.json().code]).toEqual([409, 'RO-ORD']);
	expect(await prisma.teamKey.count()).toBe(0);

	await prisma.membershipKey.update({
		where: { memberId: ownerId },
		data: { stale: false },
	});
	expect((await postTeam(owner, orgId, ownerId)).statusCode).toBe(201);
	expect((await putKey()).statusCode).toBe(201);
});

test('every org gets exactly one all-members team; it follows joins, removals and leaves; it cannot be renamed, deleted or edited (T-ALL)', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const carol = await account('carol');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const all = await allTeam(orgId);
	expect([all.name, all.kind]).toEqual(['All members', 'all']);
	expect(await teamUsers(all.id)).toEqual([owner.id]);

	const bobId = await join(owner, orgId, bob, 'member');
	const carolId = await join(owner, orgId, carol, 'member');
	expect(await teamUsers(all.id)).toEqual(
		[owner.id, bob.id, carol.id].sort()
	);
	expect((await removeMember(owner, orgId, carolId)).statusCode).toBe(200);
	expect(
		(await auth('organization/leave', bob, { organizationId: orgId }))
			.statusCode
	).toBe(200);
	expect(await teamUsers(all.id)).toEqual([owner.id]);
	expect(
		(await prisma.team.findUniqueOrThrow({ where: { id: all.id } }))
			.memberCount
	).toBe(1);
	await join(owner, orgId, bob, 'member');

	const refused = [
		await api('PATCH', `/api/v1/teams/${all.id}`, owner, { name: 'x' }),
		await api('DELETE', `/api/v1/teams/${all.id}`, owner),
		await addToTeam(owner, all.id, bobId),
		await removeFromTeam(owner, all.id, await memberId(orgId, bob)),
		await removeFromTeam(bob, all.id, await memberId(orgId, bob)),
	];
	expect(refused.map((r) => [r.statusCode, r.json().code])).toEqual(
		Array(5).fill([409, 'T-ALL'])
	);

	// Its first key comes from a manager's client; bob (with a membership
	// key) then waits for it.
	await setMembershipKey(bob, orgId);
	const ownerId = await memberId(orgId, owner);
	const keys = (grants: unknown[]) =>
		api('PUT', `/api/v1/teams/${all.id}/keys`, owner, {
			keyId: 1,
			publicKey: pub(8),
			grants,
		});
	expect((await keys([memberGrant(ownerId)])).json().code).toBe('V-IP');
	expect(
		(await keys([memberGrant(ownerId), orgGrant(orgId)])).statusCode
	).toBe(201);
	expect(
		(await keys([memberGrant(ownerId), orgGrant(orgId)])).json().code
	).toBe('T-KE');
	expect(
		await teamRequest(all.id, await memberId(orgId, bob))
	).not.toBeNull();

	// An organisation from before 2b gets it at a manager's first sync, once.
	const old = await createOrg(owner);
	await setKeys(owner, old);
	await prisma.team.deleteMany({ where: { organizationId: old } });
	await join(owner, old, carol, 'member');
	expect((await api('GET', '/api/v1/sync', carol)).statusCode).toBe(200);
	expect(await prisma.team.count({ where: { organizationId: old } })).toBe(0);
	expect((await api('GET', '/api/v1/sync', owner)).statusCode).toBe(200);
	expect((await api('GET', '/api/v1/sync', owner)).statusCode).toBe(200);
	const created = await allTeam(old);
	expect(await prisma.team.count({ where: { organizationId: old } })).toBe(1);
	expect(await teamUsers(created.id)).toEqual([owner.id, carol.id].sort());
});

test('only org managers add and remove team members; a plain member gets 403 but may leave a custom team', async () => {
	const owner = await account('owner');
	const admin = await account('admin');
	const bob = await account('bob');
	const carol = await account('carol');
	const stranger = await account('stranger');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const adminId = await join(owner, orgId, admin, 'admin');
	const bobId = await join(owner, orgId, bob, 'member');
	const carolId = await join(owner, orgId, carol, 'member');
	const teamId = await createTeam(owner, orgId);

	expect((await addToTeam(admin, teamId, bobId)).statusCode).toBe(204);
	// Twice changes nothing.
	expect((await addToTeam(admin, teamId, bobId)).statusCode).toBe(204);
	const byBob = await addToTeam(bob, teamId, carolId);
	expect([byBob.statusCode, byBob.json().code]).toEqual([403, 'A-NATR']);
	const notMember = await addToTeam(owner, teamId, 'no-such-member');
	expect([notMember.statusCode, notMember.json().code]).toEqual([
		409,
		'T-MEM',
	]);
	expect((await addToTeam(stranger, teamId, carolId)).json().code).toBe(
		'T-NF'
	);
	expect((await addToTeam(owner, teamId, carolId)).statusCode).toBe(204);
	expect(await teamUsers(teamId)).toEqual(
		[owner.id, bob.id, carol.id].sort()
	);

	// Bob may not remove carol, but may leave.
	const bobRemoves = await removeFromTeam(bob, teamId, carolId);
	expect([bobRemoves.statusCode, bobRemoves.json().code]).toEqual([
		403,
		'A-NATR',
	]);
	expect((await removeFromTeam(bob, teamId, bobId)).statusCode).toBe(204);
	expect((await removeFromTeam(admin, teamId, carolId)).statusCode).toBe(204);
	expect((await removeFromTeam(admin, teamId, carolId)).json().code).toBe(
		'T-NF'
	);
	expect(await teamUsers(teamId)).toEqual([owner.id]);

	// Rename: managers only, the name stays out of the audit log.
	const renameByBob = await api('PATCH', `/api/v1/teams/${teamId}`, bob, {
		name: 'Dev',
	});
	expect(renameByBob.statusCode).toBe(403);
	expect(
		(await api('PATCH', `/api/v1/teams/${teamId}`, admin, { name: 'Dev' }))
			.statusCode
	).toBe(204);
	expect(
		(await prisma.team.findUniqueOrThrow({ where: { id: teamId } })).name
	).toBe('Dev');

	// Members of the team and managers see its members.
	const listed = await api('GET', `/api/v1/teams/${teamId}/members`, admin);
	expect(listed.statusCode).toBe(200);
	expect(listed.json()).toEqual([
		{
			memberId: await memberId(orgId, owner),
			userId: owner.id,
			name: 'owner',
			email: 'owner@example.com',
			key: { keyId: 1, publicKey: pub(1) },
			teamKeyGranted: true,
		},
	]);
	expect(
		(await api('GET', `/api/v1/teams/${teamId}/members`, bob)).statusCode
	).toBe(403);
	expect(adminId).toBeTruthy();
});

test('the mutating plugin team endpoints (create-team, update-team, remove-team, add-team-member, remove-team-member) answer 403 A-OFF; the reading ones work', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	await join(owner, orgId, bob, 'member');
	const teamId = await createTeam(owner, orgId);
	const before = await prisma.team.findMany({ orderBy: { id: 'asc' } });
	const calls: [string, unknown][] = [
		['organization/create-team', { name: 'x', organizationId: orgId }],
		['organization/update-team', { teamId, data: { name: 'x' } }],
		['organization/remove-team', { teamId, organizationId: orgId }],
		[
			'organization/add-team-member',
			{ teamId, userId: bob.id, organizationId: orgId },
		],
		[
			'organization/remove-team-member',
			{ teamId, userId: owner.id, organizationId: orgId },
		],
		// An invitation into a team would add the member on acceptance.
		[
			'organization/invite-member',
			{
				email: 'carol@example.com',
				role: 'member',
				organizationId: orgId,
				teamId,
			},
		],
	];
	for (const [path, payload] of calls) {
		const refused = await auth(path, owner, payload);
		expect([path, refused.statusCode, refused.json().code]).toEqual([
			path,
			403,
			'A-OFF',
		]);
	}
	expect(await prisma.team.findMany({ orderBy: { id: 'asc' } })).toEqual(
		before
	);
	expect(await teamUsers(teamId)).toEqual([owner.id]);

	const get = (path: string) =>
		call('GET', `/api/auth/organization/${path}`, {
			remoteAddress: '10.15.0.1',
			headers: { cookie: owner.cookie },
		});
	const teams = await get(`list-teams?organizationId=${orgId}`);
	expect(teams.statusCode).toBe(200);
	expect(teams.json<{ id: string }[]>().map((t) => t.id)).toContain(teamId);
	expect((await get('list-user-teams')).statusCode).toBe(200);
	expect(
		(
			await auth('organization/set-active', owner, {
				organizationId: orgId,
			})
		).statusCode
	).toBe(200);
	expect((await get(`list-team-members?teamId=${teamId}`)).statusCode).toBe(
		200
	);
	// Changes only the own session, also without the key proof.
	await unprove(owner);
	expect(
		(await auth('organization/set-active-team', owner, { teamId }))
			.statusCode
	).toBe(200);
});

test('adding a member with a membership key creates one team_key request; fulfilment by a team member with the team key or an org manager who can open it works; by anyone else 404 KR-NF', async () => {
	const owner = await account('owner');
	const admin = await account('admin');
	const bob = await account('bob');
	const carol = await account('carol');
	const dave = await account('dave');
	const frank = await account('frank');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	await join(owner, orgId, admin, 'admin');
	await setMembershipKey(admin, orgId, pub(3));
	await grantOrgKeys(owner);
	const bobId = await join(owner, orgId, bob, 'member');
	const carolId = await join(owner, orgId, carol, 'member');
	const daveId = await join(owner, orgId, dave, 'member');
	const frankId = await join(owner, orgId, frank, 'member');
	for (const who of [bob, carol, dave]) await setMembershipKey(who, orgId);
	const teamId = await createTeam(owner, orgId);

	expect((await addToTeam(owner, teamId, bobId)).statusCode).toBe(204);
	expect((await addToTeam(owner, teamId, bobId)).statusCode).toBe(204);
	expect(
		await prisma.keyRequest.count({
			where: { kind: 'team_key', teamId, memberId: bobId },
		})
	).toBe(1);
	const forBob = (await teamRequest(teamId, bobId))!;
	expect(forBob.keyId).toBe(1);

	// Dave is in the org but not in the team: nothing to see, nothing to do.
	expect(
		(await requestsOf(dave)).filter((r) => r.kind === 'team_key')
	).toEqual([]);
	const byDave = await fulfil(dave, forBob.id);
	expect([byDave.statusCode, byDave.json().code]).toEqual([404, 'KR-NF']);
	// Bob cannot fulfil his own: he has no team key yet.
	expect((await fulfil(bob, forBob.id)).statusCode).toBe(404);

	const listed = (await requestsOf(owner)).find((r) => r.id === forBob.id);
	expect(listed).toMatchObject({
		kind: 'team_key',
		keyId: 1,
		team: { id: teamId, keyId: 1, publicKey: pub(7) },
		member: { memberId: bobId },
	});
	expect((await fulfil(owner, forBob.id)).statusCode).toBe(204);
	expect(await holds(teamId, bobId)).toBe(true);

	// Bob, now holding it, fulfils carol's.
	await addToTeam(owner, teamId, carolId);
	const forCarol = (await teamRequest(teamId, carolId))!;
	expect((await requestsOf(bob)).map((r) => r.id)).toContain(forCarol.id);
	expect((await fulfil(bob, forCarol.id)).statusCode).toBe(204);
	expect(await holds(teamId, carolId)).toBe(true);

	// The admin is not in the team and opens it through the org wrap.
	await addToTeam(owner, teamId, daveId);
	const forDave = (await teamRequest(teamId, daveId))!;
	expect((await fulfil(admin, forDave.id)).statusCode).toBe(204);
	expect(await holds(teamId, daveId)).toBe(true);

	// Frank joins the team first and creates his membership key later.
	await addToTeam(owner, teamId, frankId);
	expect(await teamRequest(teamId, frankId)).toBeNull();
	await setMembershipKey(frank, orgId, pub(4));
	expect(await teamRequest(teamId, frankId)).not.toBeNull();

	const events = await prisma.auditEvent.findMany({
		where: { action: 'teamkey.grant' },
	});
	expect(events.map((e) => e.targetId).sort()).toEqual(
		[bobId, carolId, daveId].sort()
	);
});

test('team_key becomes KR-GONE when the member left the team or the team key id changed', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const carol = await account('carol');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const bobId = await join(owner, orgId, bob, 'member');
	const carolId = await join(owner, orgId, carol, 'member');
	await setMembershipKey(bob, orgId);
	await setMembershipKey(carol, orgId, pub(3));
	const teamId = await createTeam(owner, orgId);

	// Left behind our back (as a directory sync might do it).
	await addToTeam(owner, teamId, bobId);
	const forBob = (await teamRequest(teamId, bobId))!;
	await prisma.teamMember.deleteMany({ where: { teamId, userId: bob.id } });
	const gone = await fulfil(owner, forBob.id);
	expect([gone.statusCode, gone.json().code]).toEqual([409, 'KR-GONE']);
	expect(await teamRequest(teamId, bobId)).toBeNull();
	expect(await holds(teamId, bobId)).toBe(false);

	// A new team key id.
	await addToTeam(owner, teamId, carolId);
	const forCarol = (await teamRequest(teamId, carolId))!;
	await prisma.$transaction([
		prisma.teamKey.update({ where: { teamId }, data: { keyId: 2 } }),
		prisma.teamKeyGrant.updateMany({
			where: { teamId },
			data: { keyId: 2 },
		}),
	]);
	expect((await fulfil(owner, forCarol.id)).json().code).toBe('KR-GONE');
	expect(await teamRequest(teamId, carolId)).toBeNull();

	// Removing through the route deletes the request at once.
	await prisma.teamKey.update({ where: { teamId }, data: { keyId: 1 } });
	await prisma.teamKeyGrant.updateMany({
		where: { teamId },
		data: { keyId: 1 },
	});
	await addToTeam(owner, teamId, bobId);
	expect(await teamRequest(teamId, bobId)).not.toBeNull();
	expect((await removeFromTeam(owner, teamId, bobId)).statusCode).toBe(204);
	expect(await teamRequest(teamId, bobId)).toBeNull();
});

test('removing a member from a team deletes their team key grant, marks the team key stale and the team vaults keyStale with exposedAt', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const carol = await account('carol');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const bobId = await join(owner, orgId, bob, 'member');
	const carolId = await join(owner, orgId, carol, 'member');
	await setMembershipKey(bob, orgId);
	const teamId = await createTeam(owner, orgId);
	const vaultId = await teamVault(owner, orgId, teamId);
	const other = await createOrgVault(owner, orgId);

	// Without a team key grant nothing becomes stale.
	await addToTeam(owner, teamId, carolId);
	expect((await removeFromTeam(owner, teamId, carolId)).statusCode).toBe(204);
	expect(
		(await prisma.teamKey.findUniqueOrThrow({ where: { teamId } })).stale
	).toBe(false);

	await addToTeam(owner, teamId, bobId);
	await fulfil(owner, (await teamRequest(teamId, bobId))!.id);
	expect((await removeFromTeam(owner, teamId, bobId)).statusCode).toBe(204);
	expect(await holds(teamId, bobId)).toBe(false);
	expect(
		(await prisma.teamKey.findUniqueOrThrow({ where: { teamId } })).stale
	).toBe(true);
	const vault = await prisma.vault.findUniqueOrThrow({
		where: { id: vaultId },
	});
	expect(vault.keyStale).toBe(true);
	expect(vault.exposedAt).toBeInstanceOf(Date);
	// Other vaults stay as they are.
	expect(
		await prisma.vault.findUniqueOrThrow({
			where: { id: other.json<{ id: string }>().id },
		})
	).toMatchObject({ keyStale: false, exposedAt: null });

	// A second exposure keeps the first time.
	await addToTeam(owner, teamId, bobId);
	await fulfil(owner, (await teamRequest(teamId, bobId))!.id);
	await new Promise((resolve) => setTimeout(resolve, 1100));
	await removeFromTeam(bob, teamId, bobId);
	expect(
		(await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } }))
			.exposedAt
	).toEqual(vault.exposedAt);
});

test('the 2a stale paths set exposedAt; demoting a manager with the org key also marks the org vaults and the org-wrapped team keys', async () => {
	const owner = await account('owner');
	const admin = await account('admin');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const adminId = await join(owner, orgId, admin, 'admin');
	await setMembershipKey(admin, orgId, pub(3));
	await grantOrgKeys(owner);
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId);
	const wrapped = await createTeam(owner, orgId);
	const vault = (await createOrgVault(owner, orgId)).json<{ id: string }>()
		.id;
	const exposed = async (id: string) =>
		prisma.vault.findUniqueOrThrow({
			where: { id },
			select: { keyStale: true, exposedAt: true },
		});

	// A revoked vault grant.
	const granted = await api('POST', `/api/v1/vaults/${vault}/grants`, owner, {
		memberId: bobId,
		membershipKeyId: 1,
		role: 'read',
		keyVersion: 1,
		envelope: WRAP,
	});
	expect(granted.statusCode).toBe(201);
	const revoked = await api(
		'DELETE',
		`/api/v1/vaults/${vault}/grants/${granted.json<{ id: string }>().id}`,
		owner
	);
	expect(revoked.statusCode).toBe(204);
	expect((await exposed(vault)).exposedAt).toBeInstanceOf(Date);

	// A removed member with a vault grant.
	const second = (await createOrgVault(owner, orgId)).json<{ id: string }>()
		.id;
	await api('POST', `/api/v1/vaults/${second}/grants`, owner, {
		memberId: bobId,
		membershipKeyId: 1,
		role: 'read',
		keyVersion: 1,
		envelope: WRAP,
	});
	expect((await removeMember(owner, orgId, bobId)).statusCode).toBe(200);
	expect(await exposed(second)).toMatchObject({ keyStale: true });
	expect((await exposed(second)).exposedAt).toBeInstanceOf(Date);

	// The admin with the org key is demoted: every vault with an org grant
	// and every team key with an org wrap.
	const third = (await createOrgVault(owner, orgId)).json<{ id: string }>()
		.id;
	expect(await exposed(third)).toEqual({ keyStale: false, exposedAt: null });
	const demoted = await auth('organization/update-member-role', owner, {
		memberId: adminId,
		role: 'member',
		organizationId: orgId,
	});
	expect(demoted.statusCode).toBe(200);
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(true);
	expect((await exposed(third)).keyStale).toBe(true);
	expect((await exposed(third)).exposedAt).toBeInstanceOf(Date);
	expect(
		(await prisma.teamKey.findUniqueOrThrow({ where: { teamId: wrapped } }))
			.stale
	).toBe(true);
});

test('the only team key holder cannot leave while others stay and no org wrap exists (T-LK); with an org wrap it works', async () => {
	const owner = await account('owner');
	const admin = await account('admin');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	await join(owner, orgId, admin, 'admin');
	const ownerId = await memberId(orgId, owner);
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId);
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const teamId = await createTeam(owner, orgId, { org: false });
	await addToTeam(owner, teamId, bobId);

	const leaves = await removeFromTeam(owner, teamId, ownerId);
	expect([leaves.statusCode, leaves.json().code]).toEqual([409, 'T-LK']);
	expect((await removeFromTeam(admin, teamId, ownerId)).json().code).toBe(
		'T-LK'
	);
	expect(await teamUsers(teamId)).toEqual([owner.id, bob.id].sort());

	// Once bob holds it too, the owner may go.
	await fulfil(owner, (await teamRequest(teamId, bobId))!.id);
	expect((await removeFromTeam(owner, teamId, ownerId)).statusCode).toBe(204);

	// With the org wrap the team is never lost.
	expect((await setPolicy(owner, orgId, true)).statusCode).toBe(204);
	const wrapped = await createTeam(owner, orgId);
	await addToTeam(owner, wrapped, bobId);
	expect((await removeFromTeam(owner, wrapped, ownerId)).statusCode).toBe(
		204
	);
});

test('leaving the org removes the member from every team and applies the same rules', async () => {
	const owner = await account('owner');
	const admin = await account('admin');
	const bob = await account('bob');
	const carol = await account('carol');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const adminId = await join(owner, orgId, admin, 'admin');
	await setMembershipKey(admin, orgId, pub(3));
	await grantOrgKeys(owner);
	const bobId = await join(owner, orgId, bob, 'member');
	const carolId = await join(owner, orgId, carol, 'member');
	await setMembershipKey(bob, orgId);
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const all = await allTeam(orgId);

	// Bob holds the team key next to the owner: he may leave the org.
	const teamId = await createTeam(owner, orgId, { org: false });
	const vaultId = await teamVault(owner, orgId, teamId, false);
	await addToTeam(owner, teamId, bobId);
	await fulfil(owner, (await teamRequest(teamId, bobId))!.id);
	expect(
		(await auth('organization/leave', bob, { organizationId: orgId }))
			.statusCode
	).toBe(200);
	expect(await teamUsers(teamId)).toEqual([owner.id]);
	expect(await teamUsers(all.id)).not.toContain(bob.id);
	expect(
		await prisma.teamKeyGrant.count({ where: { granteeId: bobId } })
	).toBe(0);
	expect(
		(await prisma.teamKey.findUniqueOrThrow({ where: { teamId } })).stale
	).toBe(true);
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } })
	).toMatchObject({ keyStale: true, exposedAt: expect.any(Date) });

	// The admin is the only holder of a team carol is in.
	const adminTeam = await createTeam(admin, orgId, { org: false });
	await addToTeam(admin, adminTeam, carolId);
	const leaves = await auth('organization/leave', admin, {
		organizationId: orgId,
	});
	expect([leaves.statusCode, leaves.json().code]).toEqual([409, 'T-LK']);
	const removed = await removeMember(owner, orgId, adminId);
	expect([removed.statusCode, removed.json().code]).toEqual([409, 'T-LK']);
	expect(await teamUsers(adminTeam)).toEqual([admin.id, carol.id].sort());

	// Carol (no team key, no membership key) is removed: no request is left.
	expect((await removeMember(owner, orgId, carolId)).statusCode).toBe(200);
	expect(await teamUsers(adminTeam)).toEqual([admin.id]);
	expect(
		await prisma.keyRequest.count({ where: { memberId: carolId } })
	).toBe(0);
});

test('deleting a team with vault grants is T-VG', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId);
	const teamId = await createTeam(owner, orgId);
	await addToTeam(owner, teamId, bobId);
	await teamVault(owner, orgId, teamId);

	const refused = await api('DELETE', `/api/v1/teams/${teamId}`, owner);
	expect([refused.statusCode, refused.json().code]).toEqual([409, 'T-VG']);
	expect(
		(await api('DELETE', `/api/v1/teams/${teamId}`, bob)).statusCode
	).toBe(403);

	await prisma.vaultGrant.deleteMany({ where: { granteeType: 'team' } });
	expect(
		(await api('DELETE', `/api/v1/teams/${teamId}`, owner)).statusCode
	).toBe(204);
	expect(await prisma.team.count({ where: { id: teamId } })).toBe(0);
	expect(await prisma.teamKey.count({ where: { teamId } })).toBe(0);
	expect(await prisma.teamKeyGrant.count({ where: { teamId } })).toBe(0);
	expect(await prisma.teamMember.count({ where: { teamId } })).toBe(0);
	expect(await prisma.keyRequest.count({ where: { teamId } })).toBe(0);
	expect(
		(await api('DELETE', `/api/v1/teams/${teamId}`, owner)).json().code
	).toBe('T-NF');
});

test('sync lists teams with isMember and the own team key grant; orgGrant only for managers with the org key', async () => {
	const owner = await account('owner');
	const admin = await account('admin');
	const bob = await account('bob');
	const dave = await account('dave');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	await join(owner, orgId, admin, 'admin');
	await setMembershipKey(admin, orgId, pub(3));
	const bobId = await join(owner, orgId, bob, 'member');
	await join(owner, orgId, dave, 'member');
	await setMembershipKey(bob, orgId);
	const teamId = await createTeam(owner, orgId);
	await addToTeam(owner, teamId, bobId);
	await fulfil(owner, (await teamRequest(teamId, bobId))!.id);

	type Synced = {
		orgs: {
			id: string;
			teams: (Omit<Team, 'memberCount' | 'key'> & {
				key: null | {
					keyId: number;
					publicKey: string;
					stale: boolean;
					grant: null | { envelope: string };
					orgGrant: null | { envelope: string };
				};
			})[];
		}[];
	};
	const teamFor = async (who: Who) => {
		const response = await api('GET', '/api/v1/sync', who);
		expect(response.statusCode).toBe(200);
		return response
			.json<Synced>()
			.orgs[0].teams.find((t) => t.id === teamId);
	};
	const key = { keyId: 1, publicKey: pub(7), stale: false };
	expect(await teamFor(owner)).toEqual({
		id: teamId,
		name: 'Ops',
		kind: 'custom',
		isMember: true,
		key: {
			...key,
			grant: { envelope: WRAP },
			orgGrant: { envelope: WRAP },
		},
	});
	expect(await teamFor(bob)).toMatchObject({
		isMember: true,
		key: { ...key, grant: { envelope: WRAP }, orgGrant: null },
	});
	expect(await teamFor(dave)).toMatchObject({
		isMember: false,
		key: { ...key, grant: null, orgGrant: null },
	});
	// The admin waits for the org key: no org grant yet.
	expect(await teamFor(admin)).toMatchObject({
		isMember: false,
		key: { grant: null, orgGrant: null },
	});
	await grantOrgKeys(owner);
	expect(await teamFor(admin)).toMatchObject({
		key: { grant: null, orgGrant: { envelope: WRAP } },
	});
	// Teams without a key.
	const synced = await api('GET', '/api/v1/sync', dave);
	const all = synced
		.json<Synced>()
		.orgs[0].teams.find((t) => t.kind === 'all');
	expect(all).toMatchObject({
		name: 'All members',
		isMember: true,
		key: null,
	});
});

test('every change writes its audit event with ip; no names in data', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId);
	const all = await allTeam(orgId);
	const ownerId = await memberId(orgId, owner);
	await api('PUT', `/api/v1/teams/${all.id}/keys`, owner, {
		keyId: 1,
		publicKey: pub(8),
		grants: [memberGrant(ownerId), orgGrant(orgId)],
	});
	const teamId = await createTeam(owner, orgId);
	await api('PATCH', `/api/v1/teams/${teamId}`, owner, { name: 'Secret' });
	await addToTeam(owner, teamId, bobId);
	await fulfil(owner, (await teamRequest(teamId, bobId))!.id);
	await removeFromTeam(owner, teamId, bobId);
	await api('DELETE', `/api/v1/teams/${teamId}`, owner);

	const events = await prisma.auditEvent.findMany({
		where: { action: { startsWith: 'team' } },
		orderBy: { createdAt: 'asc' },
	});
	const actions = new Set(events.map((e) => e.action));
	for (const action of [
		'team.create',
		'team.keys.create',
		'team.update',
		'team.member.add',
		'teamkey.grant',
		'team.member.remove',
		'team.delete',
	]) {
		expect(actions).toContain(action);
	}
	for (const e of events) {
		expect([e.action, e.ip]).toEqual([e.action, expect.any(String)]);
		expect(JSON.stringify(e.data ?? {})).not.toMatch(
			/Secret|Ops|All members|wv1\./
		);
	}
});

test('team routes need the key proof (K-PR) for changes', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const bobId = await join(owner, orgId, bob, 'member');
	const ownerId = await memberId(orgId, owner);
	const teamId = await createTeam(owner, orgId);
	const all = await allTeam(orgId);
	await unprove(owner);
	const snapshot = async () => ({
		teams: await prisma.team.findMany({ orderBy: { id: 'asc' } }),
		members: await prisma.teamMember.findMany({ orderBy: { id: 'asc' } }),
		keys: await prisma.teamKey.findMany({ orderBy: { teamId: 'asc' } }),
	});
	const before = await snapshot();
	const refused = [
		await postTeam(owner, orgId, ownerId),
		await api('PATCH', `/api/v1/teams/${teamId}`, owner, { name: 'x' }),
		await addToTeam(owner, teamId, bobId),
		await removeFromTeam(owner, teamId, ownerId),
		await api('PUT', `/api/v1/teams/${all.id}/keys`, owner, {
			keyId: 1,
			publicKey: pub(8),
			grants: [memberGrant(ownerId), orgGrant(orgId)],
		}),
		await api('DELETE', `/api/v1/teams/${teamId}`, owner),
	];
	expect(refused.map((r) => [r.statusCode, r.json().code])).toEqual(
		Array(6).fill([403, 'K-PR'])
	);
	expect(await snapshot()).toEqual(before);
});

test('switching D36 on asks for a team_org wrap of every team key without one; a key holder fulfils it; off drops the requests', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId);
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const teamId = await createTeam(owner, orgId, { org: false });
	await addToTeam(owner, teamId, bobId);
	await fulfil(owner, (await teamRequest(teamId, bobId))!.id);

	expect((await setPolicy(owner, orgId, true)).statusCode).toBe(204);
	const request = await prisma.keyRequest.findFirstOrThrow({
		where: { kind: 'team_org', teamId },
	});
	expect(request.keyId).toBe(1);
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	expect(await prisma.keyRequest.count({ where: { kind: 'team_org' } })).toBe(
		0
	);
	expect((await setPolicy(owner, orgId, true)).statusCode).toBe(204);
	const again = await prisma.keyRequest.findFirstOrThrow({
		where: { kind: 'team_org', teamId },
	});
	expect(
		(await requestsOf(bob)).find((r) => r.id === again.id)
	).toMatchObject({
		kind: 'team_org',
		team: { id: teamId, keyId: 1, publicKey: pub(7) },
	});
	expect((await fulfil(bob, again.id)).statusCode).toBe(204);
	expect(
		await prisma.teamKeyGrant.count({
			where: { teamId, granteeType: 'org', granteeId: orgId, keyId: 1 },
		})
	).toBe(1);
	expect(await prisma.keyRequest.count({ where: { kind: 'team_org' } })).toBe(
		0
	);
});

const orgWraps = (orgId: string) =>
	prisma.teamKeyGrant.count({
		where: { granteeType: 'org', granteeId: orgId },
	});

test('switching D36 off deletes the org wraps of team keys and the team_org requests', async () => {
	const owner = await account('owner');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const unwrapped = await createTeam(owner, orgId, { org: false });
	expect((await setPolicy(owner, orgId, true)).statusCode).toBe(204);
	await createTeam(owner, orgId);
	expect(await orgWraps(orgId)).toBe(1);
	expect(
		await prisma.keyRequest.count({
			where: { kind: 'team_org', teamId: unwrapped },
		})
	).toBe(1);

	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	expect(await orgWraps(orgId)).toBe(0);
	expect(await prisma.keyRequest.count({ where: { kind: 'team_org' } })).toBe(
		0
	);
});

test('D36 off is refused with 409 T-LK and the team ids while a team with members has only the org wrap; nothing changes', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId);
	const teamId = await createTeam(owner, orgId);
	await addToTeam(owner, teamId, bobId);
	// The org wrap lets the owner go before bob has the key.
	expect((await removeFromTeam(owner, teamId, ownerId)).statusCode).toBe(204);
	const vault = (await createOrgVault(owner, orgId)).json<{ id: string }>()
		.id;

	const refused = await setPolicy(owner, orgId, false);
	expect(refused.statusCode).toBe(409);
	expect(refused.json()).toMatchObject({ code: 'T-LK', teamIds: [teamId] });
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } }))
			.adminsSeeAllVaults
	).toBe(true);
	expect(await orgWraps(orgId)).toBe(1);
	expect(
		await prisma.vaultGrant.count({
			where: { vaultId: vault, granteeType: 'org' },
		})
	).toBe(1);
});

test('with D36 off the last member holder of a team with other members cannot leave (T-LK), even where an org wrap was made under D36 on', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId);
	const teamId = await createTeam(owner, orgId);
	await addToTeam(owner, teamId, bobId);
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const leaves = await removeFromTeam(owner, teamId, ownerId);
	expect([leaves.statusCode, leaves.json().code]).toEqual([409, 'T-LK']);
	// An org wrap left over (as before this rule) does not count while off.
	await prisma.teamKeyGrant.create({
		data: {
			teamId,
			granteeType: 'org',
			granteeId: orgId,
			keyId: 1,
			envelope: WRAP,
		},
	});
	expect((await removeFromTeam(owner, teamId, ownerId)).json().code).toBe(
		'T-LK'
	);
});

test('demotion drops the wraps of teams the member is not in (stale marks), and is refused with T-LK when it would leave such a team without a holder', async () => {
	const owner = await account('owner');
	const admin = await account('admin');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const adminId = await join(owner, orgId, admin, 'admin');
	await setMembershipKey(admin, orgId, pub(3));
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId);
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const teamId = await createTeam(admin, orgId, { org: false });
	const vaultId = await teamVault(owner, orgId, teamId, false);
	await addToTeam(admin, teamId, bobId);
	// Out of the team behind our back (as a directory sync might do it),
	// still holding the only wrap.
	await prisma.teamMember.deleteMany({
		where: { teamId, userId: admin.id },
	});
	const demote = () =>
		auth('organization/update-member-role', owner, {
			memberId: adminId,
			role: 'member',
			organizationId: orgId,
		});
	const refused = await demote();
	expect([refused.statusCode, refused.json().code]).toEqual([409, 'T-LK']);
	expect(
		(await prisma.member.findUniqueOrThrow({ where: { id: adminId } })).role
	).toBe('admin');

	await prisma.teamKeyGrant.create({
		data: {
			teamId,
			granteeType: 'member',
			granteeId: bobId,
			keyId: 1,
			envelope: WRAP,
		},
	});
	expect((await demote()).statusCode).toBe(200);
	expect(await holds(teamId, adminId)).toBe(false);
	expect(await holds(teamId, bobId)).toBe(true);
	expect(
		(await prisma.teamKey.findUniqueOrThrow({ where: { teamId } })).stale
	).toBe(true);
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } })
	).toMatchObject({ keyStale: true, exposedAt: expect.any(Date) });
});

test('sync gives the own wrap only to team members and managers; pendingKeyRequests of a plain member counts what they can fulfil', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const carol = await account('carol');
	const dave = await account('dave');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const bobId = await join(owner, orgId, bob, 'member');
	const carolId = await join(owner, orgId, carol, 'member');
	const daveId = await join(owner, orgId, dave, 'member');
	for (const who of [bob, carol, dave]) await setMembershipKey(who, orgId);
	const teamId = await createTeam(owner, orgId);
	await addToTeam(owner, teamId, bobId);
	await fulfil(owner, (await teamRequest(teamId, bobId))!.id);
	await addToTeam(owner, teamId, carolId);
	// A wrap of someone not in the team (left behind our back).
	await prisma.teamKeyGrant.create({
		data: {
			teamId,
			granteeType: 'member',
			granteeId: daveId,
			keyId: 1,
			envelope: WRAP,
		},
	});
	type Synced = {
		orgs: {
			pendingKeyRequests: number;
			teams: { id: string; key: null | { grant: unknown } }[];
		}[];
	};
	const synced = async (who: Who) =>
		(await api('GET', '/api/v1/sync', who)).json<Synced>().orgs[0];
	const of = (org: Synced['orgs'][0]) =>
		org.teams.find((t) => t.id === teamId)!.key!.grant;

	const bobs = await synced(bob);
	expect(of(bobs)).toEqual({ envelope: WRAP });
	// Carol's team_key request.
	expect(bobs.pendingKeyRequests).toBe(1);
	const daves = await synced(dave);
	expect(of(daves)).toBeNull();
	expect(daves.pendingKeyRequests).toBe(0);
	// Carol waits for her own: nothing she can do.
	expect((await synced(carol)).pendingKeyRequests).toBe(0);
});

/// What is left of a team's key: its key id (or null), its wraps, its vault
/// grants and its requests.
const keyState = async (teamId: string) => ({
	keyId:
		(await prisma.teamKey.findUnique({ where: { teamId } }))?.keyId ?? null,
	wraps: await prisma.teamKeyGrant.count({ where: { teamId } }),
	vaultGrants: await prisma.vaultGrant.count({
		where: { granteeType: 'team', granteeId: teamId },
	}),
	requests: await prisma.keyRequest.count({ where: { teamId } }),
});
const shareWithTeam = (
	by: Who,
	vaultId: string,
	teamId: string,
	role: string
) =>
	api('POST', `/api/v1/vaults/${vaultId}/grants`, by, {
		teamId,
		role,
		keyVersion: 1,
		envelope: WRAP,
	});

test('with D36 off the last holder leaving (org exit or team route) drops the team key and its vault grants; the vaults rotate without it, a manager sets a new key; O-LM still refuses', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const carol = await account('carol');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const bobId = await join(owner, orgId, bob, 'member');
	const carolId = await join(owner, orgId, carol, 'member');
	await setMembershipKey(bob, orgId);
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const vault = (
		await createOrgVault(owner, orgId, { orgGrant: false })
	).json<{ id: string }>().id;

	// Bob ends up as the only member and holder of the team.
	const teamId = await createTeam(owner, orgId, { org: false });
	await addToTeam(owner, teamId, bobId);
	await fulfil(owner, (await teamRequest(teamId, bobId))!.id);
	expect((await shareWithTeam(owner, vault, teamId, 'read')).statusCode).toBe(
		201
	);
	expect((await removeFromTeam(owner, teamId, ownerId)).statusCode).toBe(204);
	expect(await keyState(teamId)).toMatchObject({ keyId: 1, vaultGrants: 1 });

	// Bob leaves the org: nobody can open the team key any more.
	expect(
		(await auth('organization/leave', bob, { organizationId: orgId }))
			.statusCode
	).toBe(200);
	expect(await keyState(teamId)).toEqual({
		keyId: null,
		wraps: 0,
		vaultGrants: 0,
		requests: 0,
	});
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: vault } })
	).toMatchObject({ keyStale: true, exposedAt: expect.any(Date) });
	expect(
		await prisma.auditEvent.findMany({
			where: { action: 'team.keys.drop' },
			select: { targetId: true, data: true },
		})
	).toEqual([
		{ targetId: teamId, data: { teamId, keyId: 1, vaultIds: [vault] } },
	]);
	// The vault rotates with its other grantees, no RO-ORD from the team.
	const rotation = await api(
		'GET',
		`/api/v1/vaults/${vault}/rotation`,
		owner
	);
	expect(rotation.statusCode).toBe(200);
	expect(
		rotation
			.json<{
				recipients: { granteeType: string; granteeId: string }[];
			}>()
			.recipients.map((r) => `${r.granteeType}:${r.granteeId}`)
	).toEqual([`member:${ownerId}`]);
	// A manager sets a new key; the team can be shared with again.
	const set = await api('PUT', `/api/v1/teams/${teamId}/keys`, owner, {
		keyId: 1,
		publicKey: pub(8),
		grants: [memberGrant(ownerId)],
	});
	expect(set.statusCode).toBe(201);
	expect((await shareWithTeam(owner, vault, teamId, 'read')).statusCode).toBe(
		201
	);

	// The team route: the only member and holder leaves a second team.
	const second = await createTeam(owner, orgId, { org: false });
	await addToTeam(owner, second, carolId);
	expect((await removeFromTeam(owner, second, carolId)).statusCode).toBe(204);
	expect(await keyState(second)).toMatchObject({ keyId: 1 });
	expect((await removeFromTeam(owner, second, ownerId)).statusCode).toBe(204);
	expect(await keyState(second)).toMatchObject({ keyId: null, wraps: 0 });

	// Where the team is a vault's last manager, O-LM refuses and keeps all.
	const third = await createTeam(owner, orgId, { org: false });
	const managed = (
		await createOrgVault(owner, orgId, { orgGrant: false })
	).json<{ id: string }>().id;
	expect(
		(await shareWithTeam(owner, managed, third, 'manage')).statusCode
	).toBe(201);
	const ownGrant = (
		await api('GET', `/api/v1/vaults/${managed}/grants`, owner)
	)
		.json<{ id: string; memberId?: string }[]>()
		.find((g) => g.memberId === ownerId)!;
	expect(
		(
			await api(
				'DELETE',
				`/api/v1/vaults/${managed}/grants/${ownGrant.id}`,
				owner
			)
		).statusCode
	).toBe(204);
	const refused = await removeFromTeam(owner, third, ownerId);
	expect([refused.statusCode, refused.json().code]).toEqual([409, 'O-LM']);
	expect(await keyState(third)).toMatchObject({ keyId: 1, vaultGrants: 1 });
	expect(await teamUsers(third)).toEqual([owner.id]);
});

test('an empty team held only by the org wrap keeps its key while D36 is on and loses it with its vault grants when D36 goes off', async () => {
	const owner = await account('owner');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const teamId = await createTeam(owner, orgId);
	const vault = (await createOrgVault(owner, orgId)).json<{ id: string }>()
		.id;
	expect((await shareWithTeam(owner, vault, teamId, 'read')).statusCode).toBe(
		201
	);
	expect((await removeFromTeam(owner, teamId, ownerId)).statusCode).toBe(204);
	expect(await keyState(teamId)).toMatchObject({
		keyId: 1,
		wraps: 1,
		vaultGrants: 1,
	});

	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	expect(await keyState(teamId)).toEqual({
		keyId: null,
		wraps: 0,
		vaultGrants: 0,
		requests: 0,
	});
});
