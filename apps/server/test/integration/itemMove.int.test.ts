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
	join,
	pub,
	resetDatabase,
	setKeys,
	setMembershipKey,
	uuid7,
} from '../helpers/org';

/// Moving an item to another vault (phase 6, task 14): only the item key is
/// wrapped anew, both vaults need `write` through a vault grant, data vaults,
/// item grants and emergency access never move anything, the export policy
/// holds for moves out of an org, and grants, collections and the storage
/// usage follow the owner.

const MOVED_KEY = 'wv1.xc20p.MMMM.NNNN';
const ITEM = {
	itemKey: SEALED,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: SEALED,
};

const status = (r: { statusCode: number; json: () => { code?: string } }) => [
	r.statusCode,
	r.statusCode >= 400 ? r.json().code : undefined,
];

async function createItem(who: Who, vaultId: string) {
	const id = uuid7();
	const response = await api('POST', `/api/v1/vaults/${vaultId}/items`, who, {
		id,
		...ITEM,
	});
	expect(response.statusCode).toBe(201);
	return id;
}

async function privateVault(who: Who, data = false) {
	const response = await api('POST', '/api/v1/vaults', who, {
		id: uuid7(),
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
		...(data && { data: true }),
	});
	expect(response.statusCode).toBe(201);
	return response.json<{ id: string }>().id;
}

async function orgVault(who: Who, orgId: string) {
	const response = await createOrgVault(who, orgId);
	expect(response.statusCode).toBe(201);
	return response.json<{ id: string }>().id;
}

async function grantVault(
	by: Who,
	vaultId: string,
	memberId: string,
	role: string
) {
	const response = await api('POST', `/api/v1/vaults/${vaultId}/grants`, by, {
		memberId,
		membershipKeyId: 1,
		role,
		keyVersion: 1,
		envelope: WRAP,
	});
	expect(response.statusCode).toBe(201);
}

const move = (
	who: Who,
	itemId: string,
	vaultId: string,
	revision = 1,
	body: Record<string, unknown> = {}
) =>
	api(
		'POST',
		`/api/v1/items/${itemId}/move`,
		who,
		{
			vaultId,
			itemKey: MOVED_KEY,
			itemKeyVersion: 1,
			vaultKeyVersion: 1,
			...body,
		},
		{ 'if-match': `"${revision}"` }
	);

const upload = (who: Who, itemId: string) =>
	api(
		'PUT',
		`/api/v1/items/${itemId}/attachments/${uuid7()}`,
		who,
		Buffer.alloc(100, 1),
		{
			'content-type': 'application/octet-stream',
			'x-wirevault-attachment-meta': SEALED,
			'x-wirevault-item-key-version': '1',
		}
	);

const usage = async (ownerType: 'org' | 'user', ownerId: string) =>
	Number(
		(
			await prisma.storageUsage.findUnique({
				where: {
					kind_ownerType_ownerId: {
						kind: 'attachment',
						ownerType,
						ownerId,
					},
				},
			})
		)?.bytes ?? 0
	);

beforeEach(async () => {
	await resetDatabase();
});

/// An org with an owner and a member bob (write on vault `a`, the owner's
/// org vault with one item), and an org vault `b` bob writes too.
async function setup() {
	const owner = await account('owner');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId, pub(4));
	const a = await orgVault(owner, orgId);
	const b = await orgVault(owner, orgId);
	await grantVault(owner, a, bobId, 'write');
	await grantVault(owner, b, bobId, 'write');
	const itemId = await createItem(owner, a);
	return { owner, bob, bobId, orgId, a, b, itemId };
}

test('a move between own private vaults wraps the item key anew and keeps data, history and attachments', async () => {
	const alice = await account('alice');
	const from = await privateVault(alice);
	const to = await privateVault(alice);
	const itemId = await createItem(alice, from);
	const edited = await api('PUT', `/api/v1/items/${itemId}`, alice, ITEM, {
		'if-match': '"1"',
	});
	expect(edited.statusCode).toBe(200);
	expect((await upload(alice, itemId)).statusCode).toBe(201);
	const place = await api('PUT', `/api/v1/items/${itemId}/org-meta`, alice, {
		data: SEALED,
		itemKeyVersion: 1,
	});
	expect(place.statusCode).toBe(200);
	const before = await usage('user', alice.id);

	const moved = await move(alice, itemId, to, 2);
	expect(moved.statusCode).toBe(200);
	expect(moved.json()).toEqual({ revision: 3 });
	expect(moved.headers.etag).toBe('"3"');

	const item = await prisma.item.findUniqueOrThrow({
		where: { id: itemId },
		include: { history: true, attachments: true },
	});
	expect(item).toMatchObject({
		vaultId: to,
		itemKey: MOVED_KEY,
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		data: SEALED,
		revision: 3,
	});
	expect(item.history).toHaveLength(1);
	expect(item.attachments).toHaveLength(1);
	// Between the own private vaults the item key stays as it is.
	expect(item.keyStale).toBe(false);
	expect(await usage('user', alice.id)).toBe(before);
	expect(await prisma.itemOrgMeta.count({ where: { itemId } })).toBe(1);

	const sync = await api('GET', '/api/v1/sync', alice);
	expect(
		sync
			.json<{ items: { id: string; vaultId: string }[] }>()
			.items.find((i) => i.id === itemId)?.vaultId
	).toBe(to);
	// The old revision is gone: a stale If-Match is 409 S-CF.
	expect(status(await move(alice, itemId, from, 2))).toEqual([409, 'S-CF']);
});

test('within one org item grants and collections stay; out of it they go, the key is marked stale and the storage moves', async () => {
	const { owner, bob, bobId, orgId, a, b, itemId } = await setup();
	const carol = await account('carol');
	const carolId = await join(owner, orgId, carol, 'member');
	await setMembershipKey(carol, orgId, pub(5));
	expect((await upload(owner, itemId)).statusCode).toBe(201);
	const shared = await api('POST', `/api/v1/items/${itemId}/grants`, owner, {
		granteeType: 'member',
		granteeId: carolId,
		granteeKeyId: 1,
		role: 'read',
		keyVersion: 1,
		senderKeyId: 1,
		envelope: 'wv1.x25519a-xc20p.AAAA.BBBB.CCCC',
	});
	expect(shared.statusCode).toBe(201);
	const meta = await api('PUT', `/api/v1/items/${itemId}/org-meta`, owner, {
		data: SEALED,
		itemKeyVersion: 1,
	});
	expect(meta.statusCode).toBe(200);
	const orgBytes = await usage('org', orgId);
	expect(orgBytes).toBeGreaterThan(0);

	// Same org: grants, org meta and usage stay as they are.
	expect((await move(bob, itemId, b)).statusCode).toBe(200);
	expect(await prisma.itemGrant.count({ where: { itemId } })).toBe(1);
	expect(await prisma.itemOrgMeta.count({ where: { itemId } })).toBe(1);
	expect(await usage('org', orgId)).toBe(orgBytes);
	// Vault a's readers hold the item key: it gets a new one.
	const item = await prisma.item.findUniqueOrThrow({ where: { id: itemId } });
	expect(item.keyStale).toBe(true);
	await prisma.item.update({
		where: { id: itemId },
		data: { keyStale: false },
	});

	// Out of the org (bob's own vault, the policy allows it).
	const mine = await privateVault(bob);
	expect((await move(bob, itemId, mine, 2)).statusCode).toBe(200);
	expect(await prisma.itemGrant.count({ where: { itemId } })).toBe(0);
	expect(await prisma.itemOrgMeta.count({ where: { itemId } })).toBe(0);
	expect(
		(await prisma.item.findUniqueOrThrow({ where: { id: itemId } }))
			.keyStale
	).toBe(true);
	expect(await usage('org', orgId)).toBe(0);
	expect(await usage('user', bob.id)).toBe(orgBytes);

	// Both moves are in the org's audit log, without any sealed value.
	const events = await prisma.auditEvent.findMany({
		where: { orgId, action: 'item.move' },
		orderBy: { createdAt: 'asc' },
	});
	expect(events.map((e) => [e.actorUserId, e.data])).toEqual([
		[bob.id, { itemId, from: a, to: b }],
		[bob.id, { itemId, from: b, to: mine }],
	]);
	expect(bobId).toBeTruthy();
});

test('the export policy holds for moves out of an org: members are refused, owners and admins may', async () => {
	const { owner, bob, orgId, a, itemId } = await setup();
	const policy = await api('PATCH', `/api/v1/orgs/${orgId}/policy`, owner, {
		exportAllowed: false,
	});
	expect(policy.statusCode).toBe(204);
	const mine = await privateVault(bob);
	expect(status(await move(bob, itemId, mine))).toEqual([403, 'IT-EXP']);
	// Into another org of bob's: out of this org all the same.
	const other = await createOrg(bob);
	await setKeys(bob, other, {
		orgPublicKey: pub(11),
		membershipPublicKey: pub(12),
	});
	const foreign = await orgVault(bob, other);
	expect(status(await move(bob, itemId, foreign))).toEqual([403, 'IT-EXP']);
	expect(
		(await prisma.item.findUniqueOrThrow({ where: { id: itemId } })).vaultId
	).toBe(a);
	// Into an org vault and back out again: into an org is no export.
	const back = await createItem(bob, mine);
	const place = await api('PUT', `/api/v1/items/${back}/org-meta`, bob, {
		data: SEALED,
		itemKeyVersion: 1,
	});
	expect(place.statusCode).toBe(200);
	expect((await move(bob, back, a)).statusCode).toBe(200);
	// Its place was one in bob's own vault.
	expect(await prisma.itemOrgMeta.count({ where: { itemId: back } })).toBe(0);

	const own = await privateVault(owner);
	expect((await move(owner, itemId, own)).statusCode).toBe(200);
});

test('both vaults need write through a vault grant; item grants, data vaults, emergency access and bad versions are refused', async () => {
	const { owner, bob, bobId, orgId, a, b, itemId } = await setup();
	const reader = await orgVault(owner, orgId);
	await grantVault(owner, reader, bobId, 'read');
	const hidden = await orgVault(owner, orgId);
	const mine = await privateVault(bob);

	// The target: read only, no grant, missing.
	expect(status(await move(bob, itemId, reader))).toEqual([403, 'A-NATR']);
	expect(status(await move(bob, itemId, hidden))).toEqual([404, 'VA-NF']);
	expect(status(await move(bob, itemId, uuid7()))).toEqual([404, 'VA-NF']);
	// The source: read only, or no grant at all.
	const readOnly = await createItem(owner, reader);
	expect(status(await move(bob, readOnly, mine))).toEqual([403, 'A-NATR']);
	const unseen = await createItem(owner, hidden);
	expect(status(await move(bob, unseen, mine))).toEqual([404, 'IT-NF']);
	// A trashed item stays in its vault until it is restored.
	const trashed = await createItem(owner, a);
	const binned = await api(
		'POST',
		`/api/v1/items/${trashed}/trash`,
		bob,
		undefined,
		{
			'if-match': '"1"',
		}
	);
	expect(binned.statusCode).toBe(200);
	expect(status(await move(bob, trashed, b, 2))).toEqual([409, 'IT-DEL']);
	// Same vault, stale revision, missing If-Match, other key versions.
	expect(status(await move(bob, itemId, a))).toEqual([400, 'V-IP']);
	expect(status(await move(bob, itemId, b, 7))).toEqual([409, 'S-CF']);
	const bare = await api('POST', `/api/v1/items/${itemId}/move`, bob, {
		vaultId: b,
		itemKey: MOVED_KEY,
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
	});
	expect(status(bare)).toEqual([428, 'S-PR']);
	expect(
		status(await move(bob, itemId, b, 1, { itemKeyVersion: 2 }))
	).toEqual([409, 'RO-VER']);
	expect(
		status(await move(bob, itemId, b, 1, { vaultKeyVersion: 2 }))
	).toEqual([409, 'RO-VER']);

	// Shared with me (a write item grant): never moved through it.
	const carol = await account('carol');
	const carolId = await join(owner, orgId, carol, 'member');
	await setMembershipKey(carol, orgId, pub(5));
	const granted = await api('POST', `/api/v1/items/${unseen}/grants`, owner, {
		granteeType: 'member',
		granteeId: carolId,
		granteeKeyId: 1,
		role: 'write',
		keyVersion: 1,
		senderKeyId: 1,
		envelope: 'wv1.x25519a-xc20p.AAAA.BBBB.CCCC',
	});
	expect(granted.statusCode).toBe(201);
	const carols = await privateVault(carol);
	expect(status(await move(carol, unseen, carols))).toEqual([404, 'IT-NF']);

	// Data vaults are neither source nor target.
	const data = await privateVault(bob, true);
	expect(status(await move(bob, itemId, data))).toEqual([403, 'DV-OP']);
	const record = await createItem(bob, data);
	expect(status(await move(bob, record, mine))).toEqual([403, 'DV-OP']);

	// Emergency access, even with a forged write role.
	const dave = await account('dave');
	const contact = await prisma.emergencyContact.create({
		data: {
			ownerId: bob.id,
			email: 'dave@example.com',
			granteeId: dave.id,
			kind: 'view',
			waitDays: 1,
			state: 'granted',
		},
	});
	await prisma.vaultGrant.create({
		data: {
			vaultId: mine,
			granteeType: 'user',
			granteeId: dave.id,
			role: 'write',
			keyVersion: 1,
			envelope: WRAP,
			emergencyContactId: contact.id,
		},
	});
	const owned = await createItem(bob, mine);
	const daves = await privateVault(dave);
	expect(status(await move(dave, owned, daves))).toEqual([403, 'A-NATR']);
	const daveItem = await createItem(dave, daves);
	expect(status(await move(dave, daveItem, mine))).toEqual([403, 'A-NATR']);

	// Nothing moved.
	for (const [id, vaultId] of [
		[itemId, a],
		[trashed, a],
		[readOnly, reader],
		[unseen, hidden],
		[record, data],
		[owned, mine],
		[daveItem, daves],
	]) {
		expect(
			(await prisma.item.findUniqueOrThrow({ where: { id } })).vaultId
		).toBe(vaultId);
	}
});
