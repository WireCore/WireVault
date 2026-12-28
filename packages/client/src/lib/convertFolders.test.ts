import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

// Sealed texts are JSON here; the stores are the real ones.
const crypto = vi.hoisted(() => ({
	deriveUserDataKey: vi.fn(),
	newSymmetricKey: vi.fn(),
	sealVaultName: vi.fn(),
	wrapVaultKey: vi.fn(),
	unwrapVaultKey: vi.fn(),
	openVaultName: vi.fn(),
	sealVaultFolders: vi.fn(),
	openVaultFolders: vi.fn(),
	openItemKey: vi.fn(),
	sealItemKey: vi.fn(),
	openItem: vi.fn(),
	openDataRecord: vi.fn(),
	sealDataRecord: vi.fn(),
	dataRecordToJson: vi.fn(),
	openUserData: vi.fn(),
	sealUserData: vi.fn(),
	openItemOrgMeta: vi.fn(),
	sealItemOrgMeta: vi.fn(),
	releaseKey: vi.fn(),
}));
const api = vi.hoisted(() => ({
	sync: vi.fn(),
	createVault: vi.fn(),
	createItem: vi.fn(),
	putFolders: vi.fn(),
	putMeta: vi.fn(),
	putOrgMeta: vi.fn(),
	deleteFolder: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('./vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('./orgApi', () => ({}));
vi.mock('./rotationApi', () => ({}));
vi.mock('./authClient', () => ({ authClient: {} }));
const account = vi.hoisted(() => ({ sealed: [] as object[], open: true }));
vi.mock('../stores/vault', () => ({
	useVaultStore: () => ({
		unlockedKeys: () => {
			if (!account.open) throw new Error('LOCKED');
			return {
				handle: 1,
				publicKey: new Uint8Array(32),
				keyId: 1,
				dataKeyWrap: null,
			};
		},
		withProof: <T>(action: () => Promise<T>) => action(),
		get sealed() {
			return account.sealed;
		},
	}),
}));
vi.mock('../stores/orgs', () => ({
	useOrgsStore: () => ({
		orgs: [],
		openChain: async () => {},
		afterSync: async () => {},
		membershipHandle: () => 20,
	}),
}));

import { useDataStore } from '../stores/data';
import { useItemsStore } from '../stores/items';
import { useSessionStore } from '../stores/session';
import { ApiError } from './errors';
import { convertFolders, startFolderConversion } from './convertFolders';
import { setPendingStore } from './pendingQueue';
import type { PendingEntry } from './pendingQueue';
import type { Node } from './tree';

const apiError = (code: string, status: number, body: unknown = null) =>
	new ApiError(code, status, body);
const vaultDto = (id: string, over: object = {}) => ({
	id,
	name: 'n',
	keyVersion: 1,
	revision: 1,
	role: 'manage',
	grant: { envelope: `grant-${id}`, keyVersion: 1 },
	orgId: null as string | null,
	via: 'user',
	teamId: null,
	keyStale: false,
	exposedAt: null,
	rotating: null as unknown,
	data: false,
	folders: null as string | null,
	foldersRevision: 0,
	...over,
});
const itemDto = (id: string, vaultId: string, over: object = {}) => ({
	id,
	vaultId,
	itemKey: `ik-${id}`,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: 'd' as string | null,
	revision: 1,
	deletedAt: null as string | null,
	purgedAt: null as string | null,
	updatedAt: '2026-01-01T00:00:00Z',
	editedAt: '2026-01-01T00:00:00Z',
	...over,
});
const node = (id: string, parentId: string | null = null, name = id) => ({
	id,
	parentId,
	name,
});
type Row = { data: string; revision: number };
type MetaValue = Record<string, unknown>;
const parsed = <T>(text: string) => JSON.parse(text) as T;

// The fake server.
let vaults: ReturnType<typeof vaultDto>[];
let entries: ReturnType<typeof itemDto>[];
let folders: {
	id: string;
	parentId: string | null;
	name: string;
	revision: number;
	deletedAt: string | null;
}[];
let metas: Map<string, Row>;
let places: Map<string, Row>;
let writes: string[];
// Called around every write: `before` may refuse it, `after` loses its answer.
let before: (write: string, count: number) => void;
let after: (write: string, count: number) => void;

const put = (map: Map<string, Row>, id: string, value: unknown) =>
	map.set(id, {
		data: JSON.stringify(value),
		revision: (map.get(id)?.revision ?? 0) + 1,
	});
const addFolder = (id: string, parentId: string | null = null, name = id) =>
	folders.push({
		id,
		parentId,
		name: JSON.stringify(name),
		revision: 1,
		deletedAt: null,
	});
const addEntry = (
	id: string,
	vaultId: string,
	folderId: string | null,
	meta: MetaValue = {},
	over: object = {}
) => {
	entries.push(itemDto(id, vaultId, over));
	put(metas, id, {
		tags: [],
		favorite: false,
		lastUsedAt: null,
		collections: [],
		...meta,
		folderId,
	});
};
const vaultRow = (id: string) => vaults.find((v) => v.id === id)!;
const setTree = (id: string, list: Node[]) => {
	const v = vaultRow(id);
	v.folders = JSON.stringify({ folders: list });
	v.foldersRevision++;
};
const treeOf = (id: string): Node[] =>
	parsed<{ folders: Node[] }>(vaultRow(id).folders ?? '{"folders":[]}')
		.folders;
const metaOf = (id: string): MetaValue =>
	parsed<MetaValue>(metas.get(id)!.data);
const placeRow = (id: string): string | null =>
	places.has(id)
		? parsed<{ folderId: string | null }>(places.get(id)!.data).folderId
		: null;
const collections = () =>
	entries
		.filter((e) => vaultRow(e.vaultId)?.data && !e.purgedAt)
		.map((e) => {
			const { name, parentId } = parsed<Partial<Node>>(e.data!);
			return node(e.id, parentId ?? null, name);
		});
const liveFolders = () => folders.filter((f) => !f.deletedAt).map((f) => f.id);
/// Everything the conversion is about, without revisions and order.
const state = () => {
	const byId = (a: Node, b: Node) => a.id.localeCompare(b.id);
	return {
		trees: vaults
			.filter((v) => !v.data)
			.map((v) => [v.id, treeOf(v.id).sort(byId)]),
		collections: collections().sort(byId),
		metas: [...metas.keys()].sort().map((id) => [id, metaOf(id)]),
		places: [...metas.keys()].sort().map((id) => [id, placeRow(id)]),
		folders: liveFolders(),
	};
};

function write<T>(name: string, action: () => T): T {
	const count = writes.length + 1;
	before(name, count);
	writes.push(name);
	const result = action();
	after(name, count);
	return result;
}
const offline = () => {
	throw new TypeError('Failed to fetch');
};

/// A new session of this account: unlock and the first load.
async function open() {
	account.open = true;
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	await useItemsStore().load();
	return useItemsStore();
}

beforeEach(() => {
	vi.resetAllMocks();
	setPendingStore(null);
	account.sealed = [];
	account.open = true;
	vaults = [
		vaultDto('v1'),
		vaultDto('v2'),
		vaultDto('o1', { orgId: 'org', via: 'member', role: 'read' }),
	];
	entries = [];
	folders = [];
	metas = new Map();
	places = new Map();
	writes = [];
	before = () => {};
	after = () => {};
	let handle = 100;
	const next = async () => ++handle;
	const parse = (text: string) => {
		if (text === 'broken') throw new Error('DECRYPT_FAILED');
		return parsed<unknown>(text);
	};
	crypto.deriveUserDataKey.mockImplementation(next);
	crypto.newSymmetricKey.mockImplementation(next);
	crypto.unwrapVaultKey.mockImplementation(async (_k, envelope: string) => {
		if (envelope === 'broken') throw new Error('DECRYPT_FAILED');
		return ++handle;
	});
	crypto.openItemKey.mockImplementation(next);
	crypto.sealVaultName.mockResolvedValue('n');
	crypto.wrapVaultKey.mockResolvedValue('grant');
	crypto.openVaultName.mockResolvedValue('Name');
	crypto.sealItemKey.mockResolvedValue('ik');
	crypto.releaseKey.mockResolvedValue(undefined);
	crypto.openItem.mockImplementation(async (_k, data: string) => {
		if (data === 'broken') throw new Error('DECRYPT_FAILED');
		return { type: 'login', templateVersion: 1, title: 'T', sections: [] };
	});
	crypto.dataRecordToJson.mockImplementation(async (r: { name: string }) => {
		// As the core: 1 to 100 characters.
		if (!r.name || [...r.name].length > 100)
			throw new Error('ITEM_INVALID');
	});
	crypto.sealDataRecord.mockImplementation(async (_k, _id, _v, r) =>
		JSON.stringify(r)
	);
	crypto.openDataRecord.mockImplementation(async (_k, data: string) =>
		parse(data)
	);
	crypto.sealVaultFolders.mockImplementation(
		async (_k, _id, _v, tree: { folders: Node[] }) => {
			if (
				tree.folders.length > 1000 ||
				tree.folders.some((f) => !f.name || f.name.length > 200)
			)
				throw new Error('ITEM_INVALID');
			return JSON.stringify(tree);
		}
	);
	crypto.openVaultFolders.mockImplementation(
		async (_k, _id, _v, text: string) => parse(text)
	);
	crypto.sealUserData.mockImplementation(async (_k, _kind, _u, _id, value) =>
		JSON.stringify(value)
	);
	crypto.openUserData.mockImplementation(
		async (_k, _kind, _u, _id, text: string) => parse(text)
	);
	crypto.sealItemOrgMeta.mockImplementation(async (_k, _id, _v, value) =>
		JSON.stringify(value)
	);
	crypto.openItemOrgMeta.mockImplementation(async (_k, text: string) =>
		parse(text)
	);

	const rows = (map: Map<string, Row>) =>
		[...map].map(([itemId, row]) => ({ itemId, ...row }));
	api.sync.mockImplementation(async () =>
		structuredClone({
			vaults,
			items: entries,
			folders,
			metas: rows(metas),
			orgMetas: rows(places).map((m) => ({ ...m, itemKeyVersion: 1 })),
			shared: [],
			orgs: [],
		})
	);
	api.createVault.mockImplementation(async (body: { id: string }) =>
		write('vault', () => {
			if (vaults.some((v) => v.data)) throw apiError('DV-EX', 409);
			const dto = vaultDto(body.id, { data: true });
			vaults.push(dto);
			return dto;
		})
	);
	api.createItem.mockImplementation(
		async (vaultId: string, body: { id: string; data: string }) =>
			write(`collection ${body.id}`, () => {
				if (entries.some((e) => e.id === body.id))
					throw apiError('IT-EX', 409);
				entries.push(itemDto(body.id, vaultId, { data: body.data }));
				return { revision: 1 };
			})
	);
	api.putFolders.mockImplementation(
		async (id: string, revision: number, body: { data: string }) =>
			write(`tree ${id}`, () => {
				const v = vaultRow(id);
				if (revision !== v.foldersRevision)
					throw apiError('S-CF', 409, {
						current: {
							data: v.folders,
							revision: v.foldersRevision,
						},
					});
				v.folders = body.data;
				return { revision: ++v.foldersRevision };
			})
	);
	const store = (map: Map<string, Row>, id: string, data: string, at = 0) => {
		const now = map.get(id);
		if ((now?.revision ?? 0) !== at)
			throw apiError('S-CF', 409, {
				current: now ? { itemId: id, itemKeyVersion: 1, ...now } : null,
			});
		map.set(id, { data, revision: at + 1 });
		return { revision: at + 1 };
	};
	api.putMeta.mockImplementation(
		async (id: string, data: string, at?: number) =>
			write(`meta ${id}`, () => store(metas, id, data, at))
	);
	api.putOrgMeta.mockImplementation(
		async (id: string, body: { data: string }, at?: number) =>
			write(`place ${id}`, () => store(places, id, body.data, at))
	);
	api.deleteFolder.mockImplementation(async (id: string) =>
		write(`delete ${id}`, () => {
			const live = folders.filter((f) => !f.deletedAt);
			if (!live.some((f) => f.id === id)) throw apiError('F-NF', 404);
			// The server takes every subfolder with it.
			const gone = new Set([id]);
			for (let size = 0; size !== gone.size;) {
				size = gone.size;
				for (const f of live)
					if (f.parentId && gone.has(f.parentId)) gone.add(f.id);
			}
			for (const f of live) if (gone.has(f.id)) f.deletedAt = 'now';
		})
	);
});
afterEach(() => {
	vi.useRealTimers();
});

/// One of everything: `net` and `net/lan` used in both private vaults, an
/// org vault that only reads, the trash; `idle/deep` used nowhere.
function sample() {
	addFolder('net', null, 'Network');
	addFolder('lan', 'net', 'LAN');
	addFolder('idle');
	addFolder('deep', 'idle');
	addEntry('p1', 'v1', 'lan', { tags: ['t'], favorite: true });
	addEntry('p2', 'v2', 'net');
	addEntry('p3', 'v1', 'net', {}, { deletedAt: '2026-01-02T00:00:00Z' });
	addEntry('w1', 'o1', 'lan', { tags: ['w'], collections: ['mine'] });
	addEntry('w2', 'o1', null, { favorite: true });
}

test('nothing to convert: no request', async () => {
	addEntry('p1', 'v1', null, { favorite: true });
	await open();
	expect(await convertFolders()).toEqual({ left: 0 });
	expect(writes).toEqual([]);
	expect(api.sync).toHaveBeenCalledOnce();
});

test('own vaults get folders, everything else collections, empty folders the first own vault', async () => {
	sample();
	await open();
	expect(await convertFolders()).toEqual({ left: 0 });
	expect(state()).toEqual({
		trees: [
			[
				'v1',
				[
					node('deep', 'idle'),
					node('idle'),
					node('lan', 'net', 'LAN'),
					node('net', null, 'Network'),
				],
			],
			['v2', [node('net', null, 'Network')]],
			['o1', []],
		],
		collections: [node('lan', 'net', 'LAN'), node('net', null, 'Network')],
		metas: [
			['p1', expect.objectContaining({ folderId: null, tags: ['t'] })],
			['p2', expect.objectContaining({ folderId: null })],
			['p3', expect.objectContaining({ folderId: null })],
			['w1', expect.objectContaining({ folderId: null, tags: ['w'] })],
			['w2', expect.objectContaining({ folderId: null, favorite: true })],
		],
		places: [
			['p1', 'lan'],
			['p2', 'net'],
			['p3', 'net'],
			['w1', null],
			['w2', null],
		],
		folders: [],
	});
	expect(metaOf('p1').favorite).toBe(true);
	// The collections it was in stay.
	expect(metaOf('w1').collections).toEqual(['mine', 'lan']);
	expect(metaOf('p1').collections).toEqual([]);

	// Again, and after another unlock: nothing to do.
	writes = [];
	await convertFolders();
	await open();
	expect(await convertFolders()).toEqual({ left: 0 });
	expect(writes).toEqual([]);
});

test('an end after any write, with or without its answer, and another run give the same', async () => {
	sample();
	const start = structuredClone({ vaults, entries, folders, metas, places });
	await open();
	await convertFolders();
	const total = writes.length;
	const want = state();
	expect(total).toBeGreaterThan(12);

	for (const lost of [false, true])
		for (let last = 1; last < total; last++) {
			({ vaults, entries, folders, metas, places } =
				structuredClone(start));
			writes = [];
			before = (_w, count) => {
				if (count > last) offline();
			};
			after = (_w, count) => {
				if (lost && count >= last) offline();
			};
			await open();
			const { left } = await convertFolders();
			expect(left, `${last} ${lost}`).toBeGreaterThan(0);
			expect(writes).toHaveLength(last);
			before = after = () => {};
			await open();
			expect(await convertFolders()).toEqual({ left: 0 });
			expect(state(), `${last} ${lost}`).toEqual(want);
		}
});

test('a lock after any write stops the run, and the next unlock finishes it', async () => {
	sample();
	const start = structuredClone({ vaults, entries, folders, metas, places });
	await open();
	await convertFolders();
	const total = writes.length;
	const want = state();
	for (let last = 1; last < total; last++) {
		({ vaults, entries, folders, metas, places } = structuredClone(start));
		writes = [];
		const items = await open();
		after = (_w, count) => {
			if (count !== last) return;
			account.open = false;
			items.clear();
		};
		expect((await convertFolders()).left).toBeGreaterThan(0);
		expect(writes).toHaveLength(last);
		after = () => {};
		await open();
		expect(await convertFolders()).toEqual({ left: 0 });
		expect(state(), String(last)).toEqual(want);
	}
});

test('two devices at the same moment lose nothing and make nothing twice', async () => {
	sample();
	const start = structuredClone({ vaults, entries, folders, metas, places });
	await open();
	await convertFolders();
	const total = writes.length;
	const want = state();
	// The other device runs through whole just before write `at` of this one.
	for (let at = 1; at <= total; at++) {
		({ vaults, entries, folders, metas, places } = structuredClone(start));
		writes = [];
		await open();
		let other: ReturnType<typeof state> | undefined;
		before = (_w, count) => {
			if (count !== at || other) return;
			// Its writes, straight into the server.
			for (const [id, tree] of want.trees as [string, Node[]][])
				if (JSON.stringify(treeOf(id)) !== JSON.stringify(tree))
					setTree(id, tree);
			if (!vaults.some((v) => v.data))
				vaults.push(vaultDto('d1', { data: true }));
			const own = vaults.find((v) => v.data)!.id;
			for (const { id, parentId, name } of want.collections)
				if (!entries.some((e) => e.id === id))
					entries.push(
						itemDto(id, own, {
							data: JSON.stringify({
								kind: 'collection',
								name,
								parentId: parentId ?? undefined,
							}),
						})
					);
			for (const [id, folderId] of want.places)
				if (folderId && placeRow(id as string) !== folderId)
					put(places, id as string, { collections: [], folderId });
			for (const [id, meta] of want.metas as [string, MetaValue][])
				if (JSON.stringify(metaOf(id)) !== JSON.stringify(meta))
					put(metas, id, meta);
			for (const f of folders) f.deletedAt ??= 'now';
			other = state();
		};
		await convertFolders();
		expect(other).toBeDefined();
		before = () => {};
		await open();
		expect(await convertFolders()).toEqual({ left: 0 });
		expect(state(), String(at)).toEqual(want);
	}
});

test('two devices running side by side end in the same state', async () => {
	sample();
	const start = structuredClone({ vaults, entries, folders, metas, places });
	await open();
	await convertFolders();
	const want = state();
	/// Its own modules, so its own stores and its own run.
	const device = async () => {
		vi.resetModules();
		const pinia = await import('pinia');
		pinia.setActivePinia(pinia.createPinia());
		const session = await import('../stores/session');
		session.useSessionStore().user = { id: 'u1', email: 'a@b.c' };
		const { useItemsStore } = await import('../stores/items');
		await useItemsStore().load();
		return (await import('./convertFolders')).convertFolders;
	};
	// The second one starts a little later each time.
	for (let lag = 0; lag < 120; lag += 7) {
		({ vaults, entries, folders, metas, places } = structuredClone(start));
		writes = [];
		const [a, b] = [await device(), await device()];
		const first = a();
		for (let i = 0; i < lag; i++) await Promise.resolve();
		await Promise.all([first, b()]);
		await open();
		expect(await convertFolders()).toEqual({ left: 0 });
		expect(state(), String(lag)).toEqual(want);
	}
});

test('a place, a folder or a collection made elsewhere meanwhile stays as it is', async () => {
	addFolder('a');
	addFolder('b');
	addEntry('p1', 'v1', 'a');
	addEntry('p2', 'v1', 'b');
	addEntry('w1', 'o1', 'a');
	// Placed already, elsewhere or by a run that broke off.
	addEntry('p3', 'v1', 'a');
	setTree('v1', [node('x'), node('b', 'x', 'renamed')]);
	put(places, 'p3', { collections: [], folderId: 'x' });
	await open();
	// The other device: `p1` is placed in `x`, collection `a` exists.
	put(places, 'p1', { collections: [], folderId: 'x' });
	vaults.push(vaultDto('d1', { data: true }));
	entries.push(
		itemDto('a', 'd1', {
			data: JSON.stringify({ kind: 'collection', name: 'theirs' }),
		})
	);
	await convertFolders();
	expect(placeRow('p1')).toBe('x');
	// This run did not know better: the next one, after a sync, does.
	await open();
	expect(await convertFolders()).toEqual({ left: 0 });
	expect(placeRow('p1')).toBe('x');
	expect(placeRow('p2')).toBe('b');
	expect(placeRow('p3')).toBe('x');
	expect(treeOf('v1')).toEqual([
		node('x'),
		node('b', 'x', 'renamed'),
		node('a'),
	]);
	expect(collections()).toEqual([node('a', null, 'theirs')]);
	expect(metaOf('w1')).toMatchObject({ folderId: null, collections: ['a'] });
	expect(liveFolders()).toEqual([]);
});

test('429 and offline end the run, a later one goes on', async () => {
	for (const error of [
		apiError('RATE', 429),
		new TypeError('Failed to fetch'),
		apiError('', 503),
	]) {
		folders = [];
		entries = [];
		metas = new Map();
		places = new Map();
		vaults = [
			vaultDto('v1'),
			vaultDto('o1', { orgId: 'org', via: 'member' }),
		];
		addFolder('a');
		addEntry('p1', 'v1', 'a');
		addEntry('p2', 'v1', 'a');
		addEntry('w1', 'o1', 'a');
		let tried = 0;
		before = (w) => {
			if (w !== 'place p1') return;
			tried++;
			throw error;
		};
		writes = [];
		await open();
		// The folder and its entries; the other vault is not tried either.
		expect(await convertFolders()).toEqual({ left: 4 });
		expect(writes).toEqual(['tree v1']);
		expect(tried).toBe(1);
		before = () => {};
		await open();
		expect(await convertFolders()).toEqual({ left: 0 });
		expect(liveFolders()).toEqual([]);
	}
});

test('metas or folders that do not open keep every old folder, the readable rest is converted', async () => {
	addFolder('a');
	addFolder('empty');
	addFolder('locked');
	addFolder('child', 'locked');
	folders.find((f) => f.id === 'locked')!.name = 'broken';
	addEntry('p1', 'v1', 'a');
	addEntry('p2', 'v1', 'a');
	addEntry('p3', 'v1', 'child');
	addEntry('p4', 'v1', 'locked');
	metas.get('p2')!.data = 'broken';
	account.sealed = [{ keyId: 1 }];
	await open();
	const { left } = await convertFolders();
	// `a`, `empty`, `child` and the entries `p3`, `p4`.
	expect(left).toBe(5);
	expect(writes).toEqual(['tree v1', 'place p1', 'meta p1']);
	expect(treeOf('v1')).toEqual([node('a')]);
	expect(metaOf('p3').folderId).toBe('child');
	// Each later run leaves the server alone.
	writes = [];
	await open();
	await convertFolders();
	expect(writes).toEqual([]);

	// Everything opens again.
	account.sealed = [];
	folders.find((f) => f.id === 'locked')!.name = '"locked"';
	metas.get('p2')!.data = JSON.stringify({ folderId: 'a', tags: ['x'] });
	await open();
	expect(await convertFolders()).toEqual({ left: 0 });
	expect(treeOf('v1')).toEqual([
		node('a'),
		node('locked'),
		node('child', 'locked'),
		node('empty'),
	]);
	expect(['p1', 'p2', 'p3', 'p4'].map(placeRow)).toEqual([
		'a',
		'a',
		'child',
		'locked',
	]);
	expect(liveFolders()).toEqual([]);
});

test('a vault that cannot take folders now is skipped, the others go on', async () => {
	const cases: [string, () => void, string[]][] = [
		['unreadable tree', () => (vaultRow('v1').folders = 'broken'), []],
		[
			'rotating',
			() =>
				(vaultRow('v1').rotating = {
					by: 'x',
					heartbeatAt: '',
					fromGrant: null,
					link: null,
				}),
			[],
		],
		[
			'refused',
			() =>
				(before = (w) => {
					if (w === 'tree v1') {
						writes.push('refused');
						throw apiError('WC-SUS', 409);
					}
				}),
			['refused'],
		],
	];
	for (const [name, change, extra] of cases) {
		folders = [];
		entries = [];
		metas = new Map();
		places = new Map();
		writes = [];
		vaults = [vaultDto('v1'), vaultDto('v2')];
		addFolder('a');
		addFolder('b');
		addEntry('p1', 'v1', 'a');
		addEntry('p2', 'v1', 'b');
		addEntry('q1', 'v2', 'a');
		change();
		await open();
		// `a`, `b`, `p1`, `p2`.
		expect(await convertFolders(), name).toEqual({ left: 4 });
		expect(writes, name).toEqual([
			...extra,
			'tree v2',
			'place q1',
			'meta q1',
		]);
		expect(metaOf('p1').folderId).toBe('a');
		before = () => {};
	}
});

test('an entry that waits offline, does not open or lies in a locked vault keeps its folder', async () => {
	addFolder('a');
	addEntry('p1', 'v1', 'a');
	addEntry('p2', 'v1', 'a', {}, { data: 'broken' });
	addEntry('p3', 'v2', 'a');
	addEntry('w1', 'o1', 'a', {}, { data: 'broken' });
	vaultRow('v2').grant.envelope = 'broken';
	account.sealed = [{ keyId: 1 }];
	const queue = [
		{ id: 'q', kind: 'trash', itemId: 'p1', vaultId: 'v1', revision: 1 },
	] as PendingEntry[];
	setPendingStore(() => ({
		getValue: async () => queue,
		setValue: async () => {},
		removeValue: async () => {},
	}));
	const items = await open();
	expect(items.locked).toHaveLength(1);
	items.pending = queue;
	// The folder and three entries; one of an org's needs only the own meta.
	expect(await convertFolders()).toEqual({ left: 4 });
	expect(['p1', 'p2', 'p3', 'w1'].map((id) => metaOf(id).folderId)).toEqual([
		'a',
		'a',
		'a',
		null,
	]);
	expect(placeRow('p1')).toBeNull();
	expect(liveFolders()).toEqual(['a']);
});

test('too deep, too many or without a name: that part keeps its old folder', async () => {
	for (let i = 1; i <= 22; i++)
		addFolder(`d${i}`, i > 1 ? `d${i - 1}` : null);
	addFolder('blank', null, '');
	addEntry('p1', 'v1', 'd20');
	addEntry('p2', 'v1', 'd22');
	addEntry('p3', 'v1', 'blank');
	addEntry('w1', 'o1', 'd22');
	await open();
	// 22 levels and `blank`, `p2`, `p3`.
	expect(await convertFolders()).toEqual({ left: 25 });
	expect(placeRow('p1')).toBe('d20');
	expect(metaOf('p2').folderId).toBe('d22');
	expect(metaOf('p3').folderId).toBe('blank');
	// A collection may lie as deep as it did.
	expect(metaOf('w1')).toMatchObject({ collections: ['d22'] });

	folders = [];
	metas = new Map();
	entries = [];
	vaults = [vaultDto('v1')];
	setTree(
		'v1',
		Array.from({ length: 999 }, (_, i) => node(`n${i}`))
	);
	addFolder('a');
	addFolder('b');
	addEntry('p1', 'v1', 'a');
	addEntry('p2', 'v1', 'b');
	await open();
	expect(await convertFolders()).toEqual({ left: 2 });
	expect(placeRow('p1')).toBe('a');
	expect(metaOf('p2').folderId).toBe('b');
	expect(liveFolders()).toEqual(['b']);
});

test('a circle of folders ends, a long name is cut for a collection only', async () => {
	const long = '🔑'.repeat(90) + 'x'.repeat(20);
	addFolder('a', 'b');
	addFolder('b', 'a');
	addFolder('long', null, long);
	addEntry('p1', 'v1', 'a');
	addEntry('w1', 'o1', 'long');
	addEntry('p2', 'v1', 'long');
	await open();
	expect(await convertFolders()).toEqual({ left: 0 });
	expect(treeOf('v1')).toEqual([
		node('b'),
		node('a', 'b'),
		node('long', null, long),
	]);
	expect(collections()).toEqual([
		node('long', null, '🔑'.repeat(90) + 'x'.repeat(10)),
	]);
});

test('an entry that comes back after its folder went finds it by its id', async () => {
	addFolder('net');
	addFolder('lan', 'net');
	addEntry('w1', 'o1', 'lan');
	// Deleted by the user long ago: the top level, and no request for it.
	addEntry('p1', 'v1', 'old');
	// No access now: the sync names neither the entry nor its meta.
	const [entry, meta] = [entries.shift()!, metas.get('w1')!];
	metas.delete('w1');
	await open();
	expect(await convertFolders()).toEqual({ left: 0 });
	expect(treeOf('v1')).toEqual([node('net'), node('lan', 'net')]);
	expect(liveFolders()).toEqual([]);

	entries.push(entry);
	metas.set('w1', meta);
	writes = [];
	await open();
	expect(await convertFolders()).toEqual({ left: 0 });
	expect(collections()).toEqual([node('net'), node('lan', 'net')]);
	expect(metaOf('w1')).toMatchObject({
		folderId: null,
		collections: ['lan'],
	});
	expect(writes.filter((w) => w.endsWith('p1'))).toEqual([]);
});

test('a collection the user deleted meanwhile is not made again and blocks nothing', async () => {
	addFolder('a');
	addFolder('b', 'a');
	addEntry('w1', 'o1', 'a', { tags: ['x'] });
	addEntry('w2', 'o1', 'b');
	vaults.push(vaultDto('d1', { data: true }));
	entries.push(itemDto('a', 'd1', { data: null, purgedAt: 'now' }));
	await open();
	expect(await convertFolders()).toEqual({ left: 0 });
	expect(metaOf('w1')).toMatchObject({
		folderId: null,
		tags: ['x'],
		collections: [],
	});
	expect(metaOf('w2').collections).toEqual(['b']);
	expect(collections()).toEqual([node('b', 'a')]);
	expect(liveFolders()).toEqual([]);
});

test('an entry the server no longer lets this account write is left, not the rest', async () => {
	addFolder('a');
	addEntry('w1', 'o1', 'a');
	addEntry('w2', 'o1', 'a');
	before = (w) => {
		if (w === 'meta w1') throw apiError('IT-NF', 404);
	};
	await open();
	expect(await convertFolders()).toEqual({ left: 2 });
	expect(metaOf('w2').collections).toEqual(['a']);
	expect(useDataStore().collections({ kind: 'user' })).toHaveLength(1);
});

test('one run at a time, started by each load but not by its own', async () => {
	addFolder('a');
	addEntry('w1', 'o1', 'a');
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	const items = useItemsStore();
	startFolderConversion();
	// The collection is refused for good: each run asks once.
	let asked = 0;
	before = (w) => {
		if (!w.startsWith('collection')) return;
		asked++;
		throw apiError('IT-EX', 409);
	};
	const settled = () => new Promise((done) => setTimeout(done, 20));
	await items.load();
	expect(convertFolders()).toBe(convertFolders());
	await settled();
	expect(asked).toBe(1);
	await items.load();
	await settled();
	expect(asked).toBe(2);
	before = () => {};
	await items.load();
	await settled();
	expect(metaOf('w1').collections).toEqual(['a']);
	expect(liveFolders()).toEqual([]);
	// Locking empties the lists: nothing to do.
	writes = [];
	items.clear();
	await settled();
	expect(writes).toEqual([]);
});

test('many entries go in portions, so the requests of the user still pass', async () => {
	addFolder('a');
	for (let i = 0; i < 150; i++) addEntry(`w${i}`, 'o1', 'a');
	await open();
	vi.useFakeTimers();
	const run = convertFolders();
	await vi.advanceTimersByTimeAsync(29_000);
	const first = writes.length;
	expect(first).toBeGreaterThan(50);
	expect(first).toBeLessThan(150);
	await vi.advanceTimersByTimeAsync(2_000);
	expect(await run).toEqual({ left: 0 });
});

test('an entry moved to another folder during the run waits for the next one', async () => {
	addFolder('a');
	addFolder('b');
	addEntry('p1', 'v1', 'a');
	addEntry('p2', 'v1', 'a');
	addEntry('w1', 'o1', 'a');
	const items = await open();
	// While `p1` is under way, before `p2` and `w1`.
	before = (w) => {
		if (w !== 'meta p1') return;
		for (const id of ['p2', 'w1']) items.metas.get(id)!.folderId = 'b';
		for (const id of ['p2', 'w1'])
			put(metas, id, { ...metaOf(id), folderId: 'b' });
	};
	// `b`, which is in use now, and both entries.
	expect(await convertFolders()).toEqual({ left: 3 });
	expect(placeRow('p2')).toBeNull();
	expect(metaOf('w1')).toMatchObject({ folderId: 'b', collections: [] });
	before = () => {};
	await open();
	expect(await convertFolders()).toEqual({ left: 0 });
	expect(['p1', 'p2'].map(placeRow)).toEqual(['a', 'b']);
	expect(metaOf('w1')).toMatchObject({ folderId: null, collections: ['b'] });
});

test('locked during the pause, another account unlocks: only its own run writes', async () => {
	addFolder('a');
	for (let i = 0; i < 150; i++) addEntry(`w${i}`, 'o1', 'a');
	const items = await open();
	vi.useFakeTimers();
	const first = convertFolders();
	await vi.advanceTimersByTimeAsync(1_000);
	expect(writes.length).toBeLessThan(150);

	items.clear();
	writes = [];
	useSessionStore().user = { id: 'u2', email: 'b@b.c' };
	vaults = [vaultDto('v9')];
	entries = [];
	folders = [];
	metas = new Map();
	places = new Map();
	addFolder('x');
	addEntry('p9', 'v9', 'x');
	await items.load();
	const second = convertFolders();
	expect(second).not.toBe(first);
	expect(await second).toEqual({ left: 0 });
	const own = ['tree v9', 'place p9', 'meta p9', 'delete x'];
	expect(writes).toEqual(own);
	await vi.advanceTimersByTimeAsync(60_000);
	expect((await first).left).toBeGreaterThan(0);
	expect(writes).toEqual(own);
});

test('an unexpected error ends the run without a rejection', async () => {
	addFolder('a');
	addEntry('p1', 'v1', 'a');
	const items = await open();
	items.placeOf = () => {
		throw new Error('BUG');
	};
	expect(await convertFolders()).toEqual({ left: 2 });
	expect(writes).toEqual([]);
});
