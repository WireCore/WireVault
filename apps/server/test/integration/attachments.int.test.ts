import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import prisma from '../../src/database';
import { BlobNotFoundError, getBlobStore } from '../../src/lib/storage';
import {
	moveAttachmentUsage,
	recountStorage,
	sealedSize,
	sweepAttachments,
} from '../../src/services/AttachmentService';
import {
	getStorageUsage,
	setStorageLimits,
	STORAGE_LIMITS,
	type StorageOwner,
} from '../../src/services/StorageService';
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
	resetDatabase,
	setKeys,
	setMembershipKey,
	uuid7,
} from '../helpers/org';
import { call } from '../helpers/app';
import { waitForStatement } from '../helpers/locks';
import {
	createServiceAccount,
	createToken,
	newToken,
	tokenSession,
} from '../helpers/serviceAccount';

/// Attachments on items (phase 6, task 3): rights as on the item, size and
/// quota checks, rotation without rewriting files, every deletion path, the
/// orphan sweep and the sync.

const MiB = 1024 * 1024;
const RESEALED = 'wv1.xc20p.CCCC.DDDD';
const ITEM = {
	itemKey: SEALED,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: SEALED,
};
type Attached = {
	id: string;
	size: number;
	meta: string;
	itemKeyVersion: number;
	createdAt: string;
};

const codeOf = (response: {
	statusCode: number;
	json: () => { code?: string };
}) => [response.statusCode, response.json().code];

const path = (itemId: string, id: string) =>
	`/api/v1/items/${itemId}/attachments/${id}`;

const put = (
	who: Who,
	itemId: string,
	id: string,
	body: Buffer | Readable,
	headers: Record<string, string> = {}
) =>
	api('PUT', path(itemId, id), who, body, {
		'content-type': 'application/octet-stream',
		'x-wirevault-attachment-meta': SEALED,
		'x-wirevault-item-key-version': '1',
		...headers,
	});

const file = (size: number, fill = 7) => Buffer.alloc(size, fill);

async function createItem(who: Who, vaultId: string) {
	const id = uuid7();
	const response = await api('POST', `/api/v1/vaults/${vaultId}/items`, who, {
		id,
		...ITEM,
	});
	expect(response.statusCode).toBe(201);
	return id;
}

async function privateVault(who: Who) {
	const id = uuid7();
	const response = await api('POST', '/api/v1/vaults', who, {
		id,
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
	});
	expect(response.statusCode).toBe(201);
	return id;
}

/// Uploads a file of `size` bytes; its record.
async function attach(who: Who, itemId: string, size = 1000) {
	const response = await put(who, itemId, uuid7(), file(size));
	expect(response.statusCode).toBe(201);
	return response.json<Attached>();
}

const blobOf = async (id: string) =>
	(await prisma.attachment.findUniqueOrThrow({ where: { id } })).blobId;

const blobGone = async (blobId: string) =>
	expect(getBlobStore().size(blobId)).rejects.toBeInstanceOf(
		BlobNotFoundError
	);

/// Every blob in the test store, young ones included.
async function blobCount() {
	const ids: string[] = [];
	for await (const id of getBlobStore().list(new Date(Date.now() + 60_000))) {
		ids.push(id);
	}
	return ids.length;
}

const user = (who: Who): StorageOwner => ({ type: 'user', id: who.id });
const usage = (owner: StorageOwner) => getStorageUsage('attachment', owner);

const shareWith = (by: Who, vaultId: string, member: string, role: string) =>
	api('POST', `/api/v1/vaults/${vaultId}/grants`, by, {
		memberId: member,
		membershipKeyId: 1,
		role,
		keyVersion: 1,
		envelope: WRAP,
	});

beforeEach(async () => {
	await resetDatabase();
	await prisma.storageUsage.deleteMany();
	await prisma.instanceSetting.deleteMany({
		where: { key: { contains: '-bytes' } },
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

/// An org vault of the owner; bob may write, carol only read, dave is a
/// member without a grant.
async function orgSetup() {
	const owner = await account('owner');
	const bob = await account('bob');
	const carol = await account('carol');
	const dave = await account('dave');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const created = await createOrgVault(owner, orgId);
	expect(created.statusCode).toBe(201);
	const vaultId = created.json<{ id: string }>().id;
	const grants: Record<string, string> = {};
	for (const [who, role, key] of [
		[bob, 'write', 4],
		[carol, 'read', 5],
		[dave, null, 6],
	] as const) {
		const id = await join(owner, orgId, who, 'member');
		await setMembershipKey(who, orgId, pub(key));
		if (role) {
			const shared = await shareWith(owner, vaultId, id, role);
			expect(shared.statusCode).toBe(201);
			grants[who.name] = shared.json<{ id: string }>().id;
		}
	}
	const itemId = await createItem(owner, vaultId);
	return { owner, bob, carol, dave, orgId, vaultId, itemId, grants };
}

test('upload, download and delete follow the rights on the item; the audit has ids and size, never the meta', async () => {
	const { owner, bob, carol, dave, orgId, vaultId, itemId, grants } =
		await orgSetup();
	const org: StorageOwner = { type: 'org', id: orgId };
	const id = uuid7();
	const data = file(5000, 3);

	const created = await put(owner, itemId, id, data);
	expect(created.statusCode).toBe(201);
	expect(created.json()).toMatchObject({
		id,
		size: 5000,
		meta: SEALED,
		itemKeyVersion: 1,
	});
	expect(await usage(org)).toBe(5000);

	// A reader downloads, with the length; it may not change anything.
	const read = await api('GET', path(itemId, id), carol);
	expect(read.statusCode).toBe(200);
	expect(read.headers['content-length']).toBe('5000');
	expect(read.headers['content-type']).toBe('application/octet-stream');
	expect(read.rawPayload.equals(data)).toBe(true);
	expect(codeOf(await put(carol, itemId, uuid7(), file(100)))).toEqual([
		403,
		'A-NATR',
	]);
	expect(codeOf(await api('DELETE', path(itemId, id), carol))).toEqual([
		403,
		'A-NATR',
	]);

	// Without a grant it looks like any missing item, attachment or not.
	for (const target of [id, uuid7()]) {
		expect(codeOf(await api('GET', path(itemId, target), dave))).toEqual([
			404,
			'IT-NF',
		]);
	}
	expect(codeOf(await put(dave, itemId, uuid7(), file(100)))).toEqual([
		404,
		'IT-NF',
	]);
	expect(codeOf(await api('DELETE', path(itemId, id), dave))).toEqual([
		404,
		'IT-NF',
	]);
	expect(codeOf(await api('GET', path(uuid7(), id), owner))).toEqual([
		404,
		'IT-NF',
	]);
	expect(codeOf(await api('GET', path(itemId, uuid7()), owner))).toEqual([
		404,
		'AT-NF',
	]);

	// No in-place replace; a wrong key version or missing meta is refused.
	const blobs = await blobCount();
	expect(codeOf(await put(bob, itemId, id, file(100)))).toEqual([
		409,
		'AT-EX',
	]);
	expect(
		codeOf(
			await put(bob, itemId, uuid7(), file(100), {
				'x-wirevault-item-key-version': '2',
			})
		)
	).toEqual([409, 'RO-VER']);
	const noMeta = await api('PUT', path(itemId, uuid7()), bob, file(100), {
		'content-type': 'application/octet-stream',
		'x-wirevault-item-key-version': '1',
	});
	expect(codeOf(noMeta)).toEqual([400, 'V-IP']);
	expect(codeOf(await put(bob, itemId, uuid7(), file(39)))).toEqual([
		400,
		'V-IP',
	]);
	expect(await blobCount()).toBe(blobs);

	// Access ends with the grant.
	const revoked = await api(
		'DELETE',
		`/api/v1/vaults/${vaultId}/grants/${grants.carol}`,
		owner
	);
	expect(revoked.statusCode).toBe(204);
	expect(codeOf(await api('GET', path(itemId, id), carol))).toEqual([
		404,
		'IT-NF',
	]);

	// A writer deletes: record, file and usage go.
	const blobId = await blobOf(id);
	expect((await api('DELETE', path(itemId, id), bob)).statusCode).toBe(204);
	expect(await prisma.attachment.count()).toBe(0);
	await blobGone(blobId);
	expect(await usage(org)).toBe(0);
	expect(codeOf(await api('DELETE', path(itemId, id), bob))).toEqual([
		404,
		'AT-NF',
	]);

	const events = await prisma.auditEvent.findMany({
		where: { action: { startsWith: 'item.attachment.' } },
		orderBy: { createdAt: 'asc' },
	});
	expect(events.map((e) => [e.action, e.orgId, e.targetId, e.data])).toEqual([
		[
			'item.attachment.create',
			orgId,
			itemId,
			{ itemId, attachmentId: id, size: 5000 },
		],
		[
			'item.attachment.delete',
			orgId,
			itemId,
			{ itemId, attachmentId: id, size: 5000 },
		],
	]);
	expect(JSON.stringify(events)).not.toContain(SEALED);
});

test('Content-Length: over the limit is 413 before the body is read, without one 411; exactly the limit fits', async () => {
	const owner = await account('owner');
	const itemId = await createItem(owner, await privateVault(owner));
	await setStorageLimits({
		sendMaxFileBytes: STORAGE_LIMITS.sendMaxFileBytes.default,
		sendQuotaPerAccountBytes:
			STORAGE_LIMITS.sendQuotaPerAccountBytes.default,
		attachmentMaxFileBytes: MiB,
		attachmentQuotaPerOwnerBytes:
			STORAGE_LIMITS.attachmentQuotaPerOwnerBytes.default,
	});
	const limit = sealedSize(MiB);
	expect(limit).toBe(MiB + 40);
	const putSpy = vi.spyOn(getBlobStore(), 'put');
	let read = false;
	// A body that never ends: answering at all shows it was not read.
	const endless = () =>
		new Readable({
			read() {
				read = true;
			},
		});

	const tooLarge = await put(owner, itemId, uuid7(), endless(), {
		'content-length': String(limit + 1),
	});
	expect(codeOf(tooLarge)).toEqual([413, 'SN-SIZE']);
	const unknown = await put(owner, itemId, uuid7(), endless(), {
		'transfer-encoding': 'chunked',
	});
	expect(codeOf(unknown)).toEqual([411, 'V-IP']);
	expect(putSpy).not.toHaveBeenCalled();
	expect(read).toBe(false);

	const exact = await put(owner, itemId, uuid7(), file(limit));
	expect(exact.statusCode).toBe(201);
	expect(exact.json<Attached>().size).toBe(limit);
	expect(await usage(user(owner))).toBe(limit);
});

test('quota: 409 SN-QUOTA leaves no file; concurrent uploads never pass it together', async () => {
	const owner = await account('owner');
	const itemId = await createItem(owner, await privateVault(owner));
	await setStorageLimits({
		sendMaxFileBytes: STORAGE_LIMITS.sendMaxFileBytes.default,
		sendQuotaPerAccountBytes:
			STORAGE_LIMITS.sendQuotaPerAccountBytes.default,
		attachmentMaxFileBytes: MiB,
		attachmentQuotaPerOwnerBytes: MiB,
	});
	const first = await attach(owner, itemId, 600_000);
	const blobs = await blobCount();
	expect(codeOf(await put(owner, itemId, uuid7(), file(600_000)))).toEqual([
		409,
		'SN-QUOTA',
	]);
	expect(await blobCount()).toBe(blobs);
	expect(await usage(user(owner))).toBe(600_000);

	expect(
		(await api('DELETE', path(itemId, first.id), owner)).statusCode
	).toBe(204);
	expect(await usage(user(owner))).toBe(0);
	// All pass the early check at usage 0; the charge lets 3 of 5 through.
	const results = await Promise.all(
		Array.from({ length: 5 }, () =>
			put(owner, itemId, uuid7(), file(300_000))
		)
	);
	expect(results.map((r) => r.statusCode).sort()).toEqual([
		201, 201, 201, 409, 409,
	]);
	for (const r of results.filter((r) => r.statusCode === 409)) {
		expect(r.json<{ code: string }>().code).toBe('SN-QUOTA');
	}
	expect(await usage(user(owner))).toBe(900_000);
	expect(await prisma.attachment.count()).toBe(3);
	// The refused uploads' files are gone.
	expect(await blobCount()).toBe(blobs - 1 + 3);
});

test('a deadlock with a concurrent transaction runs the upload once more', async () => {
	const owner = await account('owner');
	const itemId = await createItem(owner, await privateVault(owner));
	// The owner's usage row exists from now on.
	await attach(owner, itemId);

	let uploaded: ReturnType<typeof put> | undefined;
	await prisma.$transaction(
		async (tx) => {
			// More rows written than the upload has: InnoDB rolls the
			// upload back, not this one.
			await tx.auditEvent.createMany({
				data: Array.from({ length: 50 }, () => ({ action: 'test' })),
			});
			await tx.$queryRaw`SELECT bytes FROM StorageUsage WHERE kind = 'attachment' AND ownerType = 'user' AND ownerId = ${owner.id} FOR UPDATE`;
			// The upload's charge waits on the usage row, holding the item
			// row ...
			uploaded = put(owner, itemId, uuid7(), file(1000));
			await waitForStatement(
				tx,
				'INSERT INTO `StorageUsage`%ON DUPLICATE KEY UPDATE'
			);
			// ... which this takes now: a deadlock. It gets the row only once
			// the upload's transaction is rolled back.
			await tx.$queryRaw`SELECT id FROM Item WHERE id = ${itemId} FOR UPDATE`;
		},
		{ timeout: 20_000 }
	);

	expect((await uploaded!).statusCode).toBe(201);
	expect(await prisma.attachment.count()).toBe(2);
	expect(await usage(user(owner))).toBe(2000);
});

test('at most 100 attachments per item (409 AT-LIM)', async () => {
	const owner = await account('owner');
	const itemId = await createItem(owner, await privateVault(owner));
	const blob = await getBlobStore().put(Readable.from([file(40)]), 40);
	await prisma.attachment.createMany({
		data: Array.from({ length: 100 }, (_, i) => ({
			id: uuid7(),
			itemId,
			blobId: i === 0 ? blob.id : crypto.randomUUID(),
			size: 40,
			meta: SEALED,
			itemKeyVersion: 1,
		})),
	});
	const blobs = await blobCount();
	// Refused before the body is read.
	const putSpy = vi.spyOn(getBlobStore(), 'put');
	expect(codeOf(await put(owner, itemId, uuid7(), file(40)))).toEqual([
		409,
		'AT-LIM',
	]);
	expect(putSpy).not.toHaveBeenCalled();
	expect(await blobCount()).toBe(blobs);
});

test('items of a data vault take no attachments (403 DV-OP)', async () => {
	const owner = await account('owner');
	const own = uuid7();
	const created = await api('POST', '/api/v1/vaults', owner, {
		id: own,
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
		data: true,
	});
	expect(created.statusCode).toBe(201);
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const orgData = uuid7();
	await prisma.vault.create({
		data: {
			id: orgData,
			ownerOrgId: orgId,
			name: SEALED,
			keyVersion: 1,
			dataFor: orgId,
		},
	});
	await prisma.vaultGrant.create({
		data: {
			vaultId: orgData,
			granteeType: 'member',
			granteeId: await memberId(orgId, owner),
			role: 'manage',
			keyVersion: 1,
			envelope: WRAP,
		},
	});
	const putSpy = vi.spyOn(getBlobStore(), 'put');
	for (const vaultId of [own, orgData]) {
		const itemId = await createItem(owner, vaultId);
		expect(codeOf(await put(owner, itemId, uuid7(), file(100)))).toEqual([
			403,
			'DV-OP',
		]);
	}
	expect(putSpy).not.toHaveBeenCalled();
	expect(await prisma.attachment.count()).toBe(0);
});

test('another content type is 415 V-IP before the session and the body', async () => {
	const owner = await account('owner');
	const itemId = await createItem(owner, await privateVault(owner));
	const putSpy = vi.spyOn(getBlobStore(), 'put');
	const json = await put(owner, itemId, uuid7(), file(100), {
		'content-type': 'application/json',
	});
	expect(codeOf(json)).toEqual([415, 'V-IP']);
	const signedOut = await call('PUT', path(itemId, uuid7()), {
		payload: '{"a":1}',
		headers: { 'content-type': 'application/json' },
	});
	expect(codeOf(signedOut)).toEqual([415, 'V-IP']);
	expect(putSpy).not.toHaveBeenCalled();
});

test('the same upload again answers 200 with the stored record and charges nothing; another one under the id is 409 AT-EX', async () => {
	const owner = await account('owner');
	const itemId = await createItem(owner, await privateVault(owner));
	const id = uuid7();
	const first = await put(owner, itemId, id, file(1000));
	expect(first.statusCode).toBe(201);
	const blobs = await blobCount();
	const again = await put(owner, itemId, id, file(1000));
	expect(again.statusCode).toBe(200);
	expect(again.json()).toEqual(first.json());
	expect(await usage(user(owner))).toBe(1000);
	expect(await blobCount()).toBe(blobs);
	const other = await createItem(owner, await privateVault(owner));
	for (const response of [
		await put(owner, itemId, id, file(1001)),
		await put(owner, itemId, id, file(1000), {
			'x-wirevault-attachment-meta': RESEALED,
		}),
		await put(owner, other, id, file(1000)),
	]) {
		expect(codeOf(response)).toEqual([409, 'AT-EX']);
	}
	expect(await usage(user(owner))).toBe(1000);
	expect(await blobCount()).toBe(blobs);
});

test('an attachment is only reachable through its own item', async () => {
	const owner = await account('owner');
	const vaultId = await privateVault(owner);
	const a = await createItem(owner, vaultId);
	const b = await createItem(owner, vaultId);
	const attached = await attach(owner, a, 1000);
	for (const method of ['GET', 'DELETE'] as const) {
		expect(codeOf(await api(method, path(b, attached.id), owner))).toEqual([
			404,
			'AT-NF',
		]);
	}
	expect(await prisma.attachment.count({ where: { itemId: a } })).toBe(1);
	expect((await api('GET', path(a, attached.id), owner)).statusCode).toBe(
		200
	);
});

test('an automation account downloads through a read grant, and never uploads or deletes', async () => {
	const { owner, orgId, vaultId, itemId } = await orgSetup();
	const attached = await attach(owner, itemId, 1000);
	const created = await createServiceAccount(owner, orgId);
	const token = newToken();
	expect(
		(await createToken(owner, orgId, created.id, token.body)).statusCode
	).toBe(201);
	const opened = await tokenSession(token.signIn);
	expect(opened.statusCode).toBe(201);
	const bearer = {
		authorization: `Bearer ${opened.json<{ token: string }>().token}`,
	};
	const as = (
		method: 'GET' | 'PUT' | 'DELETE',
		url: string,
		payload?: Buffer
	) =>
		call(method, url, {
			payload,
			headers: {
				...bearer,
				...(payload && {
					'content-type': 'application/octet-stream',
					'x-wirevault-attachment-meta': SEALED,
					'x-wirevault-item-key-version': '1',
				}),
			},
		});

	// No grant yet: like any missing item.
	expect(codeOf(await as('GET', path(itemId, attached.id)))).toEqual([
		404,
		'IT-NF',
	]);
	expect(
		(await shareWith(owner, vaultId, created.memberId, 'read')).statusCode
	).toBe(201);
	const read = await as('GET', path(itemId, attached.id));
	expect(read.statusCode).toBe(200);
	expect(read.rawPayload.equals(file(1000))).toBe(true);
	expect(codeOf(await as('PUT', path(itemId, uuid7()), file(100)))).toEqual([
		403,
		'SA-RO',
	]);
	expect(codeOf(await as('DELETE', path(itemId, attached.id)))).toEqual([
		403,
		'SA-RO',
	]);
	expect(await prisma.attachment.count()).toBe(1);
});

type Recipient = {
	granteeType: string;
	granteeId: string;
	role: string;
	keyId: number;
};

async function startRotation(who: Who, vaultId: string) {
	const info = await api('GET', `/api/v1/vaults/${vaultId}/rotation`, who);
	expect(info.statusCode).toBe(200);
	const response = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation`,
		who,
		{
			fromVersion: 1,
			toVersion: 2,
			name: RESEALED,
			link: RESEALED,
			grants: info
				.json<{ recipients: Recipient[] }>()
				.recipients.map((r) => ({
					granteeType: r.granteeType,
					granteeId: r.granteeId,
					role: r.role,
					keyId: r.keyId,
					envelope: 'wv1.x25519-xc20p.AAAA.BBBB.DDDD',
				})),
		}
	);
	expect(response.statusCode).toBe(204);
}

test('rotation re-seals the metadata of every attachment and never touches the files; one left out is 409 RO-ATT', async () => {
	const { owner, bob, vaultId, itemId } = await orgSetup();
	const a = await attach(owner, itemId, 3000);
	const b = await attach(bob, itemId, 4000);
	const files: Record<string, { blobId: string; hash: string }> =
		Object.fromEntries(
			await Promise.all(
				[a, b].map(async (x) => {
					const blobId = await blobOf(x.id);
					const bytes = await buffer(
						await getBlobStore().get(blobId)
					);
					return [
						x.id,
						{
							blobId,
							hash: createHash('sha256')
								.update(bytes)
								.digest('hex'),
						},
					];
				})
			)
		);
	await startRotation(owner, vaultId);
	// Not rotated yet: no upload under the old keys.
	expect(codeOf(await put(bob, itemId, uuid7(), file(100)))).toEqual([
		409,
		'RO-VER',
	]);

	const page = await api(
		'GET',
		`/api/v1/vaults/${vaultId}/rotation/items`,
		bob
	);
	expect(page.statusCode).toBe(200);
	const [pending] = page.json<{
		items: {
			attachments: { id: string; meta: string; itemKeyVersion: number }[];
		}[];
	}>().items;
	expect(pending.attachments).toEqual([
		{ id: a.id, meta: SEALED, itemKeyVersion: 1 },
		{ id: b.id, meta: SEALED, itemKeyVersion: 1 },
	]);

	const entry = (attachments?: unknown[]) => ({
		id: itemId,
		revision: 1,
		itemKey: RESEALED,
		itemKeyVersion: 2,
		vaultKeyVersion: 2,
		data: RESEALED,
		history: [],
		...(attachments && { attachments }),
	});
	const batch = (attachments?: unknown[]) =>
		api('POST', `/api/v1/vaults/${vaultId}/rotation/items`, bob, {
			items: [entry(attachments)],
		});
	const resealed = (id: string, itemKeyVersion = 2) => ({
		id,
		meta: RESEALED,
		itemKeyVersion,
	});
	for (const attachments of [
		undefined,
		[resealed(a.id)],
		[resealed(a.id), resealed(b.id), resealed(uuid7())],
		[resealed(a.id), resealed(a.id)],
	]) {
		const refused = await batch(attachments);
		expect(codeOf(refused)).toEqual([409, 'RO-ATT']);
		expect(refused.json()).toMatchObject({ itemId });
	}
	expect(codeOf(await batch([resealed(a.id), resealed(b.id, 1)]))).toEqual([
		400,
		'V-IP',
	]);
	const item = await prisma.item.findUniqueOrThrow({ where: { id: itemId } });
	expect([item.revision, item.itemKeyVersion]).toEqual([1, 1]);

	const done = await batch([resealed(a.id), resealed(b.id)]);
	expect(done.statusCode).toBe(200);
	expect(done.json()).toEqual({ conflicts: [], remaining: 0 });
	for (const x of [a, b]) {
		const row = await prisma.attachment.findUniqueOrThrow({
			where: { id: x.id },
		});
		expect([row.meta, row.itemKeyVersion, row.size]).toEqual([
			RESEALED,
			2,
			x.size,
		]);
		const { blobId, hash } = files[x.id];
		expect(row.blobId).toBe(blobId);
		const bytes = await buffer(await getBlobStore().get(blobId));
		expect(createHash('sha256').update(bytes).digest('hex')).toBe(hash);
	}
	// New uploads go under the new item key.
	expect(codeOf(await put(bob, itemId, uuid7(), file(100)))).toEqual([
		409,
		'RO-VER',
	]);
	expect(
		(
			await put(bob, itemId, uuid7(), file(100), {
				'x-wirevault-item-key-version': '2',
			})
		).statusCode
	).toBe(201);
});

test('trash keeps the attachments and the sync lists them; purge deletes files, records and usage', async () => {
	const owner = await account('owner');
	const vaultId = await privateVault(owner);
	const itemId = await createItem(owner, vaultId);
	const a = await attach(owner, itemId, 1000);
	const b = await attach(owner, itemId, 2000);
	const blobIds = [await blobOf(a.id), await blobOf(b.id)];
	const ifMatch = (revision: number) => ({ 'if-match': `"${revision}"` });
	const syncItem = async () => {
		const sync = await api('GET', '/api/v1/sync', owner);
		expect(sync.statusCode).toBe(200);
		return sync
			.json<{ items: { id: string; attachments: Attached[] }[] }>()
			.items.find((i) => i.id === itemId)!;
	};
	expect((await syncItem()).attachments).toEqual([a, b]);

	const trashed = await api(
		'POST',
		`/api/v1/items/${itemId}/trash`,
		owner,
		undefined,
		ifMatch(1)
	);
	expect(trashed.statusCode).toBe(200);
	expect((await syncItem()).attachments).toEqual([a, b]);
	expect((await api('GET', path(itemId, a.id), owner)).statusCode).toBe(200);
	expect(await usage(user(owner))).toBe(3000);

	const purged = await api(
		'DELETE',
		`/api/v1/items/${itemId}`,
		owner,
		undefined,
		ifMatch(2)
	);
	expect(purged.statusCode).toBe(204);
	expect(await prisma.attachment.count()).toBe(0);
	for (const blobId of blobIds) await blobGone(blobId);
	expect(await usage(user(owner))).toBe(0);
	expect((await syncItem()).attachments).toEqual([]);
	expect(codeOf(await api('GET', path(itemId, a.id), owner))).toEqual([
		404,
		'IT-NF',
	]);
});

test('deleting a private vault with its items and an org with its data vault delete the files and the usage', async () => {
	const owner = await account('owner');
	const vaultId = await privateVault(owner);
	const a = await attach(owner, await createItem(owner, vaultId), 1000);
	const b = await attach(owner, await createItem(owner, vaultId), 2000);
	const blobIds = [await blobOf(a.id), await blobOf(b.id)];
	expect(await usage(user(owner))).toBe(3000);
	const removed = await api(
		'DELETE',
		`/api/v1/vaults/${vaultId}?withItems=1`,
		owner,
		undefined,
		{ 'if-match': '"1"' }
	);
	expect(removed.statusCode).toBe(204);
	expect(await prisma.attachment.count()).toBe(0);
	for (const blobId of blobIds) await blobGone(blobId);
	expect(await usage(user(owner))).toBe(0);

	// The org's data vault is the one vault an org deletion takes along.
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const dataId = uuid7();
	await prisma.vault.create({
		data: {
			id: dataId,
			ownerOrgId: orgId,
			name: SEALED,
			keyVersion: 1,
			dataFor: orgId,
		},
	});
	await prisma.vaultGrant.create({
		data: {
			vaultId: dataId,
			granteeType: 'member',
			granteeId: await memberId(orgId, owner),
			role: 'manage',
			keyVersion: 1,
			envelope: WRAP,
		},
	});
	// Seeded: the routes refuse attachments on data vaults; this is the
	// cleanup for any that exist anyway.
	const { id: blobId } = await getBlobStore().put(
		Readable.from([file(500)]),
		500
	);
	await prisma.attachment.create({
		data: {
			id: uuid7(),
			itemId: await createItem(owner, dataId),
			blobId,
			size: 500,
			meta: SEALED,
			itemKeyVersion: 1,
		},
	});
	await prisma.storageUsage.create({
		data: {
			kind: 'attachment',
			ownerType: 'org',
			ownerId: orgId,
			bytes: 500n,
		},
	});
	const deleted = await auth('organization/delete', owner, {
		organizationId: orgId,
	});
	expect(deleted.statusCode).toBe(200);
	expect(await prisma.attachment.count()).toBe(0);
	await blobGone(blobId);
	expect(
		await prisma.storageUsage.count({
			where: { ownerType: 'org', ownerId: orgId },
		})
	).toBe(0);
});

test('orphan sweep: old files without a record go, young ones stay; a record without its file stays and is counted for the admin; usage is recounted', async () => {
	const owner = await account('owner');
	const itemId = await createItem(owner, await privateVault(owner));
	const kept = await attach(owner, itemId, 1000);
	const lost = await attach(owner, itemId, 2000);
	const store = getBlobStore();
	await store.delete(await blobOf(lost.id));
	const orphan = await store.put(Readable.from([file(64)]), 64);
	await prisma.storageUsage.updateMany({ data: { bytes: 12_345n } });
	const sweepState = async () => {
		const response = await api('GET', '/api/v1/admin/storage/sweep', owner);
		expect(response.statusCode).toBe(200);
		return response.json<{ at: string | null; missingFiles: number }>();
	};
	await prisma.instanceSetting.deleteMany({
		where: { key: 'attachment-sweep' },
	});
	expect(await sweepState()).toEqual({ at: null, missingFiles: 0 });

	// Everything is younger than an hour: nothing goes, the usage is
	// recounted from the records.
	const now = new Date();
	await sweepAttachments(now);
	expect(await store.size(orphan.id)).toBe(64);
	expect(await prisma.attachment.count()).toBe(2);
	expect(await usage(user(owner))).toBe(3000);
	expect(await sweepState()).toEqual({
		at: now.toISOString(),
		missingFiles: 0,
	});

	// An hour later the orphan file goes; the record without a file stays
	// and still counts.
	const later = new Date(Date.now() + 2 * 3_600_000);
	await sweepAttachments(later);
	await blobGone(orphan.id);
	expect(await prisma.attachment.count()).toBe(2);
	expect(await store.size(await blobOf(kept.id))).toBe(1000);
	expect(await usage(user(owner))).toBe(3000);
	expect(await sweepState()).toEqual({
		at: later.toISOString(),
		missingFiles: 1,
	});
	expect((await api('GET', path(itemId, lost.id), owner)).statusCode).toBe(
		404
	);

	// Admins only.
	const bob = await account('bob');
	expect(
		codeOf(await api('GET', '/api/v1/admin/storage/sweep', bob))
	).toEqual([403, 'A-NATR']);

	// recountStorage on its own.
	await prisma.storageUsage.updateMany({ data: { bytes: 0n } });
	await recountStorage(user(owner));
	expect(await usage(user(owner))).toBe(3000);
});

test('moving an item to another owner moves its usage, or refuses with 409 SN-QUOTA', async () => {
	const owner = await account('owner');
	const itemId = await createItem(owner, await privateVault(owner));
	await attach(owner, itemId, 1000);
	await attach(owner, itemId, 2000);
	const orgId = await createOrg(owner);
	const org: StorageOwner = { type: 'org', id: orgId };

	await expect(
		prisma.$transaction((tx) =>
			moveAttachmentUsage(tx, itemId, user(owner), org, 2999)
		)
	).rejects.toMatchObject({ status: 409, code: 'SN-QUOTA' });
	expect([await usage(user(owner)), await usage(org)]).toEqual([3000, 0]);

	await prisma.$transaction((tx) =>
		moveAttachmentUsage(tx, itemId, user(owner), org, 3000)
	);
	expect([await usage(user(owner)), await usage(org)]).toEqual([0, 3000]);
	await prisma.$transaction((tx) =>
		moveAttachmentUsage(tx, itemId, org, user(owner), MiB)
	);
	expect([await usage(user(owner)), await usage(org)]).toEqual([3000, 0]);
});
