import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, expect, test } from 'vitest';
import {
	initSync,
	newItem,
	newKeyPair,
	newSymmetricKey,
	sealItem,
	sealItemKey,
	sealVaultName,
	wrapVaultKey,
} from '@wirevault/core-wasm';
import prisma from '../../src/database';
import {
	SEALED,
	WRAP,
	type Who,
	account,
	api,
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

const ITEM = {
	itemKey: SEALED,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: SEALED,
};

type SyncVault = {
	id: string;
	orgId: string | null;
	via: string;
	role: string;
	keyStale: boolean;
	grant: { envelope: string; keyVersion: number };
};

const sync = async (who: Who) => {
	const response = await api('GET', '/api/v1/sync', who);
	expect(response.statusCode).toBe(200);
	return response.json<{
		vaults: SyncVault[];
		items: { id: string }[];
		orgs: Record<string, unknown>[];
	}>();
};

const vaultIds = async (who: Who) => (await sync(who)).vaults.map((v) => v.id);

const grant = (
	by: Who,
	vaultId: string,
	member: string,
	role: string,
	envelope = WRAP
) =>
	api('POST', `/api/v1/vaults/${vaultId}/grants`, by, {
		memberId: member,
		membershipKeyId: 1,
		role,
		keyVersion: 1,
		envelope,
	});

const createItem = (who: Who, vaultId: string, id = uuid7()) =>
	api('POST', `/api/v1/vaults/${vaultId}/items`, who, { id, ...ITEM });

const events = (action: string) =>
	prisma.auditEvent.findMany({ where: { action } });

/// An organisation with keys (D36 on), the owner and members `names`, each
/// with a membership key; their member ids by name.
async function setup(...names: string[]) {
	const owner = await account('owner');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const people: Record<string, Who> = { owner };
	const ids: Record<string, string> = {
		owner: await memberId(orgId, owner),
	};
	for (const name of names) {
		people[name] = await account(name);
		ids[name] = await join(owner, orgId, people[name], 'member');
		await setMembershipKey(people[name], orgId);
	}
	return { orgId, owner, people, ids };
}

/// A vault `who` creates in the organisation, and its id.
async function orgVault(who: Who, orgId: string) {
	const id = uuid7();
	const response = await createOrgVault(who, orgId, { id });
	expect(response.statusCode).toBe(201);
	return id;
}

beforeAll(() => {
	initSync({
		module: readFileSync(
			new URL(
				'../../../../packages/core-wasm/pkg/core_bg.wasm',
				import.meta.url
			)
		),
	});
});

beforeEach(resetDatabase);

test('a member with a membership key creates an org vault; with D36 on the orgGrant is required, with D36 off it is refused', async () => {
	const { orgId, owner, people, ids } = await setup('alice');
	const { alice } = people;

	const without = await createOrgVault(alice, orgId, { orgGrant: false });
	expect(without.statusCode).toBe(400);
	expect(without.json().code).toBe('V-IP');

	const id = uuid7();
	const created = await createOrgVault(alice, orgId, { id });
	expect(created.statusCode).toBe(201);
	expect(created.headers.etag).toBe('"1"');
	expect(created.json()).toEqual({
		id,
		name: SEALED,
		icon: null,
		folders: null,
		foldersRevision: 0,
		keyVersion: 1,
		revision: 1,
		role: 'manage',
		grant: { envelope: WRAP, keyVersion: 1 },
		travelSafe: false,
		approvalRequired: false,
		orgId,
		via: 'member',
		teamId: null,
		emergency: null,
		keyStale: false,
		exposedAt: null,
		data: false,
		rotating: null,
	});
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id } })
	).toMatchObject({ ownerOrgId: orgId, ownerUserId: null });
	expect(
		await prisma.vaultGrant.findMany({
			where: { vaultId: id },
			orderBy: { granteeType: 'asc' },
		})
	).toMatchObject([
		{ granteeType: 'member', granteeId: ids.alice, role: 'manage' },
		{ granteeType: 'org', granteeId: orgId, role: 'manage' },
	]);
	const [event] = await events('vault.create');
	expect(event).toMatchObject({
		orgId,
		actorUserId: alice.id,
		targetType: 'vault',
		targetId: id,
		data: { vaultId: id },
	});
	expect(event.ip).toBeTruthy();

	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const refused = await createOrgVault(alice, orgId);
	expect(refused.statusCode).toBe(400);
	expect(refused.json().code).toBe('V-IP');
	const off = uuid7();
	expect(
		(await createOrgVault(alice, orgId, { id: off, orgGrant: false }))
			.statusCode
	).toBe(201);
	expect(
		await prisma.vaultGrant.findMany({ where: { vaultId: off } })
	).toMatchObject([{ granteeType: 'member', granteeId: ids.alice }]);
});

test('a writer changes the folder tree and everyone sees it; a reader is 403, a stranger 404; of two writers with the same revision one gets the other tree', async () => {
	const { orgId, people, ids } = await setup('alice', 'bob', 'carol');
	const { owner, alice, bob, carol } = people;
	const V = await orgVault(alice, orgId);
	expect((await grant(alice, V, ids.bob, 'write')).statusCode).toBe(201);
	expect((await grant(alice, V, ids.carol, 'read')).statusCode).toBe(201);
	const put = (
		who: Who,
		revision: number | null,
		data = SEALED,
		keyVersion = 1
	) =>
		api(
			'PUT',
			`/api/v1/vaults/${V}/folders`,
			who,
			{ data, keyVersion },
			revision === null ? {} : { 'if-match': `"${revision}"` }
		);
	const code = async (r: ReturnType<typeof put>) => {
		const response = await r;
		return [response.statusCode, response.json().code];
	};

	expect(await code(put(bob, null))).toEqual([428, 'S-PR']);
	expect(await code(put(carol, 0))).toEqual([403, 'A-NATR']);
	expect(await code(put(await account('stranger'), 0))).toEqual([
		404,
		'VA-NF',
	]);
	expect(await code(put(bob, 0, SEALED, 2))).toEqual([409, 'RO-VER']);
	const early = await put(bob, 1);
	expect(early.statusCode).toBe(409);
	expect(early.json()).toEqual({
		code: 'S-CF',
		current: { data: null, revision: 0 },
	});

	const first = await put(bob, 0);
	expect(first.statusCode).toBe(200);
	expect(first.headers.etag).toBe('"1"');
	expect(first.json()).toEqual({ revision: 1 });

	const trees = ['wv1.xc20p.CCCC.1111', 'wv1.xc20p.CCCC.2222'];
	const both = await Promise.all([
		put(alice, 1, trees[0]),
		put(bob, 1, trees[1]),
	]);
	expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
	const won = trees[both.findIndex((r) => r.statusCode === 200)];
	expect(both.find((r) => r.statusCode === 409)!.json()).toEqual({
		code: 'S-CF',
		current: { data: won, revision: 2 },
	});

	for (const who of [owner, carol]) {
		expect((await sync(who)).vaults.find((v) => v.id === V)).toMatchObject({
			folders: won,
			foldersRevision: 2,
			revision: 1,
		});
	}
});

test('a data vault has no folder tree (DV-OP)', async () => {
	const alice = await account('alice');
	const id = uuid7();
	const created = await api('POST', '/api/v1/vaults', alice, {
		id,
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
		data: true,
	});
	expect(created.statusCode).toBe(201);
	const put = await api(
		'PUT',
		`/api/v1/vaults/${id}/folders`,
		alice,
		{ data: SEALED, keyVersion: 1 },
		{ 'if-match': '"0"' }
	);
	expect([put.statusCode, put.json().code]).toEqual([403, 'DV-OP']);
});

test('creating an org vault without org keys is 409 O-NK; without own membership key 409 M-NK', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const stranger = await account('stranger');
	const orgId = await createOrg(owner);
	await join(owner, orgId, bob, 'member');

	const noKeys = await createOrgVault(owner, orgId);
	expect(noKeys.statusCode).toBe(409);
	expect(noKeys.json().code).toBe('O-NK');

	await setKeys(owner, orgId);
	const noMembershipKey = await createOrgVault(bob, orgId);
	expect(noMembershipKey.statusCode).toBe(409);
	expect(noMembershipKey.json().code).toBe('M-NK');

	const notMember = await createOrgVault(stranger, orgId);
	expect(notMember.statusCode).toBe(404);
	expect(notMember.json().code).toBe('O-NF');
	expect(await prisma.vault.count()).toBe(0);
});

test('a manage member grants read to another member; the grantee sees the vault in sync with via=member and can read but not write items', async () => {
	const { orgId, people, ids } = await setup('alice', 'bob', 'carol');
	const { alice, bob, carol } = people;
	const V = await orgVault(alice, orgId);
	const I = uuid7();
	expect((await createItem(alice, V, I)).statusCode).toBe(201);

	const granted = await grant(alice, V, ids.bob, 'read');
	expect(granted.statusCode).toBe(201);
	const grantId = granted.json<{ id: string }>().id;
	expect(granted.json()).toEqual({
		id: grantId,
		granteeType: 'member',
		memberId: ids.bob,
		name: 'bob',
		email: 'bob@example.com',
		role: 'read',
		keyVersion: 1,
	});
	const [event] = await events('vault.grant');
	expect(event).toMatchObject({
		orgId,
		actorUserId: alice.id,
		targetType: 'vault',
		targetId: V,
		data: { memberId: ids.bob, role: 'read' },
	});
	expect(event.ip).toBeTruthy();

	const again = await grant(alice, V, ids.bob, 'write');
	expect(again.statusCode).toBe(409);
	expect(again.json().code).toBe('G-EX');

	const listed = await api('GET', `/api/v1/vaults/${V}/grants`, alice);
	expect(listed.statusCode).toBe(200);
	expect(listed.json()).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				granteeType: 'member',
				memberId: ids.alice,
				name: 'alice',
				email: 'alice@example.com',
				role: 'manage',
				keyVersion: 1,
			}),
			{
				id: expect.any(String),
				granteeType: 'org',
				role: 'manage',
				keyVersion: 1,
			},
			expect.objectContaining({ id: grantId, memberId: ids.bob }),
		])
	);
	expect(listed.json()).toHaveLength(3);

	const seen = await sync(bob);
	expect(seen.vaults).toEqual([
		expect.objectContaining({
			id: V,
			orgId,
			via: 'member',
			role: 'read',
			keyStale: false,
			grant: { envelope: WRAP, keyVersion: 1 },
		}),
	]);
	expect(seen.items.map((i) => i.id)).toEqual([I]);
	expect(
		(await api('GET', `/api/v1/items/${I}/history`, bob)).statusCode
	).toBe(200);
	const write = await api(
		'PUT',
		`/api/v1/items/${I}`,
		bob,
		{ data: SEALED, schemaVersion: 1 },
		{ 'if-match': '"1"' }
	);
	expect(write.statusCode).toBe(403);
	expect(write.json().code).toBe('A-NATR');

	// The membership key is checked when the grant is made.
	await prisma.membershipKey.delete({ where: { memberId: ids.carol } });
	const keyless = await grant(alice, V, ids.carol, 'read');
	expect(keyless.statusCode).toBe(409);
	expect(keyless.json().code).toBe('M-NK');
	expect(await vaultIds(carol)).toEqual([]);
});

test('write grantee can create items but not grant; read grantee gets 403 A-NATR on item writes', async () => {
	const { orgId, people, ids } = await setup('alice', 'bob', 'carol');
	const { alice, bob, carol } = people;
	const V = await orgVault(alice, orgId);
	expect((await grant(alice, V, ids.bob, 'write')).statusCode).toBe(201);
	expect((await grant(alice, V, ids.carol, 'read')).statusCode).toBe(201);

	expect((await createItem(bob, V)).statusCode).toBe(201);
	const regrant = await grant(bob, V, ids.carol, 'write');
	expect(regrant.statusCode).toBe(403);
	expect(regrant.json().code).toBe('A-NATR');
	const readerWrite = await createItem(carol, V);
	expect(readerWrite.statusCode).toBe(403);
	expect(readerWrite.json().code).toBe('A-NATR');
	expect(await prisma.item.count()).toBe(1);
});

test('owner/admin with org key grant sees every org vault via=org with role manage while D36 is on; after policy off only own member grants', async () => {
	const { orgId, owner, people } = await setup('alice');
	const admin = await account('admin');
	await join(owner, orgId, admin, 'admin');
	await setMembershipKey(admin, orgId, pub(3));
	await grantOrgKeys(owner);
	const V = await orgVault(people.alice, orgId);
	const own = await orgVault(owner, orgId);

	for (const who of [owner, admin]) {
		const seen = (await sync(who)).vaults.find((v) => v.id === V);
		expect(seen).toMatchObject({ via: 'org', role: 'manage', orgId });
	}
	// Owners see their own vault through their member grant.
	expect((await sync(owner)).vaults.find((v) => v.id === own)).toMatchObject({
		via: 'member',
		role: 'manage',
	});
	const renamed = await api(
		'PATCH',
		`/api/v1/vaults/${V}`,
		admin,
		{ name: SEALED },
		{ 'if-match': '"1"' }
	);
	expect(renamed.statusCode).toBe(200);

	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	expect(await vaultIds(owner)).toEqual([own]);
	expect(await vaultIds(admin)).toEqual([]);
	const gone = await api('GET', `/api/v1/vaults/${V}/grants`, admin);
	expect(gone.statusCode).toBe(404);
	expect(gone.json().code).toBe('VA-NF');
});

test('sync lists the organisations: org key grant only for owners and admins holding it, open requests only for them', async () => {
	const { orgId, owner, people, ids } = await setup('alice');
	const admin = await account('admin');
	const adminId = await join(owner, orgId, admin, 'admin');
	await setMembershipKey(admin, orgId, pub(3));

	const org = await prisma.organization.findUniqueOrThrow({
		where: { id: orgId },
	});
	expect((await sync(owner)).orgs).toEqual([
		{
			id: orgId,
			name: 'Acme',
			slug: org.slug,
			role: 'owner',
			policy: {
				adminsSeeAllVaults: true,
				recoveryEnabled: false,
				exportAllowed: true,
			},
			orgKey: {
				keyId: 1,
				publicKey: pub(9),
				stale: false,
				grant: { envelope: WRAP },
			},
			membership: {
				memberId: ids.owner,
				key: {
					keyId: 1,
					publicKey: pub(1),
					privateWrap: WRAP,
					recovery: null,
					stale: false,
				},
			},
			teams: [
				{
					id: expect.any(String),
					name: 'All members',
					kind: 'all',
					isMember: true,
					key: null,
				},
			],
			// The admin's org_key request.
			pendingKeyRequests: 1,
		},
	]);
	expect((await sync(admin)).orgs).toMatchObject([
		{
			role: 'admin',
			orgKey: { keyId: 1, grant: null },
			membership: { memberId: adminId, key: { publicKey: pub(3) } },
			pendingKeyRequests: 1,
		},
	]);
	expect((await sync(people.alice)).orgs).toMatchObject([
		{
			role: 'member',
			orgKey: { grant: null },
			membership: { memberId: ids.alice, key: { publicKey: pub(2) } },
			pendingKeyRequests: 0,
		},
	]);

	const bare = await account('bare');
	const keyless = await createOrg(bare);
	expect((await sync(bare)).orgs).toMatchObject([
		{
			id: keyless,
			role: 'owner',
			policy: { adminsSeeAllVaults: true, recoveryEnabled: false },
			orgKey: null,
			membership: { key: null },
			pendingKeyRequests: 0,
		},
	]);
});

test('a member of org B never sees org A vaults; granting to an org B member or an unknown id is 404 O-NF', async () => {
	const a = await setup('alice');
	const ownerB = await account('ownerb');
	const bob = await account('bob');
	const orgB = await createOrg(ownerB);
	await setKeys(ownerB, orgB);
	const bobId = await join(ownerB, orgB, bob, 'member');
	await setMembershipKey(bob, orgB);
	const V = await orgVault(a.people.alice, a.orgId);

	for (const who of [bob, ownerB]) {
		expect(await vaultIds(who)).toEqual([]);
		const response = await api('GET', `/api/v1/vaults/${V}/grants`, who);
		expect(response.statusCode).toBe(404);
		expect(response.json().code).toBe('VA-NF');
	}
	for (const target of [bobId, 'unknown-member']) {
		const response = await grant(a.people.alice, V, target, 'read');
		expect(response.statusCode).toBe(404);
		expect(response.json().code).toBe('O-NF');
	}
	const foreign = await createOrgVault(a.people.alice, orgB);
	expect(foreign.statusCode).toBe(404);
	expect(foreign.json().code).toBe('O-NF');
	expect(await prisma.vaultGrant.count({ where: { vaultId: V } })).toBe(2);
});

test('revoking a grant marks the vault keyStale and the grantee gets 404 VA-NF at once', async () => {
	const { orgId, people, ids } = await setup('alice', 'bob');
	const { alice, bob } = people;
	const V = await orgVault(alice, orgId);
	const I = uuid7();
	expect((await createItem(alice, V, I)).statusCode).toBe(201);
	const grantId = (await grant(alice, V, ids.bob, 'read')).json<{
		id: string;
	}>().id;
	expect(await vaultIds(bob)).toEqual([V]);

	const revoked = await api(
		'DELETE',
		`/api/v1/vaults/${V}/grants/${grantId}`,
		alice
	);
	expect(revoked.statusCode).toBe(204);
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: V } })
	).toMatchObject({ keyStale: true, revision: 1 });
	expect((await sync(alice)).vaults[0]).toMatchObject({ keyStale: true });
	const [event] = await events('vault.grant.revoke');
	expect(event).toMatchObject({
		orgId,
		actorUserId: alice.id,
		targetType: 'vault',
		targetId: V,
		data: { memberId: ids.bob },
	});

	expect(await vaultIds(bob)).toEqual([]);
	const history = await api('GET', `/api/v1/vaults/${V}/history`, bob);
	expect(history.statusCode).toBe(404);
	expect(history.json().code).toBe('VA-NF');
	expect(
		(await api('GET', `/api/v1/items/${I}/history`, bob)).statusCode
	).toBe(404);
	const again = await api(
		'DELETE',
		`/api/v1/vaults/${V}/grants/${grantId}`,
		alice
	);
	expect(again.statusCode).toBe(404);
	expect(again.json().code).toBe('G-NF');
});

test('with D36 off the last manage grant can be neither downgraded nor revoked (409 O-LM); org grants follow the policy (400 V-IP)', async () => {
	const { orgId, owner, people, ids } = await setup('alice', 'bob');
	const { alice } = people;
	const V = await orgVault(alice, orgId);
	const grants = await prisma.vaultGrant.findMany({ where: { vaultId: V } });
	const orgGrant = grants.find((g) => g.granteeType === 'org')!;
	const aliceGrant = grants.find((g) => g.granteeType === 'member')!;
	const url = (id: string) => `/api/v1/vaults/${V}/grants/${id}`;

	const policyGrant = await api('PATCH', url(orgGrant.id), alice, {
		role: 'read',
	});
	expect(policyGrant.statusCode).toBe(400);
	expect(policyGrant.json().code).toBe('V-IP');
	expect((await api('DELETE', url(orgGrant.id), alice)).statusCode).toBe(400);
	// D36 on: the org grant keeps the vault managed.
	expect(
		(await api('PATCH', url(aliceGrant.id), alice, { role: 'write' }))
			.statusCode
	).toBe(204);
	expect(
		(await api('PATCH', url(aliceGrant.id), owner, { role: 'manage' }))
			.statusCode
	).toBe(204);
	expect(
		(await events('vault.grant.update')).map((e) => [e.targetId, e.data])
	).toEqual(
		expect.arrayContaining([
			[V, { memberId: ids.alice, from: 'manage', to: 'write' }],
			[V, { memberId: ids.alice, from: 'write', to: 'manage' }],
		])
	);

	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	for (const [method, payload] of [
		['PATCH', { role: 'read' }],
		['DELETE', undefined],
	] as const) {
		const response = await api(method, url(aliceGrant.id), alice, payload);
		expect(response.statusCode).toBe(409);
		expect(response.json()).toMatchObject({
			code: 'O-LM',
			vaultIds: [V],
		});
	}
	// With a second manager the first one may step down.
	expect((await grant(alice, V, ids.bob, 'manage')).statusCode).toBe(201);
	expect(
		(await api('PATCH', url(aliceGrant.id), alice, { role: 'read' }))
			.statusCode
	).toBe(204);
});

test('deleting an org vault needs manage, removes its vault_org requests and is audited', async () => {
	const { orgId, owner, people } = await setup('alice');
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	const created = await createOrgVault(people.alice, orgId, {
		orgGrant: false,
	});
	const V = created.json<{ id: string }>().id;
	expect((await setPolicy(owner, orgId, true)).statusCode).toBe(204);
	expect(
		await prisma.keyRequest.count({ where: { kind: 'vault_org' } })
	).toBe(1);

	const removed = await api(
		'DELETE',
		`/api/v1/vaults/${V}`,
		people.alice,
		undefined,
		{
			'if-match': '"1"',
		}
	);
	expect(removed.statusCode).toBe(204);
	expect(await prisma.keyRequest.count({ where: { vaultId: V } })).toBe(0);
	const [event] = await events('vault.delete');
	expect(event).toMatchObject({
		orgId,
		actorUserId: people.alice.id,
		targetType: 'vault',
		targetId: V,
	});
});

test('private vaults refuse grants with 400 V-IP', async () => {
	const { people, ids } = await setup('alice', 'bob');
	const V = uuid7();
	const created = await api('POST', '/api/v1/vaults', people.alice, {
		id: V,
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
	});
	expect(created.statusCode).toBe(201);
	expect(created.json()).toMatchObject({
		orgId: null,
		via: 'user',
		keyStale: false,
	});
	for (const response of [
		await api('GET', `/api/v1/vaults/${V}/grants`, people.alice),
		await grant(people.alice, V, ids.bob, 'read'),
	]) {
		expect(response.statusCode).toBe(400);
		expect(response.json().code).toBe('V-IP');
	}
	expect(await prisma.vaultGrant.count({ where: { vaultId: V } })).toBe(1);
	expect(await events('vault.create')).toEqual([]);
});

test('zero knowledge: after creating an org with keys, vaults, grants and items the database dump contains none of the test plaintexts', async () => {
	const markers = {
		vault: 'ZK-ORGVAULT-3c9e10',
		title: 'ZK-ORGTITLE-a71f42',
		pass: 'ZK-ORGPASS-0d58be',
	};
	const owner = await account('owner');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	const orgKey = newKeyPair();
	const ownerKey = newKeyPair();
	const bobKey = newKeyPair();
	const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
	await setKeys(owner, orgId, {
		orgPublicKey: b64(orgKey.publicKey),
		membershipPublicKey: b64(ownerKey.publicKey),
	});
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId, b64(bobKey.publicKey));

	const V = uuid7();
	const I = uuid7();
	const vk = newSymmetricKey();
	const ik = newSymmetricKey();
	const created = await api('POST', '/api/v1/vaults', owner, {
		id: V,
		name: sealVaultName(vk, V, 1, markers.vault),
		keyVersion: 1,
		orgId,
		grant: { envelope: wrapVaultKey(vk, ownerKey.publicKey, V, 1) },
		orgGrant: {
			envelope: wrapVaultKey(vk, orgKey.publicKey, V, 1),
			orgKeyId: 1,
		},
	});
	expect(created.statusCode).toBe(201);
	const shared = await grant(
		owner,
		V,
		bobId,
		'write',
		wrapVaultKey(vk, bobKey.publicKey, V, 1)
	);
	expect(shared.statusCode).toBe(201);
	const item = newItem('login');
	item.title = markers.title;
	for (const field of item.sections.flatMap((s) => s.fields)) {
		if (field.role === 'password') field.value = markers.pass;
	}
	expect(JSON.stringify(item)).toContain(markers.pass);
	const stored = await api('POST', `/api/v1/vaults/${V}/items`, bob, {
		id: I,
		itemKey: sealItemKey(vk, ik, V, 1),
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		schemaVersion: 1,
		data: sealItem(ik, I, 1, item),
	});
	expect(stored.statusCode).toBe(201);

	const tables = (
		await prisma.$queryRawUnsafe<Record<string, string>[]>('SHOW TABLES')
	).map((row) => Object.values(row)[0]);
	let dump = '';
	for (const table of tables) {
		const rows = await prisma.$queryRawUnsafe(`SELECT * FROM \`${table}\``);
		dump += JSON.stringify(rows, (_k, v) =>
			typeof v === 'bigint' ? v.toString() : v
		);
	}
	// The dump is not empty: the sealed rows and the audit log are in it.
	expect(dump).toContain('wv1.xc20p.');
	expect(dump).toContain('vault.grant');
	for (const marker of Object.values(markers)) {
		expect(dump).not.toContain(marker);
	}
});
