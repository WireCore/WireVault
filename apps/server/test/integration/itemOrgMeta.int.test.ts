import { beforeEach, expect, test } from 'vitest';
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
	resetDatabase,
	setKeys,
	setMembershipKey,
	pub,
	uuid7,
} from '../helpers/org';
import { waitForStatement } from '../helpers/locks';

/// Org collection assignments and folders of items: per item of a vault,
/// sealed by the client with the item key; the server stores ciphertext and
/// checks rights, revisions and the item key version.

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

type OrgMeta = {
	itemId: string;
	data: string;
	itemKeyVersion: number;
	revision: number;
};

const codeOf = (response: {
	statusCode: number;
	json: () => { code?: string };
}) => [response.statusCode, response.json().code];

const ifMatch = (revision: number) => ({ 'if-match': `"${revision}"` });

const putOrgMeta = (
	who: Who,
	itemId: string,
	revision?: number,
	body: { data?: string; itemKeyVersion?: number } = {}
) =>
	api(
		'PUT',
		`/api/v1/items/${itemId}/org-meta`,
		who,
		{ data: SEALED, itemKeyVersion: 1, ...body },
		revision === undefined ? {} : ifMatch(revision)
	);

const orgMetas = async (who: Who) => {
	const response = await api('GET', '/api/v1/sync', who);
	expect(response.statusCode).toBe(200);
	return response.json<{ orgMetas: OrgMeta[] }>().orgMetas;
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

beforeEach(async () => {
	await resetDatabase();
});

/// An org vault of the owner with an item; bob may write it, carol only
/// read it.
async function setup() {
	const owner = await account('owner');
	const bob = await account('bob');
	const carol = await account('carol');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const bobId = await join(owner, orgId, bob, 'member');
	const carolId = await join(owner, orgId, carol, 'member');
	await setMembershipKey(bob, orgId, pub(3));
	await setMembershipKey(carol, orgId, pub(4));
	const created = await createOrgVault(owner, orgId);
	expect(created.statusCode).toBe(201);
	const vaultId = created.json<{ id: string }>().id;
	for (const [memberId, role] of [
		[bobId, 'write'],
		[carolId, 'read'],
	]) {
		const granted = await api(
			'POST',
			`/api/v1/vaults/${vaultId}/grants`,
			owner,
			{
				memberId,
				membershipKeyId: 1,
				role,
				keyVersion: 1,
				envelope: WRAP,
			}
		);
		expect(granted.statusCode).toBe(201);
	}
	const itemId = await createItem(owner, vaultId);
	return { owner, bob, carol, orgId, vaultId, itemId };
}

test('writer sets org meta, reader sees it in sync', async () => {
	const { bob, carol, itemId } = await setup();

	const first = await putOrgMeta(bob, itemId);
	expect(first.statusCode).toBe(200);
	expect(first.json()).toEqual({ revision: 1 });
	expect(first.headers.etag).toBe('"1"');

	const second = await putOrgMeta(bob, itemId, 1, { data: RESEALED });
	expect(second.statusCode).toBe(200);
	expect(second.json()).toEqual({ revision: 2 });
	expect(second.headers.etag).toBe('"2"');

	expect(await orgMetas(carol)).toEqual([
		{ itemId, data: RESEALED, itemKeyVersion: 1, revision: 2 },
	]);
	// Someone without access to the vault sees none.
	expect(await orgMetas(await account('stranger'))).toEqual([]);

	// Sealed under another item key version than the item's.
	expect(
		codeOf(await putOrgMeta(bob, itemId, 2, { itemKeyVersion: 2 }))
	).toEqual([409, 'RO-VER']);
});

test('org metas reach the sync through a team grant and through the org key', async () => {
	const { owner, bob, orgId, vaultId, itemId } = await setup();
	expect((await putOrgMeta(bob, itemId)).statusCode).toBe(200);
	const meta = { itemId, data: SEALED, itemKeyVersion: 1, revision: 1 };
	const via = async (who: Who) => {
		const response = await api('GET', '/api/v1/sync', who);
		const body = response.json<{
			vaults: { id: string; via: string }[];
			orgMetas: OrgMeta[];
		}>();
		return [body.vaults.find((v) => v.id === vaultId)?.via, body.orgMetas];
	};

	// Dave reaches the vault only through a team grant.
	const dave = await account('dave');
	const daveId = await join(owner, orgId, dave, 'member');
	await setMembershipKey(dave, orgId, pub(5));
	const teamId = uuid7();
	const team = await api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
		id: teamId,
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{
					granteeType: 'member',
					granteeId: await memberId(orgId, owner),
					envelope: WRAP,
				},
				{
					granteeType: 'org',
					granteeId: orgId,
					envelope: WRAP,
					orgKeyId: 1,
				},
			],
		},
	});
	expect(team.statusCode).toBe(201);
	const added = await api('POST', `/api/v1/teams/${teamId}/members`, owner, {
		memberId: daveId,
	});
	expect(added.statusCode).toBe(204);
	const requests = await api('GET', '/api/v1/key-requests', owner);
	for (const req of requests.json<{ id: string; kind: string }[]>()) {
		if (req.kind !== 'team_key') continue;
		const done = await api(
			'POST',
			`/api/v1/key-requests/${req.id}`,
			owner,
			{
				envelope: WRAP,
			}
		);
		expect(done.statusCode).toBe(204);
	}
	expect(await via(dave)).toEqual([undefined, []]);
	const granted = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/grants`,
		owner,
		{
			teamId,
			role: 'read',
			keyVersion: 1,
			envelope: WRAP,
		}
	);
	expect(granted.statusCode).toBe(201);
	expect(await via(dave)).toEqual(['team', [meta]]);

	// Erin, an admin with the org key, through the org grant (D36 on).
	const erin = await account('erin');
	await join(owner, orgId, erin, 'admin');
	await setMembershipKey(erin, orgId, pub(6));
	expect(await via(erin)).toEqual([undefined, []]);
	await grantOrgKeys(owner);
	expect(await via(erin)).toEqual(['org', [meta]]);
});

test('reader without write gets 403', async () => {
	const { carol, itemId } = await setup();
	expect(codeOf(await putOrgMeta(carol, itemId))).toEqual([403, 'A-NATR']);
	// Without access the item does not exist.
	const stranger = await account('stranger');
	expect(codeOf(await putOrgMeta(stranger, itemId))).toEqual([404, 'IT-NF']);
	expect(codeOf(await putOrgMeta(carol, uuid7()))).toEqual([404, 'IT-NF']);
	expect(await prisma.itemOrgMeta.count()).toBe(0);
});

async function privateItem(who: Who) {
	const vaultId = uuid7();
	const created = await api('POST', '/api/v1/vaults', who, {
		id: vaultId,
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
	});
	expect(created.statusCode).toBe(201);
	return createItem(who, vaultId);
}

test('an item of a private vault takes org meta: revision, editedAt and history stay', async () => {
	const { owner, bob } = await setup();
	const id = await privateItem(owner);
	const before = await prisma.item.findUniqueOrThrow({ where: { id } });

	expect((await putOrgMeta(owner, id)).json()).toEqual({ revision: 1 });
	expect((await putOrgMeta(owner, id, 1, { data: RESEALED })).json()).toEqual(
		{ revision: 2 }
	);
	expect(codeOf(await putOrgMeta(owner, id, 1))).toEqual([409, 'S-CF']);
	expect(
		codeOf(await putOrgMeta(owner, id, 2, { itemKeyVersion: 2 }))
	).toEqual([409, 'RO-VER']);
	expect(codeOf(await putOrgMeta(bob, id, 2))).toEqual([404, 'IT-NF']);

	expect(await prisma.item.findUniqueOrThrow({ where: { id } })).toEqual(
		before
	);
	expect(await prisma.itemHistory.count({ where: { itemId: id } })).toBe(0);
	expect(await orgMetas(owner)).toEqual([
		{ itemId: id, data: RESEALED, itemKeyVersion: 1, revision: 2 },
	]);
	expect(await orgMetas(bob)).toEqual([]);
});

test('two first writes to a private item: exactly one wins', async () => {
	const { owner } = await setup();
	const id = await privateItem(owner);
	const both = await Promise.all([
		putOrgMeta(owner, id),
		putOrgMeta(owner, id),
	]);
	expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
	expect(await prisma.itemOrgMeta.count()).toBe(1);
});

test('a private item rotated, moved or purged while the write waits for its row is not written', async () => {
	const { owner, vaultId } = await setup();
	for (const [data, expected] of [
		[{ itemKeyVersion: 2 }, [409, 'RO-VER']],
		[{ vaultId }, [404, 'IT-NF']],
		[{ purgedAt: new Date() }, [404, 'IT-NF']],
	] as const) {
		const id = await privateItem(owner);
		let written: ReturnType<typeof putOrgMeta> | undefined;
		await prisma.$transaction(async (tx) => {
			await tx.item.update({ where: { id }, data });
			written = putOrgMeta(owner, id);
			// Started now: a light request runs only once awaited.
			void written.then(() => undefined);
			await waitForStatement(tx, 'FROM Item WHERE id = % FOR UPDATE');
		});
		expect(codeOf(await written!)).toEqual(expected);
	}
	expect(await prisma.itemOrgMeta.count()).toBe(0);
});

test('stale revision gets 409', async () => {
	const { owner, bob, itemId } = await setup();
	// No row yet: only without If-Match (revision 0).
	const early = await putOrgMeta(bob, itemId, 1);
	expect(codeOf(early)).toEqual([409, 'S-CF']);
	expect(early.json()).toMatchObject({ current: null });

	expect((await putOrgMeta(bob, itemId)).statusCode).toBe(200);
	for (const stale of [undefined, 0, 2]) {
		const response = await putOrgMeta(owner, itemId, stale, {
			data: RESEALED,
		});
		expect(codeOf(response)).toEqual([409, 'S-CF']);
		expect(response.json()).toMatchObject({
			current: { itemId, data: SEALED, itemKeyVersion: 1, revision: 1 },
		});
	}
});

test('rotation with a new item key must reseal org meta', async () => {
	const { owner, bob, vaultId, itemId } = await setup();
	const bare = await createItem(owner, vaultId);
	const other = await createItem(owner, vaultId);
	expect((await putOrgMeta(bob, itemId)).statusCode).toBe(200);
	expect((await putOrgMeta(bob, itemId, 1)).statusCode).toBe(200);

	const url = `/api/v1/vaults/${vaultId}/rotation`;
	const info = await api('GET', url, owner);
	expect(info.statusCode).toBe(200);
	const grants = info
		.json<{
			recipients: {
				granteeType: string;
				granteeId: string;
				role: string;
				keyId: number;
			}[];
		}>()
		.recipients.map((r) => ({
			granteeType: r.granteeType,
			granteeId: r.granteeId,
			role: r.role,
			keyId: r.keyId,
			envelope: REWRAP,
		}));
	const started = await api('POST', url, owner, {
		fromVersion: 1,
		toVersion: 2,
		name: RESEALED,
		link: 'wv1.xc20p.EEEE.FFFF',
		grants,
	});
	expect(started.statusCode).toBe(204);

	const pending = await api('GET', `${url}/items`, bob);
	expect(pending.statusCode).toBe(200);
	const items = pending.json<{
		items: { id: string; orgMeta: unknown }[];
	}>().items;
	expect(Object.fromEntries(items.map((i) => [i.id, i.orgMeta]))).toEqual({
		[itemId]: { data: SEALED, itemKeyVersion: 1, revision: 2 },
		[bare]: null,
		[other]: null,
	});

	const rotated = (id: string, orgMeta?: unknown) => ({
		id,
		revision: 1,
		itemKey: RESEALED,
		itemKeyVersion: 2,
		vaultKeyVersion: 2,
		data: RESEALED,
		history: [],
		...(orgMeta !== undefined && { orgMeta }),
	});
	const post = (...entries: unknown[]) =>
		api('POST', `${url}/items`, bob, { items: entries });

	// Under the old item key is malformed.
	expect(
		codeOf(
			await post(
				rotated(itemId, {
					data: RESEALED,
					itemKeyVersion: 1,
					revision: 2,
				})
			)
		)
	).toEqual([400, 'V-IP']);

	// Missing, or sent for an item without one: as if set or removed since
	// the page was read, a conflict; the rest of the batch is written.
	const mismatch = await post(
		rotated(itemId),
		rotated(bare, { data: RESEALED, itemKeyVersion: 2, revision: 1 }),
		rotated(other)
	);
	expect(mismatch.statusCode).toBe(200);
	expect(mismatch.json()).toEqual({
		conflicts: [itemId, bare],
		remaining: 2,
	});
	expect(
		await prisma.itemOrgMeta.findUniqueOrThrow({ where: { itemId } })
	).toMatchObject({ data: SEALED, itemKeyVersion: 1, revision: 2 });
	expect(await prisma.itemOrgMeta.count()).toBe(1);
	for (const [id, version] of [
		[itemId, 1],
		[bare, 1],
		[other, 2],
	] as const) {
		expect(
			await prisma.item.findUniqueOrThrow({ where: { id } })
		).toMatchObject({ itemKeyVersion: version, vaultKeyVersion: version });
	}

	// A writer changes it after the page was read: the engine's reseal of
	// the old one is a conflict and does not overwrite the new one.
	const CHANGED = 'wv1.xc20p.EEEE.FFFF';
	expect(
		(await putOrgMeta(bob, itemId, 2, { data: CHANGED })).statusCode
	).toBe(200);
	const stale = await post(
		rotated(itemId, { data: RESEALED, itemKeyVersion: 2, revision: 2 })
	);
	expect(stale.statusCode).toBe(200);
	expect(stale.json()).toEqual({ conflicts: [itemId], remaining: 2 });
	expect(
		await prisma.itemOrgMeta.findUniqueOrThrow({ where: { itemId } })
	).toMatchObject({ data: CHANGED, itemKeyVersion: 1, revision: 3 });

	const done = await post(
		rotated(itemId, { data: RESEALED, itemKeyVersion: 2, revision: 3 }),
		rotated(bare)
	);
	expect(done.statusCode).toBe(200);
	expect(done.json()).toEqual({ conflicts: [], remaining: 0 });
	// A rotation is no change of content: the revision stays.
	expect(
		await prisma.itemOrgMeta.findUniqueOrThrow({ where: { itemId } })
	).toMatchObject({ data: RESEALED, itemKeyVersion: 2, revision: 3 });
	expect(await prisma.itemOrgMeta.count()).toBe(1);

	// From now on only under the new item key.
	expect(codeOf(await putOrgMeta(bob, itemId, 3))).toEqual([409, 'RO-VER']);
	expect(
		(await putOrgMeta(bob, itemId, 3, { itemKeyVersion: 2 })).statusCode
	).toBe(200);
});

test('a rotation drops an org meta that did not open, with an audit event', async () => {
	const { owner, bob, carol, orgId, vaultId, itemId } = await setup();
	expect((await putOrgMeta(bob, itemId)).statusCode).toBe(200);
	const url = `/api/v1/vaults/${vaultId}/rotation`;
	const info = await api('GET', url, owner);
	const grants = info
		.json<{
			recipients: {
				granteeType: string;
				granteeId: string;
				role: string;
				keyId: number;
			}[];
		}>()
		.recipients.map((r) => ({
			granteeType: r.granteeType,
			granteeId: r.granteeId,
			role: r.role,
			keyId: r.keyId,
			envelope: REWRAP,
		}));
	expect(
		(
			await api('POST', url, owner, {
				fromVersion: 1,
				toVersion: 2,
				name: RESEALED,
				link: 'wv1.xc20p.EEEE.FFFF',
				grants,
			})
		).statusCode
	).toBe(204);
	const rotated = (orgMeta: unknown) => ({
		id: itemId,
		revision: 1,
		itemKey: RESEALED,
		itemKeyVersion: 2,
		vaultKeyVersion: 2,
		data: RESEALED,
		history: [],
		orgMeta,
	});
	const post = (orgMeta: unknown, by = bob) =>
		api('POST', `${url}/items`, by, { items: [rotated(orgMeta)] });

	// Dropped carries no data; without `dropped` the data is needed.
	expect(
		codeOf(
			await post({
				data: RESEALED,
				itemKeyVersion: 2,
				revision: 1,
				dropped: true,
			})
		)
	).toEqual([400, 'V-IP']);
	expect(codeOf(await post({ revision: 1 }))).toEqual([400, 'V-IP']);
	// Of another revision: a conflict, the row stays.
	const stale = await post({ revision: 2, dropped: true });
	expect(stale.json()).toEqual({ conflicts: [itemId], remaining: 1 });
	expect(await prisma.itemOrgMeta.count()).toBe(1);
	// A reader without write may not drop it.
	expect(codeOf(await post({ revision: 1, dropped: true }, carol))).toEqual([
		403,
		'A-NATR',
	]);
	expect(await prisma.itemOrgMeta.count()).toBe(1);

	const done = await post({ revision: 1, dropped: true });
	expect(done.statusCode).toBe(200);
	expect(done.json()).toEqual({ conflicts: [], remaining: 0 });
	expect(await prisma.itemOrgMeta.count()).toBe(0);
	expect(
		await prisma.auditEvent.findMany({
			where: { action: 'item.orgmeta.drop' },
			select: {
				orgId: true,
				actorUserId: true,
				targetType: true,
				targetId: true,
				data: true,
			},
		})
	).toEqual([
		{
			orgId,
			actorUserId: bob.id,
			targetType: 'item',
			targetId: itemId,
			data: { vaultId, reason: 'unreadable' },
		},
	]);
});

test('purge removes org meta', async () => {
	const { owner, bob, itemId } = await setup();
	expect((await putOrgMeta(bob, itemId)).statusCode).toBe(200);
	const trashed = await api(
		'POST',
		`/api/v1/items/${itemId}/trash`,
		owner,
		undefined,
		ifMatch(1)
	);
	expect(trashed.statusCode).toBe(200);
	// Still assignable in the trash.
	expect((await putOrgMeta(bob, itemId, 1)).statusCode).toBe(200);
	const purged = await api(
		'DELETE',
		`/api/v1/items/${itemId}`,
		owner,
		undefined,
		ifMatch(2)
	);
	expect(purged.statusCode).toBe(204);
	expect(await prisma.itemOrgMeta.count()).toBe(0);
	expect(await orgMetas(owner)).toEqual([]);
	expect(codeOf(await putOrgMeta(bob, itemId))).toEqual([404, 'IT-NF']);
});

test('deleting a vault leaves no org meta behind', async () => {
	const { owner, bob, vaultId, itemId } = await setup();
	const other = await createItem(owner, vaultId);
	for (const id of [itemId, other]) {
		expect((await putOrgMeta(bob, id)).statusCode).toBe(200);
		for (const [method, path, revision] of [
			['POST', `/api/v1/items/${id}/trash`, 1],
			['DELETE', `/api/v1/items/${id}`, 2],
		] as const) {
			const response = await api(
				method,
				path,
				owner,
				undefined,
				ifMatch(revision)
			);
			expect(response.statusCode).toBeLessThan(300);
		}
	}
	const deleted = await api(
		'DELETE',
		`/api/v1/vaults/${vaultId}`,
		owner,
		undefined,
		ifMatch(1)
	);
	expect(deleted.statusCode).toBe(204);
	expect(await prisma.item.count({ where: { vaultId } })).toBe(0);
	expect(await prisma.itemOrgMeta.count()).toBe(0);
	expect(await orgMetas(bob)).toEqual([]);
});

test('org meta does not change the item revision', async () => {
	const { owner, bob, itemId } = await setup();
	expect((await putOrgMeta(bob, itemId)).statusCode).toBe(200);
	expect((await putOrgMeta(bob, itemId, 1)).statusCode).toBe(200);
	expect(
		await prisma.item.findUniqueOrThrow({ where: { id: itemId } })
	).toMatchObject({ revision: 1 });
	const put = await api(
		'PUT',
		`/api/v1/items/${itemId}`,
		owner,
		{ data: RESEALED, schemaVersion: 1 },
		ifMatch(1)
	);
	expect(put.statusCode).toBe(200);
	expect(
		await prisma.itemOrgMeta.findUniqueOrThrow({ where: { itemId } })
	).toMatchObject({ revision: 2 });
});
