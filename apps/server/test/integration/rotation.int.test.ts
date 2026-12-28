import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, expect, test } from 'vitest';
import {
	initSync,
	newItem,
	newKeyPair,
	newSymmetricKey,
	openItem,
	openItemKey,
	resealItemBlob,
	sealItem,
	sealItemKey,
	sealVaultKeyLink,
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
	removeMember,
	resetDatabase,
	setKeys,
	setMembershipKey,
	uuid7,
} from '../helpers/org';

/// Key rotation (phase 2b, task 4): resumable vault rotation in batches,
/// takeover, team key rotation, exposure and `editedAt`.

type Recipient = {
	granteeType: string;
	granteeId: string;
	role: string;
	publicKey: string;
	keyId: number;
};
type Rotation = {
	fromVersion: number;
	toVersion: number;
	rotating: null | { by: string; heartbeatAt: string };
	recipients: Recipient[];
	remaining: number;
};

/// Sealed blobs of the new version, told apart from `SEALED`.
const RESEALED = 'wv1.xc20p.CCCC.DDDD';
const REWRAP = 'wv1.x25519-xc20p.AAAA.BBBB.DDDD';
/// The new vault key sealed under the old one (vault key link).
const LINK = 'wv1.xc20p.EEEE.FFFF';

const ITEM = {
	itemKey: SEALED,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: SEALED,
};

const info = (who: Who, vaultId: string) =>
	api('GET', `/api/v1/vaults/${vaultId}/rotation`, who);

const grantsFor = (recipients: Recipient[]) =>
	recipients.map((r) => ({
		granteeType: r.granteeType,
		granteeId: r.granteeId,
		role: r.role,
		keyId: r.keyId,
		envelope: REWRAP,
	}));

/// The recipients as the server computes them.
async function recipientsOf(who: Who, vaultId: string) {
	const response = await info(who, vaultId);
	expect(response.statusCode).toBe(200);
	return response.json<Rotation>().recipients;
}

const start = (who: Who, vaultId: string, body: Record<string, unknown>) =>
	api('POST', `/api/v1/vaults/${vaultId}/rotation`, who, body);

/// A start with the exact recipient set.
async function startRotation(who: Who, vaultId: string, fromVersion = 1) {
	const response = await start(who, vaultId, {
		fromVersion,
		toVersion: fromVersion + 1,
		name: RESEALED,
		link: LINK,
		grants: grantsFor(await recipientsOf(who, vaultId)),
	});
	expect(response.statusCode).toBe(204);
}

const batch = (who: Who, vaultId: string, items: unknown[]) =>
	api('POST', `/api/v1/vaults/${vaultId}/rotation/items`, who, { items });

const complete = (who: Who, vaultId: string, toVersion = 2) =>
	api('POST', `/api/v1/vaults/${vaultId}/rotation/complete`, who, {
		toVersion,
	});

/// The rotation entry of a stored item: new item key, data and history.
async function rotated(id: string, toVersion = 2) {
	const item = await prisma.item.findUniqueOrThrow({
		where: { id },
		include: { history: true },
	});
	return {
		id,
		revision: item.revision,
		itemKey: RESEALED,
		itemKeyVersion: item.itemKeyVersion + 1,
		vaultKeyVersion: toVersion,
		data: RESEALED,
		history: item.history.map((h) => ({
			revision: h.revision,
			data: RESEALED,
			itemKeyVersion: item.itemKeyVersion + 1,
		})),
	};
}

async function createItem(who: Who, vaultId: string, vaultKeyVersion = 1) {
	const id = uuid7();
	const response = await api('POST', `/api/v1/vaults/${vaultId}/items`, who, {
		id,
		...ITEM,
		vaultKeyVersion,
	});
	expect(response.statusCode).toBe(201);
	return id;
}

const putItem = (
	who: Who,
	id: string,
	revision: number,
	body: Record<string, unknown> = {}
) =>
	api(
		'PUT',
		`/api/v1/items/${id}`,
		who,
		{ data: SEALED, schemaVersion: 1, ...body },
		{ 'if-match': `"${revision}"` }
	);

const vaultRow = (id: string) =>
	prisma.vault.findUniqueOrThrow({ where: { id } });

const grantRows = async (vaultId: string) =>
	(
		await prisma.vaultGrant.findMany({
			where: { vaultId },
			select: { granteeType: true, granteeId: true, keyVersion: true },
		})
	)
		.map((g) => `${g.granteeType}:${g.granteeId}:${g.keyVersion}`)
		.sort();

const shareWith = (
	by: Who,
	vaultId: string,
	grantee: { memberId: string } | { teamId: string },
	role: string,
	keyVersion = 1
) =>
	api('POST', `/api/v1/vaults/${vaultId}/grants`, by, {
		...grantee,
		...('memberId' in grantee && { membershipKeyId: 1 }),
		role,
		keyVersion,
		envelope: WRAP,
	});

const codeOf = (response: {
	statusCode: number;
	json: () => { code?: string };
}) => [response.statusCode, response.json().code];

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

beforeEach(async () => {
	await resetDatabase();
});

/// An org with keys (D36 on), an org vault of the owner (member grant and org
/// grant) and bob, a member with a membership key and a `write` grant.
async function setup() {
	const owner = await account('owner');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId, pub(4));
	const created = await createOrgVault(owner, orgId);
	expect(created.statusCode).toBe(201);
	const vaultId = created.json<{ id: string }>().id;
	expect(
		(await shareWith(owner, vaultId, { memberId: bobId }, 'write'))
			.statusCode
	).toBe(201);
	return { owner, bob, orgId, ownerId, bobId, vaultId };
}

/// An admin who holds the org key: manages every org vault through D36.
async function addAdmin(owner: Who, orgId: string, name = 'alice') {
	const admin = await account(name);
	const id = await join(owner, orgId, admin, 'admin');
	await setMembershipKey(admin, orgId, pub(5));
	await grantOrgKeys(owner);
	return { admin, id };
}

test('rotation start needs manage, the exact recipient set (RO-SET) and fromVersion = current (RO-VER); a second start is RO-RUN with by and heartbeatAt', async () => {
	const { owner, bob, orgId, ownerId, bobId, vaultId } = await setup();
	const { admin } = await addAdmin(owner, orgId);
	await createItem(owner, vaultId);

	expect((await info(bob, vaultId)).statusCode).toBe(403);
	const shown = await info(owner, vaultId);
	expect(shown.statusCode).toBe(200);
	const state = shown.json<Rotation>();
	expect(state).toMatchObject({
		fromVersion: 1,
		toVersion: 2,
		rotating: null,
		remaining: 1,
	});
	expect(
		state.recipients
			.map((r) => `${r.granteeType}:${r.granteeId}:${r.role}:${r.keyId}`)
			.sort()
	).toEqual(
		[
			`member:${ownerId}:manage:1`,
			`member:${bobId}:write:1`,
			`org:${orgId}:manage:1`,
		].sort()
	);
	expect(state.recipients.find((r) => r.granteeId === bobId)?.publicKey).toBe(
		pub(4)
	);
	expect(
		state.recipients.find((r) => r.granteeType === 'org')?.publicKey
	).toBe(pub(9));

	const all = grantsFor(state.recipients);
	const body = (over: Record<string, unknown> = {}) => ({
		fromVersion: 1,
		toVersion: 2,
		name: RESEALED,
		link: LINK,
		grants: all,
		...over,
	});
	for (const [who, over, status, code] of [
		[bob, {}, 403, 'A-NATR'],
		[owner, { grants: all.slice(1) }, 409, 'RO-SET'],
		[owner, { grants: [...all, all[0]] }, 409, 'RO-SET'],
		[
			owner,
			{
				grants: all.map((g) =>
					g.granteeId === bobId ? { ...g, role: 'manage' } : g
				),
			},
			409,
			'RO-SET',
		],
		[owner, { fromVersion: 2, toVersion: 3 }, 409, 'RO-VER'],
		[owner, { toVersion: 3 }, 409, 'RO-VER'],
		[
			owner,
			{
				grants: all.map((g) =>
					g.granteeType === 'org' ? { ...g, keyId: 2 } : g
				),
			},
			409,
			'RO-VER',
		],
	] as const) {
		expect(codeOf(await start(who, vaultId, body(over)))).toEqual([
			status,
			code,
		]);
	}
	expect((await vaultRow(vaultId)).rotatingTo).toBeNull();

	// A client that does not know the picture sends none: it goes with the key.
	await prisma.vault.update({
		where: { id: vaultId },
		data: { icon: RESEALED },
	});
	expect((await start(owner, vaultId, body())).statusCode).toBe(204);
	const vault = await vaultRow(vaultId);
	expect(vault).toMatchObject({
		keyVersion: 2,
		rotatingTo: 2,
		rotationBy: owner.id,
		name: RESEALED,
		icon: null,
	});
	expect(vault.rotationHeartbeatAt).not.toBeNull();
	// The old grants stay until the rotation completes.
	expect(await grantRows(vaultId)).toEqual(
		[
			`member:${ownerId}:1`,
			`member:${ownerId}:2`,
			`member:${bobId}:1`,
			`member:${bobId}:2`,
			`org:${orgId}:1`,
			`org:${orgId}:2`,
		].sort()
	);

	const second = await start(admin, vaultId, body());
	expect(codeOf(second)).toEqual([409, 'RO-RUN']);
	expect(second.json()).toMatchObject({
		by: owner.id,
		heartbeatAt: vault.rotationHeartbeatAt!.toISOString(),
	});

	// The sync shows the rotation and, for reading the old items, the grant
	// of the old version.
	const synced = await api('GET', '/api/v1/sync', bob);
	const mine = synced
		.json<{
			vaults: {
				id: string;
				keyVersion: number;
				grant: { keyVersion: number };
				rotating: {
					by: string;
					heartbeatAt: string;
					fromGrant: { keyVersion: number; envelope: string };
				} | null;
			}[];
		}>()
		.vaults.find((v) => v.id === vaultId)!;
	expect(mine).toMatchObject({
		keyVersion: 2,
		grant: { keyVersion: 2, envelope: REWRAP },
		rotating: {
			by: owner.id,
			heartbeatAt: vault.rotationHeartbeatAt!.toISOString(),
			fromGrant: { keyVersion: 1, envelope: WRAP },
		},
	});
	const state2 = (await info(owner, vaultId)).json<Rotation>();
	expect(state2).toMatchObject({
		fromVersion: 1,
		toVersion: 2,
		rotating: { by: owner.id },
		remaining: 1,
	});
});

test('a stored folder tree must come along at its revision (RO-FOLD, nothing changed) or be dropped (audited); an older key no longer writes it', async () => {
	const { owner, bob, orgId, vaultId } = await setup();
	const put = (revision: number, data: string, keyVersion: number) =>
		api(
			'PUT',
			`/api/v1/vaults/${vaultId}/folders`,
			bob,
			{ data, keyVersion },
			{ 'if-match': `"${revision}"` }
		);
	const body = async (fromVersion: number, folders?: unknown) => ({
		fromVersion,
		toVersion: fromVersion + 1,
		name: RESEALED,
		link: LINK,
		grants: grantsFor(await recipientsOf(owner, vaultId)),
		folders,
	});
	// None is stored: one that comes along belongs to another state.
	expect(
		codeOf(
			await start(
				owner,
				vaultId,
				await body(1, { data: RESEALED, revision: 1 })
			)
		)
	).toEqual([409, 'RO-FOLD']);
	expect((await put(0, SEALED, 1)).statusCode).toBe(200);
	expect((await put(1, SEALED, 1)).statusCode).toBe(200);
	expect((await info(owner, vaultId)).json()).toMatchObject({
		folders: SEALED,
		foldersRevision: 2,
	});

	const before = await vaultRow(vaultId);
	const grants = await grantRows(vaultId);
	for (const folders of [
		undefined,
		{ data: RESEALED, revision: 1 },
		{ dropped: true, revision: 1 },
	]) {
		expect(
			codeOf(await start(owner, vaultId, await body(1, folders)))
		).toEqual([409, 'RO-FOLD']);
	}
	expect(await vaultRow(vaultId)).toEqual(before);
	expect(await grantRows(vaultId)).toEqual(grants);

	expect(
		(
			await start(
				owner,
				vaultId,
				await body(1, { data: RESEALED, revision: 2 })
			)
		).statusCode
	).toBe(204);
	// No change of content: the revision stays.
	expect(await vaultRow(vaultId)).toMatchObject({
		keyVersion: 2,
		folders: RESEALED,
		foldersRevision: 2,
	});
	expect(codeOf(await put(2, SEALED, 1))).toEqual([409, 'RO-VER']);
	expect((await put(2, SEALED, 2)).statusCode).toBe(200);
	// Resuming needs no tree: it moved with the start.
	expect(
		(await start(owner, vaultId, { fromVersion: 1, toVersion: 2 }))
			.statusCode
	).toBe(204);
	expect((await complete(owner, vaultId)).statusCode).toBe(204);

	expect(
		(
			await start(
				owner,
				vaultId,
				await body(2, { dropped: true, revision: 3 })
			)
		).statusCode
	).toBe(204);
	expect(await vaultRow(vaultId)).toMatchObject({
		keyVersion: 3,
		folders: null,
		foldersRevision: 4,
	});
	expect(
		await prisma.auditEvent.findMany({
			where: { action: 'vault.folders.drop' },
		})
	).toMatchObject([
		{
			orgId,
			actorUserId: owner.id,
			targetType: 'vault',
			targetId: vaultId,
			data: { vaultId, reason: 'unreadable' },
			ip: expect.any(String),
		},
	]);
	// Without a tree the next one starts as before.
	expect((await complete(owner, vaultId, 3)).statusCode).toBe(204);
	expect((await start(owner, vaultId, await body(3))).statusCode).toBe(204);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'vault.folders.drop' },
		})
	).toBe(1);
});

test('org grant recipient with a stale org key or a team grant with a stale team key → RO-ORD', async () => {
	const { owner, orgId, ownerId, vaultId } = await setup();
	await prisma.orgKey.update({ where: { orgId }, data: { stale: true } });
	expect(codeOf(await info(owner, vaultId))).toEqual([409, 'RO-ORD']);
	const refused = await start(owner, vaultId, {
		fromVersion: 1,
		toVersion: 2,
		name: RESEALED,
		link: LINK,
		grants: [],
	});
	expect(codeOf(refused)).toEqual([409, 'RO-ORD']);
	await prisma.orgKey.update({ where: { orgId }, data: { stale: false } });

	const team = await api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
		id: uuid7(),
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{ granteeType: 'member', granteeId: ownerId, envelope: WRAP },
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
	const teamId = team.json<{ id: string }>().id;
	expect(
		(await shareWith(owner, vaultId, { teamId }, 'read')).statusCode
	).toBe(201);
	const recipients = await recipientsOf(owner, vaultId);
	expect(recipients.find((r) => r.granteeType === 'team')).toMatchObject({
		granteeId: teamId,
		role: 'read',
		keyId: 1,
		publicKey: pub(7),
	});
	await prisma.teamKey.update({ where: { teamId }, data: { stale: true } });
	expect(codeOf(await info(owner, vaultId))).toEqual([409, 'RO-ORD']);
	expect(
		codeOf(
			await start(owner, vaultId, {
				fromVersion: 1,
				toVersion: 2,
				name: RESEALED,
				link: LINK,
				grants: grantsFor(recipients),
			})
		)
	).toEqual([409, 'RO-ORD']);
});

test('a member grant with a stale membership key does not hold the vault rotation back: start to complete, while a stale team key still refuses (phase 2c)', async () => {
	const { owner, orgId, ownerId, bobId, vaultId } = await setup();
	const item = await createItem(owner, vaultId);
	await prisma.vault.update({
		where: { id: vaultId },
		data: { keyStale: true },
	});
	// Bob's membership key could be opened by someone who left: the grant
	// still goes to it, Bob's own membership rotation re-wraps it later.
	await prisma.membershipKey.update({
		where: { memberId: bobId },
		data: { stale: true },
	});
	const recipients = await recipientsOf(owner, vaultId);
	expect(recipients.find((r) => r.granteeId === bobId)).toMatchObject({
		granteeType: 'member',
		keyId: 1,
		publicKey: pub(4),
	});
	await startRotation(owner, vaultId);
	expect(
		(await batch(owner, vaultId, [await rotated(item)])).statusCode
	).toBe(200);
	expect((await complete(owner, vaultId)).statusCode).toBe(204);
	expect(await grantRows(vaultId)).toEqual(
		[`member:${ownerId}:2`, `member:${bobId}:2`, `org:${orgId}:2`].sort()
	);
	expect((await vaultRow(vaultId)).keyStale).toBe(false);

	// A stale team key among the recipients still refuses.
	const team = await api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
		id: uuid7(),
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{ granteeType: 'member', granteeId: ownerId, envelope: WRAP },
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
	const teamId = team.json<{ id: string }>().id;
	expect(
		(await shareWith(owner, vaultId, { teamId }, 'read', 2)).statusCode
	).toBe(201);
	await prisma.teamKey.update({ where: { teamId }, data: { stale: true } });
	expect(codeOf(await info(owner, vaultId))).toEqual([409, 'RO-ORD']);
});

test('items batch: per item revision check, conflicts returned, others applied; history re-sealed; editedAt unchanged; revision bumps', async () => {
	const { owner, bob, orgId, vaultId } = await setup();
	const reader = await account('reader');
	const readerId = await join(owner, orgId, reader, 'member');
	await setMembershipKey(reader, orgId, pub(6));
	expect(
		(await shareWith(owner, vaultId, { memberId: readerId }, 'read'))
			.statusCode
	).toBe(201);
	const a = await createItem(owner, vaultId);
	const b = await createItem(owner, vaultId);
	const c = await createItem(owner, vaultId);
	// Two versions of `a` in its history.
	expect((await putItem(owner, a, 1)).statusCode).toBe(200);
	expect((await putItem(owner, a, 2)).statusCode).toBe(200);
	const before = await prisma.item.findUniqueOrThrow({ where: { id: a } });

	// Not rotating yet.
	expect(codeOf(await batch(owner, vaultId, [await rotated(a)]))).toEqual([
		409,
		'RO-VER',
	]);
	await startRotation(owner, vaultId);

	const entryA = await rotated(a);
	expect(entryA.history.map((h) => h.revision)).toEqual([1, 2]);
	const stale = { ...(await rotated(b)), revision: 7 };
	expect(
		codeOf(await batch(owner, vaultId, [{ ...entryA, vaultKeyVersion: 1 }]))
	).toEqual([409, 'RO-VER']);
	// The history must name exactly the item's revisions.
	expect(
		(
			await batch(owner, vaultId, [
				{ ...entryA, history: entryA.history.slice(1) },
			])
		).statusCode
	).toBe(400);
	expect(
		(
			await batch(owner, vaultId, [
				{
					...entryA,
					history: entryA.history.map((h) => ({
						...h,
						itemKeyVersion: 9,
					})),
				},
			])
		).statusCode
	).toBe(400);
	// `read` may not rotate.
	expect((await batch(reader, vaultId, [entryA])).statusCode).toBe(403);

	const done = await batch(owner, vaultId, [entryA, stale]);
	expect(done.statusCode).toBe(200);
	expect(done.json()).toEqual({ conflicts: [b], remaining: 2 });
	const after = await prisma.item.findUniqueOrThrow({
		where: { id: a },
		include: { history: { orderBy: { revision: 'asc' } } },
	});
	expect(after).toMatchObject({
		itemKey: RESEALED,
		itemKeyVersion: 2,
		vaultKeyVersion: 2,
		data: RESEALED,
		revision: before.revision + 1,
	});
	expect(after.editedAt).toEqual(before.editedAt);
	expect(
		after.history.map((h) => [h.revision, h.itemKeyVersion, h.data])
	).toEqual([
		[1, 2, RESEALED],
		[2, 2, RESEALED],
	]);
	expect(
		(await prisma.item.findUniqueOrThrow({ where: { id: b } })).data
	).toBe(SEALED);

	// A writer may rotate the item they are about to save.
	const byBob = await batch(bob, vaultId, [await rotated(c)]);
	expect(byBob.json()).toEqual({ conflicts: [], remaining: 1 });
	// Only the rotating client keeps the heartbeat alive.
	const heartbeat = (await vaultRow(vaultId)).rotationHeartbeatAt!;
	await new Promise((resolve) => setTimeout(resolve, 20));
	await batch(bob, vaultId, [await rotated(b)]);
	expect((await vaultRow(vaultId)).rotationHeartbeatAt).toEqual(heartbeat);
});

test('complete is RO-INC while any item or history entry is on the old version; after complete the old grants are gone and keyStale is false', async () => {
	const { owner, orgId, ownerId, bobId, vaultId } = await setup();
	const a = await createItem(owner, vaultId);
	const purged = await createItem(owner, vaultId);
	expect(
		(
			await api(
				'POST',
				`/api/v1/items/${purged}/trash`,
				owner,
				undefined,
				{
					'if-match': '"1"',
				}
			)
		).statusCode
	).toBe(200);
	expect(
		(
			await api('DELETE', `/api/v1/items/${purged}`, owner, undefined, {
				'if-match': '"2"',
			})
		).statusCode
	).toBe(204);
	expect((await putItem(owner, a, 1)).statusCode).toBe(200);
	await prisma.vault.update({
		where: { id: vaultId },
		data: { keyStale: true },
	});
	expect(codeOf(await complete(owner, vaultId))).toEqual([409, 'RO-VER']);
	await startRotation(owner, vaultId);

	const incomplete = await complete(owner, vaultId);
	expect(codeOf(incomplete)).toEqual([409, 'RO-INC']);
	expect(incomplete.json()).toMatchObject({ remaining: 1 });
	expect(codeOf(await complete(owner, vaultId, 3))).toEqual([409, 'RO-VER']);

	expect((await batch(owner, vaultId, [await rotated(a)])).statusCode).toBe(
		200
	);
	// A history entry left on the old item key.
	await prisma.itemHistory.updateMany({
		where: { itemId: a },
		data: { itemKeyVersion: 1 },
	});
	expect(codeOf(await complete(owner, vaultId))).toEqual([409, 'RO-INC']);
	expect((await info(owner, vaultId)).json<Rotation>().remaining).toBe(1);
	await prisma.itemHistory.updateMany({
		where: { itemId: a },
		data: { itemKeyVersion: 2 },
	});

	expect((await complete(owner, vaultId)).statusCode).toBe(204);
	const vault = await vaultRow(vaultId);
	expect(vault).toMatchObject({
		keyVersion: 2,
		rotatingTo: null,
		rotationBy: null,
		rotationHeartbeatAt: null,
		keyStale: false,
	});
	expect(vault.rotatedAt).not.toBeNull();
	expect(await grantRows(vaultId)).toEqual(
		[`member:${ownerId}:2`, `member:${bobId}:2`, `org:${orgId}:2`].sort()
	);
	// The tombstone moves along.
	expect(
		(await prisma.item.findUniqueOrThrow({ where: { id: purged } }))
			.vaultKeyVersion
	).toBe(2);
	expect(
		await prisma.auditEvent.findMany({
			where: { action: 'vault.rotate' },
			select: { targetId: true, data: true, actorUserId: true },
		})
	).toEqual([
		{
			targetId: vaultId,
			actorUserId: owner.id,
			data: { vaultId, fromVersion: 1, toVersion: 2 },
		},
	]);
	// Grants listed once per grantee.
	const listed = await api('GET', `/api/v1/vaults/${vaultId}/grants`, owner);
	expect(listed.json<unknown[]>()).toHaveLength(3);
	// The next rotation starts from the new version; every live item is
	// below it.
	expect((await info(owner, vaultId)).json<Rotation>()).toMatchObject({
		fromVersion: 2,
		toVersion: 3,
		rotating: null,
		remaining: 1,
	});
});

test('new items during rotation must use toVersion (RO-VER)', async () => {
	const { owner, bob, vaultId } = await setup();
	const old = await createItem(owner, vaultId);
	const done = await createItem(owner, vaultId);
	await startRotation(owner, vaultId);
	expect(
		(await batch(owner, vaultId, [await rotated(done)])).statusCode
	).toBe(200);

	const refused = await api('POST', `/api/v1/vaults/${vaultId}/items`, bob, {
		id: uuid7(),
		...ITEM,
	});
	expect(codeOf(refused)).toEqual([409, 'RO-VER']);
	await createItem(bob, vaultId, 2);
	const imported = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/items/import`,
		bob,
		{ items: [{ id: uuid7(), ...ITEM }] }
	);
	expect(codeOf(imported)).toEqual([409, 'RO-VER']);

	// An item not rotated yet is saved only after its rotation.
	expect(codeOf(await putItem(bob, old, 1))).toEqual([409, 'RO-VER']);
	expect(codeOf(await putItem(bob, done, 2, { vaultKeyVersion: 1 }))).toEqual(
		[409, 'RO-VER']
	);
	expect((await putItem(bob, done, 2)).statusCode).toBe(200);
	// Trash leaves the key alone and works either way.
	expect(
		(
			await api('POST', `/api/v1/items/${old}/trash`, bob, undefined, {
				'if-match': '"1"',
			})
		).statusCode
	).toBe(200);
});

test('an item keeps at most 3.5 MiB of data and history: saves drop the oldest versions, a larger import is refused, and a maximal item rotates alone in one batch', async () => {
	const { owner, vaultId } = await setup();
	const big = (c: string) => `wv1.xc20p.AAAA.${c.repeat(270_000 - 15)}`;
	const a = await createItem(owner, vaultId);
	for (let revision = 1; revision <= 15; revision++) {
		expect(
			(await putItem(owner, a, revision, { data: big('B') })).statusCode
		).toBe(200);
	}
	const stored = await prisma.item.findUniqueOrThrow({
		where: { id: a },
		include: { history: { orderBy: { revision: 'asc' } } },
	});
	const bytes = (entries: { data: string | null }[]) =>
		entries.reduce((n, e) => n + (e.data?.length ?? 0), 0);
	expect(bytes([stored, ...stored.history])).toBeLessThanOrEqual(3_670_016);
	// The 12 newest versions fit next to the item; the older ones went.
	expect(stored.history.map((h) => h.revision)).toEqual(
		Array.from({ length: 12 }, (_, i) => i + 4)
	);

	const tooLarge = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/items/import`,
		owner,
		{
			items: [
				{
					id: uuid7(),
					...ITEM,
					data: big('B'),
					history: Array.from({ length: 13 }, () => ({
						data: big('B'),
						schemaVersion: 1,
						itemKeyVersion: 1,
					})),
				},
			],
		}
	);
	expect(codeOf(tooLarge)).toEqual([400, 'V-IP']);

	await startRotation(owner, vaultId);
	const entry = await rotated(a);
	const done = await batch(owner, vaultId, [
		{
			...entry,
			data: big('C'),
			history: entry.history.map((h) => ({ ...h, data: big('C') })),
		},
	]);
	expect(done.statusCode).toBe(200);
	expect(done.json()).toEqual({ conflicts: [], remaining: 0 });
});

test('a save cannot change the item key: only a rotation does (RO-VER)', async () => {
	const { owner, vaultId } = await setup();
	const a = await createItem(owner, vaultId);
	for (const keyChange of [
		{ itemKey: RESEALED, itemKeyVersion: 2 },
		{ itemKey: RESEALED, itemKeyVersion: 1 },
	]) {
		expect(codeOf(await putItem(owner, a, 1, keyChange))).toEqual([
			409,
			'RO-VER',
		]);
	}
	expect(
		(await putItem(owner, a, 1, { itemKey: SEALED, itemKeyVersion: 1 }))
			.statusCode
	).toBe(200);
});

test('a team member leaves during a vault rotation: 404 at once, RO-ORD until the team key rotates with both live versions, then complete marks the vault again', async () => {
	const { owner, orgId, ownerId, vaultId } = await setup();
	const carol = await account('carol');
	const dave = await account('dave');
	const carolId = await join(owner, orgId, carol, 'member');
	const daveId = await join(owner, orgId, dave, 'member');
	await setMembershipKey(carol, orgId, pub(6));
	await setMembershipKey(dave, orgId, pub(7));
	const created = await api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
		id: uuid7(),
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(8),
			grants: [
				{ granteeType: 'member', granteeId: ownerId, envelope: WRAP },
				{
					granteeType: 'org',
					granteeId: orgId,
					envelope: WRAP,
					orgKeyId: 1,
				},
			],
		},
	});
	expect(created.statusCode).toBe(201);
	const teamId = created.json<{ id: string }>().id;
	for (const member of [carolId, daveId]) {
		expect(
			(
				await api('POST', `/api/v1/teams/${teamId}/members`, owner, {
					memberId: member,
				})
			).statusCode
		).toBe(204);
		// What a fulfilled `team_key` request leaves.
		await prisma.teamKeyGrant.create({
			data: {
				teamId,
				granteeType: 'member',
				granteeId: member,
				keyId: 1,
				envelope: WRAP,
			},
		});
	}
	expect(
		(await shareWith(owner, vaultId, { teamId }, 'read')).statusCode
	).toBe(201);
	const a = await createItem(owner, vaultId);
	const history = (who: Who) => api('GET', `/api/v1/items/${a}/history`, who);
	expect((await history(carol)).statusCode).toBe(200);

	await startRotation(owner, vaultId);
	expect((await batch(owner, vaultId, [await rotated(a)])).statusCode).toBe(
		200
	);
	expect(
		(
			await api(
				'DELETE',
				`/api/v1/teams/${teamId}/members/${carolId}`,
				carol
			)
		).statusCode
	).toBe(204);
	expect((await history(carol)).statusCode).toBe(404);
	expect((await vaultRow(vaultId)).keyStale).toBe(true);

	// The team key first.
	const fill = await api(
		'PUT',
		`/api/v1/vaults/${vaultId}/rotation/grants`,
		owner,
		{ toVersion: 2, grants: [] }
	);
	expect(codeOf(fill)).toEqual([409, 'RO-ORD']);
	const team = (
		await api('GET', `/api/v1/teams/${teamId}/rotation`, owner)
	).json<{
		recipients: { granteeType: string; granteeId: string; keyId: number }[];
		vaults: { id: string; keyVersion: number }[];
	}>();
	expect(team.vaults).toEqual([
		{ id: vaultId, keyVersion: 1 },
		{ id: vaultId, keyVersion: 2 },
	]);
	expect(team.recipients.map((r) => r.granteeId).sort()).toEqual(
		[ownerId, daveId, orgId].sort()
	);
	const rotatedTeam = await api(
		'POST',
		`/api/v1/teams/${teamId}/rotation`,
		owner,
		{
			fromKeyId: 1,
			toKeyId: 2,
			publicKey: pub(12),
			grants: team.recipients.map((r) => ({ ...r, envelope: REWRAP })),
			vaultGrants: team.vaults.map((v) => ({
				vaultId: v.id,
				keyVersion: v.keyVersion,
				envelope: REWRAP,
			})),
		}
	);
	expect(rotatedTeam.statusCode).toBe(204);

	// Dave opens both versions through the new team key.
	const synced = (await api('GET', '/api/v1/sync', dave)).json<{
		vaults: {
			id: string;
			via: string;
			grant: { keyVersion: number; envelope: string };
			rotating: { fromGrant: { keyVersion: number; envelope: string } };
		}[];
	}>();
	expect(synced.vaults.find((v) => v.id === vaultId)).toMatchObject({
		via: 'team',
		grant: { keyVersion: 2, envelope: REWRAP },
		rotating: { fromGrant: { keyVersion: 1, envelope: REWRAP } },
	});
	expect((await history(dave)).statusCode).toBe(200);

	expect((await complete(owner, vaultId)).statusCode).toBe(204);
	expect(
		await prisma.vaultGrant.findMany({
			where: { vaultId, granteeType: 'team' },
			select: { keyVersion: true, envelope: true },
		})
	).toEqual([{ keyVersion: 2, envelope: REWRAP }]);
	// Carol may have seen the new vault key: one more rotation.
	expect((await vaultRow(vaultId)).keyStale).toBe(true);
});

test('takeover after 10 minutes of no heartbeat by another manage client continues the same toVersion; PUT grants fills missing recipients', async () => {
	const { owner, orgId, bobId, vaultId } = await setup();
	const { admin } = await addAdmin(owner, orgId);
	const a = await createItem(owner, vaultId);
	await startRotation(owner, vaultId);
	const takeover = (toVersion: number) =>
		start(admin, vaultId, { fromVersion: toVersion - 1, toVersion });

	expect(codeOf(await takeover(2))).toEqual([409, 'RO-RUN']);
	// The rotating client itself may resume at once.
	expect(
		(await start(owner, vaultId, { fromVersion: 1, toVersion: 2 }))
			.statusCode
	).toBe(204);
	await prisma.vault.update({
		where: { id: vaultId },
		data: { rotationHeartbeatAt: new Date(Date.now() - 11 * 60_000) },
	});
	expect(codeOf(await takeover(3))).toEqual([409, 'RO-VER']);
	expect((await takeover(2)).statusCode).toBe(204);
	const vault = await vaultRow(vaultId);
	expect(vault).toMatchObject({ rotatingTo: 2, rotationBy: admin.id });
	expect(Date.now() - vault.rotationHeartbeatAt!.getTime()).toBeLessThan(
		60_000
	);
	// The former rotating client is now the one refused.
	expect(
		codeOf(await start(owner, vaultId, { fromVersion: 1, toVersion: 2 }))
	).toEqual([409, 'RO-RUN']);

	// Bob's new grant went missing: complete refuses, PUT grants fills it.
	await prisma.vaultGrant.deleteMany({
		where: { vaultId, granteeId: bobId, keyVersion: 2 },
	});
	expect((await batch(admin, vaultId, [await rotated(a)])).statusCode).toBe(
		200
	);
	expect(codeOf(await complete(admin, vaultId))).toEqual([409, 'RO-SET']);
	const recipients = await recipientsOf(admin, vaultId);
	const fill = (body: Record<string, unknown>) =>
		api('PUT', `/api/v1/vaults/${vaultId}/rotation/grants`, admin, body);
	expect(
		codeOf(
			await fill({ toVersion: 2, grants: grantsFor(recipients).slice(1) })
		)
	).toEqual([409, 'RO-SET']);
	expect(
		codeOf(await fill({ toVersion: 3, grants: grantsFor(recipients) }))
	).toEqual([409, 'RO-VER']);
	expect(
		(await fill({ toVersion: 2, grants: grantsFor(recipients) })).statusCode
	).toBe(204);
	expect(
		await prisma.vaultGrant.count({ where: { vaultId, keyVersion: 2 } })
	).toBe(3);
	expect((await complete(admin, vaultId)).statusCode).toBe(204);
	expect(
		await prisma.vaultGrant.count({ where: { vaultId, keyVersion: 1 } })
	).toBe(0);
});

test('a member removed during rotation: their new grant (if any) is deleted with them, the recipient set shrinks, complete still works', async () => {
	const { owner, bob, orgId, ownerId, bobId, vaultId } = await setup();
	const carol = await account('carol');
	const carolId = await join(owner, orgId, carol, 'member');
	await setMembershipKey(carol, orgId, pub(6));
	expect(
		(await shareWith(owner, vaultId, { memberId: carolId }, 'read'))
			.statusCode
	).toBe(201);
	const a = await createItem(owner, vaultId);
	await startRotation(owner, vaultId);
	expect((await batch(owner, vaultId, [await rotated(a)])).statusCode).toBe(
		200
	);
	// The start cleared the mark: the new key covers what was lost before.
	expect((await vaultRow(vaultId)).keyStale).toBe(false);

	expect((await removeMember(owner, orgId, bobId)).statusCode).toBe(200);
	expect(await prisma.vaultGrant.count({ where: { granteeId: bobId } })).toBe(
		0
	);
	expect(
		(await api('GET', `/api/v1/vaults/${vaultId}/rotation`, bob)).statusCode
	).toBe(404);
	// Revoking a grant during the rotation takes every version of it.
	const listed = await api('GET', `/api/v1/vaults/${vaultId}/grants`, owner);
	const carolGrant = listed
		.json<{ id: string; memberId?: string; keyVersion: number }[]>()
		.filter((g) => g.memberId === carolId);
	expect(carolGrant).toMatchObject([{ keyVersion: 2 }]);
	expect(
		(
			await api(
				'DELETE',
				`/api/v1/vaults/${vaultId}/grants/${carolGrant[0].id}`,
				owner
			)
		).statusCode
	).toBe(204);
	expect(
		await prisma.vaultGrant.count({ where: { granteeId: carolId } })
	).toBe(0);

	expect(
		(await recipientsOf(owner, vaultId)).map((r) => r.granteeId).sort()
	).toEqual([ownerId, orgId].sort());
	expect((await complete(owner, vaultId)).statusCode).toBe(204);
	expect(await grantRows(vaultId)).toEqual(
		[`member:${ownerId}:2`, `org:${orgId}:2`].sort()
	);
	// Bob and carol may have seen the new key: it needs another rotation.
	expect((await vaultRow(vaultId)).keyStale).toBe(true);
});

test('200 items rotate in 4 batches within the limits; a 5 MiB batch is refused', async () => {
	const { owner, vaultId } = await setup();
	const ids: string[] = [];
	for (let n = 0; n < 2; n++) {
		const items = Array.from({ length: 100 }, () => ({
			id: uuid7(),
			...ITEM,
		}));
		ids.push(...items.map((i) => i.id));
		const imported = await api(
			'POST',
			`/api/v1/vaults/${vaultId}/items/import`,
			owner,
			{ items }
		);
		expect(imported.statusCode).toBe(201);
	}
	await startRotation(owner, vaultId);
	const entry = (id: string) => ({
		id,
		revision: 1,
		itemKey: RESEALED,
		itemKeyVersion: 2,
		vaultKeyVersion: 2,
		data: RESEALED,
		history: [],
	});

	expect(
		(await batch(owner, vaultId, ids.slice(0, 51).map(entry))).statusCode
	).toBe(400);
	// 50 entries of about 105 KB each.
	const big = `wv1.xc20p.AAAA.${'B'.repeat(105_000)}`;
	const tooLarge = await batch(
		owner,
		vaultId,
		ids.slice(0, 50).map((id) => ({ ...entry(id), data: big }))
	);
	expect(tooLarge.statusCode).toBe(413);

	const remaining: number[] = [];
	for (let n = 0; n < 4; n++) {
		const done = await batch(
			owner,
			vaultId,
			ids.slice(n * 50, n * 50 + 50).map(entry)
		);
		expect(done.statusCode).toBe(200);
		remaining.push(done.json<{ remaining: number }>().remaining);
	}
	expect(remaining).toEqual([150, 100, 50, 0]);
	expect((await complete(owner, vaultId)).statusCode).toBe(204);
});

test('team rotation replaces the key and its grants; RO-ORD when the org key is stale under D36', async () => {
	const { owner, bob, orgId, ownerId, bobId, vaultId } = await setup();
	const outsider = await account('outsider');
	await join(owner, orgId, outsider, 'member');
	const created = await api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
		id: uuid7(),
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{ granteeType: 'member', granteeId: ownerId, envelope: WRAP },
				{
					granteeType: 'org',
					granteeId: orgId,
					envelope: WRAP,
					orgKeyId: 1,
				},
			],
		},
	});
	const teamId = created.json<{ id: string }>().id;
	expect(
		(
			await api('POST', `/api/v1/teams/${teamId}/members`, owner, {
				memberId: bobId,
			})
		).statusCode
	).toBe(204);
	expect(
		(await shareWith(owner, vaultId, { teamId }, 'read')).statusCode
	).toBe(201);
	// A leftover org wrap of an older key.
	await prisma.teamKeyGrant.create({
		data: {
			teamId,
			granteeType: 'org',
			granteeId: orgId,
			keyId: 0,
			envelope: WRAP,
		},
	});

	// Bob is in the team but has no wrap: he cannot open the team key.
	expect(
		(await api('GET', `/api/v1/teams/${teamId}/rotation`, bob)).statusCode
	).toBe(403);
	expect(
		(await api('GET', `/api/v1/teams/${teamId}/rotation`, outsider))
			.statusCode
	).toBe(403);
	const shown = await api('GET', `/api/v1/teams/${teamId}/rotation`, owner);
	expect(shown.statusCode).toBe(200);
	const state = shown.json<{
		fromKeyId: number;
		toKeyId: number;
		recipients: {
			granteeType: string;
			granteeId: string;
			keyId: number;
			publicKey: string;
		}[];
		vaults: { id: string; keyVersion: number }[];
	}>();
	expect(state).toMatchObject({
		fromKeyId: 1,
		toKeyId: 2,
		vaults: [{ id: vaultId, keyVersion: 1 }],
	});
	expect(
		state.recipients
			.map(
				(r) =>
					`${r.granteeType}:${r.granteeId}:${r.keyId}:${r.publicKey}`
			)
			.sort()
	).toEqual(
		[
			`member:${ownerId}:1:${pub(1)}`,
			`member:${bobId}:1:${pub(4)}`,
			`org:${orgId}:1:${pub(9)}`,
		].sort()
	);
	const grants = state.recipients.map((r) => ({
		granteeType: r.granteeType,
		granteeId: r.granteeId,
		keyId: r.keyId,
		envelope: REWRAP,
	}));
	const vaultGrants = [{ vaultId, keyVersion: 1, envelope: REWRAP }];
	const rotate = (who: Who, over: Record<string, unknown> = {}) =>
		api('POST', `/api/v1/teams/${teamId}/rotation`, who, {
			fromKeyId: 1,
			toKeyId: 2,
			publicKey: pub(8),
			grants,
			vaultGrants,
			...over,
		});
	for (const [over, status, code] of [
		[{ grants: grants.slice(1) }, 409, 'RO-SET'],
		[{ vaultGrants: [] }, 409, 'RO-SET'],
		[{ toKeyId: 3 }, 409, 'RO-VER'],
		[{ fromKeyId: 2, toKeyId: 3 }, 409, 'RO-VER'],
		[
			{
				grants: grants.map((g) =>
					g.granteeType === 'org' ? { ...g, keyId: 2 } : g
				),
			},
			409,
			'RO-VER',
		],
	] as const) {
		expect(codeOf(await rotate(owner, over))).toEqual([status, code]);
	}
	expect(codeOf(await rotate(bob))).toEqual([403, 'A-NATR']);

	await prisma.orgKey.update({ where: { orgId }, data: { stale: true } });
	expect(codeOf(await rotate(owner))).toEqual([409, 'RO-ORD']);
	expect(
		codeOf(await api('GET', `/api/v1/teams/${teamId}/rotation`, owner))
	).toEqual([409, 'RO-ORD']);
	await prisma.orgKey.update({ where: { orgId }, data: { stale: false } });
	await prisma.teamKey.update({ where: { teamId }, data: { stale: true } });

	expect((await rotate(owner)).statusCode).toBe(204);
	const key = await prisma.teamKey.findUniqueOrThrow({ where: { teamId } });
	expect(key).toMatchObject({ keyId: 2, stale: false });
	expect(Buffer.from(key.publicKey).toString('base64')).toBe(pub(8));
	expect(
		(
			await prisma.teamKeyGrant.findMany({
				where: { teamId },
				select: { granteeType: true, granteeId: true, keyId: true },
			})
		)
			.map((g) => `${g.granteeType}:${g.granteeId}:${g.keyId}`)
			.sort()
	).toEqual(
		[`member:${ownerId}:2`, `member:${bobId}:2`, `org:${orgId}:2`].sort()
	);
	expect(
		(
			await prisma.vaultGrant.findFirstOrThrow({
				where: { vaultId, granteeType: 'team' },
			})
		).envelope
	).toBe(REWRAP);
	expect(
		await prisma.auditEvent.findMany({
			where: { action: 'teamkey.rotate' },
			select: { targetId: true, data: true },
		})
	).toEqual([{ targetId: teamId, data: { teamId, fromKeyId: 1, keyId: 2 } }]);
	// Bob now holds the key and reaches the vault through the team.
	expect(
		(await api('GET', `/api/v1/teams/${teamId}/rotation`, bob)).statusCode
	).toBe(200);
});

test('exposedAt is set by the stale events and cleared by DELETE exposure; editedAt follows only content edits', async () => {
	const { owner, bob, orgId, vaultId } = await setup();
	const carol = await account('carol');
	const carolId = await join(owner, orgId, carol, 'member');
	await setMembershipKey(carol, orgId, pub(6));
	expect(
		(await shareWith(owner, vaultId, { memberId: carolId }, 'read'))
			.statusCode
	).toBe(201);
	const syncOf = async (who: Who) =>
		(await api('GET', '/api/v1/sync', who)).json<{
			vaults: { id: string; exposedAt: string | null }[];
			items: { id: string; editedAt: string }[];
		}>();

	// editedAt: create, save and version restore (a save) set it; trash,
	// restore from the trash and meta do not.
	const a = await createItem(owner, vaultId);
	const edited = async () =>
		(await prisma.item.findUniqueOrThrow({ where: { id: a } })).editedAt;
	const created = await edited();
	expect((await syncOf(owner)).items[0].editedAt).toBe(created.toISOString());
	await new Promise((resolve) => setTimeout(resolve, 20));
	for (const [path, revision] of [
		['trash', 1],
		['restore', 2],
	] as const) {
		expect(
			(
				await api(
					'POST',
					`/api/v1/items/${a}/${path}`,
					owner,
					undefined,
					{
						'if-match': `"${revision}"`,
					}
				)
			).statusCode
		).toBe(200);
	}
	expect(
		(
			await api('PUT', `/api/v1/items/${a}/meta`, owner, {
				data: SEALED,
			})
		).statusCode
	).toBe(200);
	expect(await edited()).toEqual(created);
	expect((await putItem(owner, a, 3)).statusCode).toBe(200);
	const saved = await edited();
	expect(saved.getTime()).toBeGreaterThan(created.getTime());
	// Rotation leaves it alone.
	await startRotation(owner, vaultId);
	expect((await batch(owner, vaultId, [await rotated(a)])).statusCode).toBe(
		200
	);
	expect(await edited()).toEqual(saved);
	expect((await complete(owner, vaultId)).statusCode).toBe(204);
	const rotatedAt = (await vaultRow(vaultId)).rotatedAt!;

	// An exposure from before the last rotation is replaced by the next one.
	const before = new Date(rotatedAt.getTime() - 60_000);
	await prisma.vault.update({
		where: { id: vaultId },
		data: { exposedAt: before },
	});
	const carolGrant = (
		await api('GET', `/api/v1/vaults/${vaultId}/grants`, owner)
	)
		.json<{ id: string; memberId?: string }[]>()
		.find((g) => g.memberId === carolId)!;
	expect(
		(
			await api(
				'DELETE',
				`/api/v1/vaults/${vaultId}/grants/${carolGrant.id}`,
				owner
			)
		).statusCode
	).toBe(204);
	const exposed = (await vaultRow(vaultId)).exposedAt!;
	expect(exposed.getTime()).toBeGreaterThanOrEqual(rotatedAt.getTime());
	expect(
		(await syncOf(bob)).vaults.find((v) => v.id === vaultId)?.exposedAt
	).toBe(exposed.toISOString());
	// A later event keeps the first time.
	await removeMember(owner, orgId, await memberId(orgId, bob));
	expect((await vaultRow(vaultId)).exposedAt).toEqual(exposed);

	// Clearing: manage only.
	const outsider = await account('outsider');
	expect(
		(await api('DELETE', `/api/v1/vaults/${vaultId}/exposure`, outsider))
			.statusCode
	).toBe(404);
	expect(
		(await api('DELETE', `/api/v1/vaults/${vaultId}/exposure`, owner))
			.statusCode
	).toBe(204);
	expect((await vaultRow(vaultId)).exposedAt).toBeNull();
	expect(
		await prisma.auditEvent.findMany({
			where: { action: 'vault.exposure.clear' },
			select: { targetId: true, actorUserId: true, orgId: true },
		})
	).toEqual([{ targetId: vaultId, actorUserId: owner.id, orgId }]);
});

test('zero knowledge: after a rotation the DB dump holds no plaintext; old vault key cannot open the re-sealed item key', async () => {
	const markers = {
		vault: 'ZK-ROTVAULT-5be2c1',
		title: 'ZK-ROTTITLE-90af33',
		pass: 'ZK-ROTPASS-e1d47a',
	};
	const owner = await account('owner');
	const orgId = await createOrg(owner);
	const orgKey = newKeyPair();
	const ownerKey = newKeyPair();
	const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
	await setKeys(owner, orgId, {
		orgPublicKey: b64(orgKey.publicKey),
		membershipPublicKey: b64(ownerKey.publicKey),
	});
	const V = uuid7();
	const I = uuid7();
	const vk1 = newSymmetricKey();
	const ik1 = newSymmetricKey();
	expect(
		(
			await api('POST', '/api/v1/vaults', owner, {
				id: V,
				name: sealVaultName(vk1, V, 1, markers.vault),
				keyVersion: 1,
				orgId,
				grant: {
					envelope: wrapVaultKey(vk1, ownerKey.publicKey, V, 1),
				},
				orgGrant: {
					envelope: wrapVaultKey(vk1, orgKey.publicKey, V, 1),
					orgKeyId: 1,
				},
			})
		).statusCode
	).toBe(201);
	const item = newItem('login');
	item.title = markers.title;
	for (const field of item.sections.flatMap((s) => s.fields)) {
		if (field.role === 'password') field.value = markers.pass;
	}
	expect(
		(
			await api('POST', `/api/v1/vaults/${V}/items`, owner, {
				id: I,
				itemKey: sealItemKey(vk1, ik1, V, 1),
				itemKeyVersion: 1,
				vaultKeyVersion: 1,
				schemaVersion: 1,
				data: sealItem(ik1, I, 1, item),
			})
		).statusCode
	).toBe(201);
	// One older version in the history.
	expect(
		(await putItem(owner, I, 1, { data: sealItem(ik1, I, 1, item) }))
			.statusCode
	).toBe(200);

	const vk2 = newSymmetricKey();
	const ik2 = newSymmetricKey();
	const recipients = await recipientsOf(owner, V);
	const publicKeyOf = (r: Recipient) =>
		r.granteeType === 'org' ? orgKey.publicKey : ownerKey.publicKey;
	expect(
		(
			await start(owner, V, {
				fromVersion: 1,
				toVersion: 2,
				name: sealVaultName(vk2, V, 2, markers.vault),
				link: sealVaultKeyLink(vk1, vk2, V, 1, 2),
				grants: recipients.map((r) => ({
					granteeType: r.granteeType,
					granteeId: r.granteeId,
					role: r.role,
					keyId: r.keyId,
					envelope: wrapVaultKey(vk2, publicKeyOf(r), V, 2),
				})),
			})
		).statusCode
	).toBe(204);
	const stored = await prisma.item.findUniqueOrThrow({
		where: { id: I },
		include: { history: true },
	});
	const done = await batch(owner, V, [
		{
			id: I,
			revision: stored.revision,
			itemKey: sealItemKey(vk2, ik2, V, 2),
			itemKeyVersion: 2,
			vaultKeyVersion: 2,
			data: resealItemBlob(ik1, ik2, stored.data!, I, 1, 2, 1),
			history: stored.history.map((h) => ({
				revision: h.revision,
				data: resealItemBlob(ik1, ik2, h.data, I, 1, 2, 1),
				itemKeyVersion: 2,
			})),
		},
	]);
	expect(done.json()).toEqual({ conflicts: [], remaining: 0 });
	expect((await complete(owner, V)).statusCode).toBe(204);

	const after = await prisma.item.findUniqueOrThrow({
		where: { id: I },
		include: { history: true },
	});
	// The old vault key opens neither the new item key nor, through the old
	// item key, the re-sealed data and history.
	expect(() => openItemKey(vk1, after.itemKey!, V, 2)).toThrow();
	expect(() => openItemKey(vk1, after.itemKey!, V, 1)).toThrow();
	expect(() => openItem(ik1, after.data!, I, 2, 1)).toThrow();
	for (const h of after.history) {
		expect(() => openItem(ik1, h.data, I, 2, 1)).toThrow();
	}
	const opened = openItemKey(vk2, after.itemKey!, V, 2);
	expect(openItem(opened, after.data!, I, 2, 1).title).toBe(markers.title);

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
	expect(dump).toContain('vault.rotate');
	for (const marker of Object.values(markers)) {
		expect(dump).not.toContain(marker);
	}
});

test('a fresh start needs the link (V-IP without); GET rotation and sync show it while rotating, a takeover keeps it, complete clears it; GET also shows keyStale and the sealed name', async () => {
	const { owner, bob, orgId, vaultId } = await setup();
	const { admin } = await addAdmin(owner, orgId);
	await prisma.vault.update({
		where: { id: vaultId },
		data: { keyStale: true },
	});
	type Shown = Rotation & {
		keyStale: boolean;
		name: string;
		rotating: null | { link: string };
	};
	const before = (await info(owner, vaultId)).json<Shown>();
	expect(before).toMatchObject({
		keyStale: true,
		name: (await vaultRow(vaultId)).name,
		rotating: null,
	});
	const body = {
		fromVersion: 1,
		toVersion: 2,
		name: RESEALED,
		grants: grantsFor(before.recipients),
	};
	expect(codeOf(await start(owner, vaultId, body))).toEqual([400, 'V-IP']);
	expect(
		(await start(owner, vaultId, { ...body, link: LINK })).statusCode
	).toBe(204);
	expect((await info(owner, vaultId)).json<Shown>()).toMatchObject({
		keyStale: false,
		name: RESEALED,
		rotating: { by: owner.id, link: LINK },
	});
	// A writer reads the link through the sync.
	const synced = (await api('GET', '/api/v1/sync', bob))
		.json<{ vaults: { id: string; rotating: unknown }[] }>()
		.vaults.find((v) => v.id === vaultId);
	expect(synced?.rotating).toMatchObject({ by: owner.id, link: LINK });

	// A takeover keeps the link of the start, whatever it sends.
	await prisma.vault.update({
		where: { id: vaultId },
		data: { rotationHeartbeatAt: new Date(Date.now() - 11 * 60_000) },
	});
	expect(
		(
			await start(admin, vaultId, {
				fromVersion: 1,
				toVersion: 2,
				link: RESEALED,
			})
		).statusCode
	).toBe(204);
	expect((await vaultRow(vaultId)).rotationLink).toBe(LINK);
	expect((await complete(admin, vaultId)).statusCode).toBe(204);
	expect((await vaultRow(vaultId)).rotationLink).toBeNull();
	expect((await info(owner, vaultId)).json<Shown>().rotating).toBeNull();
});

test('GET rotation/items lists the pending live items with their history by id, pages with limit and after, needs write; a private vault lists for its owner (phase 2c)', async () => {
	const { owner, bob, orgId, vaultId } = await setup();
	const ids = [
		await createItem(owner, vaultId),
		await createItem(owner, vaultId),
		await createItem(owner, vaultId),
	].sort();
	// The first one gets a history entry.
	expect((await putItem(owner, ids[0], 1)).statusCode).toBe(200);
	await startRotation(owner, vaultId);
	type Page = {
		items: {
			id: string;
			revision: number;
			history: { revision: number }[];
		}[];
		next: string | null;
	};
	const page = (who: Who, query = '') =>
		api('GET', `/api/v1/vaults/${vaultId}/rotation/items${query}`, who);

	// bob has write.
	const first = await page(bob, '?limit=2');
	expect(first.statusCode).toBe(200);
	const body = first.json<Page>();
	expect(body.items.map((i) => i.id)).toEqual(ids.slice(0, 2));
	expect(body.items[0]).toEqual({
		id: ids[0],
		revision: 2,
		itemKey: SEALED,
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		schemaVersion: 1,
		data: SEALED,
		history: [
			{ revision: 1, itemKeyVersion: 1, schemaVersion: 1, data: SEALED },
		],
		orgMeta: null,
		attachments: [],
		grants: [],
	});
	expect(body.next).toBe(ids[1]);
	const second = (await page(bob, `?limit=2&after=${ids[1]}`)).json<Page>();
	expect(second.items.map((i) => i.id)).toEqual([ids[2]]);
	expect(second.next).toBeNull();

	// Rotated items drop out; one whose history is left on an older item key
	// comes back.
	expect(
		(await batch(owner, vaultId, [await rotated(ids[0])])).statusCode
	).toBe(200);
	expect((await page(owner)).json<Page>().items.map((i) => i.id)).toEqual(
		ids.slice(1)
	);
	await prisma.itemHistory.updateMany({
		where: { itemId: ids[0] },
		data: { itemKeyVersion: 1 },
	});
	expect((await page(owner)).json<Page>().items.map((i) => i.id)).toEqual(
		ids
	);

	expect(codeOf(await page(owner, '?limit=51'))).toEqual([400, 'V-IP']);
	// A reader may not rotate, so it does not get the list either.
	const carol = await account('carol');
	const carolId = await join(owner, orgId, carol, 'member');
	await setMembershipKey(carol, orgId, pub(6));
	expect(
		(await shareWith(owner, vaultId, { memberId: carolId }, 'read', 2))
			.statusCode
	).toBe(201);
	expect(codeOf(await page(carol))).toEqual([403, 'A-NATR']);
	const own = uuid7();
	expect(
		(
			await api('POST', '/api/v1/vaults', owner, {
				id: own,
				name: SEALED,
				keyVersion: 1,
				grant: { envelope: WRAP },
			})
		).statusCode
	).toBe(201);
	expect(
		(await api('GET', `/api/v1/vaults/${own}/rotation/items`, owner))
			.statusCode
	).toBe(200);
	expect(
		codeOf(await api('GET', `/api/v1/vaults/${own}/rotation/items`, bob))
	).toEqual([404, 'VA-NF']);
});

test('a stale team key takes no new vault grant (RO-ORD); its rotation also marks a vault shared with it while stale, and leaves a cleared exposure alone', async () => {
	const { owner, bob, orgId, ownerId, bobId, vaultId } = await setup();
	const teamId = uuid7();
	expect(
		(
			await api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
				id: teamId,
				name: 'Ops',
				key: {
					keyId: 1,
					publicKey: pub(7),
					grants: [
						{
							granteeType: 'member',
							granteeId: ownerId,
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
			})
		).statusCode
	).toBe(201);
	await api('POST', `/api/v1/teams/${teamId}/members`, owner, {
		memberId: bobId,
	});
	await prisma.teamKeyGrant.create({
		data: {
			teamId,
			granteeType: 'member',
			granteeId: bobId,
			keyId: 1,
			envelope: WRAP,
		},
	});
	expect(
		(await shareWith(owner, vaultId, { teamId }, 'read')).statusCode
	).toBe(201);

	// Bob leaves the team: the key and the shared vault are stale; the
	// vault's exposure is dealt with.
	expect(
		(await api('DELETE', `/api/v1/teams/${teamId}/members/${bobId}`, bob))
			.statusCode
	).toBe(204);
	expect(
		(await api('DELETE', `/api/v1/vaults/${vaultId}/exposure`, owner))
			.statusCode
	).toBe(204);

	// Bob still has the old team key: no new vault is wrapped to it.
	const later = (await createOrgVault(owner, orgId)).json<{ id: string }>()
		.id;
	expect(codeOf(await shareWith(owner, later, { teamId }, 'read'))).toEqual([
		409,
		'RO-ORD',
	]);
	// One shared before this check existed.
	await prisma.vaultGrant.create({
		data: {
			vaultId: later,
			granteeType: 'team',
			granteeId: teamId,
			role: 'read',
			keyVersion: 1,
			envelope: WRAP,
		},
	});
	expect(await vaultRow(later)).toMatchObject({
		keyStale: false,
		exposedAt: null,
	});

	const state = (
		await api('GET', `/api/v1/teams/${teamId}/rotation`, owner)
	).json<{
		recipients: { granteeType: string; granteeId: string; keyId: number }[];
		vaults: { id: string; keyVersion: number }[];
	}>();
	const rotated = await api(
		'POST',
		`/api/v1/teams/${teamId}/rotation`,
		owner,
		{
			fromKeyId: 1,
			toKeyId: 2,
			publicKey: pub(8),
			grants: state.recipients.map((r) => ({
				granteeType: r.granteeType,
				granteeId: r.granteeId,
				keyId: r.keyId,
				envelope: REWRAP,
			})),
			vaultGrants: state.vaults.map((v) => ({
				vaultId: v.id,
				keyVersion: v.keyVersion,
				envelope: REWRAP,
			})),
		}
	);
	expect(rotated.statusCode).toBe(204);
	expect(await vaultRow(later)).toMatchObject({
		keyStale: true,
		exposedAt: expect.any(Date),
	});
	expect(await vaultRow(vaultId)).toMatchObject({
		keyStale: true,
		exposedAt: null,
	});
	// The rotated key takes grants again.
	const third = (await createOrgVault(owner, orgId)).json<{ id: string }>()
		.id;
	expect((await shareWith(owner, third, { teamId }, 'read')).statusCode).toBe(
		201
	);
});
