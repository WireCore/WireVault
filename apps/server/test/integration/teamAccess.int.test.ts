import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { lockOrg } from '../../src/services/VaultService';
import {
	SEALED,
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
	resetDatabase,
	setKeys,
	setMembershipKey,
	setPolicy,
	uuid7,
} from '../helpers/org';

/// Vaults shared with teams (phase 2b, task 3): the access path `team`, team
/// grants, the last-manager rule with team grants, the demotion race and the
/// item writes re-checked after the org lock.

type Vault = {
	id: string;
	via: string;
	role: string;
	teamId: string | null;
	keyStale: boolean;
};

const ITEM = {
	itemKey: SEALED,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: SEALED,
};

/// A custom team by the manager `who`, with the org wrap unless `org` is
/// false; `who` is its member and holds a member wrap.
async function createTeam(who: Who, orgId: string, org = true) {
	const mid = await memberId(orgId, who);
	const response = await api('POST', `/api/v1/orgs/${orgId}/teams`, who, {
		id: uuid7(),
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{ granteeType: 'member', granteeId: mid, envelope: WRAP },
				...(org
					? [
							{
								granteeType: 'org',
								granteeId: orgId,
								envelope: WRAP,
								orgKeyId: 1,
							},
						]
					: []),
			],
		},
	});
	expect(response.statusCode).toBe(201);
	return response.json<{ id: string }>().id;
}

const addToTeam = async (by: Who, teamId: string, member: string) =>
	expect(
		(
			await api('POST', `/api/v1/teams/${teamId}/members`, by, {
				memberId: member,
			})
		).statusCode
	).toBe(204);

/// The member wrap of the team's current key (what a fulfilled `team_key`
/// request leaves).
const giveTeamKey = (teamId: string, member: string) =>
	prisma.teamKeyGrant.create({
		data: {
			teamId,
			granteeType: 'member',
			granteeId: member,
			keyId: 1,
			envelope: WRAP,
		},
	});

async function orgVault(who: Who, orgId: string, orgGrant = true) {
	const created = await createOrgVault(who, orgId, { orgGrant });
	expect(created.statusCode).toBe(201);
	return created.json<{ id: string }>().id;
}

const shareWithTeam = (
	by: Who,
	vaultId: string,
	teamId: string,
	role = 'read'
) =>
	api('POST', `/api/v1/vaults/${vaultId}/grants`, by, {
		teamId,
		role,
		keyVersion: 1,
		envelope: WRAP,
	});

const vaultsOf = async (who: Who) => {
	const response = await api('GET', '/api/v1/sync', who);
	expect(response.statusCode).toBe(200);
	return response.json<{ vaults: Vault[] }>().vaults;
};

const setRole = (by: Who, orgId: string, member: string, role: string) =>
	auth('organization/update-member-role', by, {
		memberId: member,
		role,
		organizationId: orgId,
	});

/// Runs `inside` while another transaction holds the org lock: requests
/// started there pass their checks before the lock and then wait for it.
/// `whileHeld` runs in the locking transaction before it commits.
async function underOrgLock<T>(
	orgId: string,
	inside: () => Promise<T>,
	whileHeld: (tx: typeof prisma) => Promise<unknown> = async () => {}
) {
	let pending!: Promise<T>;
	await prisma.$transaction(
		async (tx) => {
			await lockOrg(tx, orgId);
			pending = inside();
			// Long enough for the requests to reach the lock.
			await new Promise((resolve) => setTimeout(resolve, 1500));
			await whileHeld(tx as typeof prisma);
		},
		{ timeout: 20_000 }
	);
	return pending;
}

beforeEach(async () => {
	await resetDatabase();
});

/// An org with keys (D36 on), the owner, and the members alice (in the team,
/// with the team key) and bob (in the team, without it).
async function setup() {
	const owner = await account('owner');
	const alice = await account('alice');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const aliceId = await join(owner, orgId, alice, 'member');
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(alice, orgId, pub(3));
	await setMembershipKey(bob, orgId, pub(4));
	const teamId = await createTeam(owner, orgId);
	await addToTeam(owner, teamId, aliceId);
	await addToTeam(owner, teamId, bobId);
	await giveTeamKey(teamId, aliceId);
	return { owner, alice, bob, orgId, aliceId, bobId, teamId };
}

test('a member of a team with the team key reads the team vault via team; without the team key grant or after leaving the team 404', async () => {
	const { owner, alice, bob, orgId, aliceId, teamId } = await setup();
	const vaultId = await orgVault(owner, orgId);

	const shared = await shareWithTeam(owner, vaultId, teamId);
	expect(shared.statusCode).toBe(201);
	expect(shared.json()).toEqual({
		id: expect.any(String),
		granteeType: 'team',
		teamId,
		teamName: 'Ops',
		role: 'read',
		keyVersion: 1,
	});
	const listed = await api('GET', `/api/v1/vaults/${vaultId}/grants`, owner);
	expect(listed.json()).toContainEqual(shared.json());

	const seen = (await vaultsOf(alice)).find((v) => v.id === vaultId);
	expect(seen).toMatchObject({ via: 'team', teamId, role: 'read' });
	expect(
		(await api('GET', `/api/v1/vaults/${vaultId}/history`, alice))
			.statusCode
	).toBe(200);
	// The owner keeps the better member path; other paths have teamId null.
	expect((await vaultsOf(owner)).find((v) => v.id === vaultId)).toMatchObject(
		{ via: 'member', teamId: null, role: 'manage' }
	);

	// In the team, but no wrap of the team key: no path.
	expect((await vaultsOf(bob)).some((v) => v.id === vaultId)).toBe(false);
	expect(
		(await api('GET', `/api/v1/vaults/${vaultId}/history`, bob)).statusCode
	).toBe(404);

	// A wrap of an older team key does not count either.
	await prisma.teamKey.update({ where: { teamId }, data: { keyId: 2 } });
	expect((await vaultsOf(alice)).some((v) => v.id === vaultId)).toBe(false);
	await prisma.teamKey.update({ where: { teamId }, data: { keyId: 1 } });

	const left = await api(
		'DELETE',
		`/api/v1/teams/${teamId}/members/${aliceId}`,
		alice
	);
	expect(left.statusCode).toBe(204);
	expect((await vaultsOf(alice)).some((v) => v.id === vaultId)).toBe(false);
	expect(
		(await api('GET', `/api/v1/vaults/${vaultId}/history`, alice))
			.statusCode
	).toBe(404);
});

test('a team grant with manage lets team members rename and share the vault; read/write as specified', async () => {
	const { owner, alice, bob, orgId, bobId, teamId } = await setup();
	const vaultId = await orgVault(owner, orgId);
	const shared = await shareWithTeam(owner, vaultId, teamId, 'read');
	const grantId = shared.json<{ id: string }>().id;
	const setTeamRole = async (role: string) =>
		expect(
			(
				await api(
					'PATCH',
					`/api/v1/vaults/${vaultId}/grants/${grantId}`,
					owner,
					{ role }
				)
			).statusCode
		).toBe(204);
	const createItem = () =>
		api('POST', `/api/v1/vaults/${vaultId}/items`, alice, {
			id: uuid7(),
			...ITEM,
		});
	const rename = async () => {
		const current = await prisma.vault.findUniqueOrThrow({
			where: { id: vaultId },
		});
		return api(
			'PATCH',
			`/api/v1/vaults/${vaultId}`,
			alice,
			{ name: SEALED },
			{ 'if-match': `"${current.revision}"` }
		);
	};

	expect((await createItem()).statusCode).toBe(403);
	await setTeamRole('write');
	expect((await createItem()).statusCode).toBe(201);
	expect((await rename()).statusCode).toBe(403);
	expect(
		(await api('GET', `/api/v1/vaults/${vaultId}/grants`, alice)).statusCode
	).toBe(403);

	await setTeamRole('manage');
	expect((await rename()).statusCode).toBe(200);
	expect(
		(await api('GET', `/api/v1/vaults/${vaultId}/grants`, alice)).statusCode
	).toBe(200);
	const toBob = await api('POST', `/api/v1/vaults/${vaultId}/grants`, alice, {
		memberId: bobId,
		membershipKeyId: 1,
		role: 'read',
		keyVersion: 1,
		envelope: WRAP,
	});
	expect(toBob.statusCode).toBe(201);
	expect((await vaultsOf(bob)).find((v) => v.id === vaultId)).toMatchObject({
		via: 'member',
		role: 'read',
		teamId: null,
	});
	const audit = await prisma.auditEvent.findFirstOrThrow({
		where: {
			action: 'vault.grant',
			data: { path: '$.teamId', equals: teamId },
		},
	});
	expect(audit.data).toEqual({ teamId, role: 'read' });
});

test('granting to a team of another org or a keyless team: O-NF / T-NK', async () => {
	const { owner, orgId, aliceId, teamId } = await setup();
	const vaultId = await orgVault(owner, orgId);
	const stranger = await account('stranger');
	const otherOrg = await createOrg(stranger);
	await setKeys(stranger, otherOrg);
	const otherTeam = await createTeam(stranger, otherOrg);

	const foreign = await shareWithTeam(owner, vaultId, otherTeam);
	expect([foreign.statusCode, foreign.json().code]).toEqual([404, 'O-NF']);
	const unknown = await shareWithTeam(owner, vaultId, uuid7());
	expect([unknown.statusCode, unknown.json().code]).toEqual([404, 'O-NF']);

	// The all-members team has no key yet.
	const all = await prisma.team.findFirstOrThrow({
		where: { organizationId: orgId, kind: 'all' },
	});
	const keyless = await shareWithTeam(owner, vaultId, all.id);
	expect([keyless.statusCode, keyless.json().code]).toEqual([409, 'T-NK']);

	expect((await shareWithTeam(owner, vaultId, teamId)).statusCode).toBe(201);
	const twice = await shareWithTeam(owner, vaultId, teamId);
	expect([twice.statusCode, twice.json().code]).toEqual([409, 'G-EX']);

	// Exactly one grantee.
	const both = await api('POST', `/api/v1/vaults/${vaultId}/grants`, owner, {
		teamId,
		memberId: aliceId,
		role: 'read',
		keyVersion: 1,
		envelope: WRAP,
	});
	expect(both.statusCode).toBe(400);
	const stale = await api('POST', `/api/v1/vaults/${vaultId}/grants`, owner, {
		memberId: aliceId,
		membershipKeyId: 1,
		role: 'read',
		keyVersion: 2,
		envelope: WRAP,
	});
	expect([stale.statusCode, stale.json().code]).toEqual([400, 'V-IP']);
});

test('revoking a team grant marks keyStale and exposedAt; the last manage path rule counts team grants with a holder', async () => {
	const owner = await account('owner');
	const alice = await account('alice');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const aliceId = await join(owner, orgId, alice, 'member');
	await setMembershipKey(alice, orgId, pub(3));
	// D36 off: only member and team grants manage.
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const teamId = await createTeam(owner, orgId, false);
	await addToTeam(owner, teamId, aliceId);
	await giveTeamKey(teamId, aliceId);

	// Revoking a team grant.
	const revoked = await orgVault(owner, orgId, false);
	const toRevoke = (await shareWithTeam(owner, revoked, teamId)).json<{
		id: string;
	}>().id;
	expect(
		(
			await api(
				'DELETE',
				`/api/v1/vaults/${revoked}/grants/${toRevoke}`,
				owner
			)
		).statusCode
	).toBe(204);
	const after = await prisma.vault.findUniqueOrThrow({
		where: { id: revoked },
	});
	expect(after.keyStale).toBe(true);
	expect(after.exposedAt).not.toBeNull();
	expect(
		await prisma.auditEvent.count({
			where: {
				action: 'vault.grant.revoke',
				data: { path: '$.teamId', equals: teamId },
			},
		})
	).toBe(1);

	// The team grant manage (team with holders) is a manager path: the
	// owner's member grant may go, the team grant then not.
	const vaultId = await orgVault(owner, orgId, false);
	const teamGrant = (
		await shareWithTeam(owner, vaultId, teamId, 'manage')
	).json<{ id: string }>().id;
	const ownerGrant = await prisma.vaultGrant.findFirstOrThrow({
		where: { vaultId, granteeType: 'member', granteeId: ownerId },
	});
	const demoteTeam = await api(
		'PATCH',
		`/api/v1/vaults/${vaultId}/grants/${teamGrant}`,
		owner,
		{ role: 'write' }
	);
	expect(demoteTeam.statusCode).toBe(204);
	const promoteTeam = await api(
		'PATCH',
		`/api/v1/vaults/${vaultId}/grants/${teamGrant}`,
		owner,
		{ role: 'manage' }
	);
	expect(promoteTeam.statusCode).toBe(204);
	expect(
		(
			await api(
				'DELETE',
				`/api/v1/vaults/${vaultId}/grants/${ownerGrant.id}`,
				owner
			)
		).statusCode
	).toBe(204);
	for (const refused of [
		await api(
			'DELETE',
			`/api/v1/vaults/${vaultId}/grants/${teamGrant}`,
			alice
		),
		await api(
			'PATCH',
			`/api/v1/vaults/${vaultId}/grants/${teamGrant}`,
			alice,
			{ role: 'read' }
		),
	]) {
		expect([refused.statusCode, refused.json()]).toEqual([
			409,
			expect.objectContaining({ code: 'O-LM', vaultIds: [vaultId] }),
		]);
	}

	// A team without a holder of its current key is no manager path.
	const other = await orgVault(owner, orgId, false);
	await shareWithTeam(owner, other, teamId, 'manage');
	await prisma.teamKey.update({ where: { teamId }, data: { keyId: 2 } });
	const ownerOther = await prisma.vaultGrant.findFirstOrThrow({
		where: { vaultId: other, granteeType: 'member', granteeId: ownerId },
	});
	const lastOne = await api(
		'DELETE',
		`/api/v1/vaults/${other}/grants/${ownerOther.id}`,
		owner
	);
	expect([lastOne.statusCode, lastOne.json().code]).toEqual([409, 'O-LM']);
});

test('the last holder of a team key that manages a vault cannot leave the org (O-LM)', async () => {
	const owner = await account('owner');
	const alice = await account('alice');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const aliceId = await join(owner, orgId, alice, 'member');
	await setMembershipKey(alice, orgId, pub(3));
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	// alice alone in the team, alone with its key.
	const teamId = await createTeam(owner, orgId, false);
	await addToTeam(owner, teamId, aliceId);
	await giveTeamKey(teamId, aliceId);
	const ownerId = await memberId(orgId, owner);
	// Shared before the owner leaves: a stale team key takes no grant.
	const vaultId = await orgVault(owner, orgId, false);
	await shareWithTeam(owner, vaultId, teamId, 'manage');
	expect(
		(
			await api(
				'DELETE',
				`/api/v1/teams/${teamId}/members/${ownerId}`,
				owner
			)
		).statusCode
	).toBe(204);
	await prisma.vaultGrant.deleteMany({
		where: { vaultId, granteeType: 'member' },
	});

	const left = await auth('organization/leave', alice, {
		organizationId: orgId,
	});
	expect([left.statusCode, left.json().code]).toEqual([409, 'O-LM']);
});

test('two concurrent demotions of the last two key holders: one succeeds, the other is reverted with O-LK and the role is back', async () => {
	const owner = await account('owner');
	const a = await account('a');
	const b = await account('b');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const aId = await join(owner, orgId, a, 'admin');
	const bId = await join(owner, orgId, b, 'admin');
	await setMembershipKey(a, orgId, pub(3));
	await setMembershipKey(b, orgId, pub(4));
	await grantOrgKeys(owner);
	// a and b hold the org key, the owner no longer does.
	await prisma.orgKeyGrant.deleteMany({
		where: { memberId: await memberId(orgId, owner) },
	});

	// Both pass the check before the role change, then meet at the org lock.
	const [first, second] = await underOrgLock(orgId, () =>
		Promise.all([
			setRole(owner, orgId, aId, 'member'),
			setRole(owner, orgId, bId, 'member'),
		])
	);
	const statuses = [first, second].map((r) => r.statusCode).sort();
	expect(statuses).toEqual([200, 409]);
	const refused = first.statusCode === 409 ? first : second;
	expect(refused.json().code).toBe('O-LK');
	const kept = first.statusCode === 409 ? aId : bId;

	const members = await prisma.member.findMany({
		where: { id: { in: [aId, bId] } },
	});
	expect(members.find((m) => m.id === kept)?.role).toBe('admin');
	expect(members.find((m) => m.id !== kept)?.role).toBe('member');
	const grants = await prisma.orgKeyGrant.findMany({ where: { orgId } });
	expect(grants.map((g) => g.memberId)).toEqual([kept]);
	const revert = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'member.role.revert', targetId: kept },
	});
	expect(revert.data).toEqual({ from: 'member', to: 'admin' });
});

test('a demotion that would leave a team the member is not in without a holder is reverted with T-LK under the lock', async () => {
	const owner = await account('owner');
	const a = await account('a');
	const alice = await account('alice');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const aId = await join(owner, orgId, a, 'admin');
	const aliceId = await join(owner, orgId, alice, 'member');
	await setMembershipKey(a, orgId, pub(3));
	await setMembershipKey(alice, orgId, pub(4));
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const teamId = await createTeam(a, orgId, false);
	await addToTeam(owner, teamId, aliceId);
	await giveTeamKey(teamId, aliceId);
	// a holds a wrap without being in the team (taken out past our routes).
	await prisma.teamMember.deleteMany({ where: { teamId, userId: a.id } });

	// When the demotion starts alice holds a wrap too; while it waits for
	// the lock hers goes, and a would take the last one with them.
	const response = await underOrgLock(
		orgId,
		() => setRole(owner, orgId, aId, 'member'),
		(tx) =>
			tx.teamKeyGrant.deleteMany({
				where: { teamId, granteeId: aliceId },
			})
	);
	expect([response.statusCode, response.json().code]).toEqual([409, 'T-LK']);
	expect(
		(await prisma.member.findUniqueOrThrow({ where: { id: aId } })).role
	).toBe('admin');
	expect(
		await prisma.teamKeyGrant.count({ where: { teamId, granteeId: aId } })
	).toBe(1);
	expect(
		(await prisma.teamKey.findUniqueOrThrow({ where: { teamId } })).stale
	).toBe(false);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'member.role.revert', targetId: aId },
		})
	).toBe(1);
});

test('item writes in an org vault re-check access after the org lock (revoked writer gets 404)', async () => {
	const { owner, alice, orgId, teamId } = await setup();
	const vaultId = await orgVault(owner, orgId);
	await shareWithTeam(owner, vaultId, teamId, 'write');
	const itemId = uuid7();
	expect(
		(
			await api('POST', `/api/v1/vaults/${vaultId}/items`, alice, {
				id: itemId,
				...ITEM,
			})
		).statusCode
	).toBe(201);
	const revoke = (tx: typeof prisma) =>
		tx.vaultGrant.deleteMany({ where: { vaultId, granteeType: 'team' } });
	const restore = () => shareWithTeam(owner, vaultId, teamId, 'write');
	const writes: [string, () => Promise<{ statusCode: number }>][] = [
		[
			'create',
			() =>
				api('POST', `/api/v1/vaults/${vaultId}/items`, alice, {
					id: uuid7(),
					...ITEM,
				}),
		],
		[
			'import',
			() =>
				api('POST', `/api/v1/vaults/${vaultId}/items/import`, alice, {
					items: [{ id: uuid7(), ...ITEM }],
				}),
		],
		[
			'update',
			async () =>
				api(
					'PUT',
					`/api/v1/items/${itemId}`,
					alice,
					{ data: SEALED, schemaVersion: 1 },
					{
						'if-match': `"${(await prisma.item.findUniqueOrThrow({ where: { id: itemId } })).revision}"`,
					}
				),
		],
		[
			'trash',
			async () =>
				api('POST', `/api/v1/items/${itemId}/trash`, alice, undefined, {
					'if-match': `"${(await prisma.item.findUniqueOrThrow({ where: { id: itemId } })).revision}"`,
				}),
		],
	];
	for (const [name, write] of writes) {
		const before = await prisma.item.count();
		const revision = (
			await prisma.item.findUniqueOrThrow({ where: { id: itemId } })
		).revision;
		const response = await underOrgLock(orgId, write, revoke);
		expect([name, response.statusCode]).toEqual([name, 404]);
		expect(await prisma.item.count()).toBe(before);
		expect(
			(await prisma.item.findUniqueOrThrow({ where: { id: itemId } }))
				.revision
		).toBe(revision);
		expect((await restore()).statusCode).toBe(201);
	}
});

test('leaving or being removed from a team, or a demotion dropping a wrap, that leaves a vault without a manager is O-LM (the demotion is reverted)', async () => {
	const owner = await account('owner');
	const alice = await account('alice');
	const a = await account('a');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const aliceId = await join(owner, orgId, alice, 'member');
	const aId = await join(owner, orgId, a, 'admin');
	await setMembershipKey(alice, orgId, pub(3));
	await setMembershipKey(a, orgId, pub(4));
	// D36 off: the team grant is the only manager of the vault.
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const teamId = await createTeam(owner, orgId, false);
	await addToTeam(owner, teamId, aliceId);
	await giveTeamKey(teamId, aliceId);
	// Shared before the owner leaves: a stale team key takes no grant.
	const vaultId = await orgVault(owner, orgId, false);
	await shareWithTeam(owner, vaultId, teamId, 'manage');
	expect(
		(
			await api(
				'DELETE',
				`/api/v1/teams/${teamId}/members/${ownerId}`,
				owner
			)
		).statusCode
	).toBe(204);
	await prisma.vaultGrant.deleteMany({
		where: { vaultId, granteeType: 'member' },
	});

	// alice is the team's only member and only holder.
	const wrapsBefore = await prisma.teamKeyGrant.count({ where: { teamId } });
	for (const refused of [
		await api(
			'DELETE',
			`/api/v1/teams/${teamId}/members/${aliceId}`,
			alice
		),
		await api(
			'DELETE',
			`/api/v1/teams/${teamId}/members/${aliceId}`,
			owner
		),
	]) {
		expect([refused.statusCode, refused.json()]).toEqual([
			409,
			expect.objectContaining({ code: 'O-LM', vaultIds: [vaultId] }),
		]);
	}
	expect(
		await prisma.teamMember.count({ where: { teamId, userId: alice.id } })
	).toBe(1);
	expect(await prisma.teamKeyGrant.count({ where: { teamId } })).toBe(
		wrapsBefore
	);

	// a holds the only wrap of a team without members that manages another
	// vault; the demotion would drop it.
	const other = await createTeam(a, orgId, false);
	await prisma.teamMember.deleteMany({ where: { teamId: other } });
	const vault2 = await orgVault(owner, orgId, false);
	await prisma.vaultGrant.create({
		data: {
			vaultId: vault2,
			granteeType: 'team',
			granteeId: other,
			role: 'manage',
			keyVersion: 1,
			envelope: WRAP,
		},
	});
	await prisma.vaultGrant.deleteMany({
		where: { vaultId: vault2, granteeType: 'member' },
	});
	const demoted = await setRole(owner, orgId, aId, 'member');
	expect([demoted.statusCode, demoted.json()]).toEqual([
		409,
		expect.objectContaining({ code: 'O-LM', vaultIds: [vault2] }),
	]);
	expect(
		(await prisma.member.findUniqueOrThrow({ where: { id: aId } })).role
	).toBe('admin');
	expect(
		await prisma.teamKeyGrant.count({
			where: { teamId: other, granteeId: aId },
		})
	).toBe(1);
	expect(
		(await prisma.teamKey.findUniqueOrThrow({ where: { teamId: other } }))
			.stale
	).toBe(false);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'member.role.revert', targetId: aId },
		})
	).toBe(1);
});
