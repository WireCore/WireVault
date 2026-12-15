import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { SendRequestDto } from '../lib/sendApi';

const crypto = vi.hoisted(() => ({
	openSendRequestKey: vi.fn(async () => 50),
	unwrapSubmissionKey: vi.fn(async () => 60),
	releaseKey: vi.fn(async () => {}),
	newSendLinkKey: vi.fn(async () => new Uint8Array(32).fill(251)),
	sendPasswordKey: vi.fn(async () => 70),
	sendProof: vi.fn(async () => new Uint8Array(32).fill(1)),
	sendKey: vi.fn<(linkKey: Uint8Array, pw?: number) => Promise<number>>(
		async () => 80
	),
	sealSendMeta: vi.fn(async () => 'wv1.xc20p.meta'),
}));
const api = vi.hoisted(() => ({
	listSubmissions: vi.fn(),
	getSubmission: vi.fn(async () => ({ body: 'stream' })),
	ackSubmission: vi.fn(),
	putSend: vi.fn(),
	sendLimit: vi.fn(async () => 10),
	openMeta: vi.fn(),
	joinText: (parts: Uint8Array[]) =>
		parts.map((p) => new TextDecoder().decode(p)).join(''),
}));
const openStream = vi.hoisted(() => vi.fn());
const sealStream = vi.hoisted(() => vi.fn());
type Entry = { id: string; item: Record<string, unknown> };
const items = vi.hoisted(() => ({
	items: new Map<string, Entry>(),
	attachments: new Map<string, unknown[]>(),
	pending: [] as { itemId: string }[],
	vaultKey: vi.fn(() => ({ handle: 7, version: 1 })),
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
	expect(await sends.intake(REQUEST)).toBe(1);
	expect(crypto.openSendRequestKey).toHaveBeenCalledWith(7, 'sealed', 'req');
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
	await expect(useSendsStore().intake(REQUEST)).rejects.toMatchObject({
		code: 'VA-NF',
	});
	expect(api.ackSubmission).not.toHaveBeenCalled();
});

test('a failed acknowledgement retried makes no second note', async () => {
	api.ackSubmission.mockRejectedValueOnce(new TypeError('offline'));
	const sends = useSendsStore();
	await expect(sends.intake(REQUEST)).rejects.toThrow('offline');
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
	await expect(sends.intake(REQUEST)).rejects.toMatchObject({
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
		'application/pdf',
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
	await expect(useSendsStore().intake(REQUEST)).rejects.toThrow(
		'INTAKE_PENDING'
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
