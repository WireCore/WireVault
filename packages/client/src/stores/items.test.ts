import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { isProxy, isReactive, watch } from 'vue';
import { setTranslate } from '../i18n';

// The host's English texts (the web app passes its vue-i18n translation).
const en = {
	vault: { defaultName: 'Private', unreadableName: 'Unreadable vault name' },
};
setTranslate((key) =>
	key === 'vault.defaultName'
		? en.vault.defaultName
		: key === 'vault.unreadableName'
			? en.vault.unreadableName
			: key
);

const PUBLIC_KEY = new Uint8Array(32).fill(7);
const crypto = vi.hoisted(() => ({
	deriveUserDataKey: vi.fn(),
	unwrapUserDataKey: vi.fn(),
	newSymmetricKey: vi.fn(),
	sealVaultName: vi.fn(),
	wrapVaultKey: vi.fn(),
	unwrapVaultKey: vi.fn(),
	openVaultName: vi.fn(),
	openItemKey: vi.fn(),
	openItem: vi.fn(),
	openDataRecord: vi.fn(),
	sealItemKey: vi.fn(),
	sealItem: vi.fn(),
	resealItemBlob: vi.fn(),
	resealItemOrgMeta: vi.fn(),
	openItemOrgMeta: vi.fn(),
	sealVaultKeyLink: vi.fn(),
	openVaultKeyLink: vi.fn(),
	mergeItems: vi.fn(),
	newItem: vi.fn(),
	sealUserData: vi.fn(),
	openUserData: vi.fn(),
	releaseKey: vi.fn(),
	unwrapMembershipKey: vi.fn(),
	unwrapOrgKey: vi.fn(),
	unwrapTeamKey: vi.fn(),
	publicKeyOf: vi.fn(),
	openAttachmentMeta: vi.fn(),
	sealAttachmentMeta: vi.fn(),
	wrapItemGrant: vi.fn(),
	unwrapItemGrant: vi.fn(),
}));
const attachmentApi = vi.hoisted(() => ({
	attachmentLimit: vi.fn(),
	sealStream: vi.fn(),
	openStream: vi.fn(),
	putAttachment: vi.fn(),
	getAttachment: vi.fn(),
	deleteAttachment: vi.fn(),
}));
vi.mock('../lib/attachmentApi', async (original) => ({
	...(await original<object>()),
	...attachmentApi,
}));
const orgApi = vi.hoisted(() => ({
	listKeyRequests: vi.fn(),
	listMembers: vi.fn(),
	fulfilKeyRequest: vi.fn(),
}));
const api = vi.hoisted(() => ({
	sync: vi.fn(),
	createVault: vi.fn(),
	createItem: vi.fn(),
	updateItem: vi.fn(),
	trashItem: vi.fn(),
	restoreItem: vi.fn(),
	moveItem: vi.fn(),
	purgeItem: vi.fn(),
	putMeta: vi.fn(),
	createFolder: vi.fn(),
	itemHistory: vi.fn(),
	createGrant: vi.fn(),
	renameVault: vi.fn(),
	deleteVault: vi.fn(),
	people: vi.fn(),
	createItemGrant: vi.fn(),
	revokeItemGrant: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
const rotationApi = vi.hoisted(() => ({
	rotateItems: vi.fn(),
	getItemRotation: vi.fn(),
}));
vi.mock('../lib/orgApi', () => orgApi);
vi.mock('../lib/rotationApi', () => rotationApi);
vi.mock('../lib/authClient', () => ({ authClient: {} }));
// The open key's id and data key wrap, and the sealed keys seen at unlock.
const keys = vi.hoisted(() => ({
	keyId: 1,
	dataKeyWrap: null as string | null,
	sealed: [] as object[],
}));
vi.mock('./vault', () => ({
	useVaultStore: () => ({
		unlockedKeys: () => ({
			handle: 1,
			publicKey: PUBLIC_KEY,
			keyId: keys.keyId,
			dataKeyWrap: keys.dataKeyWrap,
		}),
		withProof: <T>(action: () => Promise<T>) => action(),
		get sealed() {
			return keys.sealed;
		},
	}),
}));

import { useDataStore } from './data';
import { useItemsStore } from './items';
import { useOrgsStore } from './orgs';
import { useSessionStore } from './session';

const apiError = (code: string, status: number, body: unknown = null) =>
	Object.assign(new Error(code), { code, status, body });
const itemDto = (id: string, extra: object = {}) => ({
	id,
	vaultId: 'v1',
	itemKey: `ik-${id}`,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: `data-${id}`,
	revision: 1,
	deletedAt: null,
	purgedAt: null,
	updatedAt: '2026-01-01T00:00:00Z',
	...extra,
});
const vaultDto = {
	id: 'v1',
	name: 'sealed-name',
	keyVersion: 1,
	revision: 1,
	role: 'manage',
	grant: { envelope: 'grant', keyVersion: 1 },
	travelSafe: false,
	approvalRequired: false,
	orgId: null,
	via: 'user',
	keyStale: false,
	rotating: null,
};
const syncOf = (over: object = {}) => ({
	vaults: [vaultDto],
	items: [],
	folders: [],
	metas: [],
	orgMetas: [],
	orgs: [],
	...over,
});
const loginItem = (title: string) => ({
	type: 'login',
	templateVersion: 1,
	title,
	sections: [],
});

beforeEach(() => {
	vi.resetAllMocks();
	Object.assign(keys, { keyId: 1, dataKeyWrap: null, sealed: [] });
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	let handle = 100;
	crypto.deriveUserDataKey.mockResolvedValue(50);
	crypto.newSymmetricKey.mockImplementation(async () => ++handle);
	crypto.unwrapVaultKey.mockResolvedValue(60);
	crypto.openVaultName.mockResolvedValue('Private');
	crypto.openItemKey.mockImplementation(async () => ++handle);
	crypto.openItem.mockImplementation(async (_k, data: string) =>
		loginItem(data)
	);
	crypto.sealItem.mockResolvedValue('wv1.xc20p.a.b');
	crypto.sealItemKey.mockResolvedValue('wv1.xc20p.k.k');
	crypto.sealUserData.mockResolvedValue('wv1.xc20p.m.m');
	crypto.releaseKey.mockResolvedValue(undefined);
	api.sync.mockResolvedValue(syncOf());
	orgApi.listKeyRequests.mockResolvedValue([]);
	// No item grants unless a test gives some.
	rotationApi.getItemRotation.mockResolvedValue({ recipients: [] });
});

test('load creates the private vault when sync has none, wrapped to the verified public key', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(syncOf({ vaults: [] }));
	crypto.sealVaultName.mockResolvedValue('wv1.xc20p.n.n');
	crypto.wrapVaultKey.mockResolvedValue('wv1.x25519-xc20p.e.n.c');
	api.createVault.mockResolvedValue(vaultDto);
	await items.load();
	const body = api.createVault.mock.calls[0][0] as { id: string };
	expect(body).toMatchObject({
		keyVersion: 1,
		name: 'wv1.xc20p.n.n',
		grant: { envelope: 'wv1.x25519-xc20p.e.n.c' },
	});
	expect(body.id).toMatch(/^[0-9a-f-]{8}-.*-7[0-9a-f]{3}-[89ab]/);
	expect(crypto.sealVaultName).toHaveBeenCalledWith(
		101,
		body.id,
		1,
		'Private'
	);
	expect(crypto.wrapVaultKey).toHaveBeenCalledWith(
		101,
		PUBLIC_KEY,
		body.id,
		1
	);
	expect(items.vaults.map((v) => v.name)).toEqual(['Private']);
});

test('a load with afterSync false leaves key creation, key requests and purging the trash to another context', async () => {
	const items = useItemsStore();
	// A trashed record of the own data vault: what the purge is for.
	api.sync.mockResolvedValue(
		syncOf({
			vaults: [vaultDto, { ...vaultDto, id: 'd1', data: true }],
			items: [
				itemDto('r1', {
					vaultId: 'd1',
					deletedAt: '2026-01-02T00:00:00Z',
				}),
			],
		})
	);
	crypto.openDataRecord.mockResolvedValue({
		kind: 'collection',
		name: 'Work',
	});
	const afterSync = vi
		.spyOn(useOrgsStore(), 'afterSync')
		.mockResolvedValue(undefined);
	const purge = vi
		.spyOn(useDataStore(), 'purgeTrashed')
		.mockResolvedValue(undefined);
	await items.load({ afterSync: false });
	expect(items.records.get('r1')?.deletedAt).toBe('2026-01-02T00:00:00Z');
	expect(afterSync).not.toHaveBeenCalled();
	expect(purge).not.toHaveBeenCalled();
	await items.load();
	expect(afterSync).toHaveBeenCalledOnce();
	expect(purge).toHaveBeenCalledOnce();
});

test('a vault through emergency access is never one of the own: no list, item, unreadable or locked entry, and no second private vault is made for it', async () => {
	const items = useItemsStore();
	keys.sealed = [{ keyId: 0 }];
	const other = {
		...vaultDto,
		id: 'ev',
		role: 'read',
		via: 'emergency',
		emergency: { contactId: 'c1', ownerName: 'Owner' },
	};
	api.sync.mockResolvedValue(
		syncOf({
			// Only the emergency vault names no own private vault.
			vaults: [other],
			items: [itemDto('e', { vaultId: 'ev' })],
		})
	);
	crypto.sealVaultName.mockResolvedValue('wv1.xc20p.n.n');
	crypto.wrapVaultKey.mockResolvedValue('wv1.x25519-xc20p.e.n.c');
	api.createVault.mockResolvedValue(vaultDto);
	await items.load();
	// The own private vault is made, the emergency one never opened.
	expect(api.createVault).toHaveBeenCalledOnce();
	expect(items.vaults.map((v) => v.id)).toEqual(['v1']);
	expect(crypto.unwrapVaultKey).not.toHaveBeenCalledWith(1, 'grant', 'ev', 1);
	expect(items.items.has('e')).toBe(false);
	expect(items.unreadable.has('e')).toBe(false);
	expect(items.locked).toEqual([]);
	expect(items.staleItems.has('e')).toBe(false);
});

test('an item whose key fails to open lands in unreadable, others load', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(
		syncOf({ items: [itemDto('a'), itemDto('b'), itemDto('c')] })
	);
	crypto.openItemKey.mockImplementation(async (_vk, envelope: string) => {
		if (envelope === 'ik-b') throw new Error('DECRYPT_FAILED');
		return 200;
	});
	await items.load();
	expect([...items.items.keys()].sort()).toEqual(['a', 'c']);
	expect([...items.unreadable.keys()]).toEqual(['b']);
});

test('load of an unreadable vault marks its items unreadable; purged tombstones are skipped', async () => {
	const items = useItemsStore();
	crypto.unwrapVaultKey.mockRejectedValue(new Error('DECRYPT_FAILED'));
	api.sync.mockResolvedValue(
		syncOf({
			items: [
				itemDto('a'),
				itemDto('gone', { data: null, itemKey: null, purgedAt: 'x' }),
			],
		})
	);
	await items.load();
	expect([...items.unreadable.keys()]).toEqual(['a']);
	expect(items.items.size).toBe(0);
});

test('clear drops everything and a load running meanwhile stays empty', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('a')] }));
	const loading = items.load();
	items.clear();
	await loading;
	expect(items.items.size).toBe(0);
	expect(items.vaults).toEqual([]);
});

test('save sends no undefined field value, creates a draft with item key version 1', async () => {
	const items = useItemsStore();
	await items.load();
	crypto.newItem.mockResolvedValue(loginItem(''));
	api.createItem.mockResolvedValue({ revision: 1 });
	const draft = await items.create('login');
	expect(draft).toMatchObject({ revision: 0, vaultId: 'v1' });
	const item = {
		...loginItem('x'),
		sections: [
			{
				id: 's',
				label: null,
				fields: [
					{
						id: 'f',
						type: 'text',
						role: null,
						label: null,
						value: undefined,
					},
				],
			},
		],
	};
	const saved = await items.save({ ...draft, item }, item);
	const sealed = crypto.sealItem.mock.calls[0][3] as {
		sections: { fields: object[] }[];
	};
	expect('value' in sealed.sections[0].fields[0]).toBe(false);
	expect(api.createItem.mock.calls[0][1]).toMatchObject({
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		schemaVersion: 1,
	});
	expect(saved.revision).toBe(1);
	expect(items.items.get(draft.id)?.revision).toBe(1);
});

test('save merges a newer server version and returns the fields that collided', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('a')] }));
	await items.load();
	const mine = items.items.get('a')!;
	const server = itemDto('a', { revision: 4, data: 'theirs' });
	api.updateItem
		.mockRejectedValueOnce(apiError('S-CF', 409, { current: server }))
		.mockResolvedValueOnce({ revision: 5 });
	crypto.mergeItems.mockResolvedValue({
		item: loginItem('merged'),
		conflicts: [],
	});
	const saved = await items.save(mine, mine.item);
	expect(api.updateItem).toHaveBeenLastCalledWith('a', 4, {
		data: 'wv1.xc20p.a.b',
		schemaVersion: 1,
	});
	expect(saved).toMatchObject({ revision: 5, item: { title: 'merged' } });
	expect(saved.conflicts).toBeUndefined();

	// Collisions: mine wins, the merged item is saved all the same.
	api.updateItem
		.mockRejectedValueOnce(apiError('S-CF', 409, { current: server }))
		.mockResolvedValueOnce({ revision: 6 });
	crypto.mergeItems.mockResolvedValue({
		item: loginItem('m'),
		conflicts: ['title'],
	});
	const again = await items.save(saved, saved.item);
	expect(again).toMatchObject({ revision: 6, conflicts: ['title'] });
	expect(items.items.get('a')?.revision).toBe(6);
});

test('a second 409 in a row is thrown, with no third request', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('a')] }));
	await items.load();
	const mine = items.items.get('a')!;
	const server = itemDto('a', { revision: 4, data: 'theirs' });
	api.updateItem.mockRejectedValue(
		apiError('S-CF', 409, { current: server })
	);
	crypto.mergeItems.mockResolvedValue({
		item: loginItem('m'),
		conflicts: [],
	});
	await expect(items.save(mine, mine.item)).rejects.toMatchObject({
		code: 'S-CF',
	});
	expect(api.updateItem).toHaveBeenCalledTimes(2);
});

test('save without merging reloads the newer server version and throws the 409', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('a')] }));
	await items.load();
	const mine = items.items.get('a')!;
	const server = itemDto('a', { revision: 4, data: 'theirs' });
	api.updateItem.mockRejectedValueOnce(
		apiError('S-CF', 409, { current: server })
	);
	await expect(
		items.save({ ...mine, item: loginItem('mine') }, mine.item, false)
	).rejects.toMatchObject({ code: 'S-CF' });
	expect(api.updateItem).toHaveBeenCalledTimes(1);
	expect(crypto.mergeItems).not.toHaveBeenCalled();
	expect(items.items.get('a')).toMatchObject({
		revision: 4,
		item: { title: 'theirs' },
	});
});

test('trash and restore use the stored revision; purge forgets the item', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('a')] }));
	await items.load();
	api.trashItem.mockResolvedValue({ revision: 2 });
	await items.trash('a');
	expect(api.trashItem).toHaveBeenCalledWith('a', 1);
	expect(items.items.get('a')).toMatchObject({ revision: 2 });
	expect(items.items.get('a')?.deletedAt).not.toBeNull();
	api.purgeItem.mockResolvedValue(undefined);
	await items.emptyTrash();
	expect(api.purgeItem).toHaveBeenCalledWith('a', 2);
	expect(items.items.size).toBe(0);
});

test('a stored item is raw, never a reactive proxy, and every change replaces it: a watch of it fires', async () => {
	const items = useItemsStore();
	const v2 = {
		...vaultDto,
		id: 'v2',
		grant: { envelope: 'grant', keyVersion: 1 },
	};
	api.sync.mockResolvedValue(
		syncOf({ vaults: [vaultDto, v2], items: [itemDto('a')] })
	);
	await items.load();
	const entry = () => items.items.get('a')!;
	const raw = () =>
		!isReactive(entry()) && !isProxy(entry()) && !isProxy(entry().item);
	expect(raw()).toBe(true);
	expect(isReactive(items.items)).toBe(true);
	let fired = 0;
	watch(
		() => items.items.get('a'),
		() => fired++,
		{ flush: 'sync' }
	);

	api.updateItem.mockResolvedValueOnce({ revision: 2 });
	await items.save({ ...entry(), item: loginItem('saved') }, entry().item);
	expect([raw(), fired, entry().item.title]).toEqual([true, 1, 'saved']);

	api.trashItem.mockResolvedValue({ revision: 3 });
	await items.trash('a');
	expect([raw(), fired]).toEqual([true, 2]);
	api.restoreItem.mockResolvedValue({ revision: 4 });
	await items.restore('a');
	expect([raw(), fired, entry().deletedAt]).toEqual([true, 3, null]);

	// A conflict merged with the server's version.
	api.updateItem
		.mockRejectedValueOnce(
			apiError('S-CF', 409, {
				current: itemDto('a', { revision: 6, data: 'theirs' }),
			})
		)
		.mockResolvedValueOnce({ revision: 7 });
	crypto.mergeItems.mockResolvedValue({
		item: loginItem('merged'),
		conflicts: [],
	});
	await items.save(entry(), entry().item);
	expect([raw(), fired, entry().item.title]).toEqual([true, 4, 'merged']);

	// Without merging: the server's version replaces it.
	api.updateItem.mockRejectedValueOnce(
		apiError('S-CF', 409, {
			current: itemDto('a', { revision: 8, data: 'server' }),
		})
	);
	await expect(
		items.save({ ...entry(), item: loginItem('x') }, entry().item, false)
	).rejects.toThrow('S-CF');
	expect([raw(), fired, entry().item.title]).toEqual([true, 5, 'server']);

	// Moved, after a newer version came in.
	api.moveItem
		.mockRejectedValueOnce(
			apiError('S-CF', 409, {
				current: itemDto('a', { revision: 9, data: 'newer' }),
			})
		)
		.mockResolvedValueOnce({ revision: 10 });
	await items.moveToVault('a', 'v2');
	expect([raw(), fired, entry().vaultId]).toEqual([true, 7, 'v2']);
});

test('moveToVault seals only the item key for the target vault and keeps it; a newer revision is retried once', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(
		syncOf({
			vaults: [
				vaultDto,
				{
					...vaultDto,
					id: 'v2',
					keyVersion: 3,
					grant: { envelope: 'grant', keyVersion: 3 },
				},
			],
			items: [itemDto('a'), itemDto('b', { revision: 4 })],
		})
	);
	await items.load();
	crypto.unwrapVaultKey.mockClear();
	crypto.sealItem.mockClear();
	api.moveItem.mockResolvedValue({ revision: 2 });
	await items.moveToVault('a', 'v2');
	expect(crypto.sealItemKey).toHaveBeenLastCalledWith(
		60,
		expect.any(Number),
		'v2',
		3
	);
	expect(api.moveItem).toHaveBeenCalledWith('a', 1, {
		vaultId: 'v2',
		itemKey: 'wv1.xc20p.k.k',
		itemKeyVersion: 1,
		vaultKeyVersion: 3,
	});
	// Data is not sealed again.
	expect(crypto.sealItem).not.toHaveBeenCalled();
	expect(items.items.get('a')).toMatchObject({ vaultId: 'v2', revision: 2 });

	// Changed elsewhere, same item key: the newer content is stored, then
	// the move goes once more at its revision.
	expect(items.items.get('b')?.item.title).toBe('data-b');
	api.moveItem
		.mockRejectedValueOnce(
			apiError('S-CF', 409, {
				current: itemDto('b', { revision: 5, data: 'theirs-b' }),
			})
		)
		.mockResolvedValueOnce({ revision: 6 });
	await items.moveToVault('b', 'v2');
	expect(api.moveItem).toHaveBeenLastCalledWith('b', 5, expect.anything());
	expect(items.items.get('b')).toMatchObject({
		vaultId: 'v2',
		revision: 6,
		item: { title: 'theirs-b' },
	});

	// A new item key meanwhile: the wrap is stale, the 409 goes up.
	api.moveItem.mockReset();
	api.moveItem.mockRejectedValueOnce(
		apiError('S-CF', 409, {
			current: itemDto('b', { revision: 7, itemKeyVersion: 2 }),
		})
	);
	await expect(items.moveToVault('b', 'v1')).rejects.toThrow('S-CF');
	expect(api.moveItem).toHaveBeenCalledTimes(1);
	expect(items.items.get('b')?.vaultId).toBe('v2');
	// Into its own vault: nothing goes out.
	await expect(items.moveToVault('a', 'v2')).rejects.toThrow(
		'ITEM_NOT_FOUND'
	);
	expect(api.moveItem).toHaveBeenCalledTimes(1);
});

test('history returns nothing decrypted when the vault locks while it loads', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('a')] }));
	await items.load();
	const list = gate<object[]>();
	api.itemHistory.mockReturnValue(list.promise);
	const loading = items.history('a');
	await vi.waitFor(() => expect(api.itemHistory).toHaveBeenCalled());
	crypto.openItem.mockClear();
	items.clear();
	list.resolve([
		{
			revision: 1,
			itemKeyVersion: 1,
			schemaVersion: 1,
			data: 'x',
			createdAt: '2026-01-01T00:00:00Z',
		},
	]);
	await expect(loading).rejects.toThrow('LOCKED');
	expect(crypto.openItem).not.toHaveBeenCalled();
});

test('metadata and folder names are capped before anything is sent', async () => {
	const items = useItemsStore();
	await items.load();
	await expect(
		items.setMeta('a', { tags: Array(51).fill('t') })
	).rejects.toThrow('META_TOO_LARGE');
	await expect(
		items.setMeta('a', { tags: ['x'.repeat(65)] })
	).rejects.toThrow('META_TOO_LARGE');
	await expect(items.createFolder('x'.repeat(201))).rejects.toThrow(
		'FOLDER_NAME_TOO_LONG'
	);
	expect(api.putMeta).not.toHaveBeenCalled();
	expect(api.createFolder).not.toHaveBeenCalled();

	api.putMeta.mockResolvedValue({ revision: 1 });
	await items.setMeta('a', { favorite: true });
	// No stored metadata yet: no If-Match revision.
	expect(api.putMeta).toHaveBeenCalledWith('a', 'wv1.xc20p.m.m', undefined);
	expect(items.metas.get('a')).toMatchObject({ favorite: true, tags: [] });
});

// A pending promise the test settles by hand.
const gate = <T>() => {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => (resolve = r));
	return { promise, resolve };
};

test('two quick meta changes of one item run one after the other', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('a')] }));
	await items.load();
	const first = gate<{ revision: number }>();
	api.putMeta
		.mockReturnValueOnce(first.promise)
		.mockResolvedValueOnce({ revision: 2 });
	const folder = items.setMeta('a', { folderId: 'f' });
	const favorite = items.setMeta('a', { favorite: true });
	await vi.waitFor(() => expect(api.putMeta).toHaveBeenCalledTimes(1));
	first.resolve({ revision: 1 });
	await Promise.all([folder, favorite]);
	expect(api.putMeta).toHaveBeenCalledTimes(2);
	expect(api.putMeta).toHaveBeenLastCalledWith('a', 'wv1.xc20p.m.m', 1);
	expect(items.metas.get('a')).toMatchObject({
		folderId: 'f',
		favorite: true,
	});
	// What goes to the worker is plain data, not the reactive stored meta.
	const sealed = crypto.sealUserData.mock.lastCall?.[4] as { tags: string[] };
	expect(isReactive(sealed)).toBe(false);
	expect(isReactive(sealed.tags)).toBe(false);
});

test('a lock while a write is in flight keeps the store empty and frees new handles', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('a')] }));
	await items.load();
	crypto.newItem.mockResolvedValue(loginItem(''));
	const draft = await items.create('login');

	// insert
	const created = gate<{ revision: number }>();
	api.createItem.mockReturnValue(created.promise);
	const inserting = items.save(draft, loginItem('new'));
	await vi.waitFor(() => expect(api.createItem).toHaveBeenCalled());
	items.clear();
	created.resolve({ revision: 1 });
	await inserting;
	expect(items.items.size).toBe(0);
	const itemKey = (await crypto.newSymmetricKey.mock.results.at(-1)!
		.value) as number;
	expect(crypto.releaseKey).toHaveBeenCalledWith(itemKey);

	// update, trash, meta, folder
	await items.load();
	const mine = items.items.get('a')!;
	const updated = gate<{ revision: number }>();
	api.updateItem.mockReturnValue(updated.promise);
	const saving = items.save(mine, mine.item);
	await vi.waitFor(() => expect(api.updateItem).toHaveBeenCalled());
	items.clear();
	updated.resolve({ revision: 2 });
	await saving;
	expect(items.items.size).toBe(0);

	await items.load();
	const trashed = gate<{ revision: number }>();
	api.trashItem.mockReturnValue(trashed.promise);
	const trashing = items.trash('a');
	items.clear();
	trashed.resolve({ revision: 3 });
	await trashing;
	expect(items.items.size).toBe(0);

	await items.load();
	const meta = gate<{ revision: number }>();
	api.putMeta.mockReturnValue(meta.promise);
	const tagging = items.setMeta('a', { favorite: true });
	await vi.waitFor(() => expect(api.putMeta).toHaveBeenCalled());
	items.clear();
	meta.resolve({ revision: 1 });
	await tagging;
	expect(items.metas.size).toBe(0);

	await items.load();
	const folder = gate<{ revision: number }>();
	api.createFolder.mockReturnValue(folder.promise);
	const making = items.createFolder('F');
	await vi.waitFor(() => expect(api.createFolder).toHaveBeenCalled());
	items.clear();
	folder.resolve({ revision: 1 });
	await making;
	expect(items.folders).toEqual([]);
});

test('a vault name that does not open falls back to a placeholder and keeps the key', async () => {
	const items = useItemsStore();
	crypto.openVaultName.mockRejectedValue(new Error('DECRYPT_FAILED'));
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('a')] }));
	await items.load();
	expect(items.vaults.map((v) => v.name)).toEqual([en.vault.unreadableName]);
	expect([...items.items.keys()]).toEqual(['a']);
	expect(items.unreadable.size).toBe(0);
});

test('emptyTrash continues after a 409 and reports 1 of 3 not deleted', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(
		syncOf({
			items: ['a', 'b', 'c'].map((id) =>
				itemDto(id, { deletedAt: '2026-01-02T00:00:00Z' })
			),
		})
	);
	await items.load();
	api.purgeItem.mockImplementation(async (id: string) => {
		if (id === 'b') throw apiError('S-CF', 409);
	});
	await expect(items.emptyTrash()).resolves.toEqual({ total: 3, failed: 1 });
	expect(api.purgeItem).toHaveBeenCalledTimes(3);
	expect([...items.items.keys()]).toEqual(['b']);
});

test('emptyTrash leaves a vault WireCloud suspended alone', async () => {
	const items = useItemsStore();
	const trashed = { deletedAt: '2026-01-02T00:00:00Z' };
	api.sync.mockResolvedValue(
		syncOf({
			vaults: [vaultDto, { ...vaultDto, id: 'v2' }],
			items: [
				itemDto('a', trashed),
				itemDto('b', { ...trashed, vaultId: 'v2' }),
			],
		})
	);
	await items.load();
	items.vaults.find((v) => v.id === 'v1')!.suspended = true;
	api.purgeItem.mockResolvedValue(undefined);
	await expect(items.emptyTrash()).resolves.toEqual({ total: 1, failed: 0 });
	expect(api.purgeItem).toHaveBeenCalledTimes(1);
	expect(api.purgeItem.mock.calls[0]?.[0]).toBe('b');
});

test('emptyTrash leaves unreadable items of a vault WireCloud suspended alone', async () => {
	const items = useItemsStore();
	const trashed = { deletedAt: '2026-01-02T00:00:00Z' };
	api.sync.mockResolvedValue(
		syncOf({
			vaults: [vaultDto, { ...vaultDto, id: 'v2' }],
			items: [
				itemDto('a', trashed),
				itemDto('b', { ...trashed, vaultId: 'v2' }),
			],
		})
	);
	crypto.openItemKey.mockRejectedValue(new Error('DECRYPT_FAILED'));
	await items.load();
	expect([...items.unreadable.keys()]).toEqual(['a', 'b']);
	items.vaults.find((v) => v.id === 'v1')!.suspended = true;
	api.purgeItem.mockResolvedValue(undefined);
	await expect(items.emptyTrash()).resolves.toEqual({ total: 1, failed: 0 });
	expect(api.purgeItem.mock.calls.map((c) => c[0] as string)).toEqual(['b']);
});

test('emptyTrash leaves unreadable items of a read-only vault alone', async () => {
	const items = useItemsStore();
	const trashed = { deletedAt: '2026-01-02T00:00:00Z' };
	api.sync.mockResolvedValue(
		syncOf({
			vaults: [vaultDto, { ...vaultDto, id: 'v2', role: 'read' }],
			items: [
				itemDto('a', trashed),
				itemDto('b', { ...trashed, vaultId: 'v2' }),
			],
		})
	);
	crypto.openItemKey.mockRejectedValue(new Error('DECRYPT_FAILED'));
	await items.load();
	expect([...items.unreadable.keys()]).toEqual(['a', 'b']);
	api.purgeItem.mockResolvedValue(undefined);
	await expect(items.emptyTrash()).resolves.toEqual({ total: 1, failed: 0 });
	expect(api.purgeItem.mock.calls.map((c) => c[0] as string)).toEqual(['a']);
});

test('wirecloud: a vault is suspended with its org, a private one with the private area; local mode knows no suspension', async () => {
	const items = useItemsStore();
	const b64 = (n: number) =>
		btoa(String.fromCharCode(...new Uint8Array(32).fill(n)));
	const org = (id: string, suspended: boolean) => ({
		id,
		name: id,
		slug: id,
		role: 'member',
		policy: { adminsSeeAllVaults: false },
		orgKey: { keyId: 1, publicKey: b64(4), stale: false, grant: null },
		membership: {
			memberId: `m-${id}`,
			key: { keyId: 1, publicKey: b64(3), privateWrap: `mw-${id}` },
		},
		teams: [],
		pendingKeyRequests: 0,
		wirecloud: { managed: true, suspended, limits: {} },
	});
	crypto.unwrapMembershipKey.mockResolvedValue(20);
	crypto.publicKeyOf.mockResolvedValue(new Uint8Array(32).fill(3));
	const vaults = [
		vaultDto,
		{ ...vaultDto, id: 'v2', orgId: 'o1', via: 'member' },
		{ ...vaultDto, id: 'v3', orgId: 'o2', via: 'member' },
	];
	const suspension = () =>
		Object.fromEntries(items.vaults.map((v) => [v.id, v.suspended]));
	api.sync.mockResolvedValue(
		syncOf({
			vaults,
			orgs: [org('o1', true), org('o2', false)],
			wirecloud: { privateSuspended: true, refusedOrgs: [] },
		})
	);
	await items.load();
	expect(suspension()).toEqual({ v1: true, v2: true, v3: false });

	api.sync.mockResolvedValue(
		syncOf({
			vaults,
			orgs: [org('o1', false), org('o2', true)],
			wirecloud: { privateSuspended: false, refusedOrgs: [] },
		})
	);
	await items.load();
	expect(suspension()).toEqual({ v1: false, v2: false, v3: true });

	api.sync.mockResolvedValue(
		syncOf({ vaults, orgs: [org('o1', true), org('o2', true)] })
	);
	await items.load();
	expect(suspension()).toEqual({
		v1: undefined,
		v2: undefined,
		v3: undefined,
	});
});

test('unreadable items keep id, revision and trash state; trash and purge need no decryption', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(
		syncOf({
			items: [
				itemDto('x', { revision: 4 }),
				itemDto('y', {
					revision: 7,
					deletedAt: '2026-01-02T00:00:00Z',
				}),
				itemDto('z', {
					revision: 2,
					deletedAt: '2026-01-02T00:00:00Z',
				}),
			],
		})
	);
	crypto.openItemKey.mockRejectedValue(new Error('DECRYPT_FAILED'));
	await items.load();
	expect(items.unreadable.get('x')).toMatchObject({
		revision: 4,
		deletedAt: null,
	});
	api.trashItem.mockResolvedValue({ revision: 5 });
	await items.trash('x');
	expect(api.trashItem).toHaveBeenCalledWith('x', 4);
	expect(items.unreadable.get('x')?.deletedAt).not.toBeNull();
	api.purgeItem.mockResolvedValue(undefined);
	await items.purge('y');
	expect(api.purgeItem).toHaveBeenCalledWith('y', 7);
	expect(items.unreadable.has('y')).toBe(false);
	// emptyTrash includes the unreadable ones in the trash (x was trashed above).
	await expect(items.emptyTrash()).resolves.toEqual({ total: 2, failed: 0 });
	expect(api.purgeItem).toHaveBeenCalledWith('x', 5);
	expect(api.purgeItem).toHaveBeenCalledWith('z', 2);
	expect(items.unreadable.size).toBe(0);
	expect(crypto.openItem).not.toHaveBeenCalled();
});

// Two tabs of one browser share navigator.locks; the sync is the server's truth.
test('two tabs unlocking first time create one private vault', async () => {
	let tail: Promise<unknown> = Promise.resolve();
	const request = vi.fn(
		(_name: string, fn: () => Promise<unknown>) =>
			(tail = tail.then(fn, fn))
	);
	vi.stubGlobal('navigator', { ...navigator, locks: { request } });
	try {
		let created = false;
		api.sync.mockImplementation(async () =>
			syncOf({ vaults: created ? [vaultDto] : [] })
		);
		api.createVault.mockImplementation(async () => {
			await new Promise((r) => setTimeout(r, 5));
			created = true;
			return vaultDto;
		});
		crypto.sealVaultName.mockResolvedValue('wv1.xc20p.n.n');
		crypto.wrapVaultKey.mockResolvedValue('wv1.x25519-xc20p.e.n.c');
		const [one, two] = [createPinia(), createPinia()];
		for (const p of [one, two]) {
			setActivePinia(p);
			useSessionStore().user = { id: 'u1', email: 'a@b.c' };
		}
		await Promise.all([
			useItemsStore(one).load(),
			useItemsStore(two).load(),
		]);
		expect(api.createVault).toHaveBeenCalledTimes(1);
		expect(request).toHaveBeenCalledWith(
			'wirevault-default-vault',
			expect.any(Function)
		);
		expect(useItemsStore(two).vaults).toHaveLength(1);
	} finally {
		vi.unstubAllGlobals();
	}
});

test('load opens org vaults via member and via org; vaults with a missing chain are hidden, not unreadable', async () => {
	const items = useItemsStore();
	const b64 = (n: number) =>
		btoa(String.fromCharCode(...new Uint8Array(32).fill(n)));
	// o1: admin holding the org key; o2: admin still waiting for it.
	const org = (id: string, granted: boolean) => ({
		id,
		name: id,
		slug: id,
		role: 'admin',
		policy: { adminsSeeAllVaults: true },
		orgKey: {
			keyId: 1,
			publicKey: b64(4),
			stale: false,
			grant: granted ? { envelope: `og-${id}` } : null,
		},
		membership: {
			memberId: `m-${id}`,
			key: { keyId: 1, publicKey: b64(3), privateWrap: `mw-${id}` },
		},
		teams: [],
		pendingKeyRequests: 0,
	});
	crypto.unwrapMembershipKey.mockImplementation(async (_a, wrap: string) =>
		wrap === 'mw-o1' ? 20 : 21
	);
	crypto.unwrapOrgKey.mockResolvedValue(30);
	crypto.publicKeyOf.mockImplementation(async (h: number) =>
		new Uint8Array(32).fill(h === 30 ? 4 : 3)
	);
	crypto.unwrapVaultKey.mockImplementation(
		async (h: number, envelope: string) =>
			envelope === 'bad'
				? Promise.reject(new Error('DECRYPT_FAILED'))
				: h + 100
	);
	const orgVault = (
		id: string,
		orgId: string,
		via: string,
		envelope = 'grant'
	) => ({
		...vaultDto,
		id,
		orgId,
		via,
		grant: { envelope, keyVersion: 1 },
	});
	api.sync.mockResolvedValue(
		syncOf({
			orgs: [org('o1', true), org('o2', false)],
			vaults: [
				vaultDto,
				orgVault('v2', 'o1', 'member'),
				orgVault('v3', 'o1', 'org'),
				orgVault('v4', 'o2', 'org'),
				orgVault('v5', 'o1', 'member', 'bad'),
			],
			items: ['v1', 'v2', 'v3', 'v4', 'v5'].map((v) =>
				itemDto(`i-${v}`, { vaultId: v })
			),
		})
	);
	await items.load();
	expect(
		crypto.unwrapVaultKey.mock.calls.map((c: unknown[]) => [c[0], c[2]])
	).toEqual(
		expect.arrayContaining([
			[1, 'v1'],
			[20, 'v2'],
			[30, 'v3'],
			[20, 'v5'],
		])
	);
	expect(crypto.unwrapVaultKey).toHaveBeenCalledTimes(4);
	expect(items.vaults.map((v) => [v.id, v.orgId]).sort()).toEqual([
		['v1', null],
		['v2', 'o1'],
		['v3', 'o1'],
	]);
	expect([...items.items.keys()].sort()).toEqual(['i-v1', 'i-v2', 'i-v3']);
	// v5's chain is there but its key does not open: that one is unreadable.
	expect([...items.unreadable.keys()]).toEqual(['i-v5']);
});

test('createVault for an org wraps to the own membership key and the org key; grant wraps to the member list key', async () => {
	const items = useItemsStore();
	const key = (n: number) => new Uint8Array(32).fill(n);
	const b64 = (n: number) => btoa(String.fromCharCode(...key(n)));
	const acme = {
		id: 'o1',
		name: 'Acme',
		slug: 'acme',
		role: 'member',
		policy: { adminsSeeAllVaults: true },
		orgKey: { keyId: 1, publicKey: b64(4), stale: false, grant: null },
		membership: {
			memberId: 'm1',
			key: { keyId: 1, publicKey: b64(3), privateWrap: 'mw' },
		},
		teams: [],
		pendingKeyRequests: 0,
	};
	const orgVault = {
		...vaultDto,
		id: 'v2',
		orgId: 'o1',
		via: 'member',
	};
	crypto.unwrapMembershipKey.mockResolvedValue(20);
	crypto.publicKeyOf.mockResolvedValue(key(3));
	crypto.sealVaultName.mockResolvedValue('wv1.xc20p.n.n');
	crypto.wrapVaultKey.mockImplementation(
		async (_k, to: Uint8Array) => `wrap-${to[0]}`
	);
	api.sync.mockResolvedValue(syncOf({ orgs: [acme] }));
	await items.load();
	api.createVault.mockResolvedValue(orgVault);
	api.sync.mockResolvedValue(
		syncOf({ orgs: [acme], vaults: [vaultDto, orgVault] })
	);
	await items.createVault('Team', 'o1');
	expect(crypto.sealVaultName).toHaveBeenCalledWith(
		expect.any(Number),
		expect.any(String),
		1,
		'Team'
	);
	expect(api.createVault).toHaveBeenCalledWith(
		expect.objectContaining({
			orgId: 'o1',
			grant: { envelope: 'wrap-3' },
			orgGrant: { envelope: 'wrap-4', orgKeyId: 1 },
		})
	);
	expect(items.vaults.map((v) => v.id).sort()).toEqual(['v1', 'v2']);

	orgApi.listMembers.mockResolvedValue([
		{ memberId: 'm2', key: { keyId: 3, publicKey: b64(9) } },
	]);
	await items.grant('v2', 'm2', 'write');
	expect(orgApi.listMembers).toHaveBeenCalledWith('o1');
	// The key id of the membership key the envelope is wrapped to.
	expect(api.createGrant).toHaveBeenCalledWith('v2', {
		memberId: 'm2',
		membershipKeyId: 3,
		role: 'write',
		keyVersion: 1,
		envelope: 'wrap-9',
	});
	await expect(items.grant('v1', 'm2', 'read')).rejects.toThrow(
		'VAULT_NOT_FOUND'
	);
});

test('load creates the private vault when the sync has only org vaults, but never next to an unreadable one', async () => {
	const items = useItemsStore();
	const orgVault = { ...vaultDto, id: 'v2', orgId: 'o1', via: 'member' };
	api.sync.mockResolvedValue(syncOf({ vaults: [orgVault] }));
	crypto.sealVaultName.mockResolvedValue('wv1.xc20p.n.n');
	crypto.wrapVaultKey.mockResolvedValue('wv1.x25519-xc20p.e.n.c');
	api.createVault.mockResolvedValue(vaultDto);
	await items.load();
	expect(api.createVault).toHaveBeenCalledOnce();
	expect(crypto.wrapVaultKey).toHaveBeenCalledWith(
		expect.any(Number),
		PUBLIC_KEY,
		expect.any(String),
		1
	);

	// The private vault is there but does not open: no second one.
	api.createVault.mockClear();
	api.sync.mockResolvedValue(syncOf({ vaults: [vaultDto, orgVault] }));
	crypto.unwrapVaultKey.mockRejectedValue(new Error('DECRYPT_FAILED'));
	await items.load();
	expect(api.createVault).not.toHaveBeenCalled();
});

test('vault_org requests are fulfilled only for keys opened through that org, whatever the sync labels say', async () => {
	const items = useItemsStore();
	const b64 = (n: number) =>
		btoa(String.fromCharCode(...new Uint8Array(32).fill(n)));
	const org = (id: string, role: string, pk: number) => ({
		id,
		name: id,
		slug: id,
		role,
		policy: { adminsSeeAllVaults: true },
		orgKey: { keyId: 1, publicKey: b64(4), stale: false, grant: null },
		membership: {
			memberId: `m-${id}`,
			key: { keyId: 1, publicKey: b64(pk), privateWrap: `mw-${id}` },
		},
		teams: [],
		pendingKeyRequests: 0,
	});
	crypto.unwrapMembershipKey.mockImplementation(async (_a, wrap: string) =>
		wrap === 'mw-o1' ? 20 : 21
	);
	crypto.publicKeyOf.mockImplementation(async (h: number) =>
		new Uint8Array(32).fill(h === 20 ? 3 : 6)
	);
	crypto.unwrapVaultKey.mockImplementation(async (h: number) => h + 100);
	crypto.wrapVaultKey.mockResolvedValue('wv1.vault-org');
	const vault = (id: string, via: string, orgId: string | null) => ({
		...vaultDto,
		id,
		via,
		orgId,
		role: 'manage',
	});
	api.sync.mockResolvedValue(
		syncOf({
			orgs: [org('o1', 'member', 3), org('o2', 'member', 6)],
			vaults: [
				// (a) the private vault, falsely labelled as o1's
				vault('v1', 'user', 'o1'),
				// (b) opened through o2's membership key
				vault('v2', 'member', 'o2'),
				// (c) a real vault of o1
				vault('v3', 'member', 'o1'),
			],
		})
	);
	await items.load();
	// The private vault stays private in the store.
	expect(items.vaults.find((v) => v.id === 'v1')?.orgId).toBeNull();
	// Let the key request pass that `load` started finish first.
	await new Promise((resolve) => setTimeout(resolve));
	const request = (id: string, vaultId: string) => ({
		id,
		orgId: 'o1',
		kind: 'vault_org',
		keyId: 1,
		vault: { id: vaultId, keyVersion: 1 },
		org: { keyId: 1, publicKey: b64(4) },
	});
	orgApi.listKeyRequests.mockResolvedValue([
		request('r1', 'v1'),
		request('r2', 'v2'),
		request('r3', 'v3'),
	]);
	const orgs = useOrgsStore();
	await orgs.processKeyRequests();
	expect(crypto.wrapVaultKey).toHaveBeenCalledOnce();
	expect(crypto.wrapVaultKey).toHaveBeenCalledWith(
		120,
		new Uint8Array(32).fill(4),
		'v3',
		1
	);
	expect(orgApi.fulfilKeyRequest.mock.calls).toEqual([
		['r3', { envelope: 'wv1.vault-org', orgKeyId: 1 }],
	]);
	expect(orgs.lastError).toBeNull();
});

test('load keeps keyStale; renameVault seals the name with the vault key; deleteVault reloads', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(
		syncOf({ vaults: [{ ...vaultDto, keyStale: true }] })
	);
	await items.load();
	expect(items.vaults[0].keyStale).toBe(true);

	crypto.sealVaultName.mockResolvedValue('wv1.xc20p.n.n');
	api.renameVault.mockResolvedValue({ revision: 2 });
	await items.renameVault('v1', 'Renamed');
	expect(crypto.sealVaultName).toHaveBeenCalledWith(60, 'v1', 1, 'Renamed');
	expect(api.renameVault).toHaveBeenCalledWith('v1', 1, 'wv1.xc20p.n.n');
	expect(items.vaults[0]).toMatchObject({ name: 'Renamed', revision: 2 });

	api.deleteVault.mockResolvedValue(undefined);
	api.sync.mockClear();
	await items.deleteVault('v1');
	expect(api.deleteVault).toHaveBeenCalledWith('v1', 2);
	expect(api.sync).toHaveBeenCalled();
});

test('team vaults open via team; a vault labelled as team but opened via user stays private', async () => {
	const items = useItemsStore();
	const key = (n: number) => new Uint8Array(32).fill(n);
	const b64 = (n: number) => btoa(String.fromCharCode(...key(n)));
	const team = (id: string) => ({
		id,
		name: id,
		kind: 'custom',
		isMember: true,
		key: {
			keyId: 1,
			publicKey: b64(8),
			stale: false,
			grant: { envelope: `tg-${id}` },
			orgGrant: null,
		},
	});
	const org = (id: string, teams: object[]) => ({
		id,
		name: id,
		slug: id,
		role: 'member',
		policy: { adminsSeeAllVaults: true },
		orgKey: { keyId: 1, publicKey: b64(4), stale: false, grant: null },
		membership: {
			memberId: `m-${id}`,
			key: { keyId: 1, publicKey: b64(3), privateWrap: `mw-${id}` },
		},
		teams,
		pendingKeyRequests: 0,
	});
	crypto.unwrapMembershipKey.mockImplementation(async (_a, wrap: string) =>
		wrap === 'mw-o1' ? 20 : 21
	);
	// t1 of o1 opens as 71, t2 of o2 as 72.
	crypto.unwrapTeamKey.mockImplementation(async (_h, _e, teamId: string) =>
		teamId === 't1' ? 71 : 72
	);
	crypto.publicKeyOf.mockImplementation(async (h: number) =>
		key(h > 70 ? 8 : 3)
	);
	crypto.unwrapVaultKey.mockImplementation(async (h: number) => h + 100);
	const vault = (
		id: string,
		via: string,
		orgId: string | null,
		teamId: string | null
	) => ({ ...vaultDto, id, via, orgId, teamId });
	api.sync.mockResolvedValue(
		syncOf({
			orgs: [org('o1', [team('t1')]), org('o2', [team('t2')])],
			vaults: [
				// The private vault, labelled as a team vault of o1.
				vault('v1', 'user', 'o1', 't1'),
				vault('v2', 'team', 'o1', 't1'),
				// o1's vault naming o2's team: that key did not open via o1.
				vault('v3', 'team', 'o1', 't2'),
				vault('v4', 'team', 'o1', 't9'),
				vault('v5', 'team', 'o1', null),
			],
			items: ['v1', 'v2', 'v3', 'v4', 'v5'].map((v) =>
				itemDto(`i-${v}`, { vaultId: v })
			),
		})
	);
	await items.load();
	expect(crypto.unwrapTeamKey).toHaveBeenCalledWith(
		20,
		'tg-t1',
		't1',
		1,
		'member',
		'm-o1'
	);
	expect(
		crypto.unwrapVaultKey.mock.calls.map((c: unknown[]) => [c[0], c[2]])
	).toEqual(
		expect.arrayContaining([
			[1, 'v1'],
			[71, 'v2'],
		])
	);
	expect(crypto.unwrapVaultKey).toHaveBeenCalledTimes(2);
	expect(items.vaults.map((v) => [v.id, v.orgId]).sort()).toEqual([
		['v1', null],
		['v2', 'o1'],
	]);
	expect(items.vaultKey('v1')).toMatchObject({ orgId: null, teamId: null });
	expect(items.vaultKey('v2')).toMatchObject({
		handle: 171,
		orgId: 'o1',
		teamId: 't1',
	});
	// Hidden, not unreadable.
	expect([...items.items.keys()].sort()).toEqual(['i-v1', 'i-v2']);
	expect(items.unreadable.size).toBe(0);
});

test('saving an unrotated item during rotation writes it under the new version, with the key from the vault key link', async () => {
	const items = useItemsStore();
	const b64 = (n: number) =>
		btoa(String.fromCharCode(...new Uint8Array(32).fill(n)));
	// A writer of o1's vault v1, rotating 1 → 2 by another manager.
	const org = {
		id: 'o1',
		name: 'o1',
		slug: 'o1',
		role: 'member',
		policy: { adminsSeeAllVaults: false },
		orgKey: { keyId: 1, publicKey: b64(4), stale: false, grant: null },
		membership: {
			memberId: 'm1',
			key: { keyId: 1, publicKey: b64(3), privateWrap: 'mw' },
		},
		teams: [],
		pendingKeyRequests: 0,
	};
	crypto.unwrapMembershipKey.mockResolvedValue(20);
	crypto.publicKeyOf.mockResolvedValue(new Uint8Array(32).fill(3));
	// The version-2 grant opens as 62, the old one (fromGrant) as 61; the
	// link opens with 61 as 63. Same key as 62 unless `forged`: what one
	// seals ("probe") the other opens.
	let forged = false;
	crypto.unwrapVaultKey.mockImplementation(async (_h, envelope: string) =>
		envelope === 'g2' ? 62 : 61
	);
	crypto.sealVaultKeyLink.mockResolvedValue('probe');
	crypto.openVaultKeyLink.mockImplementation(
		async (h: number, envelope: string) => {
			if (envelope === 'link' && h === 61) return 63;
			if (envelope === 'probe' && h === 62 && !forged) return 64;
			throw new Error('DECRYPT_FAILED');
		}
	);
	crypto.resealItemBlob.mockImplementation(
		async (_a, _b, data: string) => `re-${data}`
	);
	const sync = syncOf({
		orgs: [org],
		vaults: [
			{ ...vaultDto, id: 'p1' },
			{
				...vaultDto,
				orgId: 'o1',
				via: 'member',
				role: 'write',
				keyVersion: 2,
				grant: { envelope: 'g2', keyVersion: 2 },
				rotating: {
					by: 'u2',
					heartbeatAt: '2026-12-10T00:00:00Z',
					fromGrant: { envelope: 'g1', keyVersion: 1 },
					link: 'link',
				},
			},
		],
		items: [itemDto('a', { revision: 3 })],
		// Its org meta moves along, resealed in the worker.
		orgMetas: [
			{ itemId: 'a', data: 'om-a', itemKeyVersion: 1, revision: 2 },
		],
	});
	crypto.resealItemOrgMeta.mockImplementation(
		async (_a, _b, data: string) => `re-${data}`
	);
	api.sync.mockResolvedValue(sync);
	await items.load();
	// Not rotated yet: it opens with the old vault key.
	expect(crypto.openItemKey).toHaveBeenCalledWith(61, 'ik-a', 'v1', 1);
	expect(items.items.get('a')?.item.title).toBe('data-a');

	api.itemHistory.mockResolvedValue([
		{
			revision: 2,
			itemKeyVersion: 1,
			schemaVersion: 1,
			data: 'h2',
			createdAt: '2026-12-01T00:00:00Z',
		},
	]);
	rotationApi.rotateItems.mockResolvedValue({ conflicts: [], remaining: 0 });
	api.updateItem.mockResolvedValue({ revision: 5 });
	const draft = items.items.get('a')!;
	const saved = await items.save(
		{ ...draft, item: loginItem('changed') },
		draft.item
	);
	// First the item moves to the new keys, history included …
	const newItemKey = crypto.newSymmetricKey.mock.results.at(-1)!
		.value as Promise<number>;
	const [vaultId, [entry]] = rotationApi.rotateItems.mock.calls[0] as [
		string,
		object[],
	];
	expect(vaultId).toBe('v1');
	expect(entry).toEqual({
		id: 'a',
		revision: 3,
		vaultKeyVersion: 2,
		itemKey: 'wv1.xc20p.k.k',
		itemKeyVersion: 2,
		data: 're-data-a',
		history: [{ revision: 2, data: 're-h2', itemKeyVersion: 2 }],
		orgMeta: { data: 're-om-a', itemKeyVersion: 2, revision: 2 },
	});
	// (63: the key from the link, not the grant's handle.)
	expect(crypto.sealItemKey).toHaveBeenCalledWith(
		63,
		await newItemKey,
		'v1',
		2
	);
	// … then the edit is saved with the new item key at the new revision.
	expect(crypto.sealItem).toHaveBeenLastCalledWith(
		await newItemKey,
		'a',
		2,
		loginItem('changed')
	);
	expect(api.updateItem).toHaveBeenCalledWith('a', 4, {
		data: 'wv1.xc20p.a.b',
		schemaVersion: 1,
	});
	expect(saved.revision).toBe(5);

	// A version-2 grant that opens to another key than the link: the vault
	// is refused (unreadable), nothing can be saved into it.
	forged = true;
	await items.load();
	expect(items.vaults.map((v) => v.id)).toEqual(['p1']);
	expect([...items.unreadable.keys()]).toEqual(['a']);
});

test('a rotating vault without a link that opens has no write key: old items stay readable, insert, rename, grant and save are refused and nothing is sealed under the forged new-version key', async () => {
	const b64 = (n: number) =>
		btoa(String.fromCharCode(...new Uint8Array(32).fill(n)));
	const org = {
		id: 'o1',
		name: 'o1',
		slug: 'o1',
		role: 'admin',
		policy: { adminsSeeAllVaults: false },
		orgKey: { keyId: 1, publicKey: b64(4), stale: false, grant: null },
		membership: {
			memberId: 'm1',
			key: { keyId: 1, publicKey: b64(3), privateWrap: 'mw' },
		},
		teams: [],
		pendingKeyRequests: 0,
	};
	crypto.unwrapMembershipKey.mockResolvedValue(20);
	crypto.publicKeyOf.mockResolvedValue(new Uint8Array(32).fill(3));
	// The genuine old key opens as 61; the forged new-version grant as 62
	// (a key of the server's). No link opens with 61.
	crypto.unwrapVaultKey.mockImplementation(async (_h, envelope: string) =>
		envelope === 'forged' ? 62 : 61
	);
	crypto.openVaultKeyLink.mockRejectedValue(new Error('DECRYPT_FAILED'));
	orgApi.listMembers.mockResolvedValue([
		{ memberId: 'm2', key: { keyId: 1, publicKey: b64(5) } },
	]);
	for (const [name, link] of [
		['missing link', null],
		['link the old key does not open', 'link'],
	] as const) {
		vi.clearAllMocks();
		setActivePinia(createPinia());
		useSessionStore().user = { id: 'u1', email: 'a@b.c' };
		const items = useItemsStore();
		api.sync.mockResolvedValue(
			syncOf({
				orgs: [org],
				vaults: [
					{ ...vaultDto, id: 'p1' },
					{
						...vaultDto,
						orgId: 'o1',
						via: 'member',
						role: 'manage',
						keyVersion: 2,
						grant: { envelope: 'forged', keyVersion: 2 },
						rotating: {
							by: 'u2',
							heartbeatAt: '2026-12-10T00:00:00Z',
							fromGrant: { envelope: 'g1', keyVersion: 1 },
							link,
						},
					},
				],
				items: [
					itemDto('a'),
					itemDto('b', { vaultKeyVersion: 2, itemKeyVersion: 2 }),
				],
			})
		);
		await items.load();
		// Items not rotated yet open with the genuine old key; one claimed to
		// be rotated does not open with the forged key.
		expect(items.items.has('a'), name).toBe(true);
		expect(crypto.openItemKey, name).toHaveBeenCalledWith(
			61,
			'ik-a',
			'v1',
			1
		);
		expect(crypto.openItemKey, name).not.toHaveBeenCalledWith(
			62,
			'ik-b',
			'v1',
			2
		);
		const refused = async (action: () => Promise<unknown>) =>
			expect(action(), name).rejects.toThrow('ROTATION_KEY_MISSING');
		await refused(async () =>
			items.save(await items.create('login', 'v1'), loginItem(''))
		);
		await refused(() => items.renameVault('v1', 'Renamed'));
		await refused(() => items.grant('v1', 'm2', 'read'));
		const a = items.items.get('a')!;
		await refused(() =>
			items.save({ ...a, item: loginItem('changed') }, a.item)
		);
		expect(api.createItem, name).not.toHaveBeenCalled();
		expect(api.renameVault, name).not.toHaveBeenCalled();
		expect(api.createGrant, name).not.toHaveBeenCalled();
		expect(api.updateItem, name).not.toHaveBeenCalled();
		expect(rotationApi.rotateItems, name).not.toHaveBeenCalled();
		// Nothing was sealed or wrapped under a key of the vault.
		for (const fn of [
			crypto.sealItemKey,
			crypto.sealVaultName,
			crypto.wrapVaultKey,
			crypto.sealItem,
		])
			expect(fn, name).not.toHaveBeenCalled();
		// The orgs store gets no key of it either (vault_org requests).
		expect(items.vaultKey('v1'), name).toBeUndefined();
	}
});

test('grantTeam wraps to the team key of the sync, never to a stale one (RO-ORD)', async () => {
	const items = useItemsStore();
	const key = (n: number) => new Uint8Array(32).fill(n);
	const b64 = (n: number) => btoa(String.fromCharCode(...key(n)));
	const teamOf = (stale: boolean) => ({
		id: 't1',
		name: 'Ops',
		kind: 'custom',
		isMember: false,
		key: {
			keyId: 1,
			publicKey: b64(8),
			stale,
			grant: null,
			orgGrant: null,
		},
	});
	const acme = (stale: boolean) => ({
		id: 'o1',
		name: 'Acme',
		slug: 'acme',
		role: 'member',
		policy: { adminsSeeAllVaults: false },
		orgKey: { keyId: 1, publicKey: b64(4), stale: false, grant: null },
		membership: {
			memberId: 'm1',
			key: { keyId: 1, publicKey: b64(3), privateWrap: 'mw' },
		},
		teams: [teamOf(stale)],
		pendingKeyRequests: 0,
	});
	const orgVault = { ...vaultDto, id: 'v2', orgId: 'o1', via: 'member' };
	crypto.unwrapMembershipKey.mockResolvedValue(20);
	crypto.publicKeyOf.mockResolvedValue(key(3));
	crypto.wrapVaultKey.mockImplementation(
		async (_k, to: Uint8Array) => `wrap-${to[0]}`
	);
	api.sync.mockResolvedValue(
		syncOf({ orgs: [acme(true)], vaults: [vaultDto, orgVault] })
	);
	await items.load();
	await expect(items.grantTeam('v2', 't1', 'read')).rejects.toThrow('RO-ORD');
	expect(crypto.wrapVaultKey).not.toHaveBeenCalled();
	expect(api.createGrant).not.toHaveBeenCalled();

	api.sync.mockResolvedValue(
		syncOf({ orgs: [acme(false)], vaults: [vaultDto, orgVault] })
	);
	await items.load();
	await items.grantTeam('v2', 't1', 'read');
	expect(api.createGrant).toHaveBeenCalledWith('v2', {
		teamId: 't1',
		role: 'read',
		keyVersion: 1,
		envelope: 'wrap-8',
	});
});

test('unlock uses the wrapped data key when present and derives it otherwise', async () => {
	const folder = {
		id: 'f1',
		parentId: null,
		name: 'wv1.folder',
		revision: 1,
		deletedAt: null,
	};
	api.sync.mockResolvedValue(syncOf({ folders: [folder] }));
	crypto.openUserData.mockResolvedValue('Work');
	crypto.unwrapUserDataKey.mockResolvedValue(51);

	Object.assign(keys, { keyId: 2, dataKeyWrap: 'wv1.data-key' });
	const items = useItemsStore();
	await items.load();
	expect(crypto.unwrapUserDataKey).toHaveBeenCalledWith(
		1,
		'wv1.data-key',
		'u1',
		2
	);
	expect(crypto.deriveUserDataKey).not.toHaveBeenCalled();
	expect(crypto.openUserData).toHaveBeenCalledWith(
		51,
		'folder',
		'u1',
		'f1',
		'wv1.folder'
	);
	expect(items.folders.map((f) => f.name)).toEqual(['Work']);

	Object.assign(keys, { keyId: 1, dataKeyWrap: null });
	crypto.unwrapUserDataKey.mockClear();
	await items.load();
	expect(crypto.deriveUserDataKey).toHaveBeenCalledWith(1);
	expect(crypto.unwrapUserDataKey).not.toHaveBeenCalled();
	expect(crypto.openUserData).toHaveBeenLastCalledWith(
		50,
		'folder',
		'u1',
		'f1',
		'wv1.folder'
	);
});

test('with a sealed key, an unreadable private vault and org show as locked, not as tampered; without one the tamper warning stays', async () => {
	// The private vault's grant and the folder and meta only open with the
	// old key; the item's meta points to the locked folder.
	crypto.unwrapVaultKey.mockRejectedValue(new Error('DECRYPT_FAILED'));
	crypto.openUserData.mockRejectedValue(new Error('DECRYPT_FAILED'));
	api.sync.mockResolvedValue(
		syncOf({
			items: [itemDto('i1'), itemDto('i2', { purgedAt: 'x' })],
			folders: [
				{
					id: 'f1',
					parentId: null,
					name: 'wv1.old-folder',
					revision: 1,
					deletedAt: null,
				},
			],
			metas: [{ itemId: 'i1', data: 'wv1.old-meta', revision: 3 }],
		})
	);

	keys.sealed = [{ keyId: 1 }];
	const items = useItemsStore();
	await items.load();
	expect(items.locked).toEqual([{ id: 'v1', revision: 1, items: 1 }]);
	expect(items.vaults).toEqual([]);
	expect(items.unreadable.size).toBe(0);
	expect(items.folders).toEqual([]);
	expect(items.metas.size).toBe(0);
	// The old meta is kept until it is restored.
	await expect(items.setMeta('i1', { favorite: true })).rejects.toThrow(
		'META_LOCKED'
	);
	expect(api.putMeta).not.toHaveBeenCalled();
	// No second private vault next to the locked one.
	expect(api.createVault).not.toHaveBeenCalled();

	keys.sealed = [];
	await items.load();
	expect(items.locked).toEqual([]);
	expect([...items.unreadable.keys()]).toEqual(['i1']);
});

test('a locked private vault is deleted with its items after confirmation', async () => {
	crypto.unwrapVaultKey.mockRejectedValue(new Error('DECRYPT_FAILED'));
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('i1')] }));
	keys.sealed = [{ keyId: 1 }];
	const items = useItemsStore();
	await items.load();
	api.deleteVault.mockResolvedValue(undefined);
	api.sync.mockClear();
	await expect(items.deleteLockedVault('v9')).rejects.toThrow(
		'VAULT_NOT_FOUND'
	);
	await items.deleteLockedVault('v1');
	expect(api.deleteVault).toHaveBeenCalledWith('v1', 1, true);
	expect(api.sync).toHaveBeenCalled();
});

// ---- Attachments.

const attachmentDto = (id: string, extra: object = {}) => ({
	id,
	size: 45,
	meta: `meta-${id}`,
	itemKeyVersion: 1,
	createdAt: '2026-12-15T00:00:00Z',
	...extra,
});
const ATT = '01890a5d-ac96-774b-bcce-b302099a8057';
// jsdom's File has no `stream()`; the sealing is mocked anyway.
const fileOf = (text: string, name: string, type = '') =>
	Object.assign(new File([text], name, { type }), {
		stream: () => new ReadableStream<Uint8Array>(),
	});

test('load opens the attachments of an item; one under another key version has no name', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(
		syncOf({
			items: [
				itemDto('a', {
					attachments: [
						attachmentDto('x'),
						attachmentDto('y', { itemKeyVersion: 2 }),
					],
				}),
				itemDto('b'),
			],
		})
	);
	crypto.openAttachmentMeta.mockResolvedValue({
		fileKeyHandle: 77,
		name: 'cert.pem',
		size: 5,
		mime: 'text/plain',
	});
	await items.load();
	expect(items.attachments.get('a')).toEqual([
		expect.objectContaining({ id: 'x', name: 'cert.pem', size: 5 }),
		expect.objectContaining({ id: 'y', name: null, size: null }),
	]);
	expect(items.attachments.has('b')).toBe(false);
	expect(crypto.openAttachmentMeta).toHaveBeenCalledOnce();
	expect(crypto.openAttachmentMeta).toHaveBeenCalledWith(
		expect.any(Number),
		'meta-x',
		'a',
		'x'
	);
	// The file key is not kept: it is opened again for a download.
	expect(crypto.releaseKey).toHaveBeenCalledWith(77);
});

const uploadSetup = async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('a')] }));
	await items.load();
	attachmentApi.attachmentLimit.mockResolvedValue(10);
	attachmentApi.sealStream.mockImplementation(
		async (...args: unknown[]) =>
			new Blob([new Uint8Array((args[4] as number) + 40)])
	);
	crypto.sealAttachmentMeta.mockResolvedValue('wv1.xc20p.meta.meta');
	return items;
};

test('a file above the server limit is refused before anything is sealed', async () => {
	const items = await uploadSetup();
	await expect(
		items.uploadAttachment('a', fileOf('x'.repeat(11), 'big'), 'big')
	).rejects.toMatchObject({ message: 'ATTACHMENT_TOO_LARGE', limit: 10 });
	expect(crypto.newSymmetricKey).not.toHaveBeenCalled();
	expect(attachmentApi.sealStream).not.toHaveBeenCalled();
	expect(attachmentApi.putAttachment).not.toHaveBeenCalled();
	// Offline (the desktop app): said as such.
	attachmentApi.attachmentLimit.mockRejectedValue(new TypeError('offline'));
	await expect(
		items.uploadAttachment('a', fileOf('x', 'x'), 'x')
	).rejects.toThrow('ATTACHMENT_OFFLINE');
});

test('an upload lost on the way goes again with the same id and body', async () => {
	const items = await uploadSetup();
	attachmentApi.putAttachment
		.mockRejectedValueOnce(new TypeError('Failed to fetch'))
		.mockImplementationOnce(async (_i, id: string) =>
			attachmentDto(id, { meta: 'wv1.xc20p.meta.meta' })
		);
	const added = await items.uploadAttachment(
		'a',
		fileOf('hello', 'h.txt', 'text/plain'),
		'h.txt'
	);
	const [first, second] = attachmentApi.putAttachment.mock.calls;
	expect(second).toEqual(first);
	expect(first[1]).toBe(added.id);
	expect(first[1]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
	expect(first.slice(3)).toEqual(['wv1.xc20p.meta.meta', 1]);
	// The file key: sealed into the metadata with the name, size and type.
	const fileKey = attachmentApi.sealStream.mock.calls[0][1] as number;
	expect(crypto.sealAttachmentMeta).toHaveBeenCalledWith(
		expect.any(Number),
		fileKey,
		'a',
		added.id,
		'h.txt',
		5,
		'text/plain'
	);
	expect(crypto.releaseKey).toHaveBeenCalledWith(fileKey);
	expect(items.attachments.get('a')).toEqual([
		expect.objectContaining({ id: added.id, name: 'h.txt', size: 5 }),
	]);
});

test('an upload refused with RO-VER syncs, seals the metadata under the current key and goes again', async () => {
	const items = await uploadSetup();
	attachmentApi.putAttachment
		.mockRejectedValueOnce(apiError('RO-VER', 409))
		.mockImplementationOnce(async (_i, id: string) => attachmentDto(id));
	api.sync.mockResolvedValue(
		syncOf({ items: [itemDto('a', { itemKeyVersion: 2, revision: 2 })] })
	);
	await items.uploadAttachment('a', fileOf('hi', 'h'), 'h');
	expect(api.sync).toHaveBeenCalledTimes(2);
	expect(crypto.sealAttachmentMeta).toHaveBeenCalledTimes(2);
	const [first, second] = attachmentApi.putAttachment.mock.calls;
	expect(second[1]).toBe(first[1]);
	expect([first[4], second[4]]).toEqual([1, 2]);
	// Once only: a second RO-VER is the caller's.
	attachmentApi.putAttachment.mockRejectedValue(apiError('RO-VER', 409));
	await expect(
		items.uploadAttachment('a', fileOf('hi', 'h'), 'h')
	).rejects.toMatchObject({ code: 'RO-VER' });
});

test('a download gives the plaintext only as a whole; offline says so', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(
		syncOf({ items: [itemDto('a', { attachments: [attachmentDto(ATT)] })] })
	);
	crypto.openAttachmentMeta.mockResolvedValue({
		fileKeyHandle: 77,
		name: 'h.txt',
		size: 5,
		mime: 'text/plain',
	});
	await items.load();
	attachmentApi.getAttachment.mockResolvedValue(
		new Response(new Uint8Array(45))
	);
	attachmentApi.openStream.mockResolvedValue([
		new TextEncoder().encode('hello'),
	]);
	const got = await items.downloadAttachment('a', ATT);
	expect(got.name).toBe('h.txt');
	expect(await got.data.text()).toBe('hello');
	expect(attachmentApi.openStream.mock.calls[0].slice(1, 3)).toEqual([
		77,
		ATT,
	]);
	// Shorter than its metadata says: refused.
	attachmentApi.openStream.mockResolvedValue([new Uint8Array(4)]);
	await expect(items.downloadAttachment('a', ATT)).rejects.toThrow(
		'DECRYPT_FAILED'
	);
	attachmentApi.openStream.mockRejectedValue(new Error('DECRYPT_FAILED'));
	await expect(items.downloadAttachment('a', ATT)).rejects.toThrow(
		'DECRYPT_FAILED'
	);
	attachmentApi.getAttachment.mockRejectedValue(new TypeError('offline'));
	await expect(items.downloadAttachment('a', ATT)).rejects.toThrow(
		'ATTACHMENT_OFFLINE'
	);
	// Every opened file key went again.
	expect(crypto.releaseKey.mock.calls.filter(([h]) => h === 77).length).toBe(
		5
	);
});

test('deleting an attachment that is gone already counts as deleted', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(
		syncOf({
			items: [
				itemDto('a', {
					attachments: [attachmentDto('x'), attachmentDto('y')],
				}),
			],
		})
	);
	crypto.openAttachmentMeta.mockResolvedValue({
		fileKeyHandle: 77,
		name: 'n',
		size: 5,
		mime: '',
	});
	await items.load();
	attachmentApi.deleteAttachment.mockResolvedValueOnce(undefined);
	await items.deleteAttachment('a', 'x');
	attachmentApi.deleteAttachment.mockRejectedValueOnce(
		apiError('AT-NF', 404)
	);
	await items.deleteAttachment('a', 'y');
	expect(items.attachments.has('a')).toBe(false);
});

// ---- Items shared with me (item grants).

const fill = (n: number) => new Uint8Array(32).fill(n);
const b64of = (n: number) => btoa(String.fromCharCode(...fill(n)));
/// o1, where the user is member m1 with membership key 1 (handle 20).
const acme = {
	id: 'o1',
	name: 'Acme',
	slug: 'acme',
	role: 'member',
	policy: { adminsSeeAllVaults: true },
	orgKey: null,
	membership: {
		memberId: 'm1',
		key: { keyId: 1, publicKey: b64of(3), privateWrap: 'mw' },
	},
	teams: [],
	pendingKeyRequests: 0,
};
const grantOf = (over: object = {}) => ({
	id: 'g1',
	granteeType: 'member',
	granteeId: 'm1',
	granteeKeyId: 1,
	role: 'read',
	keyVersion: 1,
	envelope: 'env',
	senderType: 'member',
	senderKeyId: 1,
	createdBy: 'u2',
	...over,
});
const sharedDto = (id: string, grants: object[], over: object = {}) => ({
	...itemDto(id, { vaultId: 'vx' }),
	orgId: 'o1',
	role: 'read',
	grants,
	...over,
});

/// The member list of o1: u2 with membership key fill(5), u3 with fill(6).
/// A grant opens only with the key it was wrapped from (u2's here).
function sharedWorld() {
	crypto.unwrapMembershipKey.mockResolvedValue(20);
	crypto.publicKeyOf.mockResolvedValue(fill(3));
	orgApi.listMembers.mockResolvedValue([
		{
			memberId: 'm2',
			userId: 'u2',
			name: 'Bea',
			email: 'b@x',
			key: { keyId: 1, publicKey: b64of(5) },
		},
		{
			memberId: 'm3',
			userId: 'u3',
			key: { keyId: 1, publicKey: b64of(6) },
		},
	]);
	crypto.unwrapItemGrant.mockImplementation(
		async (recipient: number, _e, sender: Uint8Array) => {
			if (recipient !== 20 || sender[0] !== 5)
				throw new Error('DECRYPT_FAILED');
			return 300;
		}
	);
}

test('a shared item opens only with the sender key the key routes list; a grant from another key, another key id or the wrong kind of sender does not open', async () => {
	const items = useItemsStore();
	sharedWorld();
	api.sync.mockResolvedValue(
		syncOf({
			orgs: [acme],
			shared: [
				sharedDto('s1', [grantOf()], { role: 'write' }),
				// Claims u3 sent it: u3's listed key does not open it.
				sharedDto('s2', [grantOf({ createdBy: 'u3' })]),
				// A sender key id the list does not have.
				sharedDto('s3', [grantOf({ senderKeyId: 2 })]),
				// Nobody of the org.
				sharedDto('s4', [grantOf({ createdBy: 'u9' })]),
				// A member grant on an item of a private vault.
				sharedDto('s5', [grantOf()], { orgId: null }),
				// To an old membership key.
				sharedDto('s6', [grantOf({ granteeKeyId: 2 })]),
			],
		})
	);
	await items.load();
	expect([...items.items.keys()]).toEqual(['s1']);
	expect(items.shared.get('s1')).toEqual({
		role: 'write',
		orgId: 'o1',
		sharedBy: 'u2',
		sharer: { name: 'Bea', email: 'b@x', publicKey: b64of(5) },
	});
	expect(crypto.unwrapItemGrant).toHaveBeenCalledWith(
		20,
		'env',
		fill(5),
		's1',
		1
	);
	// Tried only where the listed sender key exists: s1 and s2.
	expect(crypto.unwrapItemGrant).toHaveBeenCalledTimes(2);
	expect(orgApi.listMembers).toHaveBeenCalledOnce();
	expect(crypto.openItem).toHaveBeenCalledWith(300, 'data-s1', 's1', 1, 1);
});

test('an item of a private vault shared to the account key opens with the owner key of the people list', async () => {
	const items = useItemsStore();
	api.people.mockResolvedValue([
		{
			userId: 'u2',
			name: 'Ann',
			email: 'a@x',
			key: { keyId: 1, publicKey: b64of(5) },
		},
	]);
	crypto.unwrapItemGrant.mockImplementation(
		async (recipient: number, _e, sender: Uint8Array) => {
			if (recipient !== 1 || sender[0] !== 5)
				throw new Error('DECRYPT_FAILED');
			return 301;
		}
	);
	const person = grantOf({
		granteeType: 'user',
		granteeId: 'u1',
		senderType: 'user',
	});
	api.sync.mockResolvedValue(
		syncOf({
			shared: [
				sharedDto('p1', [person], { orgId: null }),
				// A person grant on an org item.
				sharedDto('p2', [person]),
				// To another account.
				sharedDto('p3', [{ ...person, granteeId: 'u7' }], {
					orgId: null,
				}),
			],
		})
	);
	await items.load();
	expect([...items.items.keys()]).toEqual(['p1']);
	expect(items.shared.get('p1')).toMatchObject({
		orgId: null,
		sharedBy: 'u2',
		sharer: { name: 'Ann', email: 'a@x', publicKey: b64of(5) },
	});
});

test('an item the user also sees through a vault is not repeated as shared', async () => {
	const items = useItemsStore();
	sharedWorld();
	api.sync.mockResolvedValue(
		syncOf({
			orgs: [acme],
			items: [itemDto('s1')],
			shared: [sharedDto('s1', [grantOf()], { role: 'write' })],
		})
	);
	await items.load();
	expect([...items.items.keys()]).toEqual(['s1']);
	expect(items.items.get('s1')!.vaultId).toBe('v1');
	expect(items.shared.has('s1')).toBe(false);
	expect(crypto.unwrapItemGrant).not.toHaveBeenCalled();
});

test('a shared item with write saves online under its grant key, without a vault key or the offline queue', async () => {
	const items = useItemsStore();
	sharedWorld();
	api.sync.mockResolvedValue(
		syncOf({
			orgs: [acme],
			shared: [sharedDto('s1', [grantOf()], { role: 'write' })],
		})
	);
	await items.load();
	api.updateItem.mockResolvedValue({ revision: 2 });
	const s1 = items.items.get('s1')!;
	const saved = await items.save(s1, s1.item);
	expect(crypto.sealItem).toHaveBeenCalledWith(300, 's1', 1, s1.item);
	expect(api.updateItem).toHaveBeenCalledWith('s1', 1, {
		data: 'wv1.xc20p.a.b',
		schemaVersion: 1,
	});
	expect(saved.revision).toBe(2);
});

test('shareItem wraps the item key from the own membership key to the member list key; a private item from the account key to the people list key', async () => {
	const items = useItemsStore();
	sharedWorld();
	const orgVault = { ...vaultDto, id: 'v2', orgId: 'o1', via: 'member' };
	api.sync.mockResolvedValue(
		syncOf({
			orgs: [acme],
			vaults: [vaultDto, orgVault],
			items: [itemDto('a'), itemDto('b', { vaultId: 'v2' })],
		})
	);
	crypto.openItemKey.mockImplementation(async (_vk, envelope: string) =>
		envelope === 'ik-a' ? 401 : 402
	);
	crypto.wrapItemGrant.mockResolvedValue('wv1.x25519a-xc20p.e.n.c');
	api.createItemGrant.mockResolvedValue({ id: 'g' });
	await items.load();

	await items.shareItem(
		'b',
		{ granteeType: 'member', granteeId: 'm2' },
		'write'
	);
	expect(crypto.wrapItemGrant).toHaveBeenLastCalledWith(
		402,
		20,
		fill(5),
		'b',
		1
	);
	expect(api.createItemGrant).toHaveBeenLastCalledWith('b', {
		granteeType: 'member',
		granteeId: 'm2',
		granteeKeyId: 1,
		role: 'write',
		keyVersion: 1,
		senderKeyId: 1,
		envelope: 'wv1.x25519a-xc20p.e.n.c',
	});

	api.people.mockResolvedValue([
		{
			userId: 'u2',
			name: 'Ann',
			email: 'a@x',
			key: { keyId: 3, publicKey: b64of(8) },
		},
	]);
	await items.shareItem(
		'a',
		{ granteeType: 'user', granteeId: 'u2' },
		'read'
	);
	expect(crypto.wrapItemGrant).toHaveBeenLastCalledWith(
		401,
		1,
		fill(8),
		'a',
		1
	);
	expect(api.createItemGrant).toHaveBeenLastCalledWith(
		'a',
		expect.objectContaining({ granteeKeyId: 3, senderKeyId: 1 })
	);
	// Org items never go to an account key, private ones never to members.
	await expect(
		items.shareItem('b', { granteeType: 'user', granteeId: 'u2' }, 'read')
	).rejects.toThrow('SHARE_RECIPIENT');
	await expect(
		items.shareItem('a', { granteeType: 'member', granteeId: 'm2' }, 'read')
	).rejects.toThrow('SHARE_RECIPIENT');
});

test('revokeItemGrant: a failed sync afterwards is its own error, the revoke went through', async () => {
	const items = useItemsStore();
	api.sync.mockResolvedValue(syncOf({ items: [itemDto('a')] }));
	await items.load();
	api.revokeItemGrant.mockResolvedValue(undefined);
	api.sync.mockRejectedValue(apiError('X', 500));
	const failure = (await items
		.revokeItemGrant('a', 'g1')
		.catch((e: unknown) => e)) as Error;
	expect(failure).toMatchObject({ message: 'REVOKE_SYNC_FAILED' });
	// The original error stays reachable: mobile tells "offline" from it.
	expect(failure.cause).toMatchObject({ status: 500 });
	expect(api.revokeItemGrant).toHaveBeenCalledWith('a', 'g1');
});
