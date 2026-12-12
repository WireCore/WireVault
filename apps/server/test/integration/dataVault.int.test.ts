import { beforeEach, expect, test, vi } from 'vitest';
import prisma from '../../src/database';
import { call } from '../helpers/app';
import {
	SEALED,
	WRAP,
	type Who,
	account,
	api,
	auth,
	createOrg,
	join,
	memberId,
	pub,
	removeMember,
	resetDatabase,
	setPolicy,
	setKeys,
	setMembershipKey,
	uuid7,
} from '../helpers/org';

/// Hidden data vaults (phase 2d, task 2): one per user and one per org, the
/// org's shared only with its all-members team, written only by owners and
/// admins, never deleted or exposed on their own.

type SyncVault = { id: string; data: boolean; via: string; role: string };

const ITEM = {
	itemKey: SEALED,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: SEALED,
};
/// Sealed blobs of the new version, told apart from `SEALED`.
const RESEALED = 'wv1.xc20p.CCCC.DDDD';
const REWRAP = 'wv1.x25519-xc20p.AAAA.BBBB.DDDD';

const codeOf = (response: {
	statusCode: number;
	json: () => { code?: string };
}) => [response.statusCode, response.json().code];

const createDataVault = (who: Who, body: Record<string, unknown> = {}) =>
	api('POST', '/api/v1/vaults', who, {
		id: uuid7(),
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
		data: true,
		...body,
	});

/// The grant to the all-members team an org data vault is created with.
const teamGrant = (teamId: string, keyId = 1) => ({
	teamGrant: { teamId, keyId, envelope: WRAP },
});

async function orgDataVault(who: Who, orgId: string, allId: string) {
	const created = await createDataVault(who, {
		orgId,
		...teamGrant(allId),
	});
	expect(created.statusCode).toBe(201);
	return created.json<{ id: string }>().id;
}

const grantTo = (
	by: Who,
	vaultId: string,
	grantee: { teamId: string } | { memberId: string },
	role: string
) =>
	api('POST', `/api/v1/vaults/${vaultId}/grants`, by, {
		...grantee,
		...('memberId' in grantee && { membershipKeyId: 1 }),
		role,
		keyVersion: 1,
		envelope: WRAP,
	});

const sync = async (who: Who) => {
	const response = await api('GET', '/api/v1/sync', who);
	expect(response.statusCode).toBe(200);
	return response.json<{
		vaults: SyncVault[];
		items: { id: string }[];
		orgs: { id: string; policy: Record<string, boolean> }[];
	}>();
};

async function createItem(who: Who, vaultId: string) {
	const id = uuid7();
	const response = await api('POST', `/api/v1/vaults/${vaultId}/items`, who, {
		id,
		...ITEM,
	});
	expect(response.statusCode).toBe(201);
	return id;
}

const ifMatch = (revision: number) => ({ 'if-match': `"${revision}"` });

beforeEach(async () => {
	await resetDatabase();
});

/// An org with keys (D36 on): the owner, an admin and bob (a plain member),
/// both with membership keys; the all-members team has a key that all three
/// hold, a custom team one the owner holds.
async function setup() {
	const owner = await account('owner');
	const admin = await account('admin');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const adminId = await join(owner, orgId, admin, 'admin');
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(admin, orgId, pub(3));
	await setMembershipKey(bob, orgId, pub(4));
	const all = await prisma.team.findFirstOrThrow({
		where: { organizationId: orgId, kind: 'all' },
	});
	const grants = [
		{ granteeType: 'member', granteeId: ownerId, envelope: WRAP },
		{ granteeType: 'org', granteeId: orgId, envelope: WRAP, orgKeyId: 1 },
	];
	const put = await api('PUT', `/api/v1/teams/${all.id}/keys`, owner, {
		keyId: 1,
		publicKey: pub(8),
		grants,
	});
	expect(put.statusCode).toBe(201);
	// What fulfilled `team_key` requests leave.
	for (const id of [adminId, bobId]) {
		await prisma.teamKeyGrant.create({
			data: {
				teamId: all.id,
				granteeType: 'member',
				granteeId: id,
				keyId: 1,
				envelope: WRAP,
			},
		});
	}
	const team = await api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
		id: uuid7(),
		name: 'Ops',
		key: { keyId: 1, publicKey: pub(7), grants },
	});
	expect(team.statusCode).toBe(201);
	return {
		owner,
		admin,
		bob,
		orgId,
		ownerId,
		adminId,
		bobId,
		allId: all.id,
		teamId: team.json<{ id: string }>().id,
	};
}

/// The setup with the admin's org data vault shared with all members.
async function sharedSetup() {
	const s = await setup();
	const vaultId = await orgDataVault(s.admin, s.orgId, s.allId);
	return { ...s, vaultId };
}

test('user creates one private data vault', async () => {
	const alice = await account('alice');
	const created = await createDataVault(alice);
	expect(created.statusCode).toBe(201);
	const { id } = created.json<{ id: string; data: boolean }>();
	expect(created.json()).toMatchObject({ data: true, orgId: null });
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id } })
	).toMatchObject({ dataFor: alice.id, ownerUserId: alice.id });

	// A normal vault next to it is not one.
	const normal = await createDataVault(alice, { data: false });
	expect(normal.statusCode).toBe(201);
	const synced = await sync(alice);
	expect(
		synced.vaults
			.map((v) => [v.id, v.data])
			.sort((a, b) => (a < b ? -1 : 1))
	).toEqual(
		[
			[id, true],
			[normal.json<{ id: string }>().id, false],
		].sort((a, b) => (a < b ? -1 : 1))
	);

	expect(codeOf(await createDataVault(alice))).toEqual([409, 'DV-EX']);

	// Two at once: the second create commits after the first one's check
	// and before its write; the unique index lets exactly one through.
	const carol = await account('carol');
	let winner: Awaited<ReturnType<typeof createDataVault>> | undefined;
	const transaction = prisma.$transaction.bind(prisma);
	const spy = vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (
		...args: unknown[]
	) => {
		winner = await createDataVault(carol);
		return (transaction as (...a: unknown[]) => unknown)(...args);
	}) as typeof prisma.$transaction);
	const loser = await createDataVault(carol);
	spy.mockRestore();
	expect(winner?.statusCode).toBe(201);
	expect(codeOf(loser)).toEqual([409, 'DV-EX']);
	expect(await prisma.vault.count({ where: { dataFor: carol.id } })).toBe(1);
});

test('org data vault: managers only, no org grant', async () => {
	const { owner, admin, bob, orgId, adminId, allId } = await setup();
	const shared = { orgId, ...teamGrant(allId) };

	expect(
		codeOf(
			await createDataVault(admin, {
				...shared,
				orgGrant: { envelope: WRAP, orgKeyId: 1 },
			})
		)
	).toEqual([403, 'DV-OP']);
	expect(codeOf(await createDataVault(bob, shared))).toEqual([
		403,
		'DV-ROLE',
	]);

	// D36 is on, and still no org grant.
	const created = await createDataVault(admin, shared);
	expect(created.statusCode).toBe(201);
	const { id } = created.json<{ id: string }>();
	expect(created.json()).toMatchObject({ data: true, orgId, via: 'member' });
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id } })
	).toMatchObject({ dataFor: orgId, ownerOrgId: orgId });
	expect(
		await prisma.vaultGrant.findMany({
			where: { vaultId: id },
			select: { granteeType: true, granteeId: true, role: true },
			orderBy: { granteeType: 'asc' },
		})
	).toEqual([
		{ granteeType: 'member', granteeId: adminId, role: 'manage' },
		{ granteeType: 'team', granteeId: allId, role: 'manage' },
	]);

	expect(codeOf(await createDataVault(owner, shared))).toEqual([
		409,
		'DV-EX',
	]);
	// Who may not create one learns nothing about whether it exists.
	expect(codeOf(await createDataVault(bob, shared))).toEqual([
		403,
		'DV-ROLE',
	]);
	const stranger = await account('stranger');
	expect(codeOf(await createDataVault(stranger, shared))).toEqual([
		404,
		'O-NF',
	]);
	// The owner's own private data vault is another one.
	expect((await createDataVault(owner)).statusCode).toBe(201);
});

test('org data vault is created together with its all-members team grant, or not at all', async () => {
	const { admin, orgId, ownerId, adminId, allId, teamId } = await setup();
	const create = (body: Record<string, unknown>) =>
		createDataVault(admin, { orgId, ...body });
	const nothing = async () =>
		expect(await prisma.vault.count({ where: { dataFor: orgId } })).toBe(0);

	// Without the team grant, or with one where none belongs: 400.
	expect(codeOf(await create({}))).toEqual([400, 'V-IP']);
	expect(codeOf(await createDataVault(admin, teamGrant(allId)))).toEqual([
		400,
		'V-IP',
	]);
	expect(
		codeOf(
			await create({
				data: false,
				orgGrant: { envelope: WRAP, orgKeyId: 1 },
				...teamGrant(allId),
			})
		)
	).toEqual([400, 'V-IP']);
	// Only the all-members team of this org, in its current key.
	expect(codeOf(await create(teamGrant(teamId)))).toEqual([403, 'DV-OP']);
	// Another team stays refused whatever the state of its key.
	const custom = await prisma.teamKey.update({
		where: { teamId },
		data: { stale: true },
	});
	expect(codeOf(await create(teamGrant(teamId)))).toEqual([403, 'DV-OP']);
	await prisma.teamKey.delete({ where: { teamId } });
	expect(codeOf(await create(teamGrant(teamId)))).toEqual([403, 'DV-OP']);
	await prisma.teamKey.create({ data: { ...custom, stale: false } });
	expect(codeOf(await create(teamGrant(uuid7())))).toEqual([404, 'O-NF']);
	expect(codeOf(await create(teamGrant(allId, 2)))).toEqual([409, 'RO-VER']);
	await prisma.teamKey.update({
		where: { teamId: allId },
		data: { stale: true },
	});
	expect(codeOf(await create(teamGrant(allId)))).toEqual([409, 'RO-ORD']);
	const key = await prisma.teamKey.update({
		where: { teamId: allId },
		data: { stale: false },
	});
	await prisma.teamKey.delete({ where: { teamId: allId } });
	expect(codeOf(await create(teamGrant(allId)))).toEqual([409, 'T-NK']);
	await prisma.teamKey.create({ data: key });
	await nothing();

	const vaultId = await orgDataVault(admin, orgId, allId);
	const [event] = await prisma.auditEvent.findMany({
		where: { action: 'vault.grant', targetId: vaultId },
	});
	expect(event).toMatchObject({ orgId, actorUserId: admin.id });

	// The grant route takes nothing more, not even the all-members team.
	for (const [grantee, role] of [
		[{ teamId: allId }, 'manage'],
		[{ teamId }, 'manage'],
		[{ memberId: ownerId }, 'manage'],
	] as const) {
		expect(codeOf(await grantTo(admin, vaultId, grantee, role))).toEqual([
			403,
			'DV-OP',
		]);
	}

	// No other change of its grants.
	const grants = await prisma.vaultGrant.findMany({ where: { vaultId } });
	expect(grants.map((g) => `${g.granteeType}:${g.granteeId}`).sort()).toEqual(
		[`member:${adminId}`, `team:${allId}`].sort()
	);
	for (const { id } of grants) {
		expect(
			codeOf(
				await api(
					'PATCH',
					`/api/v1/vaults/${vaultId}/grants/${id}`,
					admin,
					{ role: 'read' }
				)
			)
		).toEqual([403, 'DV-OP']);
		expect(
			codeOf(
				await api(
					'DELETE',
					`/api/v1/vaults/${vaultId}/grants/${id}`,
					admin
				)
			)
		).toEqual([403, 'DV-OP']);
	}
	expect(await prisma.vaultGrant.count({ where: { vaultId } })).toBe(2);
});

test('the creating admin of the org data vault can leave or be removed; the others still reach it through the team grant', async () => {
	for (const how of ['leave', 'remove'] as const) {
		await resetDatabase();
		const { owner, admin, bob, orgId, adminId, vaultId } =
			await sharedSetup();
		const id = await createItem(admin, vaultId);
		const gone =
			how === 'leave'
				? await auth('organization/leave', admin, {
						organizationId: orgId,
					})
				: await removeMember(owner, orgId, adminId);
		expect(gone.statusCode).toBe(200);
		for (const who of [owner, bob]) {
			const synced = await sync(who);
			expect(synced.vaults.find((v) => v.id === vaultId)).toMatchObject({
				data: true,
				via: 'team',
				role: 'manage',
			});
			expect(synced.items.map((i) => i.id)).toContain(id);
		}
		expect((await sync(admin)).vaults.map((v) => v.id)).not.toContain(
			vaultId
		);
	}
});

test('a data vault never blocks a removal, even one left without its team grant', async () => {
	const { owner, orgId, adminId, vaultId } = await sharedSetup();
	// As a vault from before its creation took the team grant.
	await prisma.vaultGrant.deleteMany({
		where: { vaultId, granteeType: 'team' },
	});
	expect((await removeMember(owner, orgId, adminId)).statusCode).toBe(200);
});

test('turning D36 on asks for no org grant of the org data vault', async () => {
	const { owner, admin, orgId, allId } = await setup();
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const vaultId = await orgDataVault(admin, orgId, allId);
	expect((await setPolicy(owner, orgId, true)).statusCode).toBe(204);
	expect(await prisma.keyRequest.count({ where: { vaultId } })).toBe(0);
	expect(
		await prisma.vaultGrant.count({
			where: { vaultId, granteeType: 'org' },
		})
	).toBe(0);

	// A request made anyway is refused at fulfilment, and stays.
	const orgKey = await prisma.orgKey.findUniqueOrThrow({ where: { orgId } });
	const request = await prisma.keyRequest.create({
		data: { orgId, kind: 'vault_org', vaultId, keyId: orgKey.keyId },
	});
	expect(
		codeOf(
			await api('POST', `/api/v1/key-requests/${request.id}`, owner, {
				envelope: WRAP,
				orgKeyId: orgKey.keyId,
			})
		)
	).toEqual([403, 'DV-OP']);
	// Also for a wrap to another org key, and while the org key is stale.
	expect(
		codeOf(
			await api('POST', `/api/v1/key-requests/${request.id}`, owner, {
				envelope: WRAP,
				orgKeyId: orgKey.keyId + 1,
			})
		)
	).toEqual([403, 'DV-OP']);
	await prisma.orgKey.update({ where: { orgId }, data: { stale: true } });
	expect(
		codeOf(
			await api('POST', `/api/v1/key-requests/${request.id}`, owner, {
				envelope: WRAP,
				orgKeyId: orgKey.keyId,
			})
		)
	).toEqual([403, 'DV-OP']);
	expect(await prisma.keyRequest.count({ where: { vaultId } })).toBe(1);
	expect(
		await prisma.vaultGrant.count({
			where: { vaultId, granteeType: 'org' },
		})
	).toBe(0);
});

test('an item of an org data vault takes no org meta', async () => {
	const { admin, vaultId } = await sharedSetup();
	const id = await createItem(admin, vaultId);
	const put = await api('PUT', `/api/v1/items/${id}/org-meta`, admin, {
		data: SEALED,
		itemKeyVersion: 1,
	});
	expect(codeOf(put)).toEqual([400, 'IOM-ORG']);
	expect(await prisma.itemOrgMeta.count()).toBe(0);
});

test('only managers write org data records', async () => {
	const { admin, bob, vaultId } = await sharedSetup();
	const id = await createItem(admin, vaultId);

	const seen = await sync(bob);
	expect(seen.vaults.find((v) => v.id === vaultId)).toMatchObject({
		data: true,
		via: 'team',
		role: 'manage',
	});
	expect(seen.items.map((i) => i.id)).toContain(id);

	const create = await api('POST', `/api/v1/vaults/${vaultId}/items`, bob, {
		id: uuid7(),
		...ITEM,
	});
	expect(codeOf(create)).toEqual([403, 'DV-ROLE']);
	const imported = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/items/import`,
		bob,
		{ items: [{ id: uuid7(), ...ITEM }] }
	);
	expect(codeOf(imported)).toEqual([403, 'DV-ROLE']);

	const put = (who: Who, revision: number) =>
		api(
			'PUT',
			`/api/v1/items/${id}`,
			who,
			{ data: SEALED, schemaVersion: 1 },
			ifMatch(revision)
		);
	const action = (who: Who, path: string, revision: number) =>
		api(
			'POST',
			`/api/v1/items/${id}/${path}`,
			who,
			undefined,
			ifMatch(revision)
		);
	const purge = (who: Who, revision: number) =>
		api('DELETE', `/api/v1/items/${id}`, who, undefined, ifMatch(revision));

	expect(codeOf(await put(bob, 1))).toEqual([403, 'DV-ROLE']);
	expect((await put(admin, 1)).statusCode).toBe(200);
	expect(codeOf(await action(bob, 'trash', 2))).toEqual([403, 'DV-ROLE']);
	expect((await action(admin, 'trash', 2)).statusCode).toBe(200);
	expect(codeOf(await action(bob, 'restore', 3))).toEqual([403, 'DV-ROLE']);
	expect(codeOf(await purge(bob, 3))).toEqual([403, 'DV-ROLE']);
	expect((await action(admin, 'restore', 3)).statusCode).toBe(200);
	expect((await action(admin, 'trash', 4)).statusCode).toBe(200);
	expect((await purge(admin, 5)).statusCode).toBe(204);
	expect(
		await prisma.item.findUniqueOrThrow({ where: { id } })
	).toMatchObject({ revision: 6, data: null });
});

test('data vault cannot be renamed, deleted or exposed; only its owner gives up a private one with its items', async () => {
	const { owner, admin, bob, vaultId } = await sharedSetup();
	const created = await createDataVault(owner);
	const own = created.json<{ id: string }>().id;
	await createItem(owner, own);
	const remove = (who: Who, id: string, withItems = false) =>
		api(
			'DELETE',
			`/api/v1/vaults/${id}${withItems ? '?withItems=1' : ''}`,
			who,
			undefined,
			ifMatch(1)
		);

	for (const [who, id] of [
		[admin, vaultId],
		[bob, vaultId],
		[owner, own],
	] as const) {
		expect(
			codeOf(
				await api(
					'PATCH',
					`/api/v1/vaults/${id}`,
					who,
					{ name: SEALED },
					ifMatch(1)
				)
			)
		).toEqual([403, 'DV-OP']);
		expect(codeOf(await remove(who, id))).toEqual([403, 'DV-OP']);
		expect(
			codeOf(await api('DELETE', `/api/v1/vaults/${id}/exposure`, who))
		).toEqual([403, 'DV-OP']);
	}
	// The org data vault stays, also with its items.
	expect(codeOf(await remove(admin, vaultId, true))).toEqual([403, 'DV-OP']);
	expect(
		await prisma.vault.count({ where: { dataFor: { not: null } } })
	).toBe(2);

	// The owner gives up their private one (as after an account recovery
	// left it locked) and can then create a new one.
	expect((await remove(owner, own, true)).statusCode).toBe(204);
	expect(await prisma.vault.count({ where: { id: own } })).toBe(0);
	expect((await createDataVault(owner)).statusCode).toBe(201);
});

test('deleting an org removes its data vault', async () => {
	const { owner, admin, orgId, vaultId } = await sharedSetup();
	await createItem(admin, vaultId);
	// The private data vault of a member is not the org's.
	expect((await createDataVault(owner)).statusCode).toBe(201);

	// Another org vault still blocks the deletion, and the data vault stays.
	const other = await api('POST', '/api/v1/vaults', owner, {
		id: uuid7(),
		name: SEALED,
		keyVersion: 1,
		orgId,
		grant: { envelope: WRAP },
		orgGrant: { envelope: WRAP, orgKeyId: 1 },
	});
	expect(other.statusCode).toBe(201);
	const refused = await auth('organization/delete', owner, {
		organizationId: orgId,
	});
	expect(codeOf(refused)).toEqual([409, 'O-VE']);
	expect(await prisma.vault.count({ where: { id: vaultId } })).toBe(1);

	await prisma.vault.delete({
		where: { id: other.json<{ id: string }>().id },
	});
	const deleted = await auth('organization/delete', owner, {
		organizationId: orgId,
	});
	expect(deleted.statusCode).toBe(200);
	expect(await prisma.organization.count({ where: { id: orgId } })).toBe(0);
	expect(await prisma.vault.count({ where: { id: vaultId } })).toBe(0);
	expect(await prisma.item.count({ where: { vaultId } })).toBe(0);
	expect(await prisma.vault.count({ where: { dataFor: owner.id } })).toBe(1);
});

test('service account does not see the org data vault', async () => {
	const { owner, orgId, vaultId } = await sharedSetup();
	const created = await api(
		'POST',
		`/api/v1/orgs/${orgId}/provisioner`,
		owner
	);
	expect(created.statusCode).toBe(201);
	const done = await call('POST', '/api/v1/service/setup', {
		remoteAddress: '10.78.0.1',
		payload: {
			token: created.json<{ setupToken: string }>().setupToken,
			publicKey: pub(5),
		},
	});
	expect(done.statusCode).toBe(201);
	const { userId, apiToken } = done.json<{
		userId: string;
		apiToken: string;
	}>();
	const opened = await call('POST', '/api/v1/service/session', {
		remoteAddress: '10.78.0.2',
		payload: { token: apiToken },
	});
	expect(opened.statusCode).toBe(201);
	const { sessionToken } = opened.json<{ sessionToken: string }>();
	// As if it had passed the possession proof.
	const session = await prisma.session.findFirstOrThrow({
		where: { userId },
	});
	await prisma.sessionKeyProof.create({
		data: { sessionId: session.id, verifiedAt: new Date() },
	});

	const synced = await call('GET', '/api/v1/sync', {
		headers: { authorization: `Bearer ${sessionToken}` },
	});
	expect(synced.statusCode).toBe(200);
	const body = synced.json<{
		vaults: SyncVault[];
		orgs: { teams: { kind: string; isMember: boolean }[] }[];
	}>();
	expect(body.vaults.map((v) => v.id)).not.toContain(vaultId);
	expect(body.orgs[0].teams.find((t) => t.kind === 'all')).toMatchObject({
		isMember: false,
	});
});

test('only managers rotate an org data vault: a full pass by an admin, 403 DV-ROLE for a plain member on every rotation route', async () => {
	const { admin, bob, orgId, adminId, allId, vaultId } = await sharedSetup();
	const id = await createItem(admin, vaultId);
	await prisma.vault.update({
		where: { id: vaultId },
		data: { keyStale: true },
	});
	const url = `/api/v1/vaults/${vaultId}/rotation`;
	const refused = async (
		method: 'GET' | 'POST' | 'PUT',
		path: string,
		body?: unknown
	) =>
		expect(codeOf(await api(method, `${url}${path}`, bob, body))).toEqual([
			403,
			'DV-ROLE',
		]);

	const info = await api('GET', url, admin);
	expect(info.statusCode).toBe(200);
	const { recipients } = info.json<{
		recipients: {
			granteeType: string;
			granteeId: string;
			role: string;
			keyId: number;
		}[];
	}>();
	expect(
		recipients
			.map((r) => `${r.granteeType}:${r.granteeId}:${r.role}`)
			.sort()
	).toEqual([`member:${adminId}:manage`, `team:${allId}:manage`].sort());
	const grants = recipients.map((r) => ({
		granteeType: r.granteeType,
		granteeId: r.granteeId,
		role: r.role,
		keyId: r.keyId,
		envelope: REWRAP,
	}));
	const startBody = {
		fromVersion: 1,
		toVersion: 2,
		name: RESEALED,
		link: 'wv1.xc20p.EEEE.FFFF',
		grants,
	};
	const items = {
		items: [
			{
				id,
				revision: 1,
				itemKey: RESEALED,
				itemKeyVersion: 2,
				vaultKeyVersion: 2,
				data: RESEALED,
				history: [],
			},
		],
	};

	await refused('GET', '');
	await refused('POST', '', startBody);
	expect((await api('POST', url, admin, startBody)).statusCode).toBe(204);
	await refused('GET', '/items');
	await refused('POST', '/items', items);
	await refused('PUT', '/grants', { toVersion: 2, grants });
	await refused('POST', '/complete', { toVersion: 2 });
	// The member changed nothing.
	expect(
		await prisma.item.findUniqueOrThrow({ where: { id } })
	).toMatchObject({ vaultKeyVersion: 1, data: SEALED });

	expect((await api('POST', `${url}/items`, admin, items)).statusCode).toBe(
		200
	);
	expect(
		(await api('POST', `${url}/complete`, admin, { toVersion: 2 }))
			.statusCode
	).toBe(204);
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } })
	).toMatchObject({ keyVersion: 2, keyStale: false, dataFor: orgId });
	expect(
		(
			await prisma.vaultGrant.findMany({
				where: { vaultId },
				select: { granteeType: true, keyVersion: true },
			})
		)
			.map((g) => `${g.granteeType}:${g.keyVersion}`)
			.sort()
	).toEqual(['member:2', 'team:2']);
});

test('the sync shows exportAllowed in the org policy', async () => {
	const { bob, orgId } = await setup();
	const org = (await sync(bob)).orgs.find((o) => o.id === orgId);
	expect(org?.policy).toMatchObject({ exportAllowed: true });
	await prisma.orgKey.update({
		where: { orgId },
		data: { exportAllowed: false },
	});
	expect(
		(await sync(bob)).orgs.find((o) => o.id === orgId)?.policy
	).toMatchObject({ exportAllowed: false });
});
