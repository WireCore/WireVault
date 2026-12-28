import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

// Sealed texts are JSON here, bound to id and key version as the real ones.
const crypto = vi.hoisted(() => ({
	deriveUserDataKey: vi.fn(),
	unwrapVaultKey: vi.fn(),
	openVaultName: vi.fn(),
	sealVaultFolders: vi.fn(),
	openVaultFolders: vi.fn(),
	openItemKey: vi.fn(),
	openItem: vi.fn(),
	openDataRecord: vi.fn(),
	sealItemKey: vi.fn(),
	sealItemOrgMeta: vi.fn(),
	openItemOrgMeta: vi.fn(),
	unwrapItemGrant: vi.fn(),
	releaseKey: vi.fn(),
}));
const api = vi.hoisted(() => ({
	sync: vi.fn(),
	putFolders: vi.fn(),
	putOrgMeta: vi.fn(),
	moveItem: vi.fn(),
	people: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('../lib/orgApi', () => ({}));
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
vi.mock('./orgs', () => ({
	useOrgsStore: () => ({
		orgs: [],
		openChain: async () => {},
		afterSync: async () => {},
		membershipHandle: () => 20,
	}),
}));

import { unreachable } from '../lib/offlineCache';
import type { Node } from '../lib/tree';
import { useItemsStore } from './items';
import { useSessionStore } from './session';

const apiError = (code: string, status: number, body: unknown = null) =>
	Object.assign(new Error(code), { code, status, body });
const seal = (id: string, version: number, value: unknown) =>
	JSON.stringify({ id, version, value });
const open = (text: string, id: string, version: number) => {
	const sealed = (text.startsWith('{') ? JSON.parse(text) : {}) as {
		id?: string;
		version?: number;
		value?: unknown;
	};
	if (sealed.id !== id || sealed.version !== version)
		throw new Error('DECRYPT_FAILED');
	return sealed.value;
};
const vaultDto = (id: string, over: object = {}) => ({
	id,
	name: 'n',
	keyVersion: 1,
	revision: 1,
	role: 'manage',
	grant: { envelope: 'grant', keyVersion: 1 },
	orgId: null as string | null,
	via: 'user',
	teamId: null,
	keyStale: false,
	exposedAt: null,
	rotating: null,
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
	data: 'd',
	revision: 1,
	deletedAt: null,
	purgedAt: null,
	updatedAt: '2026-01-01T00:00:00Z',
	editedAt: '2026-01-01T00:00:00Z',
	...over,
});
type OrgMetaRow = {
	itemId: string;
	data: string;
	itemKeyVersion: number;
	revision: number;
};
const folder = (id: string, parentId: string | null = null, name = id) => ({
	id,
	parentId,
	name,
});
const add = (id: string) => (list: Node[]) => [...list, folder(id)];

// The fake server's state.
let vaults: ReturnType<typeof vaultDto>[];
let entries: ReturnType<typeof itemDto>[];
let places: Map<string, OrgMetaRow>;
let shared: object[];
const row = (id: string) => vaults.find((v) => v.id === id)!;
const storeTree = (id: string, tree: object, revision = 1) =>
	Object.assign(row(id), {
		folders: seal(id, row(id).keyVersion, tree),
		foldersRevision: revision,
	});
const treeOf = (id: string) => open(row(id).folders!, id, row(id).keyVersion);
const storePlace = (itemId: string, value: object, revision = 1) =>
	places.set(itemId, {
		itemId,
		data: seal(itemId, 1, value),
		itemKeyVersion: 1,
		revision,
	});
const placeRow = (id: string) => {
	const m = places.get(id)!;
	return open(m.data, id, m.itemKeyVersion);
};

beforeEach(async () => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	vaults = [vaultDto('v1'), vaultDto('v2')];
	entries = [itemDto('i1', 'v1')];
	places = new Map();
	shared = [];
	let handle = 100;
	crypto.deriveUserDataKey.mockResolvedValue(50);
	crypto.unwrapVaultKey.mockResolvedValue(60);
	crypto.openVaultName.mockResolvedValue('Name');
	crypto.openItemKey.mockImplementation(async () => ++handle);
	crypto.openItem.mockImplementation(async () => ({
		type: 'login',
		templateVersion: 1,
		title: 'T',
		sections: [],
	}));
	crypto.openDataRecord.mockResolvedValue({
		kind: 'collection',
		name: 'C',
	});
	crypto.sealItemKey.mockResolvedValue('ik');
	crypto.unwrapItemGrant.mockImplementation(async () => ++handle);
	crypto.releaseKey.mockResolvedValue(undefined);
	crypto.sealVaultFolders.mockImplementation(
		async (_k, id: string, v: number, tree: unknown) => seal(id, v, tree)
	);
	crypto.openVaultFolders.mockImplementation(
		async (_k: number, id: string, v: number, text: string) =>
			open(text, id, v)
	);
	crypto.sealItemOrgMeta.mockImplementation(
		async (_k, id: string, v: number, value: unknown) => seal(id, v, value)
	);
	crypto.openItemOrgMeta.mockImplementation(
		async (_k: number, text: string, id: string, v: number) =>
			open(text, id, v)
	);
	api.sync.mockImplementation(async () => ({
		vaults: vaults.map((v) => ({ ...v })),
		items: entries.map((i) => ({ ...i })),
		folders: [],
		metas: [],
		orgMetas: [...places.values()],
		shared,
		orgs: [],
	}));
	api.putFolders.mockImplementation(
		async (
			id: string,
			revision: number,
			body: { data: string; keyVersion: number }
		) => {
			const v = row(id);
			if (body.keyVersion !== v.keyVersion) throw apiError('RO-VER', 409);
			if (revision !== v.foldersRevision)
				throw apiError('S-CF', 409, {
					current: { data: v.folders, revision: v.foldersRevision },
				});
			v.folders = body.data;
			return { revision: ++v.foldersRevision };
		}
	);
	api.putOrgMeta.mockImplementation(
		async (
			id: string,
			body: { data: string; itemKeyVersion: number },
			expected?: number
		) => {
			const revision = expected ?? 0;
			const now = places.get(id);
			const item = entries.find((e) => e.id === id)!;
			if (body.itemKeyVersion !== item.itemKeyVersion)
				throw apiError('RO-VER', 409);
			if ((now?.revision ?? 0) !== revision)
				throw apiError('S-CF', 409, { current: now ?? null });
			places.set(id, { itemId: id, ...body, revision: revision + 1 });
			return { revision: revision + 1 };
		}
	);
	api.moveItem.mockImplementation(
		async (id: string, revision: number, body: { vaultId: string }) => {
			const item = entries.find((e) => e.id === id)!;
			if (row(item.vaultId).orgId !== row(body.vaultId).orgId)
				places.delete(id);
			item.vaultId = body.vaultId;
			return { revision: revision + 1 };
		}
	);
});

test('a vault opens with its folder tree; one that does not open is marked and never overwritten', async () => {
	storeTree('v1', { folders: [folder('a'), folder('b', 'a')] });
	row('v2').folders = 'broken';
	row('v2').foldersRevision = 4;
	const items = useItemsStore();
	await items.load();
	const [v1, v2] = ['v1', 'v2'].map((id) =>
		items.vaults.find((v) => v.id === id)!
	);
	expect(v1.folders).toEqual([folder('a'), folder('b', 'a')]);
	expect(v1.foldersUnreadable).toBe(false);
	expect(v2.folders).toEqual([]);
	expect(v2.foldersUnreadable).toBe(true);
	await expect(items.changeFolders('v2', add('x'))).rejects.toThrow(
		'FOLDERS_UNREADABLE'
	);
	expect(api.putFolders).not.toHaveBeenCalled();

	// It became unreadable since the load: the conflict shows it.
	row('v1').folders = 'broken';
	row('v1').foldersRevision = 2;
	await expect(items.changeFolders('v1', add('x'))).rejects.toThrow(
		'FOLDERS_UNREADABLE'
	);
	expect(row('v1').folders).toBe('broken');
	// Any other failure says what it is: the tree may be fine.
	crypto.openVaultFolders.mockRejectedValueOnce(
		new Error('UNKNOWN_KEY_HANDLE')
	);
	await expect(items.changeFolders('v1', add('x'))).rejects.toThrow(
		'UNKNOWN_KEY_HANDLE'
	);
});

test('changeFolders keeps the folders of both sides on a conflict and every unknown key', async () => {
	const items = useItemsStore();
	await items.load();
	await items.changeFolders('v1', add('mine'));
	// Revision 0: none was stored yet.
	expect(api.putFolders.mock.calls[0][1]).toBe(0);
	// Another device wrote meanwhile, with keys this version does not know.
	storeTree(
		'v1',
		{
			folders: [folder('mine'), { ...folder('theirs'), color: 'red' }],
			order: 'manual',
		},
		2
	);
	await items.changeFolders('v1', (list) => [
		// Built anew by a caller that knows nothing of the other keys.
		...list.map(({ id, parentId, name }) => ({
			id,
			parentId,
			name: name.toUpperCase(),
		})),
		folder('new'),
	]);
	expect(treeOf('v1')).toEqual({
		folders: [
			folder('mine', null, 'MINE'),
			{ ...folder('theirs', null, 'THEIRS'), color: 'red' },
			folder('new'),
		],
		order: 'manual',
	});
	expect(items.vaults[0].folders.map((f) => f.id)).toEqual([
		'mine',
		'theirs',
		'new',
	]);
	// A tree a rotation dropped: the revision went up, nothing is stored.
	Object.assign(row('v1'), { folders: null, foldersRevision: 4 });
	await items.changeFolders('v1', add('again'));
	expect(treeOf('v1')).toEqual({ folders: [folder('again')] });

	// A second conflict in a row goes up.
	api.putFolders.mockClear();
	api.putFolders.mockRejectedValue(
		apiError('S-CF', 409, { current: { data: null, revision: 9 } })
	);
	await expect(items.changeFolders('v1', add('x'))).rejects.toThrow('S-CF');
	expect(api.putFolders).toHaveBeenCalledTimes(2);
});

test('the vaults keep the order of the sync, however long their trees take to open', async () => {
	storeTree('v1', { folders: [folder('a')] });
	const items = useItemsStore();
	await items.load();
	expect(items.vaults.map((v) => v.id)).toEqual(['v1', 'v2']);
});

test('two quick changes of a tree run one after the other', async () => {
	const items = useItemsStore();
	await items.load();
	await Promise.all([
		items.changeFolders('v1', add('a')),
		items.changeFolders('v1', add('b')),
	]);
	expect(treeOf('v1')).toEqual({ folders: [folder('a'), folder('b')] });
	expect(api.putFolders.mock.calls.map((c) => c[1] as number)).toEqual([
		0, 1,
	]);
});

test('after a rotation elsewhere (RO-VER) the tree is loaded and written once more under the new key', async () => {
	storeTree('v1', { folders: [folder('a')] });
	const items = useItemsStore();
	await items.load();
	Object.assign(row('v1'), {
		keyVersion: 2,
		grant: { envelope: 'grant', keyVersion: 2 },
	});
	// Resealed: another text, the same revision.
	storeTree('v1', { folders: [folder('a'), folder('c')] });
	await items.changeFolders('v1', add('b'));
	expect(treeOf('v1')).toEqual({
		folders: [folder('a'), folder('c'), folder('b')],
	});
	api.putFolders.mockClear();
	api.putFolders.mockRejectedValue(apiError('RO-VER', 409));
	await expect(items.changeFolders('v1', add('x'))).rejects.toThrow('RO-VER');
	expect(api.putFolders).toHaveBeenCalledTimes(2);
});

test('a folder never goes below itself or deeper than 20 levels; a circle already there blocks nothing', async () => {
	const chain = Array.from({ length: 20 }, (_, n) =>
		folder(`f${n}`, n ? `f${n - 1}` : null)
	);
	storeTree('v1', {
		folders: [...chain, folder('x', 'y'), folder('y', 'x')],
	});
	const items = useItemsStore();
	await items.load();
	const move = (id: string, parentId: string | null) =>
		items.changeFolders('v1', (list) =>
			list.map((f) => (f.id === id ? { ...f, parentId } : f))
		);
	await expect(move('f1', 'f5')).rejects.toThrow('FOLDER_CYCLE');
	await expect(move('f1', 'f1')).rejects.toThrow('FOLDER_CYCLE');
	await expect(
		items.changeFolders('v1', (l) => [...l, folder('deep', 'f19')])
	).rejects.toThrow('FOLDER_TOO_DEEP');
	expect(api.putFolders).not.toHaveBeenCalled();
	await items.changeFolders('v1', (l) => [...l, folder('ok', 'f18')]);
	// Out of the circle.
	await move('x', null);
	expect(items.vaults[0].folders.find((f) => f.id === 'x')?.parentId).toBe(
		null
	);
});

test('a tree too large to seal is refused with the code of the core, and the store stays', async () => {
	const items = useItemsStore();
	await items.load();
	crypto.sealVaultFolders.mockRejectedValueOnce(new Error('ITEM_TOO_LARGE'));
	await expect(items.changeFolders('v1', add('a'))).rejects.toThrow(
		'ITEM_TOO_LARGE'
	);
	expect(items.vaults[0].folders).toEqual([]);
	// The queue goes on after a failure.
	await items.changeFolders('v1', add('b'));
	expect(treeOf('v1')).toEqual({ folders: [folder('b')] });
});

test('placeItem keeps collections and unknown keys, in a private vault too; quick changes run in order', async () => {
	storeTree('v1', { folders: [folder('a'), folder('b')] });
	storePlace('i1', { collections: ['c9'], folderId: 'a', later: { x: 1 } });
	const items = useItemsStore();
	await items.load();
	expect(items.placeOf('i1')).toBe('a');
	await Promise.all([
		items.placeItem('i1', 'b'),
		items.placeItem('i1', 'a'),
		items.placeItem('i1', 'b'),
	]);
	expect(items.placeOf('i1')).toBe('b');
	expect(placeRow('i1')).toEqual({
		collections: ['c9'],
		folderId: 'b',
		later: { x: 1 },
	});
	expect(api.putOrgMeta).toHaveBeenCalledTimes(3);

	// Changed elsewhere: only the place changes on top of the stored state.
	storePlace('i1', { collections: ['c8'], folderId: 'a', later: 2 }, 9);
	await items.placeItem('i1', null);
	expect(placeRow('i1')).toEqual({
		collections: ['c8'],
		folderId: null,
		later: 2,
	});
	expect(items.placeOf('i1')).toBeNull();
});

test('a place in a folder that is gone counts as the top level', async () => {
	storeTree('v1', { folders: [folder('a')] });
	storePlace('i1', { folderId: 'a' });
	const items = useItemsStore();
	await items.load();
	expect(items.placeOf('i1')).toBe('a');
	await items.changeFolders('v1', () => []);
	expect(items.placeOf('i1')).toBeNull();
	expect(items.items.has('i1')).toBe(true);
	expect(items.placeOf('unknown')).toBeNull();
});

test('an org meta without folderId, as 0.1.0-rc.3 writes it, puts the item at the top level', async () => {
	storeTree('v1', { folders: [folder('a')] });
	storePlace('i1', { collections: ['c1'], folderId: 'a' });
	const items = useItemsStore();
	await items.load();
	expect(items.placeOf('i1')).toBe('a');
	storePlace('i1', { collections: ['c1'] }, 2);
	await items.load();
	expect(items.placeOf('i1')).toBeNull();
	expect(items.items.has('i1')).toBe(true);
	expect(items.orgMetas.get('i1')?.collections).toEqual(['c1']);
	// It can be put back.
	await items.placeItem('i1', 'a');
	expect(items.placeOf('i1')).toBe('a');
});

test('setCollection leaves the folder of an item', async () => {
	vaults = [
		vaultDto('v1', { orgId: 'o1', via: 'member' }),
		vaultDto('v2'),
		vaultDto('d1', { orgId: 'o1', via: 'member', data: true }),
	];
	entries.push(itemDto('c1', 'd1'));
	storeTree('v1', { folders: [folder('a')] });
	storePlace('i1', { collections: [], folderId: 'a', later: 1 });
	const items = useItemsStore();
	await items.load();
	await items.setCollection('i1', 'c1', true);
	expect(placeRow('i1')).toEqual({
		collections: ['c1'],
		folderId: 'a',
		later: 1,
	});
	expect(items.placeOf('i1')).toBe('a');
});

test('a place that does not open is never overwritten', async () => {
	storePlace('i1', { folderId: 'a' });
	places.get('i1')!.data = 'broken';
	const items = useItemsStore();
	await items.load();
	expect(items.placeOf('i1')).toBeNull();
	await expect(items.placeItem('i1', 'a')).rejects.toThrow(
		'ORG_META_UNREADABLE'
	);
	// Refused before the item goes: it would arrive without its place.
	await expect(items.moveToVault('i1', 'v2', 'z')).rejects.toThrow(
		'ORG_META_UNREADABLE'
	);
	expect(api.moveItem).not.toHaveBeenCalled();
	expect(api.putOrgMeta).not.toHaveBeenCalled();
});

test('an item shared with me has no place here: null, no error, no write', async () => {
	shared = [
		{
			...itemDto('s1', 'foreign'),
			orgId: null,
			role: 'write',
			grants: [
				{
					id: 'g1',
					granteeType: 'user',
					granteeId: 'u1',
					granteeKeyId: 1,
					role: 'write',
					keyVersion: 1,
					envelope: 'e',
					senderType: 'user',
					senderKeyId: 1,
					createdBy: 'u2',
				},
			],
		},
	];
	api.people.mockResolvedValue([
		{
			userId: 'u2',
			name: 'B',
			email: 'b@b.c',
			key: { keyId: 1, publicKey: btoa('k') },
		},
	]);
	storePlace('s1', { collections: [], folderId: 'theirs' });
	const items = useItemsStore();
	await items.load();
	expect(items.shared.has('s1')).toBe(true);
	expect(items.placeOf('s1')).toBeNull();
	await expect(items.placeItem('s1', null)).rejects.toThrow('ITEM_NOT_FOUND');
	expect(api.putOrgMeta).not.toHaveBeenCalled();
});

test('moveToVault places the item in the target folder, or at the top level', async () => {
	// The same folder id in both vaults, as after the conversion.
	storeTree('v1', { folders: [folder('a')] });
	storeTree('v2', { folders: [folder('a'), folder('b')] });
	storePlace('i1', { collections: [], folderId: 'a', later: 1 });
	const items = useItemsStore();
	await items.load();
	await items.moveToVault('i1', 'v2');
	expect(items.placeOf('i1')).toBeNull();
	expect(placeRow('i1')).toMatchObject({ folderId: null, later: 1 });
	await items.moveToVault('i1', 'v1', 'a');
	expect(items.placeOf('i1')).toBe('a');

	// The item moved, its place did not get through: said as such.
	api.putOrgMeta.mockRejectedValueOnce(apiError('X', 500));
	await expect(items.moveToVault('i1', 'v2', 'b')).rejects.toThrow(
		'MOVE_PLACE_FAILED'
	);
	expect(items.items.get('i1')?.vaultId).toBe('v2');
	// Again: it lies there, only the place is missing.
	api.moveItem.mockClear();
	await items.moveToVault('i1', 'v2', 'b');
	expect(items.placeOf('i1')).toBe('b');
	expect(api.moveItem).not.toHaveBeenCalled();
});

test('a move without a folder fails for the place only when the old one shows in the target vault', async () => {
	storeTree('v1', { folders: [folder('a'), folder('b')] });
	storeTree('v2', { folders: [folder('b')] });
	storePlace('i1', { collections: [], folderId: 'a' });
	const items = useItemsStore();
	await items.load();
	// Nobody in v2 knows folder `a`: it is at the top level all the same.
	api.putOrgMeta.mockRejectedValueOnce(apiError('X', 500));
	await items.moveToVault('i1', 'v2');
	expect(items.placeOf('i1')).toBeNull();
	await items.moveToVault('i1', 'v1', 'b');
	api.putOrgMeta.mockRejectedValueOnce(apiError('X', 500));
	await expect(items.moveToVault('i1', 'v2')).rejects.toThrow(
		'MOVE_PLACE_FAILED'
	);
	expect(items.placeOf('i1')).toBe('b');
	await items.moveToVault('i1', 'v2');
	expect(items.placeOf('i1')).toBeNull();
});

test('a move into a folder writes the place even if this device believes it is there', async () => {
	storeTree('v1', { folders: [folder('a')] });
	storeTree('v2', { folders: [folder('a')] });
	storePlace('i1', { collections: [], folderId: 'a' });
	const items = useItemsStore();
	await items.load();
	// Taken out elsewhere since the sync.
	storePlace('i1', { collections: [], folderId: null }, 2);
	await items.moveToVault('i1', 'v2', 'a');
	expect(placeRow('i1')).toMatchObject({ folderId: 'a' });
});

test('a sync read before a tree was written does not bring the old one back', async () => {
	const items = useItemsStore();
	await items.load();
	const old = (await api.sync()) as object;
	let answer!: (value: object) => void;
	api.sync.mockReturnValueOnce(new Promise((r) => (answer = r)));
	const loading = items.load();
	await items.changeFolders('v1', add('a'));
	answer(old);
	await loading;
	expect(items.vaults[0].folders).toEqual([folder('a')]);
	// The next change starts from it, without a conflict.
	api.putFolders.mockClear();
	await items.changeFolders('v1', add('b'));
	expect(api.putFolders).toHaveBeenCalledOnce();
	expect(treeOf('v1')).toEqual({ folders: [folder('a'), folder('b')] });

	// Under another key version the sync counts, whatever the revision.
	Object.assign(row('v1'), {
		keyVersion: 2,
		grant: { envelope: 'grant', keyVersion: 2 },
	});
	storeTree('v1', { folders: [folder('c')] }, 1);
	await items.load();
	expect(items.vaults[0].folders).toEqual([folder('c')]);
});

test('a move to another owner starts without a place, even after one that did not open', async () => {
	vaults[1] = vaultDto('v2', { orgId: 'o1', via: 'member' });
	storeTree('v2', { folders: [folder('b')] });
	storePlace('i1', {});
	places.get('i1')!.data = 'broken';
	const items = useItemsStore();
	await items.load();
	await items.moveToVault('i1', 'v2', 'b');
	expect(placeRow('i1')).toEqual({ collections: [], folderId: 'b' });
	expect(items.placeOf('i1')).toBe('b');
	api.putOrgMeta.mockClear();
	await items.moveToVault('i1', 'v1');
	// The server dropped the row: nothing to write.
	expect(api.putOrgMeta).not.toHaveBeenCalled();
	expect(items.placeOf('i1')).toBeNull();
});

test('a place written while the item moves goes first', async () => {
	storeTree('v1', { folders: [folder('a')] });
	storeTree('v2', { folders: [folder('b')] });
	const items = useItemsStore();
	await items.load();
	await Promise.all([
		items.placeItem('i1', 'a'),
		items.moveToVault('i1', 'v2', 'b'),
	]);
	expect(items.placeOf('i1')).toBe('b');
	expect(placeRow('i1')).toEqual({ collections: [], folderId: 'b' });
});

test('offline, folders and places are read only', async () => {
	storeTree('v1', { folders: [folder('a')] });
	const items = useItemsStore();
	await items.load();
	api.putFolders.mockRejectedValue(new TypeError('Failed to fetch'));
	api.putOrgMeta.mockRejectedValue(new TypeError('Failed to fetch'));
	const refused = [
		await items.changeFolders('v1', add('x')).catch((e: unknown) => e),
		await items.placeItem('i1', 'a').catch((e: unknown) => e),
	];
	for (const error of refused) {
		expect((error as Error).message).toBe('ORGANIZE_OFFLINE');
		expect(unreachable(error)).toBe(true);
	}
	expect(items.vaults[0].folders).toEqual([folder('a')]);
	expect(items.placeOf('i1')).toBeNull();
});

test('an answer older than a load that ran meanwhile does not bring the old tree back', async () => {
	const items = useItemsStore();
	await items.load();
	let done!: (value: { revision: number }) => void;
	api.putFolders.mockReturnValueOnce(new Promise((r) => (done = r)));
	const writing = items.changeFolders('v1', add('a'));
	await vi.waitFor(() => expect(api.putFolders).toHaveBeenCalled());
	storeTree('v1', { folders: [folder('a'), folder('later')] }, 2);
	await items.load();
	done({ revision: 1 });
	await writing;
	expect(items.vaults[0].folders.map((f) => f.id)).toEqual(['a', 'later']);
});

test('a lock while a tree is written keeps the store empty', async () => {
	const items = useItemsStore();
	await items.load();
	let done!: (value: { revision: number }) => void;
	api.putFolders.mockReturnValueOnce(new Promise((r) => (done = r)));
	const writing = items.changeFolders('v1', add('a'));
	await vi.waitFor(() => expect(api.putFolders).toHaveBeenCalled());
	items.clear();
	done({ revision: 1 });
	await writing;
	expect(items.vaults).toEqual([]);
});
