import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import {
	SEALED,
	WRAP,
	type Who,
	account,
	api,
	auth,
	createOrg,
	createOrgVault,
	join,
	memberId,
	pub,
	removeMember,
	resetDatabase,
	setKeys,
	setMembershipKey,
	uuid7,
} from '../helpers/org';
import { createServiceAccount } from '../helpers/serviceAccount';

/// Single-item sharing (phase 6, task 6): who may share with whom, access
/// through item grants on the item routes only, "shared with me" in the
/// sync, and that access really ends on a revoke, a team removal or a
/// departure, with the item key rotated item by item (Review Focus 2).

const FROM = 'wv1.x25519a-xc20p.AAAA.BBBB.CCCC';
const REFROM = 'wv1.x25519a-xc20p.DDDD.EEEE.FFFF';
const RESEALED = 'wv1.xc20p.CCCC.DDDD';
const ITEM = {
	itemKey: SEALED,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: SEALED,
};

type Grant = { id: string; granteeType: string; granteeId: string };
type Recipient = {
	granteeType: string;
	granteeId: string;
	role: string;
	keyId: number;
	publicKey: string;
};
type Shared = {
	id: string;
	role: string;
	orgId: string | null;
	attachments: { id: string }[];
	grants: {
		granteeType: string;
		envelope: string;
		senderType: string;
		senderKeyId: number;
		createdBy: string;
		keyVersion: number;
	}[];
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

const share = (
	by: Who,
	itemId: string,
	body: Record<string, unknown> & { granteeType: string; granteeId: string }
) =>
	api('POST', `/api/v1/items/${itemId}/grants`, by, {
		granteeKeyId: 1,
		role: 'read',
		keyVersion: 1,
		senderKeyId: 1,
		envelope: FROM,
		...body,
	});

const sharedOf = async (who: Who) => {
	const response = await api('GET', '/api/v1/sync', who);
	expect(response.statusCode).toBe(200);
	return response.json<{ shared: Shared[] }>().shared;
};

const attachmentPath = (itemId: string, id: string) =>
	`/api/v1/items/${itemId}/attachments/${id}`;

const upload = (who: Who, itemId: string, id = uuid7()) =>
	api('PUT', attachmentPath(itemId, id), who, Buffer.alloc(100, 1), {
		'content-type': 'application/octet-stream',
		'x-wirevault-attachment-meta': SEALED,
		'x-wirevault-item-key-version': '1',
	});

const edit = (who: Who, itemId: string, revision: number) =>
	api('PUT', `/api/v1/items/${itemId}`, who, ITEM, {
		'if-match': `"${revision}"`,
	});

const revision = async (id: string) =>
	(await prisma.item.findUniqueOrThrow({ where: { id } })).revision;

/// The item-only rotation entry of a stored item for `recipients`.
async function rotation(id: string, recipients: Recipient[]) {
	const item = await prisma.item.findUniqueOrThrow({
		where: { id },
		include: { history: true, attachments: true },
	});
	const version = item.itemKeyVersion + 1;
	return {
		id,
		revision: item.revision,
		itemKey: RESEALED,
		itemKeyVersion: version,
		vaultKeyVersion: item.vaultKeyVersion,
		data: RESEALED,
		history: item.history.map((h) => ({
			revision: h.revision,
			data: RESEALED,
			itemKeyVersion: version,
		})),
		attachments: item.attachments.map((a) => ({
			id: a.id,
			meta: RESEALED,
			itemKeyVersion: version,
		})),
		grants: recipients.map((r) => ({
			granteeType: r.granteeType,
			granteeId: r.granteeId,
			keyId: r.keyId,
			envelope: REFROM,
		})),
		senderKeyId: 1,
	};
}

const recipientsOf = async (who: Who, itemId: string) => {
	const response = await api('GET', `/api/v1/items/${itemId}/rotation`, who);
	expect(response.statusCode).toBe(200);
	return response.json<{ keyStale: boolean; recipients: Recipient[] }>();
};

/// A custom team of `orgId` (key `pub(7)`, its creator `who` holds it, and
/// the org key).
async function createTeam(who: Who, orgId: string) {
	const response = await api('POST', `/api/v1/orgs/${orgId}/teams`, who, {
		id: uuid7(),
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{
					granteeType: 'member',
					granteeId: await memberId(orgId, who),
					envelope: WRAP,
				},
				// D36 is on: the org wrap too.
				{
					granteeType: 'org',
					granteeId: orgId,
					envelope: WRAP,
					orgKeyId: 1,
				},
			],
		},
	});
	expect(response.statusCode).toBe(201);
	return response.json<{ id: string }>().id;
}

beforeEach(async () => {
	await resetDatabase();
});

/// An org vault of the owner with one item; bob writes the vault, carol and
/// dave are members without a vault grant.
async function setup() {
	const owner = await account('owner');
	const bob = await account('bob');
	const carol = await account('carol');
	const dave = await account('dave');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ids: Record<string, string> = {};
	for (const [who, key] of [
		[bob, 4],
		[carol, 5],
		[dave, 6],
	] as const) {
		ids[who.name] = await join(owner, orgId, who, 'member');
		await setMembershipKey(who, orgId, pub(key));
	}
	const created = await createOrgVault(owner, orgId);
	expect(created.statusCode).toBe(201);
	const vaultId = created.json<{ id: string }>().id;
	const granted = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/grants`,
		owner,
		{
			memberId: ids.bob,
			membershipKeyId: 1,
			role: 'write',
			keyVersion: 1,
			envelope: WRAP,
		}
	);
	expect(granted.statusCode).toBe(201);
	const itemId = await createItem(owner, vaultId);
	const other = await createItem(owner, vaultId);
	return { owner, bob, carol, dave, orgId, vaultId, itemId, other, ids };
}

test('a read grantee reads the item and its attachments (never its history), sees it in the sync and nothing else', async () => {
	const { owner, carol, orgId, vaultId, itemId, other, ids } = await setup();
	const attached = await upload(owner, itemId);
	expect(attached.statusCode).toBe(201);
	const attachmentId = attached.json<{ id: string }>().id;

	const created = await share(owner, itemId, {
		granteeType: 'member',
		granteeId: ids.carol,
	});
	expect(created.statusCode).toBe(201);
	expect(created.json()).toMatchObject({
		granteeType: 'member',
		granteeId: ids.carol,
		granteeKeyId: 1,
		name: 'carol',
		email: 'carol@example.com',
		role: 'read',
		keyVersion: 1,
		createdBy: owner.id,
	});
	const listed = await api('GET', `/api/v1/items/${itemId}/grants`, owner);
	expect(listed.json()).toEqual([created.json()]);

	const [entry, ...rest] = await sharedOf(carol);
	expect(rest).toEqual([]);
	expect(entry).toMatchObject({
		id: itemId,
		vaultId,
		orgId,
		role: 'read',
		data: SEALED,
		attachments: [{ id: attachmentId }],
		grants: [
			{
				granteeType: 'member',
				granteeId: ids.carol,
				granteeKeyId: 1,
				keyVersion: 1,
				envelope: FROM,
				senderType: 'member',
				senderKeyId: 1,
				createdBy: owner.id,
				role: 'read',
			},
		],
	});
	// The vault itself does not come along.
	const sync = await api('GET', '/api/v1/sync', carol);
	expect(sync.json<{ vaults: { id: string }[] }>().vaults).toEqual([]);

	// The current version only: not the values it replaced.
	expect(
		status(await api('GET', `/api/v1/items/${itemId}/history`, carol))
	).toEqual([404, 'IT-NF']);
	expect(
		(await api('GET', `/api/v1/items/${itemId}/history`, owner)).statusCode
	).toBe(200);
	const file = await api('GET', attachmentPath(itemId, attachmentId), carol);
	expect(file.statusCode).toBe(200);
	// Read only: no edit, no upload, no delete.
	expect(status(await edit(carol, itemId, 1))).toEqual([403, 'A-NATR']);
	expect(status(await upload(carol, itemId))).toEqual([403, 'A-NATR']);
	expect(
		status(await api('DELETE', attachmentPath(itemId, attachmentId), carol))
	).toEqual([403, 'A-NATR']);
	// Never the vault or another item of it.
	for (const [method, url] of [
		['GET', `/api/v1/items/${other}/history`],
		['GET', `/api/v1/vaults/${vaultId}/history`],
		['GET', `/api/v1/vaults/${vaultId}/rotation`],
		['GET', `/api/v1/items/${itemId}/rotation`],
		['GET', `/api/v1/items/${itemId}/grants`],
	] as const) {
		expect((await api(method, url, carol)).statusCode).toBe(404);
	}
});

test('a write grantee edits the item and its attachments, but never trashes, purges, restores, reshares or rotates it', async () => {
	const { owner, carol, dave, itemId, ids } = await setup();
	const created = await share(owner, itemId, {
		granteeType: 'member',
		granteeId: ids.carol,
		role: 'write',
	});
	expect(created.statusCode).toBe(201);

	const edited = await edit(carol, itemId, 1);
	expect(edited.statusCode).toBe(200);
	// The item key stays: only a rotation changes it.
	const rekeyed = await api('PUT', `/api/v1/items/${itemId}`, carol, ITEM, {
		'if-match': '"2"',
	});
	expect(rekeyed.statusCode).toBe(200);
	expect(
		status(
			await api(
				'PUT',
				`/api/v1/items/${itemId}`,
				carol,
				{ ...ITEM, itemKey: RESEALED, itemKeyVersion: 2 },
				{ 'if-match': '"3"' }
			)
		)
	).toEqual([409, 'RO-VER']);

	const uploaded = await upload(carol, itemId);
	expect(uploaded.statusCode).toBe(201);
	const attachmentId = uploaded.json<{ id: string }>().id;
	const removed = await api(
		'DELETE',
		attachmentPath(itemId, attachmentId),
		carol
	);
	expect(removed.statusCode).toBe(204);

	const at = `"${await revision(itemId)}"`;
	for (const path of ['trash', 'restore']) {
		const response = await api(
			'POST',
			`/api/v1/items/${itemId}/${path}`,
			carol,
			undefined,
			{ 'if-match': at }
		);
		expect(status(response)).toEqual([404, 'IT-NF']);
	}
	expect(
		status(
			await api('DELETE', `/api/v1/items/${itemId}`, carol, undefined, {
				'if-match': at,
			})
		)
	).toEqual([404, 'IT-NF']);
	expect(
		status(
			await share(carol, itemId, {
				granteeType: 'member',
				granteeId: ids.dave,
			})
		)
	).toEqual([404, 'IT-NF']);
	expect(
		status(
			await api(
				'POST',
				`/api/v1/items/${itemId}/rotation`,
				carol,
				await rotation(itemId, [])
			)
		)
	).toEqual([404, 'IT-NF']);
	expect(await sharedOf(dave)).toEqual([]);
});

test('after a revoke the grantee gets no item, no attachment and nothing in the sync; the item key is rotated with the remaining grants only', async () => {
	const { owner, carol, dave, itemId, ids } = await setup();
	const attached = await upload(owner, itemId);
	const attachmentId = attached.json<{ id: string }>().id;
	const toCarol = await share(owner, itemId, {
		granteeType: 'member',
		granteeId: ids.carol,
		role: 'write',
	});
	const toDave = await share(owner, itemId, {
		granteeType: 'member',
		granteeId: ids.dave,
	});
	expect([toCarol.statusCode, toDave.statusCode]).toEqual([201, 201]);
	const carolGrant = toCarol.json<Grant>().id;

	const revoked = await api(
		'DELETE',
		`/api/v1/items/${itemId}/grants/${carolGrant}`,
		owner
	);
	expect(revoked.statusCode).toBe(204);
	expect(await sharedOf(carol)).toEqual([]);
	for (const [method, url] of [
		['GET', `/api/v1/items/${itemId}/history`],
		['GET', attachmentPath(itemId, attachmentId)],
		['DELETE', attachmentPath(itemId, attachmentId)],
	] as const) {
		expect(status(await api(method, url, carol))).toEqual([404, 'IT-NF']);
	}
	expect(status(await edit(carol, itemId, 1))).toEqual([404, 'IT-NF']);
	expect(status(await upload(carol, itemId))).toEqual([404, 'IT-NF']);
	// Revoked twice: gone.
	expect(
		status(
			await api(
				'DELETE',
				`/api/v1/items/${itemId}/grants/${carolGrant}`,
				owner
			)
		)
	).toEqual([404, 'G-NF']);

	// The remaining grantee does not learn that someone else's grant went.
	expect((await sharedOf(dave))[0]).not.toHaveProperty('keyStale');
	// Marked: the owner's sync says so, the rotation info lists only dave.
	const sync = await api('GET', '/api/v1/sync', owner);
	expect(
		sync
			.json<{ items: { id: string; keyStale: boolean }[] }>()
			.items.find((i) => i.id === itemId)?.keyStale
	).toBe(true);
	const info = await recipientsOf(owner, itemId);
	expect(info.keyStale).toBe(true);
	expect(info.recipients).toEqual([
		{
			granteeType: 'member',
			granteeId: ids.dave,
			role: 'read',
			keyId: 1,
			publicKey: pub(6),
		},
	]);

	const rotate = (body: unknown) =>
		api('POST', `/api/v1/items/${itemId}/rotation`, owner, body);
	const entry = await rotation(itemId, info.recipients);
	// The grant set, the attachments and the versions must be exact.
	expect(status(await rotate({ ...entry, grants: [] }))).toEqual([
		409,
		'RO-SET',
	]);
	expect(
		status(
			await rotate({
				...entry,
				grants: [
					...entry.grants,
					{ ...entry.grants[0], granteeId: ids.carol },
				],
			})
		)
	).toEqual([409, 'RO-SET']);
	expect(status(await rotate({ ...entry, attachments: [] }))).toEqual([
		409,
		'RO-ATT',
	]);
	expect(status(await rotate({ ...entry, vaultKeyVersion: 2 }))).toEqual([
		409,
		'RO-VER',
	]);
	expect(
		status(
			await rotate({
				...entry,
				itemKeyVersion: 1,
				history: [],
				attachments: entry.attachments.map((a) => ({
					...a,
					itemKeyVersion: 1,
				})),
			})
		)
	).toEqual([409, 'RO-VER']);
	expect(status(await rotate({ ...entry, senderKeyId: 2 }))).toEqual([
		409,
		'M-VER',
	]);
	expect(status(await rotate({ ...entry, revision: 9 }))).toEqual([
		409,
		'S-CF',
	]);
	const done = await rotate(entry);
	expect(done.statusCode).toBe(200);
	expect(done.json()).toEqual({ revision: entry.revision + 1 });

	const item = await prisma.item.findUniqueOrThrow({
		where: { id: itemId },
		include: { grants: true, attachments: true },
	});
	expect(item).toMatchObject({
		keyStale: false,
		itemKeyVersion: 2,
		itemKey: RESEALED,
		vaultKeyVersion: 1,
	});
	expect(item.attachments.map((a) => [a.meta, a.itemKeyVersion])).toEqual([
		[RESEALED, 2],
	]);
	// The old envelopes are gone; dave's grant carries the new version.
	expect(
		item.grants.map((g) => ({
			granteeId: g.granteeId,
			keyVersion: g.keyVersion,
			envelope: g.envelope,
			role: g.role,
			createdBy: g.createdBy,
		}))
	).toEqual([
		{
			granteeId: ids.dave,
			keyVersion: 2,
			envelope: REFROM,
			role: 'read',
			createdBy: owner.id,
		},
	]);
	expect((await sharedOf(dave))[0].grants).toMatchObject([
		{ keyVersion: 2, envelope: REFROM },
	]);
	expect(await sharedOf(carol)).toEqual([]);
	const audit = await prisma.auditEvent.findMany({
		where: { targetId: itemId, action: { startsWith: 'item.' } },
		orderBy: { createdAt: 'asc' },
	});
	expect(audit.map((a) => a.action)).toEqual(
		expect.arrayContaining([
			'item.grant.create',
			'item.grant.delete',
			'item.rotate',
		])
	);
	expect(JSON.stringify(audit)).not.toContain('x25519a');
});

test('a role change applies at once; the audit names both roles', async () => {
	const { owner, carol, itemId, ids } = await setup();
	const created = await share(owner, itemId, {
		granteeType: 'member',
		granteeId: ids.carol,
	});
	const grantId = created.json<Grant>().id;
	expect(status(await edit(carol, itemId, 1))).toEqual([403, 'A-NATR']);
	const changed = await api(
		'PATCH',
		`/api/v1/items/${itemId}/grants/${grantId}`,
		owner,
		{ role: 'write' }
	);
	expect(changed.statusCode).toBe(204);
	expect((await edit(carol, itemId, 1)).statusCode).toBe(200);
	expect((await sharedOf(carol))[0].role).toBe('write');
	const event = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'item.grant.update' },
	});
	expect(event.data).toMatchObject({ from: 'read', to: 'write' });
});

test('a team grant follows team membership: a member who leaves the team loses the item and the item is marked', async () => {
	const { owner, carol, dave, orgId, itemId, ids } = await setup();
	const teamId = await createTeam(owner, orgId);
	for (const member of [ids.carol, ids.dave]) {
		const added = await api(
			'POST',
			`/api/v1/teams/${teamId}/members`,
			owner,
			{
				memberId: member,
			}
		);
		expect(added.statusCode).toBe(204);
	}
	// Carol holds the team key, dave waits for it.
	await prisma.teamKeyGrant.create({
		data: {
			teamId,
			granteeType: 'member',
			granteeId: ids.carol,
			keyId: 1,
			envelope: WRAP,
		},
	});
	const created = await share(owner, itemId, {
		granteeType: 'team',
		granteeId: teamId,
	});
	expect(created.statusCode).toBe(201);
	expect((await sharedOf(carol))[0].grants[0]).toMatchObject({
		granteeType: 'team',
		granteeId: teamId,
	});
	expect((await sharedOf(dave)).map((s) => s.id)).toEqual([itemId]);

	const left = await api(
		'DELETE',
		`/api/v1/teams/${teamId}/members/${ids.carol}`,
		owner
	);
	expect(left.statusCode).toBe(204);
	expect(await sharedOf(carol)).toEqual([]);
	expect(status(await edit(carol, itemId, 1))).toEqual([404, 'IT-NF']);
	// She held the team key: the team key and the item are marked.
	const item = await prisma.item.findUniqueOrThrow({ where: { id: itemId } });
	expect(item.keyStale).toBe(true);
	// A team with item grants is not deleted.
	expect(
		status(await api('DELETE', `/api/v1/teams/${teamId}`, owner))
	).toEqual([409, 'T-VG']);
});

test('a member who leaves the org loses their item grants; the items they shared are marked', async () => {
	const { owner, bob, carol, orgId, itemId, ids } = await setup();
	// Bob writes the vault but cannot share; the owner shares with carol.
	await share(owner, itemId, { granteeType: 'member', granteeId: ids.carol });
	const removed = await removeMember(owner, orgId, ids.carol);
	expect(removed.statusCode).toBe(200);
	expect(await sharedOf(carol)).toEqual([]);
	expect(await prisma.itemGrant.count()).toBe(0);
	expect(
		(await prisma.item.findUniqueOrThrow({ where: { id: itemId } }))
			.keyStale
	).toBe(true);
	expect(bob.id).toBeTruthy();
});

test('only who manages the vault shares; never from data vaults, to service accounts, oneself or outside the allowed set', async () => {
	const { owner, bob, carol, orgId, vaultId, itemId, ids } = await setup();
	const toCarol = { granteeType: 'member', granteeId: ids.carol };
	// A writer and a reader of the vault, and someone without it.
	expect(status(await share(bob, itemId, toCarol))).toEqual([403, 'A-NATR']);
	expect(status(await share(carol, itemId, toCarol))).toEqual([404, 'IT-NF']);

	const ownerMember = await memberId(orgId, owner);
	const service = await createServiceAccount(owner, orgId);
	const stranger = await account('stranger');
	const otherOrg = await createOrg(stranger);
	await setKeys(stranger, otherOrg);
	const strangerMember = await memberId(otherOrg, stranger);
	for (const body of [
		{ granteeType: 'member', granteeId: ownerMember },
		{ granteeType: 'member', granteeId: service.memberId },
		{ granteeType: 'member', granteeId: strangerMember },
		{ granteeType: 'member', granteeId: 'nope' },
		// Org items go to members and teams, never to an account key.
		{ granteeType: 'user', granteeId: carol.id },
		{ granteeType: 'team', granteeId: 'nope' },
	]) {
		expect(status(await share(owner, itemId, body))).toEqual([
			404,
			'IG-RCP',
		]);
	}
	// Stale versions of the keys involved.
	expect(
		status(await share(owner, itemId, { ...toCarol, granteeKeyId: 2 }))
	).toEqual([409, 'M-VER']);
	expect(
		status(await share(owner, itemId, { ...toCarol, senderKeyId: 2 }))
	).toEqual([409, 'M-VER']);
	expect(
		status(await share(owner, itemId, { ...toCarol, keyVersion: 2 }))
	).toEqual([409, 'RO-VER']);
	expect(status(await share(owner, itemId, toCarol))).toEqual([
		201,
		undefined,
	]);
	expect(status(await share(owner, itemId, toCarol))).toEqual([409, 'G-EX']);
	// An item in the trash is not shared.
	const trashed = await createItem(owner, vaultId);
	const binned = await api(
		'POST',
		`/api/v1/items/${trashed}/trash`,
		owner,
		undefined,
		{ 'if-match': '"1"' }
	);
	expect(binned.statusCode).toBe(200);
	expect(status(await share(owner, trashed, toCarol))).toEqual([
		404,
		'IT-NF',
	]);
	// Only authenticated wraps.
	expect(
		status(await share(owner, itemId, { ...toCarol, envelope: WRAP }))
	).toEqual([400, 'V-IP']);

	// A data vault item.
	const data = await api('POST', '/api/v1/vaults', owner, {
		id: uuid7(),
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
		data: true,
	});
	expect(data.statusCode).toBe(201);
	const record = await createItem(owner, data.json<{ id: string }>().id);
	expect(
		status(
			await share(owner, record, {
				granteeType: 'member',
				granteeId: ids.carol,
			})
		)
	).toEqual([403, 'DV-OP']);
	expect(vaultId).toBeTruthy();
});

test('an item of a private vault goes to people who share an org with the owner, to their account key; the lookup lists nobody else', async () => {
	const owner = await account('owner');
	const carol = await account('carol');
	const stranger = await account('stranger');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	await join(owner, orgId, carol, 'member');
	const service = await createServiceAccount(owner, orgId);
	await prisma.userKeys.create({
		data: { userId: carol.id, publicKey: Buffer.alloc(32, 3) },
	});
	await prisma.userKeys.create({
		data: { userId: owner.id, publicKey: Buffer.alloc(32, 2) },
	});
	await prisma.userKeys.create({
		data: { userId: stranger.id, publicKey: Buffer.alloc(32, 4) },
	});
	// The stranger is in an org of their own, with nobody here.
	await createOrg(stranger);

	const people = await api('GET', '/api/v1/people', owner);
	expect(people.statusCode).toBe(200);
	expect(people.json()).toEqual([
		{
			userId: carol.id,
			name: 'carol',
			email: 'carol@example.com',
			key: { keyId: 1, publicKey: pub(3) },
		},
	]);
	expect((await api('GET', '/api/v1/people', stranger)).json()).toEqual([]);
	expect(service.id).toBeTruthy();

	const vault = await api('POST', '/api/v1/vaults', owner, {
		id: uuid7(),
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
	});
	const vaultId = vault.json<{ id: string }>().id;
	const itemId = await createItem(owner, vaultId);
	for (const body of [
		{ granteeType: 'user', granteeId: stranger.id },
		{ granteeType: 'user', granteeId: service.id },
		{ granteeType: 'user', granteeId: owner.id },
		{ granteeType: 'member', granteeId: await memberId(orgId, carol) },
	]) {
		expect(status(await share(owner, itemId, body))).toEqual([
			404,
			'IG-RCP',
		]);
	}
	expect(
		status(
			await share(owner, itemId, {
				granteeType: 'user',
				granteeId: carol.id,
				granteeKeyId: 2,
			})
		)
	).toEqual([409, 'K-VER']);
	const created = await share(owner, itemId, {
		granteeType: 'user',
		granteeId: carol.id,
	});
	expect(created.statusCode).toBe(201);
	expect(await sharedOf(carol)).toMatchObject([
		{
			id: itemId,
			orgId: null,
			grants: [
				{ granteeType: 'user', senderType: 'user', senderKeyId: 1 },
			],
		},
	]);

	// Carol leaves the only org she shares with the owner: her access ends.
	const left = await auth('organization/leave', carol, {
		organizationId: orgId,
	});
	expect(left.statusCode).toBe(200);
	expect(await sharedOf(carol)).toEqual([]);
	expect(status(await edit(carol, itemId, 1))).toEqual([404, 'IT-NF']);
	const info = await recipientsOf(owner, itemId);
	expect(info).toMatchObject({ keyStale: true, recipients: [] });
});

test('a vault rotation carries the item grants to the new item key; an entry without them is refused', async () => {
	const { owner, dave, vaultId, itemId, other, ids } = await setup();
	await share(owner, itemId, { granteeType: 'member', granteeId: ids.dave });
	const info = await api('GET', `/api/v1/vaults/${vaultId}/rotation`, owner);
	const recipients = info.json<{ recipients: Recipient[] }>().recipients;
	const started = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation`,
		owner,
		{
			fromVersion: 1,
			toVersion: 2,
			name: RESEALED,
			link: RESEALED,
			grants: recipients.map((r) => ({
				...r,
				publicKey: undefined,
				envelope: WRAP,
			})),
		}
	);
	expect(started.statusCode).toBe(204);
	const page = await api(
		'GET',
		`/api/v1/vaults/${vaultId}/rotation/items`,
		owner
	);
	const pending = page.json<{
		items: { id: string; grants: Recipient[] }[];
	}>().items;
	expect(pending.find((i) => i.id === itemId)?.grants).toEqual([
		{
			granteeType: 'member',
			granteeId: ids.dave,
			role: 'read',
			keyId: 1,
			publicKey: pub(6),
		},
	]);
	expect(pending.find((i) => i.id === other)?.grants).toEqual([]);

	const entry = {
		...(await rotation(itemId, [])),
		vaultKeyVersion: 2,
	};
	const batch = (items: unknown[]) =>
		api('POST', `/api/v1/vaults/${vaultId}/rotation/items`, owner, {
			items,
		});
	const refused = await batch([entry]);
	expect(status(refused)).toEqual([409, 'RO-SET']);
	expect(refused.json<{ itemId: string }>().itemId).toBe(itemId);
	const done = await batch([
		{
			...(await rotation(
				itemId,
				pending.find((i) => i.id === itemId)!.grants
			)),
			vaultKeyVersion: 2,
		},
		{ ...(await rotation(other, [])), vaultKeyVersion: 2 },
	]);
	expect(done.statusCode).toBe(200);
	expect(done.json()).toMatchObject({ conflicts: [], remaining: 0 });
	expect((await sharedOf(dave))[0]).toMatchObject({
		id: itemId,
		itemKeyVersion: 2,
		vaultKeyVersion: 2,
		grants: [{ keyVersion: 2, envelope: REFROM }],
	});
});

test('deleting the only org owner and grantee share ends the access and marks the private item for rotation', async () => {
	const owner = await account('owner');
	const carol = await account('carol');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	await join(owner, orgId, carol, 'member');
	for (const [who, fill] of [
		[owner, 2],
		[carol, 3],
	] as const) {
		await prisma.userKeys.create({
			data: { userId: who.id, publicKey: Buffer.alloc(32, fill) },
		});
	}
	const vault = await api('POST', '/api/v1/vaults', owner, {
		id: uuid7(),
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
	});
	const itemId = await createItem(owner, vault.json<{ id: string }>().id);
	const created = await share(owner, itemId, {
		granteeType: 'user',
		granteeId: carol.id,
	});
	expect(created.statusCode).toBe(201);
	expect((await sharedOf(carol)).map((s) => s.id)).toEqual([itemId]);

	const deleted = await auth('organization/delete', owner, {
		organizationId: orgId,
	});
	expect(deleted.statusCode).toBe(200);
	expect(await sharedOf(carol)).toEqual([]);
	expect(status(await edit(carol, itemId, 1))).toEqual([404, 'IT-NF']);
	// Marked, and the rotation drops carol: no recipient left.
	expect(await recipientsOf(owner, itemId)).toMatchObject({
		keyStale: true,
		recipients: [],
	});
});
