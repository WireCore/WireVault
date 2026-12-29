import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { h } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import type { ItemJs } from '@wirevault/core-wasm';
import { de, en } from '../../locales';

const crypto = vi.hoisted(() => ({
	lockAll: vi.fn().mockResolvedValue(undefined),
	totpCode: vi.fn(),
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
import { useDataStore } from '@wirevault/client/stores/data';
import {
	useItemsStore,
	type Meta,
	type VaultInfo,
} from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

const vaultInfo = (over: Partial<VaultInfo>): VaultInfo => ({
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
	...over,
});
const orgInfo = (id: string, role: string) => ({
	id,
	name: `Org ${id}`,
	slug: id,
	role,
	policy: { adminsSeeAllVaults: false },
	orgKey: { keyId: 1, publicKey: 'AAAA', stale: false, grant: null },
	membership: {
		memberId: `m-${id}`,
		key: { keyId: 1, publicKey: 'BBBB', privateWrap: 'w' },
	},
	pendingKeyRequests: 0,
	status: 'ready',
});
const note = (title: string): ItemJs => ({
	type: 'note',
	templateVersion: 1,
	title,
	sections: [],
});
let n = 0;
function put(
	title: string,
	vaultId = 'v1',
	{
		collections,
		org,
		deleted = false,
	}: { collections?: string[]; org?: string[]; deleted?: boolean } = {}
) {
	const id = `00000000-0000-7000-8000-00000000${String(n++).padStart(4, '0')}`;
	const items = useItemsStore();
	items.items.set(id, {
		id,
		vaultId,
		revision: 2,
		item: note(title),
		deletedAt: deleted ? '2026-01-02T00:00:00Z' : null,
		updatedAt: '2026-01-01T00:00:00Z',
	});
	if (collections) items.metas.set(id, meta(collections));
	if (org) items.orgMetas.set(id, { collections: org, folderId: null });
	return id;
}
const meta = (collections: string[]): Meta => ({
	folderId: null,
	tags: [],
	favorite: false,
	lastUsedAt: null,
	collections,
});

let mounted: ReturnType<typeof mount> | undefined;
async function mountVault(url = '/') {
	const stub = { template: '<div />' };
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: VaultView },
			{ path: '/items/:id', name: 'item', component: VaultView },
			...[
				'settings',
				'health',
				'transfer',
				'sends',
				'admin',
				'login',
				'unlock',
				'connect-extension',
			].map((name) => ({ path: `/${name}`, name, component: stub })),
			{ path: '/orgs', component: stub },
		],
	});
	await router.push(url);
	mounted = mount(() => h(RouterView), {
		attachTo: document.body,
		global: {
			plugins: [
				router,
				createI18n({
					legacy: false,
					locale: 'en',
					messages: { en, de },
				}),
			],
		},
	});
	await flushPromises();
	return mounted;
}
const q = <T extends Element = HTMLElement>(sel: string) =>
	document.body.querySelector<T>(sel);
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
/// The entries of the list's "more" menu; `label` picks one.
const menu = async (label?: string) => {
	if (!q('[data-testid=list-more]')) return [];
	await click('[data-testid=list-more]');
	const entries = [
		...document.body.querySelectorAll<HTMLElement>('[role=menuitem]'),
	];
	const labels = entries.map((e) => e.textContent.trim());
	if (label) entries[labels.indexOf(label)].click();
	else q('[data-testid=list-more]')!.click();
	await flushPromises();
	return labels;
};
const titles = () =>
	[...document.body.querySelectorAll('[data-testid=item-title]')].map((e) =>
		e.textContent.trim()
	);

beforeEach(() => {
	n = 0;
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	const items = useItemsStore();
	items.vaults = [
		vaultInfo({}),
		vaultInfo({ id: 'v2', name: 'Shared', orgId: 'o1', role: 'write' }),
		vaultInfo({ id: 'v3', name: 'Other', orgId: 'o2' }),
		vaultInfo({ id: 'v4', name: 'Readers', orgId: 'o1', role: 'read' }),
	];
	items.dataVaults = [
		vaultInfo({ id: 'd1' }),
		vaultInfo({ id: 'd2', orgId: 'o1' }),
		vaultInfo({ id: 'd3', orgId: 'o2' }),
	];
	const record = (id: string, vaultId: string, name: string) =>
		items.records.set(id, {
			id,
			vaultId,
			revision: 1,
			deletedAt: null,
			record: { kind: 'collection', name },
		});
	record('c1', 'd1', 'Clients');
	record('oc1', 'd2', 'Network');
	record('oc2', 'd3', 'Printers');
	Object.defineProperty(useOrgsStore(), 'orgs', {
		value: [orgInfo('o1', 'member'), orgInfo('o2', 'admin')],
	});
	useVaultStore().status = 'unlocked';
	vi.resetAllMocks();
	crypto.lockAll.mockResolvedValue(undefined);
	ui.confirm.mockReset();
});
afterEach(() => {
	mounted?.unmount();
	document.body.innerHTML = '';
});

test('personal collection groups items across vaults', async () => {
	put('Mail', 'v1', { collections: ['c1'] });
	put('Router', 'v2', { collections: ['c1'] });
	const other = put('Other', 'v1');
	await mountVault();
	// Personal first, then per org its collections.
	expect(q('[data-testid=collections-user]')!.textContent).toContain(
		'Clients'
	);
	expect(q('[data-testid=collections-o1]')!.textContent).toContain('Network');
	expect(q('[data-testid=collections-o2]')!.textContent).toContain(
		'Printers'
	);
	await click('[data-testid=collection-c1]');
	expect(
		q('[role=treeitem][data-value=c1]')!.getAttribute('aria-selected')
	).toBe('true');
	expect(titles()).toEqual(['Mail', 'Router']);

	// Assigning on the item: the own meta of any item.
	const set = vi
		.spyOn(useItemsStore(), 'setCollection')
		.mockResolvedValue(undefined);
	mounted?.unmount();
	await mountVault(`/items/${other}`);
	await more(en.collections.assign);
	expect(q('[data-testid=assign-c1]')!.ariaPressed).toBe('false');
	await click('[data-testid=assign-c1]');
	expect(set).toHaveBeenCalledExactlyOnceWith(other, 'c1', true);
});

test('org collection assignment needs write', async () => {
	const writable = put('Switch', 'v2');
	const readOnly = put('Core', 'v4', { org: ['oc1'] });
	const own = put('Mail', 'v1');
	const set = vi
		.spyOn(useItemsStore(), 'setCollection')
		.mockResolvedValue(undefined);

	// Write right on an o1 vault: the o1 collections, no other org's.
	await mountVault(`/items/${writable}`);
	await more(en.collections.assign);
	expect(q('[data-testid=assign-c1]')).not.toBeNull();
	expect(q('[data-testid=assign-oc2]')).toBeNull();
	await click('[data-testid=assign-oc1]');
	expect(set).toHaveBeenCalledExactlyOnceWith(writable, 'oc1', true);

	// Read only: the assignment is shown, not changed; personal ones stay.
	mounted?.unmount();
	await mountVault(`/items/${readOnly}`);
	await more(en.collections.assign);
	expect(q('[data-testid=assign-oc1]')).toBeNull();
	expect(q('[data-testid=assigned-oc1]')!.textContent).toContain('Network');
	expect(q('[data-testid=assign-c1]')).not.toBeNull();

	// A private item gets no org collections.
	mounted?.unmount();
	await mountVault(`/items/${own}`);
	await more(en.collections.assign);
	expect(q('[data-testid=assign-oc1]')).toBeNull();
	expect(q('[data-testid=assigned-oc1]')).toBeNull();
	expect(q('[data-testid=assign-oc2]')).toBeNull();
});

test('a reader gets no "assign" entry for collections they cannot show or change', async () => {
	const unassigned = put('Core', 'v4');
	useItemsStore().records.delete('c1');
	await mountVault(`/items/${unassigned}`);
	await click('[data-testid=item-more]');
	expect(
		[...document.body.querySelectorAll('[role=menuitem]')].map((e) =>
			e.textContent.trim()
		)
	).toEqual([en.organize.history]);
});

test('org collections are created, renamed and deleted by owners and admins only', async () => {
	const data = useDataStore();
	const save = vi.spyOn(data, 'saveCollection').mockResolvedValue('new');
	const remove = vi.spyOn(data, 'deleteCollection').mockResolvedValue();
	await mountVault();
	// o1: member, o2: admin.
	expect(q('[data-testid=collection-new-user]')).not.toBeNull();
	expect(q('[data-testid=collection-new-o1]')).toBeNull();
	expect(q('[data-testid=collection-new-o2]')).not.toBeNull();
	await click('[data-testid=collection-oc1]');
	const labels = [en.collections.newSub, en.organize.rename];
	for (const label of labels) expect(await menu()).not.toContain(label);

	await click('[data-testid=collection-new-user]');
	const name = q<HTMLInputElement>('[data-testid=collection-name]')!;
	name.value = 'Family';
	name.dispatchEvent(new Event('input', { bubbles: true }));
	await flushPromises();
	await click('[data-testid=collection-submit]');
	expect(save).toHaveBeenCalledExactlyOnceWith(
		{ kind: 'user' },
		null,
		'Family',
		null,
		expect.any(String),
		undefined
	);

	// Renamed where it lies.
	const nested = useItemsStore().records.get('oc2')!;
	nested.record = { ...nested.record, parentId: 'oc9' };
	await click('[data-testid=collection-oc2]');
	await menu(en.organize.rename);
	expect(q<HTMLInputElement>('[data-testid=collection-name]')!.value).toBe(
		'Printers'
	);
	await click('[data-testid=collection-submit]');
	expect(save).toHaveBeenLastCalledWith(
		{ kind: 'org', orgId: 'o2' },
		'oc2',
		'Printers',
		'oc9',
		undefined,
		undefined
	);

	// An icon of the set, sent only because it changed.
	await menu(en.organize.rename);
	await click('[data-testid=collection-icon]');
	await click('[data-testid=collection-icon-printer]');
	await click('[data-testid=collection-submit]');
	expect(save.mock.lastCall![5]).toBe('lucide:printer');

	await menu(en.organize.deleteConfirm);
	expect(q('[role=dialog]')!.textContent).toContain('Printers');
	await click('[data-testid=collection-submit]');
	expect(remove).toHaveBeenCalledExactlyOnceWith(
		{ kind: 'org', orgId: 'o2' },
		'oc2'
	);
});

test('collections nest: new below the open one, moved within their scope, a parent shows the entries below, deleting names the sublevels', async () => {
	const data = useDataStore();
	const items = useItemsStore();
	const save = vi.spyOn(data, 'saveCollection').mockResolvedValue('new');
	const add = (id: string, name: string, parentId?: string) =>
		items.records.set(id, {
			id,
			vaultId: 'd1',
			revision: 1,
			deletedAt: null,
			record: { kind: 'collection', name, parentId },
		});
	add('c2', 'Berlin', 'c1');
	add('c3', 'Zoo');
	put('Mail', 'v1', { collections: ['c2'] });
	await mountVault();
	await click('[data-testid=collection-c1]');
	expect(titles()).toEqual(['Mail']);

	await menu(en.collections.newSub);
	const name = q<HTMLInputElement>('[data-testid=collection-name]')!;
	name.value = 'Köln';
	name.dispatchEvent(new Event('input', { bubbles: true }));
	await flushPromises();
	await click('[data-testid=collection-submit]');
	const scope = { kind: 'user' };
	expect(save).toHaveBeenLastCalledWith(
		scope,
		null,
		'Köln',
		'c1',
		expect.any(String),
		undefined
	);

	await menu(en.organize.move);
	const parent = q<HTMLSelectElement>('[data-testid=collection-parent]')!;
	expect([...parent.options].map((o) => o.textContent.trim())).toEqual([
		en.organize.topLevel,
		'Zoo',
	]);
	parent.value = 'c3';
	parent.dispatchEvent(new Event('change', { bubbles: true }));
	await click('[data-testid=collection-submit]');
	expect(save).toHaveBeenLastCalledWith(
		scope,
		'c1',
		'Clients',
		'c3',
		undefined,
		undefined
	);

	await menu(en.organize.deleteConfirm);
	expect(q('[role=dialog]')!.textContent).toContain('one collection below');
	await click('[data-testid=collection-cancel]');

	// Assigning names the whole path.
	mounted?.unmount();
	await mountVault(`/items/${put('Other')}`);
	await more(en.collections.assign);
	expect(q('[data-testid=assign-c2]')!.textContent.trim()).toBe(
		'Clients / Berlin'
	);
});

test('a collection dialog sent again keeps what others changed meanwhile, and writes nothing once its target or parent is gone', async () => {
	const data = useDataStore();
	const items = useItemsStore();
	const save = vi.spyOn(data, 'saveCollection');
	const scope = { kind: 'user' };
	const add = (id: string, name: string, parentId?: string) =>
		items.records.set(id, {
			id,
			vaultId: 'd1',
			revision: 1,
			deletedAt: null,
			record: { kind: 'collection', name, parentId },
		});
	const type = async (value: string) => {
		const name = q<HTMLInputElement>('[data-testid=collection-name]')!;
		name.value = value;
		name.dispatchEvent(new Event('input', { bubbles: true }));
		await flushPromises();
	};
	const choose = async (value: string) => {
		const parent = q<HTMLSelectElement>('[data-testid=collection-parent]')!;
		parent.value = value;
		parent.dispatchEvent(new Event('change', { bubbles: true }));
		await flushPromises();
	};
	const submit = () => click('[data-testid=collection-submit]');
	const error = () => q('[data-testid=collection-error]')!.textContent;
	add('c2', 'Zoo');
	await mountVault();
	await click('[data-testid=collection-c1]');

	// Renamed by someone else while this one moves it.
	await menu(en.organize.move);
	await choose('c2');
	save.mockRejectedValueOnce(new Error('CONFLICT'));
	await submit();
	add('c1', 'Customers');
	await flushPromises();
	save.mockResolvedValueOnce('c1');
	await submit();
	expect(save).toHaveBeenLastCalledWith(
		scope,
		'c1',
		'Customers',
		'c2',
		undefined,
		undefined
	);

	// Moved by someone else while this one renames it.
	await menu(en.organize.rename);
	await type('Buyers');
	add('c1', 'Customers', 'c2');
	await flushPromises();
	save.mockResolvedValueOnce('c1');
	await submit();
	expect(save).toHaveBeenLastCalledWith(
		scope,
		'c1',
		'Buyers',
		'c2',
		undefined,
		undefined
	);

	// A lost answer: the second try makes the same collection.
	await menu(en.collections.newSub);
	await type('Berlin');
	save.mockRejectedValueOnce(new Error('ORGANIZE_OFFLINE'));
	await submit();
	const id = save.mock.lastCall![4]!;
	save.mockResolvedValueOnce(id);
	await submit();
	expect(save.mock.lastCall!.slice(0, 5)).toEqual([
		scope,
		null,
		'Berlin',
		'c1',
		id,
	]);

	save.mockClear();
	// The chosen parent goes, then the collection itself.
	add('c1', 'Customers');
	await flushPromises();
	await menu(en.organize.move);
	await choose('c2');
	items.records.delete('c2');
	await flushPromises();
	await submit();
	expect(error()).toContain(en.errors.ITEM_NOT_FOUND);
	await click('[data-testid=collection-cancel]');
	for (const action of [en.organize.rename, en.organize.deleteConfirm]) {
		add('c1', 'Customers');
		await flushPromises();
		await click('[data-testid=collection-c1]');
		await menu(action);
		items.records.delete('c1');
		await flushPromises();
		await submit();
		expect(error()).toContain(en.errors.ITEM_NOT_FOUND);
		await click('[data-testid=collection-cancel]');
	}
	expect(save).not.toHaveBeenCalled();
});

test('collection filter never shows items outside the store', async () => {
	const items = useItemsStore();
	put('Mail', 'v1', { collections: ['c1'] });
	put('Old', 'v1', { collections: ['c1'], deleted: true });
	put('Switch', 'v2', { org: ['oc1'] });
	// Metas of items this user does not have (D31) and an unreadable item.
	items.metas.set('ghost', meta(['c1']));
	items.orgMetas.set('ghost2', { collections: ['oc1'], folderId: null });
	items.unreadable.set('broken', {
		vaultId: 'v1',
		revision: 1,
		deletedAt: null,
	});
	items.metas.set('broken', meta(['c1']));
	await mountVault();
	await click('[data-testid=collection-c1]');
	expect(titles()).toEqual(['Mail']);
	expect(q('[data-testid=unreadable-row]')).toBeNull();
	await click('[data-testid=collection-oc1]');
	expect(titles()).toEqual(['Switch']);

	// A collection that goes away (deleted elsewhere) ends its filter.
	items.records.get('oc1')!.deletedAt = '2026-01-03T00:00:00Z';
	await flushPromises();
	expect(q('[data-testid=collection-oc1]')).toBeNull();
	expect(titles()).toEqual(['Mail', 'Switch']);
});
