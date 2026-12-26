import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ItemJs } from '@wirevault/core-wasm';
import { isProxy } from 'vue';
import { setTranslate } from '../i18n';
import {
	setPendingStore,
	type PendingEntry,
	type PendingStore,
} from '../lib/pendingQueue';

// Offline edits (desktop): writes wait in the account's queue, sealed, and go
// out in order once the server answers.

setTranslate((key) => key);

const crypto = vi.hoisted(() => ({
	deriveUserDataKey: vi.fn(),
	newSymmetricKey: vi.fn(),
	unwrapVaultKey: vi.fn(),
	openVaultName: vi.fn(),
	openItemKey: vi.fn(),
	openItem: vi.fn(),
	sealItemKey: vi.fn(),
	sealItem: vi.fn(),
	mergeItems: vi.fn(),
	resealItemBlob: vi.fn(),
	newItem: vi.fn(),
	releaseKey: vi.fn(),
	openUserData: vi.fn(),
}));
const api = vi.hoisted(() => ({
	sync: vi.fn(),
	createItem: vi.fn(),
	updateItem: vi.fn(),
	trashItem: vi.fn(),
	restoreItem: vi.fn(),
	purgeItem: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('../lib/orgApi', () => ({ listKeyRequests: vi.fn(async () => []) }));
vi.mock('../lib/rotationApi', () => ({}));
vi.mock('../lib/authClient', () => ({ authClient: {} }));
vi.mock('./vault', () => ({
	useVaultStore: () => ({
		unlockedKeys: () => ({
			handle: 1,
			publicKey: new Uint8Array(32),
			keyId: 1,
			dataKeyWrap: null,
		}),
		withProof: <T>(action: () => Promise<T>) => action(),
		sealed: [],
	}),
}));

import { useItemsStore } from './items';
import { useOrgsStore } from './orgs';
import { useSessionStore } from './session';

const apiError = (code: string, status: number, body: unknown = null) =>
	Object.assign(new Error(code), { code, status, body });
const offline = () => new TypeError('Failed to fetch');
const login = (title: string, password = ''): ItemJs => ({
	type: 'login',
	templateVersion: 1,
	title,
	sections: [
		{
			id: 's',
			label: null,
			fields: [
				{
					id: 'password',
					type: 'password',
					role: null,
					label: null,
					value: password,
				},
			],
		},
	],
});
const itemDto = (id: string, extra: object = {}) => ({
	id,
	vaultId: 'v1',
	itemKey: `ik-${id}`,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: `data-${id}`,
	revision: 3,
	deletedAt: null,
	purgedAt: null,
	updatedAt: '2026-01-01T00:00:00Z',
	editedAt: '2026-01-01T00:00:00Z',
	...extra,
});
const vaultDto = (role = 'manage') => ({
	id: 'v1',
	name: 'sealed-name',
	keyVersion: 1,
	revision: 1,
	role,
	grant: { envelope: 'grant', keyVersion: 1 },
	orgId: null,
	via: 'user',
	keyStale: false,
	rotating: null,
});
const syncOf = (over: object = {}) => ({
	vaults: [vaultDto()],
	items: [itemDto('a'), itemDto('b')],
	folders: [],
	metas: [],
	orgMetas: [],
	orgs: [],
	...over,
});

// The host's queue per account (the desktop keeps it in IndexedDB).
let stores: Map<string, PendingEntry[]>;
// The merge conflicts kept beside each queue.
let kept: Map<string, [string, string[]][]>;
let account: string;
// Set: the next read returns what is stored now, but only once it opens
// (a slow IndexedDB transaction).
let gate: Promise<void> | null = null;
const memory = (key: string): PendingStore => ({
	getValue: async () => {
		const value = stores.get(key) ?? null;
		const wait = gate;
		gate = null;
		if (wait) await wait;
		return value;
	},
	setValue: async (value) => void stores.set(key, structuredClone(value)),
	removeValue: async () => void stores.delete(key),
	conflicts: {
		getValue: async () => kept.get(key) ?? null,
		setValue: async (value) => void kept.set(key, structuredClone(value)),
	},
});
const queue = (key = account) => stores.get(key) ?? [];

// Sealed content is an opaque handle; only `openItem` gives the item back.
let sealed: Map<string, ItemJs>;
// The calls the server took, in order.
let sent: string[];
// Every write call of the API; the sync stays as set.
const writes = () => Object.entries(api).filter(([name]) => name !== 'sync');
function down() {
	for (const [, call] of writes()) call.mockRejectedValue(offline());
}
function up(revision = 10) {
	let next = revision;
	for (const [name, call] of writes())
		call.mockImplementation(async (id: string, at?: unknown) => {
			// createItem(vaultId, body): the item's id is in the body.
			const what =
				typeof at === 'number'
					? `${id} ${at}`
					: (at as { id: string }).id;
			sent.push(`${name} ${what}`);
			return name === 'purgeItem' ? undefined : { revision: next++ };
		});
}

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	vi.spyOn(useOrgsStore(), 'afterSync').mockResolvedValue(undefined);
	stores = new Map();
	kept = new Map();
	gate = null;
	account = 'A';
	setPendingStore(() => memory(account));
	sealed = new Map();
	sent = [];
	let handle = 100;
	crypto.deriveUserDataKey.mockResolvedValue(50);
	crypto.newSymmetricKey.mockImplementation(async () => ++handle);
	crypto.unwrapVaultKey.mockResolvedValue(60);
	crypto.openVaultName.mockResolvedValue('Private');
	crypto.openItemKey.mockImplementation(async () => ++handle);
	crypto.sealItem.mockImplementation(
		async (_k: number, _id: string, _v: number, item: ItemJs) => {
			const data = `wv1.xc20p.${sealed.size}`;
			sealed.set(data, item);
			return data;
		}
	);
	crypto.openItem.mockImplementation(
		async (_k: number, data: string) => sealed.get(data) ?? login(data)
	);
	crypto.sealItemKey.mockResolvedValue('wv1.xc20p.k.k');
	crypto.newItem.mockResolvedValue(login(''));
	crypto.releaseKey.mockResolvedValue(undefined);
	api.sync.mockResolvedValue(syncOf());
});

async function loaded() {
	const items = useItemsStore();
	await items.load();
	await items.flushPending();
	return items;
}
const edit = async (id: string, title: string, password = '') => {
	const items = useItemsStore();
	const now = items.items.get(id)!;
	return items.save({ ...now, item: login(title, password) }, now.item);
};
async function created(title: string, password = '') {
	const items = useItemsStore();
	const draft = await items.create('login');
	return items.save({ ...draft, item: login(title, password) }, draft.item);
}

test('offline, create, change and trash wait in the queue as the API calls: sealed body, client id, base revision, no plaintext', async () => {
	const items = await loaded();
	down();

	const c = await created('Geheimer Titel', 'hunter2');
	expect(c).toMatchObject({ revision: 1, item: { title: 'Geheimer Titel' } });
	const a = await edit('a', 'Neuer Titel', 's3cret');
	// Shown at once; the revision stays until it went out.
	expect(a).toMatchObject({ revision: 3, item: { title: 'Neuer Titel' } });
	expect(items.items.get('a')?.item.title).toBe('Neuer Titel');
	await items.trash('b');
	expect(items.items.get('b')?.deletedAt).not.toBeNull();
	await items.flushPending();

	const stored = queue();
	expect(stored.map((e) => [e.kind, e.itemId, e.revision])).toEqual([
		['create', c.id, undefined],
		['update', 'a', 3],
		['trash', 'b', 3],
	]);
	expect(stored[0].body).toEqual({
		id: c.id,
		itemKey: 'wv1.xc20p.k.k',
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		schemaVersion: 1,
		data: expect.stringMatching(/^wv1\.xc20p\./) as string,
	});
	expect(stored[1].body).toEqual({
		data: expect.stringMatching(/^wv1\.xc20p\./) as string,
		schemaVersion: 1,
	});
	expect(stored[1].base).toMatch(/^wv1\.xc20p\./);
	expect(sealed.get(stored[1].base!)?.title).toBe('data-a');
	const json = JSON.stringify(stored);
	for (const plain of ['Geheimer', 'hunter2', 'Neuer Titel', 's3cret'])
		expect(json).not.toContain(plain);
	expect(items.pending.map((e) => e.kind)).toEqual([
		'create',
		'update',
		'trash',
	]);
});

test('back online, the queue goes out in order; a later entry of an item takes the revision the earlier one got', async () => {
	const items = await loaded();
	down();
	const c = await created('C');
	await edit('a', 'A2');
	await items.trash('a');
	await items.flushPending();

	up(4);
	await items.flushPending();
	expect(sent).toEqual([
		`createItem ${c.id}`,
		'updateItem a 3',
		'trashItem a 5',
	]);
	expect(queue()).toEqual([]);
	expect(items.pending).toEqual([]);
	expect(items.items.get('a')).toMatchObject({
		revision: 6,
		item: { title: 'A2' },
	});
	// Replaced with the new revision, raw as every stored item.
	expect(isProxy(items.items.get('a'))).toBe(false);
});

test('a 409 merges the waiting edit with the server version field by field, saves the merge and shows the collisions at the item', async () => {
	const items = await loaded();
	down();
	await edit('a', 'Mine');
	const entry = queue()[0];

	const theirs = login('Theirs');
	sealed.set('theirs', theirs);
	api.updateItem
		.mockRejectedValueOnce(
			apiError('S-CF', 409, {
				current: itemDto('a', { revision: 7, data: 'theirs' }),
			})
		)
		.mockResolvedValueOnce({ revision: 8 });
	crypto.mergeItems.mockResolvedValue({
		item: login('Merged'),
		conflicts: ['title'],
	});
	await items.flushPending();

	expect(crypto.mergeItems).toHaveBeenCalledWith(
		sealed.get(entry.base!),
		sealed.get((entry.body as { data: string }).data),
		theirs
	);
	expect(api.updateItem).toHaveBeenLastCalledWith('a', 7, {
		data: expect.stringMatching(/^wv1\.xc20p\./) as string,
		schemaVersion: 1,
	});
	expect(items.items.get('a')).toMatchObject({
		revision: 8,
		item: { title: 'Merged' },
	});
	expect(isProxy(items.items.get('a'))).toBe(false);
	expect(items.conflicts.get('a')).toEqual(['title']);
	expect(queue()).toEqual([]);
});

test('the collisions of a merge are kept beside the queue: they survive a restart until dismissed', async () => {
	let items = await loaded();
	down();
	await edit('a', 'Mine');
	api.updateItem
		.mockRejectedValueOnce(
			apiError('S-CF', 409, {
				current: itemDto('a', { revision: 7, data: 'theirs' }),
			})
		)
		.mockResolvedValueOnce({ revision: 8 });
	crypto.mergeItems.mockResolvedValue({
		item: login('Merged'),
		conflicts: ['title', 'password'],
	});
	await items.flushPending();
	expect(kept.get('A')).toEqual([['a', ['title', 'password']]]);

	// The app ends; the next start shows them again.
	items.clear();
	expect(items.conflicts.size).toBe(0);
	up();
	items = await loaded();
	expect(items.conflicts.get('a')).toEqual(['title', 'password']);
	// Another account never sees them.
	items.clear();
	account = 'B';
	items = await loaded();
	expect(items.conflicts.size).toBe(0);
	items.clear();
	account = 'A';
	items = await loaded();

	await items.dismissConflict('a');
	expect(items.conflicts.size).toBe(0);
	expect(kept.get('A')).toEqual([]);
	items.clear();
	items = await loaded();
	expect(items.conflicts.size).toBe(0);
});

test('a refusal that may pass on its own is marked to try again; a lasting one is not', async () => {
	const items = await loaded();
	down();
	await edit('a', 'A2');
	await edit('b', 'B2');
	up();
	api.updateItem.mockImplementation(async (id: string) => {
		throw id === 'a' ? apiError('S-ERR', 500) : apiError('A-NATR', 403);
	});
	await items.flushPending();
	expect(queue().map((e) => [e.itemId, e.error, e.retryable])).toEqual([
		['a', 'S-ERR', true],
		['b', 'A-NATR', undefined],
	]);
	// Too many requests: try again too.
	api.updateItem.mockImplementation(async (id: string) => {
		throw id === 'a' ? apiError('RL', 429) : apiError('A-NATR', 403);
	});
	await items.flushPending();
	expect(queue()[0].retryable).toBe(true);
	// Then refused for good: no longer.
	api.updateItem.mockRejectedValue(apiError('A-NATR', 403));
	await items.flushPending();
	expect(queue()[0]).toMatchObject({ error: 'A-NATR', retryable: undefined });
});

test('an edit of a create sealed under a rotated key keeps it from going out with the old key', async () => {
	// After a restart: a create whose vault key is gone, as `load` marks it.
	stores.set('A', [
		{
			id: 'e1',
			kind: 'create',
			itemId: 'c',
			vaultId: 'v1',
			body: {
				id: 'c',
				itemKey: 'ik-old',
				itemKeyVersion: 1,
				vaultKeyVersion: 1,
				schemaVersion: 1,
				data: 'data-c',
			},
			tried: true,
			error: 'KEY_ROTATED',
		},
	]);
	up();
	const items = await loaded();
	expect(sent).toEqual([]);
	await edit('c', 'Again');
	await items.flushPending();
	expect(api.createItem).not.toHaveBeenCalled();
	expect(queue().map((e) => [e.kind, e.itemId, e.error])).toEqual([
		['create', 'c', 'KEY_ROTATED'],
	]);
	const body = queue()[0].body as { itemKey: string; data: string };
	expect(body.itemKey).toBe('ik-old');
	expect(sealed.get(body.data)?.title).toBe('Again');
});

test('a second 409 in a row leaves the entry waiting with its error; the others go on', async () => {
	const items = await loaded();
	down();
	await edit('a', 'Mine');
	await items.trash('a');
	await edit('b', 'B2');
	await items.flushPending();

	up();
	api.updateItem.mockClear();
	api.updateItem.mockImplementation(async (id: string, at: number) => {
		if (id === 'a')
			throw apiError('S-CF', 409, {
				current: itemDto('a', { revision: 7 }),
			});
		sent.push(`updateItem ${id} ${at}`);
		return { revision: 9 };
	});
	crypto.mergeItems.mockResolvedValue({ item: login('M'), conflicts: [] });
	await items.flushPending();

	// a: the first try and the merged one; its trash waits behind it.
	expect(api.updateItem.mock.calls.filter(([id]) => id === 'a')).toHaveLength(
		2
	);
	expect(sent).toEqual(['updateItem b 3']);
	expect(queue().map((e) => [e.kind, e.itemId, e.error])).toEqual([
		['update', 'a', 'S-CF'],
		['trash', 'a', undefined],
	]);
	expect(items.pending[0].error).toBe('S-CF');
});

test('a 401 stops sending and keeps the whole queue for the same account', async () => {
	const items = await loaded();
	down();
	await edit('a', 'A2');
	await created('C');
	await items.flushPending();
	const before = queue();

	up();
	api.updateItem.mockRejectedValue(apiError('A-NA', 401));
	await items.flushPending();
	expect(api.createItem).not.toHaveBeenCalled();
	expect(queue()).toEqual(before);
	expect(before).toHaveLength(2);
});

test('another account neither sees nor sends the queue', async () => {
	let items = await loaded();
	down();
	await edit('a', 'Of A');
	expect(queue('A')).toHaveLength(1);

	// A locks, B connects and unlocks.
	items.clear();
	account = 'B';
	up();
	items = await loaded();
	expect(items.pending).toEqual([]);
	expect(items.items.get('a')?.item.title).toBe('data-a');
	await items.flushPending();
	expect(sent).toEqual([]);
	expect(queue('A')).toHaveLength(1);

	// A again: its edit shows and goes out.
	items.clear();
	account = 'A';
	await loaded();
	expect(sent).toEqual(['updateItem a 3']);
	expect(queue('A')).toEqual([]);
});

test('an item made, changed and deleted offline sends nothing, or only the deletion if a try may have reached the server; an existing one sends only the deletion', async () => {
	const items = await loaded();
	down();
	// Tried without an answer: the server may have it.
	const c = await created('C', 'one');
	await edit(c.id, 'C2', 'two');
	expect(queue().map((e) => [e.kind, e.tried])).toEqual([['create', true]]);
	expect(sealed.get((queue()[0].body as { data: string }).data)?.title).toBe(
		'C2'
	);
	// (The try to send it has failed: an entry on its way is left as it is.)
	await items.flushPending();
	await items.trash(c.id);
	expect(queue().map((e) => [e.kind, e.itemId, e.revision])).toEqual([
		['trash', c.id, 1],
	]);
	await items.flushPending();

	// Never tried (it waited behind another entry): nothing goes out.
	const d = await created('D');
	expect(queue().find((e) => e.itemId === d.id)?.tried).toBeUndefined();
	await items.trash(d.id);
	expect(queue().some((e) => e.itemId === d.id)).toBe(false);
	expect(items.items.has(d.id)).toBe(false);

	await edit('a', 'A2');
	await items.trash('a');
	await items.flushPending();
	await items.purge('a');
	expect(
		queue()
			.filter((e) => e.itemId === 'a')
			.map((e) => e.kind)
	).toEqual(['trash', 'purge']);

	up(4);
	// The server never got C: its trash finds nothing, which is done too.
	api.trashItem.mockRejectedValueOnce(apiError('IT-NF', 404));
	await items.flushPending();
	expect(sent).toEqual(['trashItem a 3', 'purgeItem a 4']);
	expect(queue()).toEqual([]);
});

test.each([
	[
		'a vault with the role read',
		syncOf({ vaults: [vaultDto('read')] }),
		'A-NATR',
	],
	[
		'a vault WireCloud suspended',
		syncOf({
			wirecloud: { privateSuspended: true, orgs: [] },
		}),
		'WC-SUS',
	],
])(
	'offline, a write into %s is refused as online',
	async (_name, sync, code) => {
		api.sync.mockResolvedValue(sync);
		const items = await loaded();
		down();
		await expect(edit('a', 'X')).rejects.toMatchObject({ code });
		await expect(items.trash('a')).rejects.toMatchObject({ code });
		expect(queue()).toEqual([]);
		expect(items.items.get('a')?.item.title).toBe('data-a');
	}
);

test('while entries wait, a new write goes behind them', async () => {
	const items = await loaded();
	down();
	await edit('a', 'A2');
	up();
	await edit('b', 'B2');
	await items.flushPending();
	expect(sent).toEqual(['updateItem a 3', 'updateItem b 3']);
	expect(queue()).toEqual([]);
});

test('on start and unlock the vault shows what waits, and sends it', async () => {
	let items = await loaded();
	down();
	const c = await created('Offline made');
	await edit('a', 'Offline changed');
	await items.flushPending();

	// Restarted, still offline: the copy's sync plus the queue.
	items.clear();
	items = await loaded();
	expect(items.items.get('a')?.item.title).toBe('Offline changed');
	expect(items.items.get(c.id)?.item.title).toBe('Offline made');
	expect(items.pending).toHaveLength(2);

	// Online at the next unlock.
	items.clear();
	up();
	items = await loaded();
	expect(sent).toEqual([`createItem ${c.id}`, 'updateItem a 3']);
	expect(items.pending).toEqual([]);
});

test('two flushes at once send every entry once', async () => {
	const items = await loaded();
	down();
	await edit('a', 'A2');
	await edit('b', 'B2');
	await items.flushPending();
	up();
	await Promise.all([items.flushPending(), items.flushPending()]);
	expect(sent).toEqual(['updateItem a 3', 'updateItem b 3']);
});

test('without offline edits (web, extension) an unreachable server fails the write as before', async () => {
	setPendingStore(null);
	const items = await loaded();
	down();
	await expect(edit('a', 'X')).rejects.toBeInstanceOf(TypeError);
	await expect(items.trash('a')).rejects.toBeInstanceOf(TypeError);
	expect(stores.size).toBe(0);
	expect(items.items.get('a')?.item.title).toBe('data-a');
	expect(items.pending).toEqual([]);
});

test('an edit made while the flush picks its entry is sent after it, never lost', async () => {
	const items = await loaded();
	down();
	await edit('a', 'A2');
	up();
	let open: () => void = () => {};
	gate = new Promise((done) => (open = done));
	const flushing = items.flushPending();
	const editing = edit('a', 'A3');
	await new Promise((done) => setTimeout(done, 0));
	open();
	await editing;
	await flushing;
	await items.flushPending();
	const last = api.updateItem.mock.calls.at(-1) as [
		string,
		number,
		{ data: string },
	];
	expect(sealed.get(last[2].data)?.title).toBe('A3');
	expect(queue()).toEqual([]);
});

test('a create the server took without the client learning it goes again as an edit of revision 1, with what was edited since', async () => {
	const items = await loaded();
	down();
	const c = await created('C');
	await edit(c.id, 'C2');
	await items.flushPending();

	up();
	api.createItem.mockRejectedValue(apiError('IT-EX', 409));
	await items.flushPending();
	const [id, revision, body] = api.updateItem.mock.calls[0] as [
		string,
		number,
		{ data: string; schemaVersion: number },
	];
	expect([id, revision, body.schemaVersion]).toEqual([c.id, 1, 1]);
	expect(sealed.get(body.data)?.title).toBe('C2');
	expect(queue()).toEqual([]);
	expect(items.items.get(c.id)?.revision).toBe(10);
});

const rotated = () =>
	syncOf({
		items: [itemDto('a', { itemKeyVersion: 2, revision: 4 }), itemDto('b')],
	});

test('the vault rotated elsewhere while the app ran: waiting edits are sealed again under the new item key and go out', async () => {
	const items = await loaded();
	down();
	await edit('a', 'Mine');
	const [before] = queue();
	expect(before.itemKeyVersion).toBe(1);
	crypto.resealItemBlob.mockImplementation(
		async (_old: number, _new: number, blob: string) => {
			const data = `${blob}.v2`;
			sealed.set(data, sealed.get(blob)!);
			return data;
		}
	);
	api.sync.mockResolvedValue(rotated());
	await items.load();
	await items.flushPending();

	const [entry] = queue();
	expect(entry).toMatchObject({
		itemKeyVersion: 2,
		body: { data: `${(before.body as { data: string }).data}.v2` },
		base: `${before.base}.v2`,
	});
	expect(entry.error).toBeUndefined();
	expect(items.items.get('a')?.item.title).toBe('Mine');
	expect(isProxy(items.items.get('a'))).toBe(false);

	up();
	await items.flushPending();
	expect(api.updateItem).toHaveBeenLastCalledWith('a', 3, {
		data: `${(before.body as { data: string }).data}.v2`,
		schemaVersion: 1,
	});
	expect(queue()).toEqual([]);
});

test('after a restart the old key is gone: the edit is marked as no longer sendable, the vault shows the server state and nothing is sent', async () => {
	let items = await loaded();
	down();
	await edit('a', 'Mine');
	await items.flushPending();

	items.clear();
	api.sync.mockResolvedValue(rotated());
	up();
	items = await loaded();
	expect(queue()[0].error).toBe('KEY_ROTATED');
	expect(items.pending[0].error).toBe('KEY_ROTATED');
	expect(items.items.get('a')?.item.title).toBe('data-a');
	expect(sent).toEqual([]);
});

test('an edit made again after a restart past a rotation is a new entry: sent at the new revision, also while the dead one stays', async () => {
	let items = await loaded();
	down();
	await edit('a', 'Mine');
	await items.flushPending();
	items.clear();
	api.sync.mockResolvedValue(rotated());
	items = await loaded();
	const [dead] = queue();
	expect(dead.error).toBe('KEY_ROTATED');

	// Online: the new edit goes out, the dead entry stays for "Verwerfen".
	up();
	await edit('a', 'Again');
	await items.flushPending();
	expect(sent).toEqual(['updateItem a 4']);
	const body = api.updateItem.mock.calls.at(-1)![2] as { data: string };
	expect(sealed.get(body.data)?.title).toBe('Again');
	expect(queue().map((e) => [e.id, e.error])).toEqual([
		[dead.id, 'KEY_ROTATED'],
	]);
});

test('an edit made again offline after a restart past a rotation survives discarding the dead entry and goes out at the new revision', async () => {
	let items = await loaded();
	down();
	await edit('a', 'Mine');
	await items.flushPending();
	items.clear();
	api.sync.mockResolvedValue(rotated());
	items = await loaded();
	const [dead] = queue();

	await edit('a', 'Again');
	await items.flushPending();
	expect(queue().map((e) => [e.error, e.itemKeyVersion])).toEqual([
		['KEY_ROTATED', 1],
		[undefined, 2],
	]);
	await items.discardPending(dead.id);
	expect(items.items.get('a')?.item.title).toBe('Again');

	up();
	await items.flushPending();
	expect(sent).toEqual(['updateItem a 4']);
	const body = api.updateItem.mock.calls.at(-1)![2] as { data: string };
	expect(sealed.get(body.data)?.title).toBe('Again');
	expect(queue()).toEqual([]);
});
