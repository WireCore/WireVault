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
const apiError = (code: string) =>
	Object.assign(new Error(code), { code, status: 400, body: null });
async function selectFolder(w: ReturnType<typeof mount>, name: string) {
	const node = w
		.findAll('[data-part=branch-control]')
		.find((n) => n.text().startsWith(name))!;
	(node.element as HTMLElement).focus();
	await node.trigger('keydown', { key: 'Enter' });
	await flushPromises();
}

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

test('moving a folder into its own subfolder is not offered; server F-CY is shown if it happens', async () => {
	const items = useItemsStore();
	items.folders.push(
		{ id: 'a', parentId: null, name: 'Alpha', revision: 1 },
		{ id: 'b', parentId: 'a', name: 'Beta', revision: 1 },
		{ id: 'c', parentId: null, name: 'Gamma', revision: 1 }
	);
	const move = vi
		.spyOn(items, 'moveFolder')
		.mockRejectedValue(apiError('F-CY'));
	const { wrapper } = await mountVault();
	await selectFolder(wrapper, 'Alpha');
	await wrapper.get('[data-testid=folder-move]').trigger('click');
	await flushPromises();
	const offered = qa('[data-testid=folder-parent] option').map((o) =>
		o.textContent.trim()
	);
	expect(offered.some((o) => o.includes('Gamma'))).toBe(true);
	expect(offered.some((o) => o.includes('Alpha'))).toBe(false);
	expect(offered.some((o) => o.includes('Beta'))).toBe(false);

	const select = q<HTMLSelectElement>('[data-testid=folder-parent]')!;
	select.value = 'c';
	select.dispatchEvent(new Event('change', { bubbles: true }));
	await click('[data-testid=folder-submit]');
	expect(move).toHaveBeenCalledWith('a', 'c');
	expect(q('[data-testid=folder-error]')!.textContent).toContain(
		en.errors['F-CY']
	);
});

test('deleting a folder leaves its items without folder in the list', async () => {
	const items = useItemsStore();
	items.folders.push({ id: 'f1', parentId: null, name: 'Work', revision: 1 });
	put(item('note', 'Inside'), { meta: { folderId: 'f1' } });
	const del = vi.spyOn(items, 'deleteFolder').mockImplementation(() => {
		items.folders = [];
		return Promise.resolve();
	});
	const { wrapper } = await mountVault();
	await selectFolder(wrapper, 'Work');
	expect(titles(wrapper)).toEqual(['Inside']);

	ui.confirm.mockResolvedValueOnce(false);
	await wrapper.get('[data-testid=folder-delete]').trigger('click');
	await flushPromises();
	expect(del).not.toHaveBeenCalled();

	ui.confirm.mockResolvedValueOnce(true);
	await wrapper.get('[data-testid=folder-delete]').trigger('click');
	await flushPromises();
	expect(del).toHaveBeenCalledWith('f1');
	// Back on "All items": the item is there, its folder is gone.
	await wrapper
		.findAll('a')
		.find((a) => a.text() === en.vault.filterAll)!
		.trigger('click');
	await flushPromises();
	expect(titles(wrapper)).toEqual(['Inside']);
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

	await wrapper
		.findAll('a')
		.find((a) => a.text() === 'work')!
		.trigger('click');
	await flushPromises();
	expect(titles(wrapper).sort()).toEqual(['One', 'Two']);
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

test('folder and favorite are set through the meta; a too long tag shows its error', async () => {
	const items = useItemsStore();
	items.folders.push({ id: 'f1', parentId: null, name: 'Work', revision: 1 });
	const setMeta = vi.spyOn(items, 'setMeta').mockResolvedValue(undefined);
	const trash = vi.spyOn(items, 'trash').mockResolvedValue(undefined);
	const id = put(item('note', 'One'));
	await mountVault(`/items/${id}`);
	const select = q<HTMLSelectElement>('[data-testid=item-folder]')!;
	select.value = 'f1';
	select.dispatchEvent(new Event('change', { bubbles: true }));
	await flushPromises();
	expect(setMeta).toHaveBeenLastCalledWith(id, { folderId: 'f1' });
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
	await click('[data-testid=history]');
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
	await click('[data-testid=history]');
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
	await click('[data-testid=history]');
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
	await click('[data-testid=history]');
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
	await click('[data-testid=history]');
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
