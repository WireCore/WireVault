import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { SendRequestDto } from '../lib/sendApi';

const crypto = vi.hoisted(() => ({
	openSendRequestKey: vi.fn(async () => 50),
	unwrapSubmissionKey: vi.fn<
		(key: number, envelope: string, id: string) => Promise<number>
	>(async () => 60),
	releaseKey: vi.fn(async () => {}),
	newSendLinkKey: vi.fn(async () => new Uint8Array(32).fill(251)),
	sendPasswordKey: vi.fn(async () => 70),
	sendProof: vi.fn(async () => new Uint8Array(32).fill(1)),
	sendKey: vi.fn<(linkKey: Uint8Array, pw?: number) => Promise<number>>(
		async () => 80
	),
	sealSendMeta: vi.fn(async () => 'wv1.xc20p.meta'),
	sealSendOwnerMeta: vi.fn<
		(key: number, id: string, plain: Uint8Array) => Promise<string>
	>(async () => 'wv1.xc20p.owner'),
	openSendOwnerMeta: vi.fn(),
	newKeyPair: vi.fn(async () => ({
		handle: 90,
		publicKey: new Uint8Array(32).fill(4),
	})),
	sealSendRequestKey: vi.fn(async () => 'wv1.xc20p.request'),
}));
const api = vi.hoisted(() => ({
	listSubmissions: vi.fn(),
	getSubmission: vi.fn(async () => ({ body: 'stream' })),
	ackSubmission: vi.fn(),
	putSend: vi.fn(),
	createRequest: vi.fn(),
	deleteRequest: vi.fn(),
	listSends: vi.fn(),
	listRequests: vi.fn(),
	sendLimit: vi.fn(async () => 10),
	openMeta: vi.fn(),
	joinText: (parts: Uint8Array[]) =>
		parts.map((p) => new TextDecoder().decode(p)).join(''),
}));
const openStream = vi.hoisted(() => vi.fn());
const sealStream = vi.hoisted(() => vi.fn());
type Entry = { id: string; vaultId?: string; item: Record<string, unknown> };
const items = vi.hoisted(() => ({
	items: new Map<string, Entry>(),
	attachments: new Map<string, unknown[]>(),
	pending: [] as { itemId: string }[],
	vaultKey: vi.fn(() => ({ handle: 7, version: 1 })),
	userDataKey: vi.fn(() => 9),
	create: vi.fn(async (type: string, vaultId: string) => ({
		id: 'new-item',
		vaultId,
		revision: 0,
		item: {
			type,
			title: '',
			sections: [{ id: 'main', fields: [{ id: 'notes', value: '' }] }],
		},
	})),
	save: vi.fn(),
	uploadAttachment: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/sendApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('../lib/attachmentApi', async (original) => ({
	...(await original<object>()),
	openStream,
	sealStream,
}));
vi.mock('./items', () => ({ useItemsStore: () => items }));
vi.mock('./vault', () => ({
	useVaultStore: () => ({
		withProof: <T>(action: () => Promise<T>) => action(),
	}),
}));

import { useSendsStore } from './sends';

const REQUEST: SendRequestDto = {
	id: 'req',
	vaultId: 'v1',
	privateKey: 'sealed',
	ownerMeta: null,
	expiresAt: '2027-01-01T00:00:00Z',
	maxSubmissions: 2,
	submissions: 1,
	pending: 1,
	createdAt: '2026-12-15T00:00:00Z',
};
const SUB = {
	id: 'sub-1',
	size: 60,
	key: 'wrapped',
	meta: 'meta',
	createdAt: '2026-12-15T10:00:00Z',
};
// jsdom's Blob has no `stream()`.
afterEach(() => vi.unstubAllGlobals());

const apiError = (code: string, status: number) =>
	Object.assign(new Error(code), { code, status, body: null });

beforeEach(() => {
	setActivePinia(createPinia());
	vi.clearAllMocks();
	items.items = new Map();
	items.attachments = new Map();
	items.pending = [];
	api.listSubmissions.mockResolvedValue([SUB]);
	api.listRequests.mockResolvedValue([]);
	api.openMeta.mockResolvedValue({ kind: 'text' });
	openStream.mockResolvedValue([new TextEncoder().encode('Hallo')]);
	items.save.mockImplementation(async (draft: Entry) => {
		const saved = { ...draft, revision: 1 };
		items.items.set(draft.id, saved);
		return saved;
	});
});

test('a text submission becomes a note with the submission id, then it is acknowledged', async () => {
	const sends = useSendsStore();
	sends.requests = [REQUEST];
	expect(await sends.intake(REQUEST)).toEqual({ taken: 1, failed: [] });
	// The user data key opens the request key, not the vault key.
	expect(crypto.openSendRequestKey).toHaveBeenCalledWith(9, 'sealed', 'req');
	expect(crypto.unwrapSubmissionKey).toHaveBeenCalledWith(
		50,
		'wrapped',
		'req'
	);
	expect(openStream.mock.calls[0].slice(1, 3)).toEqual([60, 'req']);
	expect(openStream.mock.calls[0][5]).toBe('send');
	const draft = items.save.mock.calls[0][0] as Entry;
	expect(items.create).toHaveBeenCalledWith('note', 'v1');
	expect(draft.item.sendSubmission).toBe('sub-1');
	expect(JSON.stringify(draft.item.sections)).toContain('Hallo');
	expect(items.uploadAttachment).not.toHaveBeenCalled();
	expect(api.ackSubmission).toHaveBeenCalledWith('req', 'sub-1');
	// The keys go, whatever happened.
	expect(crypto.releaseKey).toHaveBeenCalledWith(60);
	expect(crypto.releaseKey).toHaveBeenCalledWith(50);
	expect(sends.requests[0].pending).toBe(0);
});

test('no acknowledgement when the note cannot be made', async () => {
	items.save.mockRejectedValue(apiError('VA-NF', 404));
	const result = await useSendsStore().intake(REQUEST);
	expect(result.taken).toBe(0);
	expect(result.failed).toHaveLength(1);
	expect(result.failed[0]).toMatchObject({
		id: 'sub-1',
		createdAt: SUB.createdAt,
		error: { code: 'VA-NF' },
	});
	expect(api.ackSubmission).not.toHaveBeenCalled();
});

test('a failed acknowledgement retried makes no second note', async () => {
	api.ackSubmission.mockRejectedValueOnce(new TypeError('offline'));
	const sends = useSendsStore();
	expect((await sends.intake(REQUEST)).failed[0].error).toBeInstanceOf(
		TypeError
	);
	expect(items.save).toHaveBeenCalledTimes(1);

	// The submission is still on the server; the note is already here.
	await sends.intake(REQUEST);
	expect(items.save).toHaveBeenCalledTimes(1);
	expect(items.create).toHaveBeenCalledTimes(1);
	expect(api.ackSubmission).toHaveBeenCalledTimes(2);
});

test('a file submission becomes the note’s attachment, uploaded once', async () => {
	api.openMeta.mockResolvedValue({
		kind: 'file',
		name: 'vertrag.pdf',
		type: 'application/pdf',
	});
	openStream.mockResolvedValue([new Uint8Array([1, 2, 3])]);
	items.uploadAttachment.mockRejectedValueOnce(apiError('SN-QUOTA', 409));
	const sends = useSendsStore();
	expect((await sends.intake(REQUEST)).failed[0].error).toMatchObject({
		code: 'SN-QUOTA',
	});
	expect(api.ackSubmission).not.toHaveBeenCalled();
	const draft = items.save.mock.calls[0][0] as Entry;
	expect(draft.item.title).toBe('vertrag.pdf');

	// Retried: the note exists without its file, so only the file goes.
	items.uploadAttachment.mockImplementation(async (id: string) =>
		items.attachments.set(id, [{}])
	);
	await sends.intake(REQUEST);
	expect(items.save).toHaveBeenCalledTimes(1);
	const [itemId, blob, name] = items.uploadAttachment.mock.calls[1] as [
		string,
		Blob,
		string,
	];
	expect([itemId, name, blob.size, blob.type]).toEqual([
		'new-item',
		'vertrag.pdf',
		3,
		// A submitter's type off the allow-list is not kept.
		'application/octet-stream',
	]);
	expect(api.ackSubmission).toHaveBeenCalledTimes(1);

	// A third run finds note and file: acknowledges only.
	await sends.intake(REQUEST);
	expect(items.uploadAttachment).toHaveBeenCalledTimes(2);
});

test('a note still waiting in the offline queue is not acknowledged', async () => {
	items.save.mockImplementation(async (draft: Entry) => {
		items.items.set(draft.id, draft);
		items.pending = [{ itemId: draft.id }];
		return draft;
	});
	expect((await useSendsStore().intake(REQUEST)).failed[0].error).toEqual(
		new Error('INTAKE_PENDING')
	);
	expect(api.ackSubmission).not.toHaveBeenCalled();
});

test('a text too long for a note becomes a text attachment', async () => {
	openStream.mockResolvedValue([
		new TextEncoder().encode('x'.repeat(70_000)),
	]);
	await useSendsStore().intake(REQUEST);
	const draft = items.save.mock.calls[0][0] as Entry;
	expect(JSON.stringify(draft.item.sections)).not.toContain('xxxx');
	expect(items.uploadAttachment.mock.calls[0][2]).toBe('text.txt');
});

test('a password Send sends salt, parameters and proof, never the link key; the link is returned once', async () => {
	vi.stubGlobal('Blob', NodeBlob);
	sealStream.mockImplementation(
		async (_c, _k, _id, _s, size: number) =>
			new Blob([new Uint8Array(size + 40)])
	);
	api.putSend.mockImplementation(async (id: string) => ({ id }));
	const sends = useSendsStore();
	const link = await sends.createSend({
		title: 'T',
		text: 'hi',
		expiresAt: new Date('2027-01-01T00:00:00Z'),
		maxViews: 1,
		password: 'pw',
		hideSender: true,
	});
	const [id, body, headers] = api.putSend.mock.calls[0] as [
		string,
		Blob,
		Record<string, string>,
	];
	expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-/);
	expect(body.size).toBe(42);
	expect(crypto.sendPasswordKey.mock.calls[0].slice(2)).toEqual([
		65536, 3, 1,
	]);
	expect(headers).toMatchObject({
		'x-wirevault-send-kind': 'text',
		'x-wirevault-send-max-views': '1',
		'x-wirevault-send-hide-sender': 'true',
		'x-wirevault-send-expires-at': '2027-01-01T00:00:00.000Z',
		'x-wirevault-send-kdf-params': '65536,3,1',
		'x-wirevault-send-proof': btoa(
			String.fromCharCode(...new Uint8Array(32).fill(1))
		),
		'x-wirevault-send-meta': 'wv1.xc20p.meta',
	});
	expect(atob(headers['x-wirevault-send-kdf-salt'])).toHaveLength(16);
	const fragment = '-_v7'.repeat(10) + '-_s';
	expect(link).toBe(`${location.origin}/s/${id}#${fragment}`);
	expect(JSON.stringify(headers)).not.toContain(fragment);
	expect(JSON.stringify(headers)).not.toContain(
		btoa(String.fromCharCode(...new Uint8Array(32).fill(251)))
	);
	// The content key from link key and password key; both handles go.
	expect(crypto.sendKey.mock.calls[0][1]).toBe(70);
	expect(crypto.releaseKey).toHaveBeenCalledWith(70);
	expect(crypto.releaseKey).toHaveBeenCalledWith(80);
	expect(sends.sends.map((s) => s.id)).toEqual([id]);
	// The title for the owner, under the user data key.
	expect(headers['x-wirevault-send-owner-meta']).toBe('wv1.xc20p.owner');
	expect(crypto.sealSendOwnerMeta.mock.calls[0].slice(0, 2)).toEqual([9, id]);
	expect(sends.owned.get(id)).toEqual({ title: 'T' });
});

test('a file above the server’s limit is refused before anything is sealed', async () => {
	await expect(
		useSendsStore().createSend({
			title: '',
			file: new File([new Uint8Array(11)], 'a.bin'),
			expiresAt: new Date(),
			hideSender: false,
		})
	).rejects.toMatchObject({ message: 'SEND_TOO_LARGE', limit: 10 });
	expect(crypto.newSendLinkKey).not.toHaveBeenCalled();
	expect(sealStream).not.toHaveBeenCalled();
});

test('a request is sealed under the user data key, so a vault key rotation does not break its intake', async () => {
	api.createRequest.mockImplementation(async (body: object) => ({
		...REQUEST,
		...body,
	}));
	const sends = useSendsStore();
	const link = await sends.createRequest(
		'v1',
		new Date('2027-01-01T00:00:00Z'),
		2,
		'Verträge'
	);
	expect(link).toMatch(/\/r\/[0-9a-f-]{36}#BAQE/);
	expect(crypto.sealSendRequestKey.mock.calls[0].slice(0, 2)).toEqual([
		9, 90,
	]);
	const body = api.createRequest.mock.calls[0][0] as Record<string, unknown>;
	expect(body).toMatchObject({
		vaultId: 'v1',
		privateKey: 'wv1.xc20p.request',
		ownerMeta: 'wv1.xc20p.owner',
		maxSubmissions: 2,
	});
	const [key, id, plain] = crypto.sealSendOwnerMeta.mock.calls[0];
	expect([key, id]).toEqual([9, body.id]);
	expect(new TextDecoder().decode(plain)).toBe('{"label":"Verträge"}');
	expect(sends.owned.get(body.id as string)).toEqual({ label: 'Verträge' });

	// The vault's key rotates: a new handle and version. Intake still opens
	// the request key with the user data key.
	items.vaultKey.mockReturnValue({ handle: 17, version: 2 });
	await sends.intake(sends.requests[0]);
	expect(crypto.openSendRequestKey).toHaveBeenCalledWith(
		9,
		'wv1.xc20p.request',
		body.id
	);
	expect(api.ackSubmission).toHaveBeenCalledWith(body.id, 'sub-1');
});

test('intake needs a write key of the target vault', async () => {
	items.vaultKey.mockReturnValueOnce(undefined as never);
	await expect(useSendsStore().intake(REQUEST)).rejects.toThrow(
		'VAULT_NOT_FOUND'
	);
	expect(crypto.openSendRequestKey).not.toHaveBeenCalled();
});

test('the lists show the owner’s titles and labels; one that does not open is left out', async () => {
	api.listSends.mockResolvedValue([
		{ id: 's1', ownerMeta: 'a' },
		{ id: 's2', ownerMeta: null },
		{ id: 's3', ownerMeta: 'broken' },
	]);
	api.listRequests.mockResolvedValue([{ id: 'r1', ownerMeta: 'b' }]);
	crypto.openSendOwnerMeta.mockImplementation(
		async (_k: number, envelope: string) => {
			if (envelope === 'broken') throw new Error('DECRYPT_FAILED');
			return new TextEncoder().encode(
				envelope === 'a' ? '{"title":"WLAN"}' : '{"label":"Verträge"}'
			);
		}
	);
	const sends = useSendsStore();
	await sends.load();
	expect(crypto.openSendOwnerMeta).toHaveBeenCalledWith(9, 'a', 's1');
	expect([...sends.owned.entries()]).toEqual([
		['s1', { title: 'WLAN' }],
		['r1', { label: 'Verträge' }],
	]);
	expect(sends.sends).toHaveLength(3);
});

test('a load that started before the lock keeps nothing', async () => {
	let answer!: (rows: unknown[]) => void;
	api.listSends.mockReturnValue(new Promise((r) => (answer = r)));
	api.listRequests.mockResolvedValue([]);
	const sends = useSendsStore();
	const loading = sends.load();
	sends.clear();
	answer([{ id: 's1', ownerMeta: null }]);
	await loading;
	expect(sends.sends).toEqual([]);
});

test('a submission that does not open is reported and kept; the next one is still taken in', async () => {
	api.listSubmissions.mockResolvedValue([
		{ ...SUB, id: 'bad', key: 'garbage' },
		{ ...SUB, id: 'good' },
	]);
	crypto.unwrapSubmissionKey.mockImplementation(async (_k, envelope) => {
		if (envelope === 'garbage') throw new Error('DECRYPT_FAILED');
		return 60;
	});
	const sends = useSendsStore();
	sends.requests = [{ ...REQUEST, pending: 2 }];
	const result = await sends.intake(REQUEST);
	expect(result.taken).toBe(1);
	expect(
		result.failed.map((f) => [f.id, (f.error as Error).message])
	).toEqual([['bad', 'DECRYPT_FAILED']]);
	expect(api.ackSubmission.mock.calls).toEqual([['req', 'good']]);
	expect(items.save).toHaveBeenCalledTimes(1);
	expect(sends.requests[0].pending).toBe(1);

	// Discarded on purpose: deleted on the server without a note.
	await sends.discardSubmission('req', 'bad');
	expect(api.ackSubmission).toHaveBeenLastCalledWith('req', 'bad');
	expect(sends.requests[0].pending).toBe(0);
	expect(items.save).toHaveBeenCalledTimes(1);
});

test('a note with the submission id in another vault does not count', async () => {
	items.items.set('elsewhere', {
		id: 'elsewhere',
		vaultId: 'other',
		item: { sendSubmission: 'sub-1' },
	});
	await useSendsStore().intake(REQUEST);
	expect(items.save).toHaveBeenCalledTimes(1);
	expect(api.ackSubmission).toHaveBeenCalledWith('req', 'sub-1');
});

test('a note is named after the request, with the time where several may come', async () => {
	api.openMeta.mockResolvedValue({ kind: 'file', name: 'vertrag.pdf' });
	const sends = useSendsStore();
	sends.owned.set('req', { label: 'Verträge' });
	await sends.intake({ ...REQUEST, maxSubmissions: 1 });
	expect((items.save.mock.calls[0][0] as Entry).item.title).toBe('Verträge');
	// The file keeps its own name.
	expect(items.uploadAttachment.mock.calls[0][2]).toBe('vertrag.pdf');

	items.items = new Map();
	await sends.intake(REQUEST);
	expect((items.save.mock.calls[1][0] as Entry).item.title).toBe(
		`Verträge, ${new Date(SUB.createdAt).toLocaleString()}`
	);
});

test('a request goes once it is used up and nothing waits, by what the server says', async () => {
	const sends = useSendsStore();
	// The loaded list is older: it still shows a free slot.
	sends.requests = [REQUEST];
	const now = (change: Partial<SendRequestDto>) =>
		api.listRequests.mockResolvedValue([
			{ ...REQUEST, submissions: 2, pending: 0, ...change },
		]);
	now({ submissions: 1 });
	await sends.intake(REQUEST);
	now({ pending: 1 });
	await sends.intake(REQUEST);
	expect(api.deleteRequest).not.toHaveBeenCalled();
	expect(sends.requests).toHaveLength(1);

	now({});
	await sends.intake(REQUEST);
	expect(api.deleteRequest).toHaveBeenCalledWith('req');
	expect(sends.requests).toEqual([]);
});

test('a request that cannot be deleted does not fail the intake', async () => {
	api.listRequests.mockRejectedValue(new TypeError('offline'));
	expect(await useSendsStore().intake(REQUEST)).toEqual({
		taken: 1,
		failed: [],
	});
});

test('submissions open for a look without a note or an acknowledgement; one can be taken in alone', async () => {
	const list = [
		{ ...SUB, id: 'text' },
		{ ...SUB, id: 'file', meta: 'file-meta' },
		{ ...SUB, id: 'long', size: 70_000 },
		{ ...SUB, id: 'bad', key: 'garbage' },
	];
	api.listSubmissions.mockResolvedValue(list);
	api.openMeta.mockImplementation(async (_c, _k, meta: string) =>
		meta === 'file-meta'
			? { kind: 'file', name: 'vertrag.pdf' }
			: { kind: 'text' }
	);
	crypto.unwrapSubmissionKey.mockImplementation(async (_k, envelope) => {
		if (envelope === 'garbage') throw new Error('DECRYPT_FAILED');
		return 60;
	});
	const sends = useSendsStore();
	expect(await sends.openSubmissions(REQUEST)).toEqual([
		{ submission: list[0], text: 'Hallo' },
		{ submission: list[1], fileName: 'vertrag.pdf' },
		{ submission: list[2], fileName: 'text.txt' },
		{ submission: list[3], error: new Error('DECRYPT_FAILED') },
	]);
	// Only the text was loaded.
	expect(api.getSubmission).toHaveBeenCalledTimes(1);
	expect(await sends.submissionFile(REQUEST, list[1])).toMatchObject({
		name: 'vertrag.pdf',
	});
	expect(items.save).not.toHaveBeenCalled();
	expect(api.ackSubmission).not.toHaveBeenCalled();

	expect((await sends.intake(REQUEST, 'file')).taken).toBe(1);
	expect(api.ackSubmission.mock.calls).toEqual([['req', 'file']]);
	crypto.unwrapSubmissionKey.mockImplementation(async () => 60);
});
