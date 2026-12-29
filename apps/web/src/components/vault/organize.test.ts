import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { h } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import type { ItemJs } from '@wirevault/core-wasm';
import { de, en } from '../../locales';

const crypto = vi.hoisted(() => ({
	totpCode: vi.fn(),
	lockAll: vi.fn().mockResolvedValue(undefined),
	newItem: vi.fn(),
	validateItem: vi.fn(),
}));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));

import VaultView from '../../views/VaultView.vue';
import { useNavStore } from '../layout/nav';
import { useItemsStore, type Meta } from '@wirevault/client/stores/items';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

type F = {
	id: string;
	type: string;
	value?: unknown;
	label?: string | null;
	role?: string | null;
};
const item = (type: string, title: string, fields: F[] = []): ItemJs => ({
	type,
	templateVersion: 1,
	title,
	sections: [
		{
			id: 'main',
			label: null,
			fields: fields.map((f) => ({ label: null, role: null, ...f })),
		},
	],
});
// A UUIDv7 whose timestamp part is `ms`.
const uuidAt = (ms: number, tail = '0') => {
	const hex = ms.toString(16).padStart(12, '0');
	return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-00000000000${tail}`;
};
let counter = 0;
function put(
	data: ItemJs,
	extra: { id?: string; updatedAt?: string; meta?: Partial<Meta> } = {}
) {
	const items = useItemsStore();
	const id = extra.id ?? uuidAt(1_000_000 + counter++);
	items.items.set(id, {
		id,
		vaultId: 'v1',
		revision: 3,
		item: data,
		deletedAt: null,
		updatedAt: extra.updatedAt ?? '2026-01-01T00:00:00Z',
	});
	if (extra.meta)
		items.metas.set(id, {
			folderId: null,
			tags: [],
			favorite: false,
			lastUsedAt: null,
			collections: [],
			...extra.meta,
		});
	return id;
}

let mounted: ReturnType<typeof mount> | undefined;
async function mountVault(url = '/', locale = 'en') {
	const stub = { template: '<div />' };
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: VaultView },
			{ path: '/items/:id', name: 'item', component: VaultView },
			{ path: '/settings', name: 'settings', component: stub },
			{ path: '/health', name: 'health', component: stub },
			{ path: '/transfer', name: 'transfer', component: stub },
			{ path: '/sends', name: 'sends', component: stub },
			{ path: '/admin', name: 'admin', component: stub },
			{ path: '/login', name: 'login', component: stub },
			{ path: '/unlock', name: 'unlock', component: stub },
			{
				path: '/connect-extension',
				name: 'connect-extension',
				component: stub,
			},
		],
	});
	await router.push(url);
	// Through RouterView, so the route guards of the view are active.
	const wrapper = mount(() => h(RouterView), {
		attachTo: document.body,
		global: {
			plugins: [
				router,
				createI18n({ legacy: false, locale, messages: { en, de } }),
			],
		},
	});
	await flushPromises();
	mounted = wrapper;
	return { wrapper, router };
}
const titles = (w: ReturnType<typeof mount>) =>
	w.findAll('[data-testid=item-title]').map((e) => e.text());

const body = () => document.body;
const q = <T extends Element = HTMLElement>(sel: string) =>
	body().querySelector<T>(sel);
const qa = (sel: string) => [...body().querySelectorAll<HTMLElement>(sel)];
const click = async (sel: string) => {
	q(sel)!.click();
	await flushPromises();
};
const more = async (label: string) => {
	await click('[data-testid=item-more]');
	[...document.body.querySelectorAll<HTMLElement>('[role=menuitem]')]
		.find((e) => e.textContent.includes(label))!
		.click();
	await flushPromises();
};
const openFolder = async (value: string, vaultId = 'v1') => {
	useNavStore().filter = { kind: 'folder', vaultId, value };
	await flushPromises();
};
/// The entries of the list's "more" menu; `label` picks one.
async function listMenu(label?: string) {
	if (!q('[data-testid=list-more]')) return [];
	await click('[data-testid=list-more]');
	const entries = qa('[role=menuitem]');
	const labels = entries.map((e) => e.textContent.trim());
	const one = entries.find((e) => e.textContent.trim() === label);
	if (label) expect(labels).toContain(label);
	if (one) one.click();
	else await click('[data-testid=list-more]');
	await flushPromises();
	return labels;
}
const fill = async (sel: string, value: string, event = 'input') => {
	const field = q<HTMLInputElement>(sel)!;
	field.value = value;
	field.dispatchEvent(new Event(event, { bubbles: true }));
	await flushPromises();
};
const options = (sel: string) =>
	qa(`${sel} option`).map((o) => o.textContent.trim());
/// The store's folder change, run on the vault as it is.
function realChanges() {
	const items = useItemsStore();
	return vi
		.spyOn(items, 'changeFolders')
		.mockImplementation((vaultId, change) => {
			const vault = items.vaults.find((v) => v.id === vaultId)!;
			vault.folders = change(vault.folders.map((f) => ({ ...f })));
			return Promise.resolve();
		});
}
const TREE = [
	{ id: 'a', parentId: null, name: 'Alpha' },
	{ id: 'b', parentId: 'a', name: 'Beta' },
	{ id: 'c', parentId: null, name: 'Gamma' },
];
const FOLDER_ACTIONS = [
	en.organize.newSubfolder,
	en.organize.rename,
	en.organize.move,
	en.organize.deleteConfirm,
];

beforeEach(() => {
	counter = 0;
	setActivePinia(createPinia());
	useSessionStore().user = {
		id: 'u1',
		email: 'a@b.c',
		instanceRole: 'admin',
	};
	useItemsStore().vaults = [
		{
			id: 'v1',
			name: 'Private',
			role: 'manage',
			orgId: null,
			revision: 1,
			keyVersion: 1,
			keyStale: false,
			exposedAt: null,
			rotating: null,
			folders: [],
			foldersUnreadable: false,
		},
	];
	useVaultStore().status = 'unlocked';
	ui.confirm.mockReset();
});
afterEach(() => {
	// Unmounted first: the dialogs live in a teleport target.
	mounted?.unmount();
	document.body.innerHTML = '';
});

test('a folder is made in the vault, a subfolder in the open folder, and both show at once', async () => {
	const items = useItemsStore();
	const change = realChanges();
	const { wrapper } = await mountVault();
	await click('[data-testid=vault-v1]');
	await listMenu(en.organize.createFolder);
	expect(q('[role=dialog]')!.textContent).toContain(en.organize.newFolder);
	await fill('[data-testid=folder-name]', '  Net ');
	await click('[data-testid=folder-submit]');
	expect(change).toHaveBeenCalledWith('v1', expect.any(Function));
	const [net] = items.vaults[0].folders;
	expect(net).toMatchObject({ parentId: null, name: 'Net' });
	expect(wrapper.get(`[data-testid=folder-${net.id}]`).text()).toBe('Net');

	await click(`[data-testid=folder-${net.id}]`);
	await listMenu(en.organize.newSubfolder);
	await fill('[data-testid=folder-name]', 'LAN');
	await click('[data-testid=folder-submit]');
	const lan = items.vaults[0].folders[1];
	expect(lan).toMatchObject({ parentId: net.id, name: 'LAN' });
	expect(wrapper.get(`[data-testid=folder-${lan.id}]`).text()).toBe('LAN');
});

test('a folder is renamed and moved within its vault, never into itself or its sublevels', async () => {
	const items = useItemsStore();
	items.vaults[0].folders = [...TREE];
	items.vaults.push({
		...items.vaults[0],
		id: 'v2',
		folders: [{ id: 'x', parentId: null, name: 'Elsewhere' }],
	});
	const change = realChanges();
	await mountVault();
	await openFolder('a');
	await listMenu(en.organize.rename);
	expect(q<HTMLInputElement>('[data-testid=folder-name]')!.value).toBe(
		'Alpha'
	);
	await fill('[data-testid=folder-name]', 'Omega');
	await click('[data-testid=folder-submit]');
	expect(items.vaults[0].folders[0]).toEqual({ ...TREE[0], name: 'Omega' });

	// An icon of the set, shown in the sidebar, and none again.
	await listMenu(en.organize.rename);
	await click('[data-testid=folder-icon]');
	await click('[data-testid=folder-icon-server]');
	await click('[data-testid=folder-submit]');
	expect(items.vaults[0].folders[0].icon).toBe('lucide:server');
	expect(q('[data-testid=folder-a] .lucide-server')).not.toBeNull();
	await listMenu(en.organize.rename);
	await click('[data-testid=folder-icon-remove]');
	await click('[data-testid=folder-submit]');
	expect(items.vaults[0].folders[0]).not.toHaveProperty('icon');

	await listMenu(en.organize.move);
	expect(options('[data-testid=folder-parent]')).toEqual([
		en.organize.topLevel,
		'Gamma',
	]);
	await fill('[data-testid=folder-parent]', 'c', 'change');
	await click('[data-testid=folder-submit]');
	expect(items.vaults[0].folders[0].parentId).toBe('c');

	change.mockRejectedValueOnce(new Error('FOLDER_CYCLE'));
	await listMenu(en.organize.move);
	await click('[data-testid=folder-submit]');
	expect(q('[data-testid=folder-error]')!.textContent).toContain(
		en.errors.FOLDER_CYCLE
	);
	// The generic text of this code speaks of an entry.
	change.mockRejectedValueOnce(new Error('ITEM_TOO_LARGE'));
	await click('[data-testid=folder-submit]');
	expect(q('[data-testid=folder-error]')!.textContent).toContain(
		en.organize.foldersTooLarge
	);
	// Deleted on another device meanwhile: nothing is saved as if it worked.
	change.mockImplementationOnce((_id, run) =>
		Promise.resolve().then(() => void run([]))
	);
	await click('[data-testid=folder-submit]');
	expect(q('[data-testid=folder-error]')!.textContent).toContain(
		en.errors.ITEM_NOT_FOUND
	);
});

test('a folder dialog writes nothing once its folder or the chosen parent is gone, and a second try makes no second folder', async () => {
	const items = useItemsStore();
	const [vault] = items.vaults;
	vault.folders = [...TREE];
	const change = realChanges();
	await mountVault();
	const submit = () => click('[data-testid=folder-submit]');
	const gone = async (left: typeof TREE) => {
		items.vaults[0].folders = [...left];
		await flushPromises();
		await submit();
		expect(q('[data-testid=folder-error]')!.textContent).toContain(
			en.errors.ITEM_NOT_FOUND
		);
		expect(items.vaults[0].folders).toEqual(left);
		await click('[data-testid=folder-cancel]');
		items.vaults[0].folders = [...TREE];
		await flushPromises();
	};
	const others = TREE.slice(0, 2);
	for (const action of [en.organize.rename, en.organize.move]) {
		await openFolder('c');
		await listMenu(action);
		await gone(others);
	}
	await openFolder('c');
	await listMenu(en.organize.newSubfolder);
	await fill('[data-testid=folder-name]', 'Below');
	await gone(others);
	await openFolder('a');
	await listMenu(en.organize.move);
	await fill('[data-testid=folder-parent]', 'c', 'change');
	await gone(others);

	// Stored, but the answer was lost.
	await openFolder('a');
	await listMenu(en.organize.newSubfolder);
	await fill('[data-testid=folder-name]', 'Once');
	const run = change.getMockImplementation()!;
	change.mockImplementationOnce(async (...args) => {
		await run(...args);
		throw new Error('ORGANIZE_OFFLINE');
	});
	await submit();
	expect(q('[data-testid=folder-error]')).not.toBeNull();
	// The new folder is not offered as its own parent.
	expect(options('[data-testid=folder-parent]')).not.toContain(
		'Alpha / Once'
	);
	await submit();
	await vi.waitFor(() => expect(q('[data-testid=folder-name]')).toBeNull());
	expect(
		items.vaults[0].folders.filter((f) => f.name === 'Once')
	).toHaveLength(1);
});

test('an empty vault or folder offers a new entry and a folder only to those who may write', async () => {
	const [own] = useItemsStore().vaults;
	own.folders = [...TREE];
	useItemsStore().vaults.push({ ...own, id: 'read', role: 'read' });
	await mountVault();
	await openFolder('c');
	expect(body().textContent).toContain(en.vault.folderEmptyTitle);
	await click('[data-testid=empty-new-folder]');
	// Below the open folder.
	expect(q<HTMLSelectElement>('[data-testid=folder-parent]')!.value).toBe(
		'c'
	);
	await click('[data-testid=folder-cancel]');
	await click('[data-testid=empty-new-item]');
	expect(q('[data-testid=type-chooser]')).not.toBeNull();
	await click('[data-testid=chooser-cancel]');
	await openFolder('c', 'read');
	expect(body().textContent).toContain(en.vault.folderEmptyTitle);
	expect(q('[data-testid=empty-new-item]')).toBeNull();
	expect(q('[data-testid=empty-new-folder]')).toBeNull();

	await click(`[data-testid=vault-${own.id}]`);
	expect(body().textContent).toContain(en.vault.vaultEmptyTitle);
	expect(q('[data-testid=empty-new-folder]')).not.toBeNull();
});

test('deleting a folder names its sublevels, keeps the entries and falls back to the vault', async () => {
	const items = useItemsStore();
	items.vaults[0].folders = [...TREE];
	const inside = put(item('note', 'Inside'));
	items.orgMetas.set(inside, { collections: [], folderId: 'b' });
	const change = realChanges();
	const { wrapper } = await mountVault();
	await openFolder('a');
	expect(titles(wrapper)).toEqual(['Inside']);

	ui.confirm.mockResolvedValueOnce(false);
	await listMenu(en.organize.deleteConfirm);
	const asked = ui.confirm.mock.calls[0][0] as { description: string };
	expect(asked.description).toContain('Alpha');
	expect(asked.description).toContain('one subfolder');
	expect(asked.description).toContain('items stay');
	expect(change).not.toHaveBeenCalled();

	ui.confirm.mockResolvedValueOnce(true);
	await listMenu(en.organize.deleteConfirm);
	expect(items.vaults[0].folders).toEqual([TREE[2]]);
	expect(useNavStore().filter).toEqual({ kind: 'vault', value: 'v1' });
	expect(titles(wrapper)).toEqual(['Inside']);

	// Deleted on another device while it is open.
	await openFolder('c');
	items.vaults[0].folders = [];
	await flushPromises();
	expect(useNavStore().filter).toEqual({ kind: 'vault', value: 'v1' });
	items.vaults[0].folders = [...TREE];
	await openFolder('c');
	items.vaults = [];
	await flushPromises();
	expect(useNavStore().filter).toEqual({ kind: 'all' });
});

test('a reader, a suspended vault and an unreadable tree offer no change of folders', async () => {
	const items = useItemsStore();
	const [own] = items.vaults;
	own.folders = [...TREE];
	items.vaults.push(
		{ ...own, id: 'read', role: 'read' },
		{ ...own, id: 'write', role: 'write' },
		{ ...own, id: 'suspended', suspended: true },
		{ ...own, id: 'broken', folders: [], foldersUnreadable: true }
	);
	await mountVault();
	for (const id of ['read', 'suspended']) {
		await openFolder('a', id);
		const labels = await listMenu();
		for (const action of FOLDER_ACTIONS)
			expect(labels).not.toContain(action);
	}
	await openFolder('a', 'write');
	expect(await listMenu()).toEqual(expect.arrayContaining(FOLDER_ACTIONS));
	for (const [id, offered] of [
		['read', false],
		['write', true],
		['suspended', false],
		['broken', false],
	] as const) {
		useNavStore().filter = { kind: 'vault', value: id };
		await flushPromises();
		expect((await listMenu()).includes(en.organize.createFolder)).toBe(
			offered
		);
		expect(!!q('[data-testid=folders-unreadable]')).toBe(id === 'broken');
	}
});

test('a new entry lands in the open folder; if that fails, the page says it is saved without', async () => {
	const items = useItemsStore();
	items.vaults[0].folders = [...TREE];
	const draft = {
		id: uuidAt(5_000_000),
		vaultId: 'v1',
		revision: 0,
		item: item('note', ''),
		deletedAt: null,
		updatedAt: '',
	};
	vi.spyOn(items, 'create').mockResolvedValue(draft);
	vi.spyOn(items, 'save').mockImplementation((entry) => {
		items.items.set(entry.id, { ...entry, revision: 1 });
		return Promise.resolve({ ...entry, revision: 1 });
	});
	const place = vi.spyOn(items, 'placeItem').mockResolvedValue(undefined);
	const { router } = await mountVault();
	const create = async () => {
		useNavStore().request({ kind: 'newItem' });
		await flushPromises();
		await click('[data-testid=type-note]');
		await fill('[data-testid=title]', 'New');
		await click('[data-testid=save]');
	};
	await openFolder('b');
	await create();
	expect(place.mock.calls).toEqual([[draft.id, 'b']]);
	expect(router.currentRoute.value.params.id).toBe(draft.id);

	place.mockRejectedValueOnce(new Error('ORGANIZE_OFFLINE'));
	await create();
	const said = q('[data-testid=action-error]')!.textContent;
	expect(said).toContain('saved');
	expect(said).toContain(en.errors.ORGANIZE_OFFLINE);

	// Not in a folder: nothing to place.
	place.mockClear();
	useNavStore().filter = { kind: 'vault', value: 'v1' };
	await create();
	expect(place).not.toHaveBeenCalled();
});

test('the path above an entry names every folder and opens it; only its vault folders are offered', async () => {
	const items = useItemsStore();
	items.vaults[0].folders = [...TREE];
	items.vaults.push({
		...items.vaults[0],
		id: 'v2',
		role: 'read',
		folders: [{ id: 'x', parentId: null, name: 'Elsewhere' }],
	});
	const id = put(item('note', 'Deep'));
	items.orgMetas.set(id, { collections: [], folderId: 'b' });
	const place = vi.spyOn(items, 'placeItem').mockResolvedValue(undefined);
	await mountVault(`/items/${id}`);
	const parts = qa('[data-testid=item-path] button');
	expect(parts.map((p) => p.textContent.trim())).toEqual([
		'Private',
		'Alpha',
		'Beta',
	]);
	parts[1].click();
	await flushPromises();
	expect(useNavStore().filter).toEqual({
		kind: 'folder',
		vaultId: 'v1',
		value: 'a',
	});
	expect(options('[data-testid=item-folder]')).toEqual([
		en.organize.noFolder,
		'Alpha',
		'Alpha / Beta',
		'Gamma',
	]);
	expect(q<HTMLSelectElement>('[data-testid=item-folder]')!.value).toBe('b');
	await fill('[data-testid=item-folder]', '', 'change');
	expect(place).toHaveBeenLastCalledWith(id, null);

	// Read only: the path says it, nothing is offered.
	items.items.get(id)!.vaultId = 'v2';
	items.orgMetas.set(id, { collections: [], folderId: 'x' });
	await flushPromises();
	expect(q('[data-testid=item-path]')!.textContent).toContain('Elsewhere');
	expect(q('[data-testid=item-folder]')).toBeNull();
});

test('tags are suggested from all own items and filter the list', async () => {
	const items = useItemsStore();
	const setMeta = vi.spyOn(items, 'setMeta').mockResolvedValue(undefined);
	put(item('note', 'One'), { meta: { tags: ['work'] } });
	const two = put(item('note', 'Two'), { meta: { tags: ['home', 'work'] } });
	put(item('note', 'Three'));
	const { wrapper } = await mountVault(`/items/${two}`);

	// Suggestions: the tags other items carry, not the ones already set.
	const input = q<HTMLInputElement>(
		'[data-testid=item-detail] input[data-part=input]'
	)!;
	expect(input).not.toBeNull();
	await addTag(input, 'fresh');
	expect(setMeta).toHaveBeenCalledWith(two, {
		tags: ['home', 'work', 'fresh'],
	});

	// No tags in the sidebar: they are in the list's filter, with the types.
	expect(wrapper.findAll('a').some((a) => a.text() === 'work')).toBe(false);
	await click('[data-testid=filter-type]');
	const tags = () => qa('[data-testid=filter-tag-option]');
	expect(tags().map((o) => o.textContent.trim())).toEqual(['home', 'work']);
	tags()[1].click();
	await flushPromises();
	expect(titles(wrapper).sort()).toEqual(['One', 'Two']);
	// The same again: no filter.
	tags()[1].click();
	await flushPromises();
	expect(titles(wrapper)).toHaveLength(3);
	tags()[0].click();
	await flushPromises();
	expect(titles(wrapper)).toEqual(['Two']);
	await click('[data-testid=filter-tag-clear]');
	expect(titles(wrapper)).toHaveLength(3);
});

// Typing the delimiter finishes a tag, as a user would do.
async function addTag(input: HTMLInputElement, text: string) {
	input.focus();
	await flushPromises();
	input.value = `${text},`;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	await flushPromises();
}

test('tag suggestions come from every own item', async () => {
	put(item('note', 'One'), { meta: { tags: ['work', 'bank'] } });
	const two = put(item('note', 'Two'), { meta: { tags: ['home'] } });
	await mountVault(`/items/${two}`);
	const input = q<HTMLInputElement>(
		'[data-testid=item-detail] input[data-part=input]'
	)!;
	input.focus();
	input.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
	);
	await flushPromises();
	const options = qa('[role=option]').map((o) => o.textContent.trim());
	expect(options).toEqual(expect.arrayContaining(['work', 'bank']));
	expect(options).not.toContain('home');
});

test('folder and favorite are set at the entry; a too long tag shows its error', async () => {
	const items = useItemsStore();
	items.vaults[0].folders = [{ id: 'f1', parentId: null, name: 'Work' }];
	const placeItem = vi.spyOn(items, 'placeItem').mockResolvedValue(undefined);
	const setMeta = vi.spyOn(items, 'setMeta').mockResolvedValue(undefined);
	const trash = vi.spyOn(items, 'trash').mockResolvedValue(undefined);
	const id = put(item('note', 'One'));
	await mountVault(`/items/${id}`);
	const select = q<HTMLSelectElement>('[data-testid=item-folder]')!;
	select.value = 'f1';
	select.dispatchEvent(new Event('change', { bubbles: true }));
	await flushPromises();
	expect(placeItem).toHaveBeenLastCalledWith(id, 'f1');
	await click('[data-testid=item-favorite]');
	expect(setMeta).toHaveBeenLastCalledWith(id, { favorite: true });

	await more(en.organize.moveToTrash);
	expect(trash).toHaveBeenCalledWith(id);

	setMeta.mockRejectedValueOnce(new Error('META_TOO_LARGE'));
	await click('[data-testid=item-favorite]');
	expect(q('[data-testid=organize-error]')!.textContent).toContain(
		en.errors.META_TOO_LARGE
	);
});

test('trash: restore brings the item back; purge removes it; empty trash asks first', async () => {
	const items = useItemsStore();
	const restore = vi.spyOn(items, 'restore').mockResolvedValue(undefined);
	const purge = vi.spyOn(items, 'purge').mockResolvedValue(undefined);
	const empty = vi
		.spyOn(items, 'emptyTrash')
		.mockResolvedValue({ total: 1, failed: 0 });
	put(item('note', 'Live'));
	const gone = put(item('note', 'Gone'));
	items.items.get(gone)!.deletedAt = '2026-02-01T00:00:00Z';
	const { wrapper } = await mountVault();
	// Trashed items appear only in the Trash filter.
	expect(titles(wrapper)).toEqual(['Live']);
	await wrapper
		.findAll('a')
		.find((a) => a.text() === en.vault.filterTrash)!
		.trigger('click');
	await flushPromises();
	expect(titles(wrapper)).toEqual(['Gone']);

	// Detail of a trashed item: read-only, no editor.
	await wrapper
		.findAll('a')
		.find((a) => a.text() === 'Gone')!
		.trigger('click');
	await flushPromises();
	expect(wrapper.find('[data-testid=edit]').exists()).toBe(false);
	await wrapper.get('[data-testid=restore]').trigger('click');
	await flushPromises();
	expect(restore).toHaveBeenCalledWith(gone);

	ui.confirm.mockResolvedValueOnce(false);
	await wrapper.get('[data-testid=purge]').trigger('click');
	await flushPromises();
	expect(purge).not.toHaveBeenCalled();
	ui.confirm.mockResolvedValueOnce(true);
	await wrapper.get('[data-testid=purge]').trigger('click');
	await flushPromises();
	expect(purge).toHaveBeenCalledWith(gone);

	ui.confirm.mockResolvedValueOnce(false);
	await wrapper.get('[data-testid=empty-trash]').trigger('click');
	await flushPromises();
	expect(empty).not.toHaveBeenCalled();
	ui.confirm.mockResolvedValueOnce(true);
	await wrapper.get('[data-testid=empty-trash]').trigger('click');
	await flushPromises();
	expect(empty).toHaveBeenCalledTimes(1);
});

const versions = () => [
	{
		revision: 2,
		createdAt: '2026-02-01T10:00:00Z',
		item: item('login', 'Bank', [
			{ id: 'username', type: 'text', value: 'alice' },
			{ id: 'password', type: 'concealed', value: 'OLD-SECRET' },
			{ id: 'url', type: 'url', value: 'https://bank.example' },
		]),
	},
	{
		revision: 1,
		createdAt: '2026-01-01T10:00:00Z',
		item: item('login', 'Bank', [
			{ id: 'username', type: 'text', value: 'alice' },
		]),
	},
];
const currentItem = () =>
	item('login', 'Bank', [
		{ id: 'username', type: 'text', value: 'alice' },
		{ id: 'password', type: 'concealed', value: 'NEW-SECRET' },
		{ id: 'notes', type: 'multiline', value: 'only now' },
	]);

test('history shows versions newest first and restoring creates a new revision', async () => {
	const items = useItemsStore();
	const history = vi.spyOn(items, 'history').mockResolvedValue(versions());
	const restoreVersion = vi
		.spyOn(items, 'restoreVersion')
		.mockResolvedValue({} as never);
	const id = put(currentItem());
	await mountVault(`/items/${id}`);
	await more(en.organize.history);
	expect(history).toHaveBeenCalledWith(id);
	const rows = qa('[data-testid=history-version]');
	expect(rows.map((r) => r.dataset.revision)).toEqual(['2', '1']);

	rows[1].click();
	await flushPromises();
	await click('[data-testid=history-restore]');
	expect(restoreVersion).toHaveBeenCalledWith(id, 1);
});

test('history diff marks changed, added and removed fields', async () => {
	const items = useItemsStore();
	vi.spyOn(items, 'history').mockResolvedValue(versions());
	const id = put(currentItem());
	await mountVault(`/items/${id}`);
	await more(en.organize.history);
	qa('[data-testid=history-version]')[0].click();
	await flushPromises();
	const kind = (field: string) =>
		q(`[data-testid=diff-${field}]`)?.dataset.kind;
	// Seen from this version: the URL is not in the current state (added back),
	// the password differs, the notes exist only now (removed), the user is equal.
	expect(kind('url')).toBe('added');
	expect(kind('password')).toBe('changed');
	expect(kind('notes')).toBe('removed');
	// What is equal is only named under the table.
	expect(kind('username')).toBeUndefined();
	expect(q('[data-testid=history-unchanged]')!.textContent).toContain(
		'Username'
	);
	// Concealed values stay hidden until revealed.
	expect(body().textContent).not.toContain('OLD-SECRET');
	expect(body().textContent).not.toContain('NEW-SECRET');
	await click('[data-testid=diff-password] [data-testid=diff-reveal]');
	expect(body().textContent).toContain('OLD-SECRET');
});

test('history never shows the private key of a passkey, not even revealed', async () => {
	const items = useItemsStore();
	const passkey = (signCount: number) => ({
		id: 'pk',
		type: 'passkey',
		value: {
			credentialId: 'r_rOr1ZhafnZ93oCDhosMA',
			rpId: 'bank.example',
			userHandle: 'Wa7VB9QYujydXHnzj75MLQ',
			userName: 'alice@bank.example',
			userDisplayName: 'Alice',
			privateKey: 'PRIVATE-KEY-MATERIAL',
			algorithm: -7,
			signCount,
			createdAt: '2026-12-11T10:00:00Z',
			discoverable: true,
		},
	});
	const fields = (signCount: number) => [
		{ id: 'password', type: 'concealed', value: `SECRET-${signCount}` },
		passkey(signCount),
	];
	vi.spyOn(items, 'history').mockResolvedValue([
		{
			revision: 1,
			createdAt: '2026-01-01T10:00:00Z',
			item: item('login', 'Bank', fields(1)),
		},
	]);
	const id = put(item('login', 'Bank', fields(2)));
	await mountVault(`/items/${id}`);
	await more(en.organize.history);
	qa('[data-testid=history-version]')[0].click();
	await flushPromises();
	const row = q('[data-testid=diff-pk]') as HTMLElement;
	expect(row.dataset.kind).toBe('changed');
	expect(row.textContent).toContain('bank.example · alice@bank.example');
	expect(row.querySelector('[data-testid=diff-reveal]')).toBeNull();
	await click('[data-testid=diff-password] [data-testid=diff-reveal]');
	expect(body().textContent).toContain('SECRET-1');
	expect(body().innerHTML).not.toContain('PRIVATE-KEY-MATERIAL');
});

test('locking drops the decrypted history from the screen', async () => {
	const items = useItemsStore();
	vi.spyOn(items, 'history').mockResolvedValue(versions());
	const id = put(currentItem());
	await mountVault(`/items/${id}`);
	await more(en.organize.history);
	qa('[data-testid=history-version]')[0].click();
	await flushPromises();
	await click('[data-testid=diff-password] [data-testid=diff-reveal]');
	expect(body().textContent).toContain('OLD-SECRET');

	useVaultStore().status = 'locked';
	await flushPromises();
	expect(q('[data-testid=history-version]')).toBeNull();
	expect(body().textContent).not.toContain('OLD-SECRET');
	expect(body().textContent).not.toContain('https://bank.example');
});

test('history version view names the unchanged fields; a label-only change shows as changed', async () => {
	const items = useItemsStore();
	const old = item('login', 'Bank', [
		{ id: 'username', type: 'text', value: 'alice', label: 'User' },
		{ id: 'password', type: 'concealed', value: 'OLD-SECRET' },
	]);
	vi.spyOn(items, 'history').mockResolvedValue([
		{ revision: 1, createdAt: '2026-01-01T10:00:00Z', item: old },
	]);
	const id = put(
		item('login', 'Bank', [
			{ id: 'username', type: 'text', value: 'alice', label: 'Login' },
			{ id: 'password', type: 'concealed', value: 'OLD-SECRET' },
		])
	);
	await mountVault(`/items/${id}`);
	await more(en.organize.history);
	qa('[data-testid=history-version]')[0].click();
	await flushPromises();
	const row = (f: string) => q(`[data-testid=diff-${f}]`) as HTMLElement;
	expect(row('username').dataset.kind).toBe('changed');
	expect(row('username').textContent).toContain(en.organize.partLabel);
	// Unchanged fields are named, not shown with a value.
	expect(row('password')).toBeNull();
	expect(q('[data-testid=history-unchanged]')!.textContent).toContain(
		'Password'
	);
	expect(body().textContent).not.toContain('OLD-SECRET');
	expect(body().textContent).not.toContain(en.organize.historyNoDiff);
});
