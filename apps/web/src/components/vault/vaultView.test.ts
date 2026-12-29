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

import { Menu } from '@wirecore/wirelayer-vue';
import VaultView from '../../views/VaultView.vue';
import { appHostKey, type AppHost } from '../../host';
import SuspendedOrgAlert from '../org/SuspendedOrgAlert.vue';
import WireCloudNotices from './WireCloudNotices.vue';
import { useItemsStore, type Meta } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { useNavStore } from '../layout/nav';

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

const place = (id: string, folderId: string) =>
	useItemsStore().orgMetas.set(id, { collections: [], folderId });

async function mountVault(url = '/', locale = 'en', host?: AppHost) {
	const stub = { template: '<div />' };
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: VaultView },
			{ path: '/items/:id', name: 'item', component: VaultView },
			{ path: '/settings', name: 'settings', component: stub },
			{ path: '/health', name: 'health', component: stub },
			{ path: '/transfer', name: 'transfer', component: stub },
			{
				path: '/connect-extension',
				name: 'connect-extension',
				component: stub,
			},
			{ path: '/sends', name: 'sends', component: stub },
			{ path: '/admin', name: 'admin', component: stub },
			{ path: '/login', name: 'login', component: stub },
			{ path: '/unlock', name: 'unlock', component: stub },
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
			provide: host ? { [appHostKey as symbol]: host } : {},
		},
	});
	mounted.push(wrapper);
	await flushPromises();
	return { wrapper, router };
}
const titles = (w: ReturnType<typeof mount>) =>
	w.findAll('[data-testid=item-title]').map((e) => e.text());
// The account menu of the header, opened.
async function accountMenuText(w: ReturnType<typeof mount>) {
	await w.get('[data-testid=account-menu]').trigger('click');
	await flushPromises();
	return document.body.querySelector('[role=menu]')?.textContent ?? '';
}
async function search(w: ReturnType<typeof mount>, text: string) {
	if (!w.find('input[type=search]').exists())
		await w.get('[data-testid=search-toggle]').trigger('click');
	await w.get('input[type=search]').setValue(text);
}

beforeEach(() => {
	counter = 0;
	setActivePinia(createPinia());
	useSessionStore().user = {
		id: 'u1',
		email: 'a@b.c',
		instanceRole: 'admin',
	};
	// A loaded store: the view must not fetch again.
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
	crypto.totpCode.mockReset();
	useVaultStore().status = 'unlocked';
	ui.confirm.mockReset();
	crypto.validateItem.mockResolvedValue(undefined);
	Object.assign(navigator, {
		clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
	});
});
// Unmounted, so no menu or dialog of an earlier test updates afterwards.
const mounted: { unmount(): void }[] = [];
afterEach(() => {
	for (const w of mounted.splice(0)) w.unmount();
	document.body.innerHTML = '';
});

test('search is case- and accent-insensitive and never matches concealed values', async () => {
	const items = useItemsStore();
	put(item('login', 'Café Müller'));
	put(
		item('login', 'Bank', [
			{ id: 'password', type: 'concealed', value: 'hunter2' },
			{ id: 'username', type: 'text', value: 'ALICE' },
		])
	);
	put(
		item('login', 'Mail', [
			{ id: 'url', type: 'url', value: 'https://x.example' },
		]),
		{ meta: { tags: ['Work'] } }
	);
	items.vaults[0].folders = [{ id: 'f1', parentId: null, name: 'Ärger' }];
	place(put(item('note', 'Plain')), 'f1');
	const { wrapper } = await mountVault();
	expect(titles(wrapper)).toHaveLength(4);

	await search(wrapper, 'cafe muller');
	expect(titles(wrapper)).toEqual(['Café Müller']);
	await search(wrapper, 'alice');
	expect(titles(wrapper)).toEqual(['Bank']);
	await search(wrapper, 'hunter2');
	expect(titles(wrapper)).toEqual([]);
	await search(wrapper, 'x.example');
	expect(titles(wrapper)).toEqual(['Mail']);
	await search(wrapper, 'WORK');
	expect(titles(wrapper)).toEqual(['Mail']);
	await search(wrapper, 'arger');
	expect(titles(wrapper)).toEqual(['Plain']);
});

test('sort by name, modified, created and last used', async () => {
	put(item('note', 'Bravo'), {
		id: uuidAt(3000),
		updatedAt: '2026-01-01T00:00:00Z',
		meta: { lastUsedAt: '2026-03-01T00:00:00Z' },
	});
	put(item('note', 'Alpha'), {
		id: uuidAt(1000),
		updatedAt: '2026-03-01T00:00:00Z',
	});
	put(item('note', 'Charlie'), {
		id: uuidAt(2000),
		updatedAt: '2026-02-01T00:00:00Z',
		meta: { lastUsedAt: '2026-04-01T00:00:00Z' },
	});
	const { wrapper } = await mountVault();
	const sort = wrapper
		.findAllComponents(Menu)
		.find((m) => m.find('[data-testid=sort]').exists())!;
	const order = async (value: string) => {
		sort.vm.$emit('value-change', 'sort', value);
		await flushPromises();
		return titles(wrapper);
	};
	expect(await order('name')).toEqual(['Alpha', 'Bravo', 'Charlie']);
	expect(await order('modified')).toEqual(['Alpha', 'Charlie', 'Bravo']);
	// Created comes from the UUIDv7 timestamp, newest first.
	expect(await order('created')).toEqual(['Bravo', 'Charlie', 'Alpha']);
	expect(await order('lastUsed')).toEqual(['Charlie', 'Bravo', 'Alpha']);
});

test('an action the sidebar chose on another page runs once the vault opens', async () => {
	useNavStore().request({
		kind: 'collection',
		action: 'new',
		scope: { kind: 'user' },
	});
	await mountVault();
	expect(
		document.body.querySelector('[data-testid=collection-name]')
	).not.toBe(null);
	expect(useNavStore().action).toBeNull();
});

test('folder filter includes items of subfolders', async () => {
	const items = useItemsStore();
	items.vaults[0].folders = [
		{ id: 'top', parentId: null, name: 'Top' },
		{ id: 'sub', parentId: 'top', name: 'Sub' },
		{ id: 'other', parentId: null, name: 'Other' },
	];
	place(put(item('note', 'In top')), 'top');
	place(put(item('note', 'In sub')), 'sub');
	place(put(item('note', 'In other')), 'other');
	put(item('note', 'Nowhere'));
	// The same folder id in another vault is another folder.
	items.vaults.push({ ...items.vaults[0], id: 'v2', name: 'Copy' });
	const twin = put(item('note', 'In the copy'));
	items.items.get(twin)!.vaultId = 'v2';
	place(twin, 'top');
	const { wrapper } = await mountVault();
	await wrapper.get('[data-testid=vault-open-v1]').trigger('click');
	// The tree's own selection, as the keyboard does it (Enter on the node).
	const node = wrapper
		.findAll('[data-part=branch-control]')
		.find((n) => n.text().startsWith('Top'))!;
	(node.element as HTMLElement).focus();
	await node.trigger('keydown', { key: 'Enter' });
	await flushPromises();
	expect(titles(wrapper).sort()).toEqual(['In sub', 'In top']);
	// Where the list is, above it.
	expect(wrapper.get('[data-testid=vault-info]').text()).toBe('Private');
});

test('concealed field is hidden until revealed; copy sets lastUsedAt via meta', async () => {
	const items = useItemsStore();
	const setMeta = vi.spyOn(items, 'setMeta').mockResolvedValue(undefined);
	const id = put(
		item('login', 'Bank', [
			{
				id: 'password',
				type: 'concealed',
				value: 'hunter2',
				role: 'password',
			},
			{ id: 'url', type: 'url', value: 'https://bank.example' },
			{
				id: 'bad',
				type: 'url',
				value: 'javascript:alert(1)',
				label: 'Bad',
			},
		])
	);
	const { wrapper } = await mountVault(`/items/${id}`);
	const detail = wrapper.get('[data-testid=item-detail]');
	expect(detail.text()).not.toContain('hunter2');
	expect(detail.text()).toContain(en.templates.login.fields.password);

	const link = detail.get('a[href^="https://bank.example"]');
	expect(link.attributes('rel')).toBe('noopener noreferrer');
	// Only web links become links.
	expect(detail.find('a[href^="javascript"]').exists()).toBe(false);

	await detail
		.findAll('button')
		.find((b) => b.attributes('aria-label') === en.vault.show)!
		.trigger('click');
	expect(detail.text()).toContain('hunter2');

	expect(setMeta).not.toHaveBeenCalled();
	await detail
		.get(
			`[data-testid=field-password] button[aria-label="${en.vault.copy.replace('{label}', en.templates.login.fields.password)}"]`
		)
		.trigger('click');
	await flushPromises();
	expect(setMeta).toHaveBeenCalledWith(id, {
		lastUsedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as string,
	});
	// The item itself is untouched: no revision change.
	expect(items.items.get(id)!.revision).toBe(3);
});

test('unknown field type renders the unsupported notice and no value', async () => {
	const id = put(
		item('note', 'Future', [
			{
				id: 'p',
				type: 'futureType',
				value: { secret: 'S3CR3T' },
				label: 'Key',
			},
		])
	);
	const { wrapper } = await mountVault(`/items/${id}`);
	const detail = wrapper.get('[data-testid=item-detail]');
	expect(detail.text()).toContain(en.vault.unsupportedField);
	expect(detail.text()).not.toContain('S3CR3T');
});

test('unknown type without a value still shows the notice; boolean false shows No', async () => {
	const id = put(
		item('note', 'Future', [
			{ id: 'p', type: 'futureType', label: 'Key' },
			{ id: 'b', type: 'boolean', value: false, label: 'Flag' },
			{ id: 'e', type: 'text', value: '', label: 'Empty' },
		])
	);
	const { wrapper } = await mountVault(`/items/${id}`);
	const detail = wrapper.get('[data-testid=item-detail]');
	expect(detail.get('[data-testid=field-p]').text()).toContain(
		en.vault.unsupportedField
	);
	expect(detail.get('[data-testid=field-b]').text()).toContain(en.vault.no);
	expect(detail.find('[data-testid=field-e]').exists()).toBe(false);
});

test('unreadable item shows the notice and opens no detail', async () => {
	useItemsStore().unreadable = new Map([
		['broken', { vaultId: 'v1', revision: 1, deletedAt: null }],
	]);
	put(item('note', 'Fine'));
	const { wrapper } = await mountVault();
	const row = wrapper.get('[data-testid=unreadable-row]');
	expect(row.text()).toContain(en.vault.unreadable);
	expect(row.find('a').exists()).toBe(false);
	await row.trigger('click');
	await flushPromises();
	expect(wrapper.find('[data-testid=item-detail]').exists()).toBe(false);
});

test('totp shows a code and seconds remaining', async () => {
	crypto.totpCode.mockResolvedValue({
		code: '123456',
		remaining: 12,
		period: 30,
		digits: 6,
	});
	const id = put(
		item('login', 'Site', [
			{ id: 'totp', type: 'totp', value: 'JBSWY3DPEHPK3PXP' },
		])
	);
	const { wrapper } = await mountVault(`/items/${id}`);
	const detail = wrapper.get('[data-testid=item-detail]');
	expect(crypto.totpCode).toHaveBeenCalledWith(
		'JBSWY3DPEHPK3PXP',
		expect.any(Number)
	);
	expect(detail.text()).toContain('123456');
	expect(detail.text()).toContain(
		en.vault.totpRemaining.replace('{seconds}', '12')
	);
});

test('the notes stand in a card of their own', async () => {
	const id = put(
		item('login', 'Bank', [
			{ id: 'username', type: 'text', value: 'alice' },
			{ id: 'notes', type: 'multiline', value: 'call first' },
		])
	);
	const { wrapper } = await mountVault(`/items/${id}`);
	const card = (f: string) =>
		wrapper.get(`[data-testid=field-${f}]`).element.parentElement;
	expect(card('notes')).not.toBe(card('username'));
	expect(card('notes')!.children).toHaveLength(1);
});

test('an entry shows its own picture, never one from elsewhere', async () => {
	const png = 'data:image/png;base64,AAAA';
	const mine = put({ ...item('login', 'Bank'), icon: png });
	const bad = put({
		...item('login', 'Shop'),
		icon: 'https://elsewhere.example/p.png',
	});
	const { wrapper } = await mountVault();
	const img = (id: string) =>
		wrapper.get(`li[data-id="${id}"]`).find('img').attributes('src');
	expect(img(mine)).toBe(png);
	expect(wrapper.get(`li[data-id="${bad}"]`).find('img').exists()).toBe(
		false
	);
});

test('the header and sidebar keep the labels the account tests rely on', async () => {
	const { wrapper } = await mountVault();
	const menu = await accountMenuText(wrapper);
	expect(menu).toContain('Signed in as a@b.c');
	expect(menu).toContain(en.home.settings);
	for (const group of [en.layout.security, en.layout.manage])
		await wrapper
			.findAll('button')
			.find((b) => b.text() === group)!
			.trigger('click');
	await flushPromises();
	const links = wrapper.findAll('a').map((a) => a.text());
	expect(links).toContain(en.duplicates.nav);
	expect(links).toContain(en.layout.instance);
});

test('edit opens the editor on the selected item; cancel brings the details back', async () => {
	const id = put(item('login', 'Bank'));
	const { wrapper } = await mountVault(`/items/${id}`);
	await wrapper.get('[data-testid=edit]').trigger('click');
	expect(wrapper.find('[data-testid=item-detail]').exists()).toBe(false);
	const title = wrapper.get<HTMLInputElement>('[data-testid=title]');
	expect(title.element.value).toBe('Bank');
	await wrapper.get('[data-testid=cancel]').trigger('click');
	await flushPromises();
	expect(wrapper.find('[data-testid=item-detail]').exists()).toBe(true);
});

test('new item with a dirty draft asks first and keeps the draft on "no"', async () => {
	crypto.newItem.mockImplementation((type: string) =>
		Promise.resolve(item(type, ''))
	);
	const id = put(item('login', 'Bank'));
	const { wrapper } = await mountVault(`/items/${id}`);
	await wrapper.get('[data-testid=edit]').trigger('click');
	await wrapper.get('[data-testid=title]').setValue('changed');
	ui.confirm.mockResolvedValueOnce(false);
	await wrapper.get('[data-testid=new-item]').trigger('click');
	await flushPromises();
	document.querySelector<HTMLElement>('[data-testid="type-note"]')!.click();
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalledTimes(1);
	expect(
		wrapper.get<HTMLInputElement>('[data-testid=title]').element.value
	).toBe('changed');
	ui.confirm.mockResolvedValueOnce(true);
	await wrapper.get('[data-testid=new-item]').trigger('click');
	await flushPromises();
	document.querySelector<HTMLElement>('[data-testid="type-note"]')!.click();
	await flushPromises();
	// The new one opens in a dialog.
	const title = document.querySelector<HTMLInputElement>(
		'[role=dialog] [data-testid=title]'
	)!;
	expect(title.value).toBe('');
	expect(wrapper.find('[data-testid=item-detail]').exists()).toBe(true);

	// Escape asks before it discards what was typed.
	title.value = 'typed';
	title.dispatchEvent(new Event('input'));
	await flushPromises();
	const escape = async (sure: boolean) => {
		ui.confirm.mockResolvedValueOnce(sure);
		title.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
		);
		await flushPromises();
	};
	await escape(false);
	expect(document.querySelector('[data-testid=item-editor]')).toBeTruthy();
	await escape(true);
	expect(document.querySelector('[data-testid=item-editor]')).toBeNull();
});

test('choosing another item closes a clean editor; a dirty one asks', async () => {
	const a = put(item('login', 'Alpha'));
	const b = put(item('login', 'Beta'));
	const { wrapper, router } = await mountVault(`/items/${a}`);
	await wrapper.get('[data-testid=edit]').trigger('click');
	await router.push(`/items/${b}`);
	await flushPromises();
	expect(wrapper.find('[data-testid=item-editor]').exists()).toBe(false);
	expect(wrapper.get('[data-testid=item-detail]').text()).toContain('Beta');

	await wrapper.get('[data-testid=edit]').trigger('click');
	await wrapper.get('[data-testid=title]').setValue('changed');
	ui.confirm.mockResolvedValueOnce(false);
	await router.push(`/items/${a}`);
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalledTimes(1);
	expect(router.currentRoute.value.params.id).toBe(b);
	expect(wrapper.find('[data-testid=item-editor]').exists()).toBe(true);
});

test('leaving the page with a dirty draft asks', async () => {
	const id = put(item('login', 'Bank'));
	const { wrapper, router } = await mountVault(`/items/${id}`);
	await wrapper.get('[data-testid=edit]').trigger('click');
	await wrapper.get('[data-testid=title]').setValue('changed');
	ui.confirm.mockResolvedValueOnce(false);
	await router.push('/settings');
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalledTimes(1);
	expect(router.currentRoute.value.name).toBe('item');
	ui.confirm.mockResolvedValueOnce(true);
	await router.push('/settings');
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('settings');
});

test('lock with a dirty draft asks nothing and leaves no draft in the DOM', async () => {
	const id = put(item('login', 'Bank'));
	const { wrapper, router } = await mountVault(`/items/${id}`);
	await wrapper.get('[data-testid=edit]').trigger('click');
	await wrapper.get('[data-testid=title]').setValue('secret draft');
	// What the router's lock watcher does: it pushes once the status changed.
	await useVaultStore().lock();
	await router.push({ name: 'unlock' });
	await flushPromises();
	expect(ui.confirm).not.toHaveBeenCalled();
	expect(router.currentRoute.value.name).toBe('unlock');
	expect(wrapper.find('[data-testid=item-editor]').exists()).toBe(false);
	expect(document.body.innerHTML).not.toContain('secret draft');
});

test('locking while the route stays put still drops the draft', async () => {
	const id = put(item('login', 'Bank'));
	const { wrapper } = await mountVault(`/items/${id}`);
	await wrapper.get('[data-testid=edit]').trigger('click');
	await wrapper.get('[data-testid=title]').setValue('secret draft');
	await useVaultStore().lock();
	await flushPromises();
	expect(wrapper.find('[data-testid=item-editor]').exists()).toBe(false);
	expect(document.body.innerHTML).not.toContain('secret draft');
});

test('a load error offers "try again" and a second attempt fills the view', async () => {
	const items = useItemsStore();
	items.vaults = [];
	const load = vi
		.spyOn(items, 'load')
		.mockRejectedValueOnce(new Error('net'))
		.mockResolvedValueOnce(undefined);
	const { wrapper } = await mountVault();
	expect(wrapper.text()).toContain(en.vault.loadFailed);
	await wrapper.get('[data-testid=load-retry]').trigger('click');
	await flushPromises();
	expect(load).toHaveBeenCalledTimes(2);
	expect(wrapper.text()).not.toContain(en.vault.loadFailed);
});

test('unreadable items can be moved to the trash and, there, deleted permanently', async () => {
	const items = useItemsStore();
	items.unreadable = new Map([
		['live', { vaultId: 'v1', revision: 1, deletedAt: null }],
		[
			'dead',
			{ vaultId: 'v1', revision: 2, deletedAt: '2026-02-01T00:00:00Z' },
		],
	]);
	const trash = vi.spyOn(items, 'trash').mockResolvedValue(undefined);
	const purge = vi.spyOn(items, 'purge').mockResolvedValue(undefined);
	const { wrapper } = await mountVault();
	expect(wrapper.findAll('[data-testid=unreadable-row]')).toHaveLength(1);
	expect(wrapper.find('[data-testid=unreadable-purge]').exists()).toBe(false);
	await wrapper.get('[data-testid=unreadable-trash]').trigger('click');
	expect(trash).toHaveBeenCalledWith('live');

	await wrapper
		.findAll('a')
		.find((a) => a.text() === en.vault.filterTrash)!
		.trigger('click');
	await flushPromises();
	expect(wrapper.find('[data-testid=unreadable-trash]').exists()).toBe(false);
	ui.confirm.mockResolvedValueOnce(true);
	await wrapper.get('[data-testid=unreadable-purge]').trigger('click');
	await flushPromises();
	expect(purge).toHaveBeenCalledWith('dead');
	// An unreadable item in the trash is enough for "Empty trash".
	expect(wrapper.find('[data-testid=empty-trash]').exists()).toBe(true);
});

test('empty trash reports "1 of 3 not deleted" with a reload action', async () => {
	const items = useItemsStore();
	vi.spyOn(items, 'emptyTrash').mockResolvedValue({ total: 3, failed: 1 });
	const load = vi.spyOn(items, 'load').mockResolvedValue(undefined);
	const id = put(item('note', 'Gone'));
	items.items.get(id)!.deletedAt = '2026-02-01T00:00:00Z';
	const { wrapper } = await mountVault();
	await wrapper
		.findAll('a')
		.find((a) => a.text() === en.vault.filterTrash)!
		.trigger('click');
	ui.confirm.mockResolvedValueOnce(true);
	await wrapper.get('[data-testid=empty-trash]').trigger('click');
	await flushPromises();
	expect(wrapper.get('[data-testid=action-error]').text()).toContain(
		en.organize.emptyTrashPartial
			.replace('{failed}', '1')
			.replace('{total}', '3')
	);
	await wrapper.get('[data-testid=action-reload]').trigger('click');
	expect(load).toHaveBeenCalledTimes(1);
});

test('wirecloud: a banner per suspended org and for the private area, no writes there, and a note for a refused org', async () => {
	const items = useItemsStore();
	items.vaults[0].suspended = true;
	items.wirecloud = {
		privateSuspended: true,
		privateLimits: {},
		refusedOrgs: [{ orgId: 'o9', name: 'Globex' }],
	};
	Object.defineProperty(useOrgsStore(), 'orgs', {
		value: [
			{
				id: 'o1',
				name: 'Acme',
				slug: 'acme',
				role: 'owner',
				policy: {
					adminsSeeAllVaults: true,
					recoveryEnabled: false,
					exportAllowed: true,
				},
				orgKey: {
					keyId: 1,
					publicKey: 'AAAA',
					stale: false,
					grant: null,
				},
				membership: { memberId: 'm1', key: { keyId: 1 } },
				teams: [],
				pendingKeyRequests: 0,
				status: 'ready',
				wirecloud: { managed: true, suspended: true, limits: {} },
				readOnlyUntil: '2027-01-11T12:00:00.000Z',
			},
		],
	});
	const id = put(item('login', 'Bank'));
	const { wrapper } = await mountVault(`/items/${id}`);
	expect(wrapper.get('[data-testid=suspended-private]').text()).toBe(
		en.wirecloud.suspendedPrivate
	);
	expect(wrapper.get('[data-testid=suspended-o1]').text()).toBe(
		en.wirecloud.suspendedOrg
			.replace('{name}', 'Acme')
			.replace(
				'{date}',
				new Date('2027-01-11T12:00:00.000Z').toLocaleDateString()
			)
	);
	expect(en.wirecloud.suspendedOrg).toContain('read-only until {date}');
	expect(wrapper.get('[data-testid=refused-o9]').text()).toBe(
		en.wirecloud.refusedOrg.replace('{name}', 'Globex')
	);
	expect(
		wrapper.get('[data-testid=new-item]').attributes('disabled')
	).toBeDefined();
	expect(wrapper.find('[data-testid=item-detail]').exists()).toBe(true);
	expect(wrapper.find('[data-testid=edit]').exists()).toBe(false);
	expect(wrapper.find('[data-testid=trash]').exists()).toBe(false);
	expect(wrapper.find('[data-testid=vault-new-o1]').exists()).toBe(false);
});

test('wirecloud: without anything to say the notices take no space', async () => {
	useItemsStore().wirecloud = {
		privateSuspended: false,
		privateLimits: {},
		refusedOrgs: [],
	};
	const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } });
	const notices = mount(WireCloudNotices, { global: { plugins: [i18n] } });
	expect(notices.find('div').exists()).toBe(false);
	useItemsStore().wirecloud!.refusedOrgs = [{ orgId: 'o9', name: 'Globex' }];
	await flushPromises();
	expect(notices.find('[data-testid=refused-o9]').exists()).toBe(true);
});

test('a suspended org without its read-only end says so without a date', () => {
	const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } });
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'transfer', component: { template: '<p />' } },
		],
	});
	const alert = mount(SuspendedOrgAlert, {
		props: { org: { id: 'o1', name: 'Acme' } },
		global: { plugins: [i18n, router] },
	});
	expect(alert.get('[data-testid=suspended-o1]').text()).toBe(
		en.wirecloud.suspendedOrgNoDate.replace('{name}', 'Acme')
	);
	expect(alert.text()).not.toContain('Invalid Date');
});

test('local mode: no WireCloud banners and the vault stays writable', async () => {
	const id = put(item('login', 'Bank'));
	const { wrapper } = await mountVault(`/items/${id}`);
	expect(wrapper.find('[data-testid=suspended-private]').exists()).toBe(
		false
	);
	expect(wrapper.find('[data-testid=edit]').exists()).toBe(true);
	expect(
		wrapper.get('[data-testid=new-item]').attributes('disabled')
	).toBeUndefined();
});

test('signing out goes through the injected host', async () => {
	const hostSignOut = vi.fn().mockResolvedValue(undefined);
	const host: AppHost = {
		kind: 'desktop',
		signOut: hostSignOut,
		openWebApp: vi.fn(),
	};
	const out = vi.fn();
	useSessionStore().signOut = out;
	const { wrapper } = await mountVault('/', 'en', host);
	await wrapper.get('[data-testid=account-menu]').trigger('click');
	await flushPromises();
	[...document.body.querySelectorAll<HTMLElement>('[role=menuitem]')]
		.find((i) => i.textContent?.trim() === en.home.signOut)!
		.click();
	await flushPromises();
	expect(hostSignOut).toHaveBeenCalledOnce();
	expect(out).not.toHaveBeenCalled();
});

test('the header names the account only when its email is known (the desktop app knows only the id)', async () => {
	const { wrapper } = await mountVault();
	expect(await accountMenuText(wrapper)).toContain('Signed in as a@b.c');
	mounted.pop()!.unmount();
	useSessionStore().user = { id: 'u1', email: '' };
	const desktop = await mountVault();
	expect(await accountMenuText(desktop.wrapper)).not.toContain(
		'Signed in as'
	);
});

test('an empty vault welcomes with import, a first item and the extension; the toolbar stays', async () => {
	const { wrapper } = await mountVault();
	expect(wrapper.get('h1').text()).toBe(en.vault.filterAll);
	const welcome = wrapper.get('[data-testid=vault-welcome]');
	expect(welcome.text()).toContain(en.vault.welcomeTitle);
	expect(welcome.get('[data-testid=welcome-import]').attributes('href')).toBe(
		'/transfer'
	);
	expect(
		welcome.get('[data-testid=welcome-extension]').attributes('href')
	).toBe('/connect-extension');
	expect(wrapper.find('[data-testid=new-item]').exists()).toBe(true);
	// The list has no second "nothing here" on top of it.
	expect(wrapper.text()).not.toContain(en.vault.empty);
});

test('the first item of an empty vault starts with the type chooser', async () => {
	const { wrapper } = await mountVault();
	await wrapper.get('[data-testid=welcome-new]').trigger('click');
	await flushPromises();
	expect(
		document.body.querySelector('[data-testid=type-chooser]')
	).not.toBeNull();
});

test('closing the search shows all items again', async () => {
	put(item('login', 'Mail'));
	const { wrapper } = await mountVault();
	expect(wrapper.find('input[type=search]').exists()).toBe(false);
	await search(wrapper, 'zzzz');
	expect(titles(wrapper)).toEqual([]);
	await wrapper.get('[data-testid=search-toggle]').trigger('click');
	expect(wrapper.find('input[type=search]').exists()).toBe(false);
	expect(titles(wrapper)).toEqual(['Mail']);
});

test('the list is titled by its filter, with the number of entries', async () => {
	put(item('login', 'Mail'));
	put(item('login', 'Bank'));
	const { wrapper } = await mountVault();
	expect(wrapper.find('[data-testid=vault-welcome]').exists()).toBe(false);
	expect(wrapper.get('h1').text()).toBe(en.vault.filterAll);
	expect(wrapper.get('h1').element.nextElementSibling?.textContent).toBe('2');
	await search(wrapper, 'zzzz');
	expect(wrapper.text()).toContain(en.vault.empty);
	expect(wrapper.find('[data-testid=vault-welcome]').exists()).toBe(false);
});

test('a vault you may only read says so next to the entry', async () => {
	useItemsStore().vaults = [
		{
			id: 'v1',
			name: 'Team',
			role: 'read',
			revision: 1,
			keyVersion: 1,
			orgId: null,
			keyStale: false,
			exposedAt: null,
			rotating: null,
			folders: [],
			foldersUnreadable: false,
		},
	];
	const id = put(item('login', 'Router'));
	const { wrapper } = await mountVault(`/items/${id}`);
	const detail = wrapper.get('[data-testid=item-detail]');
	expect(detail.text()).toContain(en.vault.readOnlyTitle);
	expect(detail.text()).toContain(en.templates.login.name);
	expect(detail.get('[data-testid=item-path]').text()).toBe('Team');
	expect(detail.find('[data-testid=edit]').exists()).toBe(false);
});
