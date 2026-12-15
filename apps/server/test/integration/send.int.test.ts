import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import prisma from '../../src/database';
import { BlobNotFoundError, getBlobStore } from '../../src/lib/storage';
import { sweepAttachments } from '../../src/services/AttachmentService';
import { expireRequests } from '../../src/services/SendRequestService';
import { expireSends } from '../../src/services/SendService';
import {
	getStorageUsage,
	setStorageLimits,
	STORAGE_LIMITS,
} from '../../src/services/StorageService';
import {
	SEALED,
	WRAP,
	type Who,
	account,
	api,
	resetDatabase,
	uuid7,
} from '../helpers/org';
import { call } from '../helpers/app';

/// Send and Reverse Send on the server (phase 6, task 5): the signed-in
/// routes, the public routes with their single `404 SN-GONE`, the atomic
/// view and submission counters, quota, expiry and the sweep.

const MiB = 1024 * 1024;
const DAY = 86_400_000;
const PROOF = Buffer.alloc(32, 9);
const SALT = Buffer.alloc(16, 5).toString('base64');

type Response = Awaited<ReturnType<typeof call>>;
const codeOf = (response: Response) => [
	response.statusCode,
	response.json<{ code?: string }>().code,
];
const file = (size: number, fill = 7) => Buffer.alloc(size, fill);
const inDays = (days: number) =>
	new Date(Date.now() + days * DAY).toISOString();

let addresses = 0;
const fresh = () =>
	`10.66.${Math.floor(addresses / 250)}.${(addresses++ % 250) + 1}`;

/// A call without a session, from a new address unless `from` is given.
const anon = (
	method: 'GET' | 'POST' | 'PUT',
	url: string,
	options: {
		payload?: unknown;
		headers?: Record<string, string>;
		from?: string;
	} = {}
) =>
	call(method, url, {
		remoteAddress: options.from ?? fresh(),
		payload: options.payload,
		headers: options.headers,
	});

const putSend = (
	who: Who,
	id: string,
	body: Buffer | Readable,
	headers: Record<string, string> = {}
) =>
	api('PUT', `/api/v1/sends/${id}`, who, body, {
		'content-type': 'application/octet-stream',
		'x-wirevault-send-kind': 'file',
		'x-wirevault-send-meta': SEALED,
		'x-wirevault-send-expires-at': inDays(7),
		...headers,
	});

async function createSend(
	who: Who,
	size = 1000,
	headers: Record<string, string> = {}
) {
	const id = randomUUID();
	const response = await putSend(who, id, file(size), headers);
	expect(response.statusCode).toBe(201);
	return id;
}

const passwordHeaders = {
	'x-wirevault-send-kdf-salt': SALT,
	'x-wirevault-send-kdf-params': '65536,3,1',
	'x-wirevault-send-proof': PROOF.toString('base64'),
};

const info = (id: string, from?: string) =>
	anon('GET', `/api/v1/public/send/${id}/info`, { from });
const open = (id: string, payload: object = {}, from?: string) =>
	anon('POST', `/api/v1/public/send/${id}/open`, { payload, from });
const content = (id: string, token: string, from?: string) =>
	anon('GET', `/api/v1/public/send/${id}/content?token=${token}`, { from });

/// Opens and downloads `id`; the body.
async function fetchSend(id: string, payload: object = {}) {
	const opened = await open(id, payload);
	expect(opened.statusCode).toBe(200);
	const got = await content(id, opened.json<{ token: string }>().token);
	expect(got.statusCode).toBe(200);
	return got.rawPayload;
}

const blobOf = async (id: string) =>
	(await prisma.send.findUniqueOrThrow({ where: { id } })).blobId;
const blobGone = (blobId: string) =>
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
const usage = (who: Who) =>
	getStorageUsage('send', { type: 'user', id: who.id });
/// The Send is deleted once the download that used its last view ended.
const sendGone = (id: string) =>
	vi.waitFor(async () => {
		expect(await prisma.send.count({ where: { id } })).toBe(0);
	});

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

const HASH = Buffer.alloc(32, 3).toString('base64');

async function createRequest(
	who: Who,
	vaultId: string,
	extra: Record<string, unknown> = {}
) {
	const id = randomUUID();
	const response = await api('POST', '/api/v1/send-requests', who, {
		id,
		vaultId,
		privateKey: SEALED,
		publicKeyHash: HASH,
		expiresAt: inDays(7),
		...extra,
	});
	expect(response.statusCode).toBe(201);
	return id;
}

const submitTo = (
	requestId: string,
	body: Buffer | Readable,
	headers: Record<string, string> = {},
	submissionId: string = randomUUID(),
	from?: string
) =>
	anon(
		'PUT',
		`/api/v1/public/request/${requestId}/submissions/${submissionId}`,
		{
			payload: body,
			headers: {
				'content-type': 'application/octet-stream',
				'x-wirevault-submission-key': WRAP,
				'x-wirevault-submission-meta': SEALED,
				...headers,
			},
			from,
		}
	);

/// Status, body and headers of a response, without those that differ by
/// time or by the rate-limit counter.
const shape = (response: Response) => ({
	status: response.statusCode,
	body: response.body,
	headers: Object.fromEntries(
		Object.entries(response.headers).filter(
			([name]) =>
				name !== 'date' &&
				!name.startsWith('x-ratelimit-') &&
				name !== 'retry-after'
		)
	),
});

beforeEach(async () => {
	await resetDatabase();
	await prisma.sendToken.deleteMany();
	await prisma.storageUsage.deleteMany();
	await prisma.instanceSetting.deleteMany({
		where: { key: { contains: '-bytes' } },
	});
});

afterEach(async () => {
	vi.restoreAllMocks();
	// Limits set by a test must not reach the next test file.
	await prisma.instanceSetting.deleteMany({
		where: { key: { contains: '-bytes' } },
	});
});

test('create, list, open and download a Send; it goes with its last view; the audit has no meta, proof or key', async () => {
	const owner = await account('owner');
	const id = randomUUID();
	const data = file(5000, 3);
	const created = await putSend(owner, id, data, {
		'x-wirevault-send-max-views': '1',
		'x-wirevault-send-kind': 'text',
	});
	expect(created.statusCode).toBe(201);
	expect(created.json()).toMatchObject({
		id,
		kind: 'text',
		size: 5000,
		meta: SEALED,
		password: false,
		maxViews: 1,
		views: 0,
		hideSender: false,
	});
	expect(await usage(owner)).toBe(5000);
	const listed = await api('GET', '/api/v1/sends', owner);
	expect(listed.json()).toEqual([created.json()]);

	const described = await info(id);
	expect(described.statusCode).toBe(200);
	expect(described.headers['cache-control']).toBe('no-store');
	expect(described.headers['referrer-policy']).toBe('no-referrer');
	expect(described.json()).toMatchObject({
		kind: 'text',
		size: 5000,
		password: false,
		kdfSalt: null,
		kdfParams: null,
	});
	// Info counts no view.
	expect((await prisma.send.findUniqueOrThrow({ where: { id } })).views).toBe(
		0
	);

	const opened = await open(id);
	expect(opened.statusCode).toBe(200);
	expect(opened.json()).toMatchObject({
		kind: 'text',
		size: 5000,
		meta: SEALED,
		sender: 'owner@example.com',
	});
	const blobId = await blobOf(id);
	const got = await content(id, opened.json<{ token: string }>().token);
	expect(got.statusCode).toBe(200);
	expect(got.headers['content-type']).toBe('application/octet-stream');
	expect(got.headers['cache-control']).toBe('no-store');
	expect(got.rawPayload.equals(data)).toBe(true);
	await sendGone(id);
	await blobGone(blobId);
	expect(await usage(owner)).toBe(0);
	expect(codeOf(await info(id))).toEqual([404, 'SN-GONE']);

	const events = await prisma.auditEvent.findMany({
		where: { action: { startsWith: 'send.' } },
		orderBy: { createdAt: 'asc' },
	});
	expect(events.map((e) => [e.action, e.targetId])).toEqual([
		['send.create', id],
		['send.open', id],
	]);
	expect(JSON.stringify(events)).not.toContain(SEALED);
});

test('hide sender, delete by the owner releases quota and file; another account cannot delete it', async () => {
	const owner = await account('owner');
	const other = await account('other');
	const id = await createSend(owner, 2000, {
		'x-wirevault-send-hide-sender': 'true',
	});
	const opened = await open(id);
	expect(opened.json<{ sender: unknown }>().sender).toBeNull();
	const blobId = await blobOf(id);
	expect(codeOf(await api('DELETE', `/api/v1/sends/${id}`, other))).toEqual([
		404,
		'SN-GONE',
	]);
	expect((await api('DELETE', `/api/v1/sends/${id}`, owner)).statusCode).toBe(
		204
	);
	await blobGone(blobId);
	expect(await usage(owner)).toBe(0);
	expect(codeOf(await info(id))).toEqual([404, 'SN-GONE']);
	expect(
		await prisma.auditEvent.count({ where: { action: 'send.delete' } })
	).toBe(1);
});

test('concurrent opens at the last allowed views: exactly maxViews succeed, then record and file are gone', async () => {
	const owner = await account('owner');
	const id = await createSend(owner, 3000, {
		'x-wirevault-send-max-views': '3',
	});
	// One view used already: two left for ten concurrent opens.
	await fetchSend(id);
	const blobId = await blobOf(id);
	const results = await Promise.all(
		Array.from({ length: 10 }, () => open(id))
	);
	const ok = results.filter((r) => r.statusCode === 200);
	expect(ok).toHaveLength(2);
	for (const r of results.filter((r) => r.statusCode !== 200)) {
		expect(codeOf(r)).toEqual([404, 'SN-GONE']);
	}
	expect((await prisma.send.findUniqueOrThrow({ where: { id } })).views).toBe(
		3
	);
	// Used up, but the record waits for the open downloads.
	expect(codeOf(await info(id))).toEqual([404, 'SN-GONE']);
	const [first, second] = ok.map((r) => r.json<{ token: string }>().token);
	expect((await content(id, first)).statusCode).toBe(200);
	expect(await prisma.send.count({ where: { id } })).toBe(1);
	expect((await content(id, second)).statusCode).toBe(200);
	await sendGone(id);
	await blobGone(blobId);
	expect(await usage(owner)).toBe(0);
});

test('an expired Send is SN-GONE and the timer deletes it with its file', async () => {
	const owner = await account('owner');
	const id = await createSend(owner);
	const blobId = await blobOf(id);
	await prisma.send.update({
		where: { id },
		data: { expiresAt: new Date(Date.now() - 1000) },
	});
	expect(codeOf(await info(id))).toEqual([404, 'SN-GONE']);
	expect(codeOf(await open(id))).toEqual([404, 'SN-GONE']);
	await expireSends();
	expect(await prisma.send.count()).toBe(0);
	await blobGone(blobId);
	expect(await usage(owner)).toBe(0);
});

test('expiry while a token is out waits for it; an unused token stops holding when it expires', async () => {
	const owner = await account('owner');
	const id = await createSend(owner);
	const opened = await open(id);
	const token = opened.json<{ token: string }>().token;
	await prisma.send.update({
		where: { id },
		data: { expiresAt: new Date(Date.now() - 1000) },
	});
	await expireSends();
	expect(await prisma.send.count()).toBe(1);
	// The download still works and ends it.
	expect((await content(id, token)).statusCode).toBe(200);
	await sendGone(id);

	const later = await createSend(owner, 500, {
		'x-wirevault-send-max-views': '1',
	});
	const unused = (await open(later)).json<{ token: string }>().token;
	await prisma.sendToken.updateMany({
		data: { expiresAt: new Date(Date.now() - 1000) },
	});
	expect(codeOf(await content(later, unused))).toEqual([404, 'SN-GONE']);
	await expireSends();
	expect(await prisma.send.count()).toBe(0);
	expect(await prisma.sendToken.count()).toBe(0);
	expect(await usage(owner)).toBe(0);
});

test('the download token is one-time and only for its Send', async () => {
	const owner = await account('owner');
	const a = await createSend(owner, 1000, {
		'x-wirevault-send-max-views': '5',
	});
	const b = await createSend(owner, 1000, {
		'x-wirevault-send-max-views': '5',
	});
	const token = (await open(a)).json<{ token: string }>().token;
	expect(codeOf(await content(b, token))).toEqual([404, 'SN-GONE']);
	expect((await content(a, token)).statusCode).toBe(200);
	expect(codeOf(await content(a, token))).toEqual([404, 'SN-GONE']);
	expect(codeOf(await content(a, 'A'.repeat(43)))).toEqual([404, 'SN-GONE']);
	expect(codeOf(await content(a, ''))).toEqual([404, 'SN-GONE']);
});

test('a password Send: no proof or a wrong one is SN-GONE and counts no view; the right one opens', async () => {
	const owner = await account('owner');
	const id = await createSend(owner, 1000, {
		...passwordHeaders,
		'x-wirevault-send-max-views': '1',
	});
	const stored = await prisma.send.findUniqueOrThrow({ where: { id } });
	// The hash of the proof, never the proof.
	expect(Buffer.from(stored.proofHash!)).toEqual(
		createHash('sha256').update(PROOF).digest()
	);
	expect((await info(id)).json()).toMatchObject({
		password: true,
		kdfSalt: SALT,
		kdfParams: { m: 65536, t: 3, p: 1 },
	});
	expect(codeOf(await open(id))).toEqual([404, 'SN-GONE']);
	expect(
		codeOf(
			await open(id, { proof: Buffer.alloc(32, 1).toString('base64') })
		)
	).toEqual([404, 'SN-GONE']);
	expect(codeOf(await open(id, { proof: '!!' }))).toEqual([404, 'SN-GONE']);
	expect((await prisma.send.findUniqueOrThrow({ where: { id } })).views).toBe(
		0
	);
	await fetchSend(id, { proof: PROOF.toString('base64') });
	await sendGone(id);
	const events = await prisma.auditEvent.findMany({
		where: { action: { startsWith: 'send.' } },
	});
	expect(JSON.stringify(events)).not.toContain(PROOF.toString('base64'));
	expect(JSON.stringify(events)).not.toContain(SALT);
});

test('password headers go together and within the kdf bounds; expiry at most 30 days', async () => {
	const owner = await account('owner');
	const bad: Record<string, string>[] = [
		{ 'x-wirevault-send-proof': PROOF.toString('base64') },
		{ ...passwordHeaders, 'x-wirevault-send-kdf-params': '1024,3,1' },
		{ ...passwordHeaders, 'x-wirevault-send-proof': 'AAAA' },
		{ 'x-wirevault-send-expires-at': inDays(31) },
		{ 'x-wirevault-send-expires-at': inDays(-1) },
		{ 'x-wirevault-send-expires-at': 'tomorrow' },
		{ 'x-wirevault-send-max-views': '0' },
		{ 'x-wirevault-send-max-views': '1001' },
		{ 'x-wirevault-send-kind': 'image' },
	];
	for (const headers of bad) {
		expect(
			codeOf(await putSend(owner, randomUUID(), file(100), headers))
		).toEqual([400, 'V-IP']);
	}
	// Not a UUIDv4.
	expect(codeOf(await putSend(owner, uuid7(), file(100)))).toEqual([
		400,
		'V-IP',
	]);
	expect(await prisma.send.count()).toBe(0);
	expect(
		(
			await putSend(owner, randomUUID(), file(100), {
				'x-wirevault-send-expires-at': inDays(30),
			})
		).statusCode
	).toBe(201);
});

test('guessed, unknown and malformed ids, and every other unavailable case, give the same SN-GONE', async () => {
	const owner = await account('owner');
	const expired = await createSend(owner);
	await prisma.send.update({
		where: { id: expired },
		data: { expiresAt: new Date(Date.now() - 1000) },
	});
	const used = await createSend(owner, 1000, {
		'x-wirevault-send-max-views': '1',
	});
	const usedToken = (await open(used)).json<{ token: string }>().token;
	const locked = await createSend(owner, 1000, passwordHeaders);
	const deleted = await createSend(owner);
	await api('DELETE', `/api/v1/sends/${deleted}`, owner);
	const unknown = randomUUID();

	const gone = [
		await info(unknown),
		await info('not-an-id'),
		await info(uuid7()),
		await info(expired),
		await info(used),
		await info(deleted),
		await open(unknown),
		await open(expired),
		await open(used),
		await open(locked),
		await open(locked, { proof: Buffer.alloc(32).toString('base64') }),
		await content(unknown, usedToken),
		await content(deleted, usedToken),
		await anon('GET', `/api/v1/public/request/${unknown}/info`),
		await anon('GET', '/api/v1/public/request/x/info'),
		await submitTo(unknown, file(100)),
	];
	const first = shape(gone[0]);
	expect(first.status).toBe(404);
	expect(JSON.parse(first.body)).toEqual({ code: 'SN-GONE' });
	expect(first.headers['cache-control']).toBe('no-store');
	expect(first.headers['referrer-policy']).toBe('no-referrer');
	for (const response of gone) expect(shape(response)).toEqual(first);
	// The used-up Send is still there for its token.
	expect((await content(used, usedToken)).statusCode).toBe(200);
});

test('an oversize Content-Length is 413 before the body is read, also on the public submission', async () => {
	const owner = await account('owner');
	const requestId = await createRequest(owner, await privateVault(owner));
	await setStorageLimits({
		sendMaxFileBytes: MiB,
		sendQuotaPerAccountBytes:
			STORAGE_LIMITS.sendQuotaPerAccountBytes.default,
		attachmentMaxFileBytes: STORAGE_LIMITS.attachmentMaxFileBytes.default,
		attachmentQuotaPerOwnerBytes:
			STORAGE_LIMITS.attachmentQuotaPerOwnerBytes.default,
	});
	const putSpy = vi.spyOn(getBlobStore(), 'put');
	let read = false;
	const endless = () =>
		new Readable({
			read() {
				read = true;
			},
		});
	const limit = MiB + 40;
	for (const kind of ['text', 'file']) {
		expect(
			codeOf(
				await putSend(owner, randomUUID(), endless(), {
					'x-wirevault-send-kind': kind,
					'content-length': String(limit + 1),
				})
			)
		).toEqual([413, 'SN-SIZE']);
	}
	expect(
		codeOf(
			await submitTo(requestId, endless(), {
				'content-length': String(limit + 1),
			})
		)
	).toEqual([413, 'SN-SIZE']);
	// Unknown request: still the size first, then gone.
	expect(
		codeOf(
			await submitTo(randomUUID(), endless(), {
				'content-length': String(limit + 1),
			})
		)
	).toEqual([413, 'SN-SIZE']);
	expect(
		codeOf(
			await submitTo(requestId, endless(), {
				'transfer-encoding': 'chunked',
			})
		)
	).toEqual([411, 'V-IP']);
	expect(
		codeOf(
			await submitTo(requestId, file(10), {
				'content-type': 'application/json',
			})
		)
	).toEqual([415, 'V-IP']);
	expect(putSpy).not.toHaveBeenCalled();
	expect(read).toBe(false);
	// A text is one block, whatever the file limit.
	await setStorageLimits({
		sendMaxFileBytes: 2 * MiB,
		sendQuotaPerAccountBytes:
			STORAGE_LIMITS.sendQuotaPerAccountBytes.default,
		attachmentMaxFileBytes: STORAGE_LIMITS.attachmentMaxFileBytes.default,
		attachmentQuotaPerOwnerBytes:
			STORAGE_LIMITS.attachmentQuotaPerOwnerBytes.default,
	});
	expect(
		codeOf(
			await putSend(owner, randomUUID(), file(limit + 1), {
				'x-wirevault-send-kind': 'text',
			})
		)
	).toEqual([413, 'SN-SIZE']);
	expect((await putSend(owner, randomUUID(), file(limit))).statusCode).toBe(
		201
	);
});

test('the same upload again is 200 and charges nothing; another one under the id is 409 SN-EX', async () => {
	const owner = await account('owner');
	const other = await account('other');
	const id = randomUUID();
	const expires = inDays(3);
	const headers = { 'x-wirevault-send-expires-at': expires };
	expect((await putSend(owner, id, file(800), headers)).statusCode).toBe(201);
	const again = await putSend(owner, id, file(800), headers);
	expect(again.statusCode).toBe(200);
	expect(await usage(owner)).toBe(800);
	expect(await prisma.send.count()).toBe(1);
	expect(codeOf(await putSend(owner, id, file(900), headers))).toEqual([
		409,
		'SN-EX',
	]);
	expect(codeOf(await putSend(other, id, file(800), headers))).toEqual([
		409,
		'SN-EX',
	]);
});

test('quota per account: Sends and submissions count against the account; SN-QUOTA leaves no file; another account is not affected', async () => {
	const owner = await account('owner');
	const other = await account('other');
	await setStorageLimits({
		sendMaxFileBytes: STORAGE_LIMITS.sendMaxFileBytes.default,
		sendQuotaPerAccountBytes: MiB,
		attachmentMaxFileBytes: STORAGE_LIMITS.attachmentMaxFileBytes.default,
		attachmentQuotaPerOwnerBytes:
			STORAGE_LIMITS.attachmentQuotaPerOwnerBytes.default,
	});
	await createSend(owner, 600_000);
	const requestId = await createRequest(owner, await privateVault(owner), {
		maxSubmissions: 5,
	});
	expect(codeOf(await putSend(owner, randomUUID(), file(600_000)))).toEqual([
		409,
		'SN-QUOTA',
	]);
	expect(codeOf(await submitTo(requestId, file(600_000)))).toEqual([
		409,
		'SN-QUOTA',
	]);
	expect((await submitTo(requestId, file(400_000))).statusCode).toBe(201);
	expect(await usage(owner)).toBe(1_000_000);
	await createSend(other, 600_000);
	expect(await usage(other)).toBe(600_000);
	// Concurrent: at most what fits, and the refused uploads leave no file.
	await prisma.send.deleteMany({ where: { ownerId: other.id } });
	await prisma.storageUsage.deleteMany({ where: { ownerId: other.id } });
	const before = await blobCount();
	const results = await Promise.all(
		Array.from({ length: 5 }, () =>
			putSend(other, randomUUID(), file(300_000))
		)
	);
	expect(results.map((r) => r.statusCode).sort()).toEqual([
		201, 201, 201, 409, 409,
	]);
	expect(await usage(other)).toBe(900_000);
	expect(await blobCount()).toBe(before + 3);
});

test('reverse send: create, info, submit, list, download and acknowledge; the audit has no key or meta', async () => {
	const owner = await account('owner');
	const vaultId = await privateVault(owner);
	const requestId = await createRequest(owner, vaultId, {
		maxSubmissions: 2,
	});
	const described = await anon(
		'GET',
		`/api/v1/public/request/${requestId}/info`
	);
	expect(described.statusCode).toBe(200);
	expect(described.headers['cache-control']).toBe('no-store');
	expect(described.json()).toMatchObject({
		publicKeyHash: HASH,
		remaining: 2,
		maxFileBytes: STORAGE_LIMITS.sendMaxFileBytes.default,
	});
	const data = file(4000, 4);
	const submissionId = randomUUID();
	const submitted = await submitTo(requestId, data, {}, submissionId);
	expect(submitted.statusCode).toBe(201);
	expect(submitted.json()).toMatchObject({ id: submissionId, size: 4000 });
	// A retry is 200 and stores nothing twice.
	expect((await submitTo(requestId, data, {}, submissionId)).statusCode).toBe(
		200
	);
	expect(
		codeOf(await submitTo(requestId, file(50), {}, submissionId))
	).toEqual([404, 'SN-GONE']);
	expect(await usage(owner)).toBe(4000);

	const requests = await api('GET', '/api/v1/send-requests', owner);
	expect(requests.json()).toEqual([
		expect.objectContaining({
			id: requestId,
			vaultId,
			privateKey: SEALED,
			maxSubmissions: 2,
			submissions: 1,
			pending: 1,
		}),
	]);
	const listed = await api(
		'GET',
		`/api/v1/send-requests/${requestId}/submissions`,
		owner
	);
	expect(listed.json()).toEqual([
		expect.objectContaining({
			id: submissionId,
			size: 4000,
			key: WRAP,
			meta: SEALED,
		}),
	]);
	const path = `/api/v1/send-requests/${requestId}/submissions/${submissionId}`;
	const other = await account('other');
	expect(codeOf(await api('GET', path, other))).toEqual([404, 'SN-GONE']);
	expect(codeOf(await api('DELETE', path, other))).toEqual([404, 'SN-GONE']);
	const downloaded = await api('GET', path, owner);
	expect(downloaded.statusCode).toBe(200);
	expect(downloaded.rawPayload.equals(data)).toBe(true);
	const blobId = (
		await prisma.sendSubmission.findUniqueOrThrow({
			where: { id: submissionId },
		})
	).blobId;
	expect((await api('DELETE', path, owner)).statusCode).toBe(204);
	await blobGone(blobId);
	expect(await usage(owner)).toBe(0);
	expect(codeOf(await api('DELETE', path, owner))).toEqual([404, 'SN-GONE']);
	// The counter stays: one submission left.
	expect(
		(await anon('GET', `/api/v1/public/request/${requestId}/info`)).json()
	).toMatchObject({ remaining: 1 });

	const events = await prisma.auditEvent.findMany({
		where: { action: { startsWith: 'send.' } },
		orderBy: { createdAt: 'asc' },
	});
	expect(events.map((e) => e.action)).toEqual([
		'send.request.create',
		'send.request.submit',
		'send.request.ack',
	]);
	expect(JSON.stringify(events)).not.toContain(SEALED);
	expect(JSON.stringify(events)).not.toContain(WRAP);

	expect(
		(await api('DELETE', `/api/v1/send-requests/${requestId}`, owner))
			.statusCode
	).toBe(204);
	expect(await prisma.sendRequest.count()).toBe(0);
});

test('maxSubmissions holds under concurrency', async () => {
	const owner = await account('owner');
	const requestId = await createRequest(owner, await privateVault(owner), {
		maxSubmissions: 3,
	});
	const results = await Promise.all(
		Array.from({ length: 8 }, () => submitTo(requestId, file(500)))
	);
	expect(results.map((r) => r.statusCode).sort()).toEqual([
		201, 201, 201, 404, 404, 404, 404, 404,
	]);
	expect(await prisma.sendSubmission.count()).toBe(3);
	expect(
		(
			await prisma.sendRequest.findUniqueOrThrow({
				where: { id: requestId },
			})
		).submissions
	).toBe(3);
	expect(await usage(owner)).toBe(1500);
	expect(
		codeOf(await anon('GET', `/api/v1/public/request/${requestId}/info`))
	).toEqual([404, 'SN-GONE']);
});

test('requests need write on the target vault, at creation, intake and download', async () => {
	const owner = await account('owner');
	const other = await account('other');
	const vaultId = await privateVault(owner);
	const refused = await api('POST', '/api/v1/send-requests', other, {
		id: randomUUID(),
		vaultId,
		privateKey: SEALED,
		publicKeyHash: HASH,
		expiresAt: inDays(1),
	});
	expect(codeOf(refused)).toEqual([404, 'VA-NF']);
	const tooLong = await api('POST', '/api/v1/send-requests', owner, {
		id: randomUUID(),
		vaultId,
		privateKey: SEALED,
		publicKeyHash: HASH,
		expiresAt: inDays(31),
	});
	expect(codeOf(tooLong)).toEqual([400, 'V-IP']);
	const tooMany = await api('POST', '/api/v1/send-requests', owner, {
		id: randomUUID(),
		vaultId,
		privateKey: SEALED,
		publicKeyHash: HASH,
		expiresAt: inDays(1),
		maxSubmissions: 21,
	});
	expect(codeOf(tooMany)).toEqual([400, 'V-IP']);

	const requestId = await createRequest(owner, vaultId, {
		maxSubmissions: 3,
	});
	const submissionId = randomUUID();
	expect(
		(await submitTo(requestId, file(100), {}, submissionId)).statusCode
	).toBe(201);
	// The owner loses the vault.
	await prisma.vaultGrant.deleteMany({ where: { vaultId } });
	expect(
		codeOf(await anon('GET', `/api/v1/public/request/${requestId}/info`))
	).toEqual([404, 'SN-GONE']);
	expect(codeOf(await submitTo(requestId, file(100)))).toEqual([
		404,
		'SN-GONE',
	]);
	expect(
		codeOf(
			await api(
				'GET',
				`/api/v1/send-requests/${requestId}/submissions/${submissionId}`,
				owner
			)
		)
	).toEqual([404, 'VA-NF']);
	expect(
		codeOf(
			await api(
				'GET',
				`/api/v1/send-requests/${requestId}/submissions`,
				owner
			)
		)
	).toEqual([404, 'VA-NF']);
});

test('a retry racing its own upload for the last free slot is 200; another upload under a taken id is the public SN-GONE', async () => {
	const owner = await account('owner');
	const vaultId = await privateVault(owner);
	for (let round = 0; round < 3; round++) {
		const requestId = await createRequest(owner, vaultId);
		const submissionId = randomUUID();
		const data = file(600, round);
		const results = await Promise.all([
			submitTo(requestId, data, {}, submissionId),
			submitTo(requestId, data, {}, submissionId),
		]);
		expect(results.map((r) => r.statusCode).sort()).toEqual([200, 201]);
		expect(results[0].json()).toEqual(results[1].json());
		expect(
			await prisma.sendSubmission.count({ where: { requestId } })
		).toBe(1);
	}
	expect(await usage(owner)).toBe(3 * 600);

	// The same id with another body, or under another request.
	const requestId = await createRequest(owner, vaultId, {
		maxSubmissions: 5,
	});
	const submissionId = randomUUID();
	expect(
		(await submitTo(requestId, file(100), {}, submissionId)).statusCode
	).toBe(201);
	const otherRequest = await createRequest(owner, vaultId, {
		maxSubmissions: 5,
	});
	const unknown = await anon(
		'GET',
		`/api/v1/public/request/${randomUUID()}/info`
	);
	for (const response of [
		await submitTo(requestId, file(101), {}, submissionId),
		await submitTo(
			requestId,
			file(100),
			{ 'x-wirevault-submission-meta': 'wv1.xc20p.CCCC.DDDD' },
			submissionId
		),
		await submitTo(otherRequest, file(100), {}, submissionId),
	]) {
		expect(shape(response)).toEqual(shape(unknown));
	}
	expect(await prisma.sendSubmission.count({ where: { requestId } })).toBe(1);
	expect(
		await prisma.sendSubmission.count({
			where: { requestId: otherRequest },
		})
	).toBe(0);
});

test('expired requests are SN-GONE and the timer deletes them with their submissions', async () => {
	const owner = await account('owner');
	const requestId = await createRequest(owner, await privateVault(owner), {
		maxSubmissions: 2,
	});
	expect((await submitTo(requestId, file(700))).statusCode).toBe(201);
	const blobId = (await prisma.sendSubmission.findFirstOrThrow()).blobId;
	await prisma.sendRequest.update({
		where: { id: requestId },
		data: { expiresAt: new Date(Date.now() - 1000) },
	});
	expect(
		codeOf(await anon('GET', `/api/v1/public/request/${requestId}/info`))
	).toEqual([404, 'SN-GONE']);
	expect(codeOf(await submitTo(requestId, file(100)))).toEqual([
		404,
		'SN-GONE',
	]);
	await expireRequests();
	expect(await prisma.sendRequest.count()).toBe(0);
	expect(await prisma.sendSubmission.count()).toBe(0);
	await blobGone(blobId);
	expect(await usage(owner)).toBe(0);
});

test('deleting a request deletes its submissions and their files', async () => {
	const owner = await account('owner');
	const requestId = await createRequest(owner, await privateVault(owner), {
		maxSubmissions: 2,
	});
	expect((await submitTo(requestId, file(300))).statusCode).toBe(201);
	const blobId = (await prisma.sendSubmission.findFirstOrThrow()).blobId;
	const other = await account('other');
	expect(
		codeOf(await api('DELETE', `/api/v1/send-requests/${requestId}`, other))
	).toEqual([404, 'SN-GONE']);
	expect(
		(await api('DELETE', `/api/v1/send-requests/${requestId}`, owner))
			.statusCode
	).toBe(204);
	await blobGone(blobId);
	expect(await usage(owner)).toBe(0);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'send.request.delete' },
		})
	).toBe(1);
});

test('rate limits: 30 reads and 10 writes a minute per address, 10 opens per address and Send', async () => {
	const owner = await account('owner');
	const a = await createSend(owner, 100, passwordHeaders);
	const b = await createSend(owner);
	const reader = fresh();
	for (let i = 0; i < 30; i++) {
		expect((await info(a, reader)).statusCode).toBe(200);
	}
	expect(codeOf(await info(a, reader))).toEqual([429, 'RL']);
	// Shared by all public reads.
	expect(codeOf(await open(b, {}, reader))).toEqual([429, 'RL']);

	const guesser = fresh();
	for (let i = 0; i < 10; i++) {
		expect(codeOf(await open(a, { proof: 'AAAA' }, guesser))).toEqual([
			404,
			'SN-GONE',
		]);
	}
	expect(codeOf(await open(a, { proof: 'AAAA' }, guesser))).toEqual([
		429,
		'RL',
	]);
	// Another Send from the same address is still open.
	expect((await open(b, {}, guesser)).statusCode).toBe(200);

	const requestId = await createRequest(owner, await privateVault(owner), {
		maxSubmissions: 20,
	});
	const writer = fresh();
	for (let i = 0; i < 10; i++) {
		expect(
			(await submitTo(requestId, file(50), {}, randomUUID(), writer))
				.statusCode
		).toBe(201);
	}
	expect(
		codeOf(await submitTo(requestId, file(50), {}, randomUUID(), writer))
	).toEqual([429, 'RL']);
});

test('the orphan sweep keeps Send and submission files', async () => {
	const owner = await account('owner');
	const id = await createSend(owner);
	const requestId = await createRequest(owner, await privateVault(owner));
	expect((await submitTo(requestId, file(200))).statusCode).toBe(201);
	const sendBlob = await blobOf(id);
	const submissionBlob = (await prisma.sendSubmission.findFirstOrThrow())
		.blobId;
	const orphan = await getBlobStore().put(Readable.from([file(64)]), 64);
	await sweepAttachments(new Date(Date.now() + 2 * 3_600_000));
	await blobGone(orphan.id);
	expect(await getBlobStore().size(sendBlob)).toBe(1000);
	expect(await getBlobStore().size(submissionBlob)).toBe(200);
});

test('the owner meta goes to the owner only, never to a public route', async () => {
	const owner = await account('owner');
	const OWNER_META = 'wv1.xc20p.T3duZXI.TWV0YQ';
	const id = randomUUID();
	const created = await putSend(owner, id, file(100), {
		'x-wirevault-send-owner-meta': OWNER_META,
	});
	expect(created.json()).toMatchObject({ id, ownerMeta: OWNER_META });
	const plain = await createSend(owner);
	const sends = (await api('GET', '/api/v1/sends', owner)).json<
		{ id: string; ownerMeta: string | null }[]
	>();
	expect(sends.find((s) => s.id === id)?.ownerMeta).toBe(OWNER_META);
	expect(sends.find((s) => s.id === plain)?.ownerMeta).toBeNull();
	expect(
		(
			await putSend(owner, randomUUID(), file(100), {
				'x-wirevault-send-owner-meta': 'plain title',
			})
		).statusCode
	).toBe(400);

	const vaultId = await privateVault(owner);
	const requestId = await createRequest(owner, vaultId, {
		ownerMeta: OWNER_META,
	});
	const requests = (await api('GET', '/api/v1/send-requests', owner)).json<
		{ id: string; ownerMeta: string | null }[]
	>();
	expect(requests[0]).toMatchObject({
		id: requestId,
		ownerMeta: OWNER_META,
	});
	expect(
		(
			await api('POST', '/api/v1/send-requests', owner, {
				id: randomUUID(),
				vaultId,
				privateKey: SEALED,
				ownerMeta: 'a label',
				publicKeyHash: HASH,
				expiresAt: inDays(7),
			})
		).statusCode
	).toBe(400);

	// Public: info, open and request info carry no trace of it.
	for (const r of [
		await info(id),
		await open(id),
		await anon('GET', `/api/v1/public/request/${requestId}/info`),
	]) {
		expect(r.statusCode).toBe(200);
		expect(r.body).not.toContain('ownerMeta');
		expect(r.body).not.toContain(OWNER_META);
	}
});

test('a submission may be no larger than an attachment: the request info and the upload use the smaller limit', async () => {
	const owner = await account('owner');
	const requestId = await createRequest(owner, await privateVault(owner));
	await setStorageLimits({
		sendMaxFileBytes: 4 * MiB,
		sendQuotaPerAccountBytes:
			STORAGE_LIMITS.sendQuotaPerAccountBytes.default,
		attachmentMaxFileBytes: 2 * MiB,
		attachmentQuotaPerOwnerBytes:
			STORAGE_LIMITS.attachmentQuotaPerOwnerBytes.default,
	});
	const found = await anon('GET', `/api/v1/public/request/${requestId}/info`);
	expect(found.json()).toMatchObject({ maxFileBytes: 2 * MiB });
	const putSpy = vi.spyOn(getBlobStore(), 'put');
	const tooLarge = await submitTo(requestId, Readable.from([]), {
		'content-length': String(2 * MiB + 2 * 40 + 1),
	});
	expect(codeOf(tooLarge)).toEqual([413, 'SN-SIZE']);
	expect(putSpy).not.toHaveBeenCalled();
	// A Send of the owner keeps its own, larger limit.
	await createSend(owner, 3 * MiB);
});
