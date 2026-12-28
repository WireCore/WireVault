import { ApiError } from '@wirevault/client/lib/errors';
import { useDataStore } from '@wirevault/client/stores/data';
import { useItemsStore, type VaultInfo } from '@wirevault/client/stores/items';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Org = { id: string; name: string; role: string; wirecloud?: object };
const orgs = vi.hoisted(() => ({ list: [] as Org[] }));
vi.mock('@wirevault/client/stores/orgs', () => ({
	useOrgsStore: () => ({ orgs: orgs.list }),
}));

import {
	areasOf,
	canArrange,
	newScopes,
	nodesOf,
	preset,
	saveNode,
	type Area,
	type NodeEdit,
} from './places';

const vault = (id: string, extra: Partial<VaultInfo> = {}): VaultInfo => ({
	id,
	name: id,
	folders: [],
	foldersUnreadable: false,
	role: 'manage',
	revision: 1,
	keyVersion: 1,
	orgId: null,
	keyStale: false,
	exposedAt: null,
	rotating: null,
	...extra,
});
// `color`: a key only a newer app knows.
const TREE = [
	{ id: 'a', parentId: null, name: 'Netzwerk', color: 'red' },
	{ id: 'b', parentId: 'a', name: 'Router' },
	{ id: 'c', parentId: 'b', name: 'Keller' },
	{ id: 'd', parentId: null, name: 'Bank' },
];
const FOLDERS: Area = { kind: 'folder', vaultId: 'v1' };
const OWN: Area = { kind: 'collection', scope: { kind: 'user' } };
const ORG: Area = { kind: 'collection', scope: { kind: 'org', orgId: 'o1' } };

const collection = (
	id: string,
	name: string,
	parentId?: string,
	vaultId = 'own'
) =>
	useItemsStore().records.set(id, {
		id,
		vaultId,
		revision: 1,
		deletedAt: null,
		record: { kind: 'collection', name, parentId },
	});

beforeEach(() => {
	setActivePinia(createPinia());
	orgs.list = [
		{ id: 'o1', name: 'Nordlicht', role: 'admin' },
		{ id: 'o2', name: 'Südlicht', role: 'member' },
	];
	const items = useItemsStore();
	items.vaults = [
		vault('team', { role: 'write', orgId: 'o1' }),
		vault('v1', { folders: structuredClone(TREE) }),
		vault('reader', { role: 'read', orgId: 'o1' }),
		vault('broken', { foldersUnreadable: true }),
		vault('closed', { suspended: true }),
	];
	items.dataVaults = [vault('own'), vault('orgs', { orgId: 'o1' })];
	collection('k', 'Kunden');
	collection('m', 'Mandanten', 'k');
	collection('p', 'Privates');
	collection('n', 'Betrieb', undefined, 'orgs');
	vi.spyOn(items, 'load').mockResolvedValue(undefined);
});

/// The store's folder change on the tree as `stored` (the server's).
function realChanges(stored = () => nodesOf(FOLDERS)) {
	return vi
		.spyOn(useItemsStore(), 'changeFolders')
		.mockImplementation(async (vaultId, change) => {
			const next = change(stored().map((f) => ({ ...f })));
			useItemsStore().vaults.find((v) => v.id === vaultId)!.folders =
				next;
		});
}
const edit = (over: Partial<NodeEdit>): NodeEdit => ({
	mode: 'new',
	area: FOLDERS,
	id: 'new',
	name: 'Neu',
	parentId: null,
	...over,
});

describe('who may change what', () => {
	it('folders: write right, a readable tree, not read only, not offline', () => {
		const items = useItemsStore();
		const can = (id: string, readOnly = false, offline = false) =>
			canArrange(items, id, readOnly, offline);
		expect(can('v1')).toBe(true);
		expect(can('team')).toBe(true);
		for (const id of ['reader', 'broken', 'closed', 'gone'])
			expect(can(id)).toBe(false);
		expect(can('v1', true)).toBe(false);
		expect(can('v1', false, true)).toBe(false);
		expect(areasOf('folder', false)).toEqual([
			{ kind: 'folder', vaultId: 'team' },
			FOLDERS,
		]);
		expect(areasOf('folder', true)).toEqual([]);
	});

	it('collections: the own ones and those of orgs the user runs', () => {
		expect(newScopes(false)).toEqual([OWN.scope, ORG.scope]);
		expect(newScopes(true)).toEqual([]);
		orgs.list[0].wirecloud = { suspended: true };
		expect(newScopes(false)).toEqual([OWN.scope]);
	});

	it('for an entry: its own org only with write right, nothing on a shared one', () => {
		const items = useItemsStore();
		const at = (vaultId: string, id = 'i') =>
			newScopes(false, { id, vaultId } as never);
		expect(at('v1')).toEqual([OWN.scope]);
		expect(at('team')).toEqual([OWN.scope, ORG.scope]);
		expect(at('reader')).toEqual([OWN.scope]);
		expect(at('closed')).toEqual([]);
		items.shared.set('s', {} as never);
		expect(at('elsewhere', 's')).toEqual([]);
	});
});

describe('what a new one starts from', () => {
	const folder = (current: Parameters<typeof preset>[1]) =>
		preset(areasOf('folder', false), current);
	const group = (current: Parameters<typeof preset>[1]) =>
		preset(areasOf('collection', false), current);

	it('the open vault, folder or collection', () => {
		expect(folder({ kind: 'vault', id: 'team' })).toEqual({
			area: { kind: 'folder', vaultId: 'team' },
			parentId: null,
		});
		expect(folder({ kind: 'folder', vaultId: 'v1', id: 'b' })).toEqual({
			area: FOLDERS,
			parentId: 'b',
		});
		expect(group({ kind: 'collection', id: 'm' })).toEqual({
			area: OWN,
			parentId: 'm',
		});
		expect(group({ kind: 'collection', id: 'n' })).toEqual({
			area: ORG,
			parentId: 'n',
		});
	});

	it('else the private vault or the own collections, at the top', () => {
		expect(folder({ kind: 'all' })).toEqual({
			area: FOLDERS,
			parentId: null,
		});
		// Read only there.
		expect(folder({ kind: 'vault', id: 'reader' })).toEqual({
			area: FOLDERS,
			parentId: null,
		});
		expect(group({ kind: 'vault', id: 'team' })).toEqual({
			area: OWN,
			parentId: null,
		});
		expect(preset([], { kind: 'all' })).toBeNull();
	});
});

describe('names', () => {
	it.each([
		[FOLDERS, 200],
		[OWN, 100],
	])('refuses empty and too long ones before sending', async (area, max) => {
		const change = realChanges();
		const save = vi
			.spyOn(useDataStore(), 'saveCollection')
			.mockResolvedValue('new');
		for (const mode of ['new', 'rename'] as const) {
			await expect(
				saveNode(edit({ mode, area, name: '  ' }))
			).rejects.toThrow('NAME_EMPTY');
			await expect(
				saveNode(edit({ mode, area, name: 'x'.repeat(max + 1) }))
			).rejects.toThrow('NAME_TOO_LONG');
		}
		expect(change).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		// Characters, not UTF-16 units, as the core counts.
		await saveNode(edit({ area, name: ` ${'😀'.repeat(max)} ` }));
	});
});

describe('folders', () => {
	it('a second try after a lost answer makes no second folder', async () => {
		const change = realChanges();
		change.mockImplementationOnce(async (_, next) => {
			useItemsStore().vaults[1].folders = next(nodesOf(FOLDERS));
			throw new Error('ORGANIZE_OFFLINE', { cause: new TypeError() });
		});
		await expect(saveNode(edit({ parentId: 'a' }))).rejects.toThrow(
			'ORGANIZE_OFFLINE'
		);
		await saveNode(edit({ parentId: 'a', name: 'Neuer' }));
		expect(nodesOf(FOLDERS).filter((f) => f.id === 'new')).toEqual([
			{ id: 'new', parentId: 'a', name: 'Neuer' },
		]);
	});

	it('a rename keeps the parent, a move the name, both what others wrote', async () => {
		// The server's tree is newer than what the sheet opened with.
		const theirs = [
			{ ...TREE[0], parentId: 'd', name: 'Netz' },
			...TREE.slice(1),
		];
		realChanges(() => theirs);
		await saveNode(
			edit({ mode: 'rename', id: 'a', name: ' LAN ', parentId: null })
		);
		expect(nodesOf(FOLDERS)[0]).toEqual({
			id: 'a',
			parentId: 'd',
			name: 'LAN',
			color: 'red',
		});
		await saveNode(
			edit({ mode: 'move', id: 'a', name: 'Netzwerk', parentId: null })
		);
		expect(nodesOf(FOLDERS)[0]).toEqual({
			id: 'a',
			parentId: null,
			name: 'Netz',
			color: 'red',
		});
	});

	it('deleting takes the sublevels along and no entry', async () => {
		const items = useItemsStore();
		realChanges();
		items.items.set('i', { id: 'i', vaultId: 'v1' } as never);
		items.orgMetas.set('i', { folderId: 'c', collections: [] });
		await saveNode(edit({ mode: 'delete', id: 'a' }));
		expect(nodesOf(FOLDERS).map((f) => f.id)).toEqual(['d']);
		expect(items.items.has('i')).toBe(true);
		expect(items.placeOf('i')).toBeNull();
	});

	it.each(['rename', 'move', 'delete'] as const)(
		'%s of one deleted elsewhere: says so, reloads, writes nothing',
		async (mode) => {
			const sent = vi.fn();
			realChanges(() => TREE.slice(3)).mockImplementation(
				async (_, change) => void sent(change(TREE.slice(3)))
			);
			await expect(saveNode(edit({ mode, id: 'a' }))).rejects.toThrow(
				'ITEM_NOT_FOUND'
			);
			expect(sent).not.toHaveBeenCalled();
			expect(useItemsStore().load).toHaveBeenCalledOnce();
		}
	);

	it('a parent deleted elsewhere: the same', async () => {
		realChanges();
		await expect(saveNode(edit({ parentId: 'gone' }))).rejects.toThrow(
			'ITEM_NOT_FOUND'
		);
		expect(nodesOf(FOLDERS)).toHaveLength(4);
		expect(useItemsStore().load).toHaveBeenCalledOnce();
	});

	it('offline there is nothing to reload', async () => {
		vi.spyOn(useItemsStore(), 'changeFolders').mockRejectedValue(
			new Error('ORGANIZE_OFFLINE', { cause: new TypeError() })
		);
		await expect(saveNode(edit({}))).rejects.toThrow('ORGANIZE_OFFLINE');
		expect(useItemsStore().load).not.toHaveBeenCalled();
	});
});

describe('collections', () => {
	const saves = () =>
		vi.spyOn(useDataStore(), 'saveCollection').mockResolvedValue('x');

	it('creates under the id of the sheet, below the chosen one', async () => {
		const save = saves();
		await saveNode(edit({ area: ORG, parentId: 'n' }));
		expect(save).toHaveBeenCalledExactlyOnceWith(
			ORG.scope,
			null,
			'Neu',
			'n',
			'new'
		);
	});

	it('a rename takes the live parent, a move the live name', async () => {
		const save = saves();
		const rename = edit({
			mode: 'rename',
			area: OWN,
			id: 'm',
			name: 'Klienten',
			parentId: 'k',
		});
		// Moved and renamed elsewhere since the sheet opened.
		collection('m', 'Mandantschaft', 'p');
		await saveNode(rename);
		expect(save).toHaveBeenLastCalledWith(
			OWN.scope,
			'm',
			'Klienten',
			'p',
			undefined
		);
		await saveNode({ ...rename, mode: 'move', parentId: null });
		expect(save).toHaveBeenLastCalledWith(
			OWN.scope,
			'm',
			'Mandantschaft',
			null,
			undefined
		);
	});

	it('gone elsewhere: says so and writes nothing', async () => {
		const save = saves();
		for (const over of [
			{ mode: 'rename', id: 'gone' },
			{ mode: 'move', id: 'm', parentId: 'gone' },
			{ mode: 'new', parentId: 'gone' },
		] as const)
			await expect(
				saveNode(edit({ area: OWN, ...over }))
			).rejects.toThrow('ITEM_NOT_FOUND');
		expect(save).not.toHaveBeenCalled();
	});

	it.each(['rename', 'move', 'delete'] as const)(
		'%s of one the server no longer has: says so and reloads',
		async (mode) => {
			const gone = new ApiError('IT-NF', 404);
			saves().mockRejectedValue(gone);
			vi.spyOn(useDataStore(), 'deleteCollection').mockRejectedValue(
				gone
			);
			await expect(
				saveNode(edit({ mode, area: OWN, id: 'm' }))
			).rejects.toMatchObject({
				message: 'ITEM_NOT_FOUND',
				cause: gone,
			});
			expect(useItemsStore().load).toHaveBeenCalledOnce();
		}
	);

	it('a second try after a lost answer stores what was corrected since', async () => {
		// The first try is there; the store finds it (IT-EX) and leaves it.
		const save = saves().mockImplementationOnce(async () => {
			collection('new', 'Neu', 'k');
			return 'new';
		});
		await saveNode(edit({ area: OWN, name: 'Neuer', parentId: 'p' }));
		expect(save).toHaveBeenCalledTimes(2);
		expect(save).toHaveBeenLastCalledWith(OWN.scope, 'new', 'Neuer', 'p');
	});

	it('a new one stored as typed is sent once', async () => {
		const save = saves().mockImplementationOnce(async () => {
			collection('new', 'Neu');
			return 'new';
		});
		await saveNode(edit({ area: OWN }));
		expect(save).toHaveBeenCalledOnce();
	});

	it('deletes through the store', async () => {
		const remove = vi
			.spyOn(useDataStore(), 'deleteCollection')
			.mockResolvedValue(undefined);
		await saveNode(edit({ mode: 'delete', area: OWN, id: 'k' }));
		expect(remove).toHaveBeenCalledExactlyOnceWith(OWN.scope, 'k');
	});
});
