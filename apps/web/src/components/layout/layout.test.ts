import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { h } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { en } from '../../locales';

const crypto = vi.hoisted(() => ({
	lockAll: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));

import AppFrame from './AppFrame.vue';
import { ACTION_TTL_MS, useNavStore } from './nav';
import { DRAG_TYPE } from '../vault/selection';
import { appHostKey, type AppHost } from '../../host';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

let wrapper: VueWrapper | undefined;
let host: AppHost;
const signOut = vi.fn();
const page = { template: '<p data-testid="page" />' };

// Sends the next navigation to the vault page to the unlock page instead,
// as the app's guard does for a locked vault.
let redirectHome = false;
async function mountFrame(url = '/') {
	const framed = { render: () => h(AppFrame, null, () => h(page)) };
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: framed },
			{ path: '/items/:id', name: 'item', component: framed },
			...[
				'settings',
				'health',
				'transfer',
				'sends',
				'admin',
				'unlock',
			].map((name) => ({ path: `/${name}`, name, component: framed })),
		],
	});
	router.beforeEach((to) =>
		redirectHome && to.name === 'home' ? { name: 'unlock' } : true
	);
	await router.push(url);
	wrapper = mount(() => h(RouterView), {
		attachTo: document.body,
		global: {
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
			provide: { [appHostKey as symbol]: host },
		},
	});
	await flushPromises();
	return router;
}
const body = () => document.body;
const q = <T extends Element = HTMLElement>(sel: string) =>
	body().querySelector<T>(sel);
const buttonNamed = (name: string) =>
	[...body().querySelectorAll<HTMLElement>('button')].find(
		(b) =>
			b.getAttribute('aria-label') === name ||
			b.textContent?.trim() === name
	);

beforeEach(() => {
	redirectHome = false;
	setActivePinia(createPinia());
	signOut.mockReset();
	host = { kind: 'web', signOut, openWebApp: vi.fn() };
	useSessionStore().user = { id: 'u1', email: 'ann@example.test' };
	useVaultStore().status = 'unlocked';
	const items = useItemsStore();
	items.vaults = [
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
			folders: [
				{ id: 'f2', parentId: null, name: 'Beta' },
				{ id: 'f3', parentId: 'f1', name: 'Gamma' },
				{ id: 'f1', parentId: null, name: 'Alpha' },
			],
			foldersUnreadable: false,
		},
	];
	items.items.set('i1', {
		id: 'i1',
		vaultId: 'v1',
		revision: 1,
		item: {
			type: 'note',
			templateVersion: 1,
			title: 'Router config',
			sections: [],
		},
		deletedAt: null,
		updatedAt: '2026-01-01T00:00:00Z',
	});
	crypto.lockAll.mockClear();
});
afterEach(() => {
	wrapper?.unmount();
	wrapper = undefined;
	document.body.innerHTML = '';
});

test('the frame shows the logo, the sidebar, the header and the page', async () => {
	await mountFrame();
	expect(q('[data-testid=page]')).not.toBeNull();
	// The logo leads home, named by the app's name next to it.
	const home = [...body().querySelectorAll('a')].find(
		(a) => a.textContent?.trim() === en.app.name
	)!;
	expect(home.querySelector('svg[aria-hidden=true]')).not.toBeNull();
	const navs = [...body().querySelectorAll('nav')].map((n) =>
		n.getAttribute('aria-label')
	);
	expect(navs).toEqual(
		expect.arrayContaining([en.vault.navLabel, en.layout.pages])
	);
	expect(q('[data-testid=quick-search]')!.textContent).toContain(
		en.layout.search
	);
	expect(q('[data-testid=lock]')!.textContent).toContain(en.vault.lock);
	// A round avatar button, named by its image.
	expect(
		q('[data-testid=account-menu] [role=img]')!.getAttribute('aria-label')
	).toBe('Account of ann@example.test');
	expect(q('[data-testid=vault-v1]')!.textContent).toContain('Private');
});

test('below lg the sidebar opens as a drawer that closes once a filter is chosen', async () => {
	await mountFrame();
	buttonNamed('Open navigation')!.click();
	await flushPromises();
	const drawer = q('[role=dialog]')!;
	expect(drawer.textContent).toContain(en.vault.filterTrash);
	const trash = [...drawer.querySelectorAll('a')].find(
		(a) => a.textContent?.trim() === en.vault.filterTrash
	)!;
	trash.click();
	await flushPromises();
	expect(useNavStore().filter).toEqual({ kind: 'trash' });
	await vi.waitFor(() => expect(q('[role=dialog]')).toBeNull());
});

const key = async (el: Element, name: string) => {
	el.dispatchEvent(
		new KeyboardEvent('keydown', { key: name, bubbles: true })
	);
	await flushPromises();
};
const click = async (sel: string) => {
	q(sel)!.click();
	await flushPromises();
};
const node = (id: string) => q(`[role=treeitem][data-value="${id}"]`)!;

test('the folders of a vault are closed at first, open by keyboard and count their sublevels', async () => {
	const items = useItemsStore();
	const entry = items.items.get('i1')!;
	items.items.set('i2', { ...entry, id: 'i2' });
	items.items.set('i3', { ...entry, id: 'i3' });
	items.items.set('i4', { ...entry, id: 'i4', deletedAt: '2026-01-02' });
	items.orgMetas.set('i1', { collections: [], folderId: 'f1' });
	items.orgMetas.set('i2', { collections: [], folderId: 'f3' });
	items.orgMetas.set('i4', { collections: [], folderId: 'f3' });
	await mountFrame();
	const expander = q('[data-testid=vault-open-v1]')!;
	expect(expander.getAttribute('aria-expanded')).toBe('false');
	expect(expander.getAttribute('aria-label')).toContain('Private');
	expect(q('[role=tree]')).toBeNull();
	expect(q('[data-testid=vault-v1]')!.textContent).toContain('3');

	expander.click();
	await flushPromises();
	expect(expander.getAttribute('aria-expanded')).toBe('true');
	expect(useNavStore().filter).toEqual({ kind: 'all' });
	const alpha = node('f1');
	expect(alpha.getAttribute('aria-expanded')).toBe('false');
	expect(q('[data-testid=folder-f1]')!.textContent).toMatch(/Alpha\s*2$/);
	expect(q('[data-testid=folder-f2]')!.textContent).toMatch(/Beta\s*$/);
	// A folder without subfolders has nothing to open.
	expect(node('f2').hasAttribute('aria-expanded')).toBe(false);

	const row = alpha.querySelector<HTMLElement>('[data-part=branch-control]')!;
	row.focus();
	await key(row, 'ArrowRight');
	expect(alpha.getAttribute('aria-expanded')).toBe('true');
	// Choosing leaves the node as open as it was.
	await key(row, 'Enter');
	expect(useNavStore().filter).toEqual({
		kind: 'folder',
		vaultId: 'v1',
		value: 'f1',
	});
	expect(alpha.getAttribute('aria-selected')).toBe('true');
	expect(alpha.getAttribute('aria-expanded')).toBe('true');
	await key(row, 'ArrowDown');
	expect(document.activeElement).toBe(node('f3'));
	await key(node('f3'), 'Enter');
	expect(useNavStore().filter).toMatchObject({ value: 'f3' });
	expect(q('[data-testid=folder-f3]')!.textContent).toMatch(/Gamma\s*1$/);
});

test('the chevron of a folder only opens it, a click on its name only chooses it', async () => {
	await mountFrame();
	await click('[data-testid=vault-open-v1]');
	node('f1')
		.querySelector<HTMLElement>('[data-part=branch-indicator] svg')!
		.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	await flushPromises();
	expect(node('f1').getAttribute('aria-expanded')).toBe('true');
	expect(useNavStore().filter).toEqual({ kind: 'all' });
	await click('[data-testid=folder-f1]');
	expect(node('f1').getAttribute('aria-expanded')).toBe('true');
	expect(useNavStore().filter).toMatchObject({ kind: 'folder', value: 'f1' });
});

test('a folder chosen elsewhere is shown: its vault and its parents open, and stay open on the next page', async () => {
	const items = useItemsStore();
	// Two vaults can hold the same folder id.
	items.vaults.push({ ...items.vaults[0], id: 'v2', name: 'Copy' });
	await mountFrame();
	useNavStore().filter = { kind: 'folder', vaultId: 'v1', value: 'f3' };
	await flushPromises();
	expect(
		q('[data-testid=vault-open-v2]')!.getAttribute('aria-expanded')
	).toBe('false');
	expect(node('f1').getAttribute('aria-expanded')).toBe('true');
	expect(node('f3').getAttribute('aria-selected')).toBe('true');
	await click('[data-testid=vault-open-v2]');
	expect(body().querySelectorAll('[aria-selected=true]')).toHaveLength(1);

	wrapper!.unmount();
	await mountFrame();
	expect(node('f1').getAttribute('aria-expanded')).toBe('true');
	// Another account starts closed.
	useSessionStore().user = { id: 'u2', email: 'bob@example.test' };
	await flushPromises();
	expect(q('[role=tree]')).toBeNull();
});

test('a filter chosen on another page opens the vault with it', async () => {
	const router = await mountFrame('/settings');
	q<HTMLButtonElement>('[data-testid=vault-v1]')!.click();
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('home');
	expect(useNavStore().filter).toEqual({ kind: 'vault', value: 'v1' });
});

// A link of the sidebar's groups, by its text: in an open group?
const shown = (label: string) => {
	const a = [...body().querySelectorAll('a')].find(
		(e) => e.textContent?.trim() === label
	);
	return !!a && !a.closest('[hidden], [data-state=closed]');
};

test('exactly one link is current: the filter on the vault page, the page elsewhere', async () => {
	const router = await mountFrame();
	const current = () =>
		[...body().querySelectorAll('[aria-current=page]')].map((e) =>
			e.textContent?.trim()
		);
	expect(current()).toEqual([en.vault.filterAll]);
	// Its group opens with it.
	expect(shown(en.health.nav)).toBe(false);
	await router.push('/health');
	await flushPromises();
	expect(current()).toEqual([en.health.nav]);
	expect(shown(en.health.nav)).toBe(true);
	expect(q('[data-testid=vault-v1]')!.getAttribute('aria-pressed')).toBe(
		'false'
	);
});

test('an action of the sidebar chosen on another page opens the vault, which runs it', async () => {
	const router = await mountFrame('/settings');
	q<HTMLButtonElement>('[data-testid=collection-new-user]')!.click();
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('home');
	expect(useNavStore().action).toEqual({
		kind: 'collection',
		action: 'new',
		scope: { kind: 'user' },
	});
});

test('the header starts a new entry from every page, unless nothing is writable', async () => {
	const router = await mountFrame('/settings');
	const button = q<HTMLButtonElement>('[data-testid=new-item]')!;
	button.click();
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('home');
	expect(useNavStore().action).toEqual({ kind: 'newItem' });
	const items = useItemsStore();
	items.vaults = [{ ...items.vaults[0], role: 'read' }];
	await flushPromises();
	expect(q<HTMLButtonElement>('[data-testid=new-item]')!.disabled).toBe(true);
});

test('a pending action goes when the vault locks before the vault page opens', async () => {
	await mountFrame('/settings');
	q<HTMLButtonElement>('[data-testid=collection-new-user]')!.click();
	useVaultStore().status = 'locked';
	await flushPromises();
	expect(useNavStore().action).toBeNull();
});

test('a pending action goes when a guard sends the navigation elsewhere', async () => {
	const router = await mountFrame('/settings');
	redirectHome = true;
	q<HTMLButtonElement>('[data-testid=collection-new-user]')!.click();
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('unlock');
	expect(useNavStore().action).toBeNull();
});

test('another account drops the pending action and the filter', async () => {
	await mountFrame();
	const nav = useNavStore();
	nav.request({ kind: 'newItem' });
	nav.filter = { kind: 'trash' };
	useSessionStore().user = { id: 'u2', email: 'bob@example.test' };
	await flushPromises();
	expect(nav.action).toBeNull();
	expect(nav.filter).toEqual({ kind: 'all' });
});

test('a pending action expires', () => {
	const nav = useNavStore();
	vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
	try {
		nav.request({ kind: 'newItem' });
		vi.setSystemTime(Date.now() + ACTION_TTL_MS);
		expect(nav.take()).toBeNull();
		nav.request({ kind: 'newItem' });
		expect(nav.take()).toEqual({ kind: 'newItem' });
		expect(nav.take()).toBeNull();
	} finally {
		vi.useRealTimers();
	}
});

// Drag data of the item list (selection.ts).
function dropOn(target: Element, ids: string[]) {
	const event = new Event('drop', { bubbles: true, cancelable: true });
	Object.defineProperty(event, 'dataTransfer', {
		value: { types: [DRAG_TYPE], getData: () => JSON.stringify(ids) },
	});
	target.dispatchEvent(event);
}

test('a drop is never pending: it counts only on the vault page', async () => {
	const router = await mountFrame('/settings');
	dropOn(q('[data-testid=vault-v1]')!, ['i1']);
	await flushPromises();
	expect(useNavStore().action).toBeNull();
	expect(router.currentRoute.value.name).toBe('settings');

	await router.push('/');
	await flushPromises();
	dropOn(q('[data-testid=vault-v1]')!, ['i1']);
	expect(useNavStore().action).toEqual({
		kind: 'drop',
		target: { kind: 'vault', id: 'v1' },
		ids: ['i1'],
	});
});

test('folders and collections take a drop, but only where the user may write', async () => {
	const items = useItemsStore();
	const [own] = items.vaults;
	items.vaults.push(
		{ ...own, id: 'v2', name: 'Read', role: 'read', orgId: 'o1' },
		{ ...own, id: 'v3', name: 'Broken', foldersUnreadable: true }
	);
	items.dataVaults = [
		{ ...own, id: 'd1' },
		{ ...own, id: 'd2', orgId: 'o1' },
	];
	for (const [id, vaultId] of [
		['c1', 'd1'],
		['c2', 'd2'],
	])
		items.records.set(id, {
			id,
			vaultId,
			revision: 1,
			deletedAt: null,
			record: { kind: 'collection', name: id },
		});
	Object.defineProperty(useOrgsStore(), 'orgs', {
		value: [{ id: 'o1', name: 'Org', role: 'member', status: 'ready' }].map(
			(o) => ({ ...o, membership: { memberId: 'm', key: null } })
		),
	});
	await mountFrame();
	const nav = useNavStore();
	const dropped = (sel: string) => {
		nav.action = null;
		dropOn(q(sel)!, ['i1']);
		return nav.action;
	};
	await click('[data-testid=vault-open-v1]');
	expect(dropped('[data-testid=folder-f1]')).toEqual({
		kind: 'drop',
		target: { kind: 'folder', vaultId: 'v1', id: 'f1' },
		ids: ['i1'],
	});
	// The whole row takes it: the indent and the chevron, too.
	for (const part of ['branch-control', 'branch-indicator'])
		expect(
			dropped(`[role=treeitem][data-value=f1] [data-part=${part}]`)
		).toMatchObject({ target: { kind: 'folder', id: 'f1' } });
	expect(dropped('[role=treeitem][data-value=f2]')).toMatchObject({
		target: { kind: 'folder', id: 'f2' },
	});
	expect(dropped('[data-testid=collection-c1]')).toEqual({
		kind: 'drop',
		target: { kind: 'collection', id: 'c1' },
		ids: ['i1'],
	});
	// A reader sees the folders, but nothing there takes an entry.
	await click('[data-testid=vault-open-v1]');
	await click('[data-testid=vault-open-v2]');
	expect(q('[data-testid=folder-f1]')!.textContent).toContain('Alpha');
	for (const sel of [
		'[data-testid=vault-v2]',
		'[data-testid=folder-f1]',
		'[data-testid=collection-c2]',
	]) {
		expect(dropped(sel)).toBeNull();
		const over = new Event('dragover', { bubbles: true, cancelable: true });
		Object.assign(over, { dataTransfer: { types: [DRAG_TYPE] } });
		q(sel)!.dispatchEvent(over);
		expect(over.defaultPrevented).toBe(false);
	}
});

test('nested collections form a tree with their counts, an entry in two levels counts once', async () => {
	const items = useItemsStore();
	items.dataVaults = [{ ...items.vaults[0], id: 'd1' }];
	for (const [id, parentId] of [
		['c1', undefined],
		['c2', 'c1'],
	] as const)
		items.records.set(id, {
			id,
			vaultId: 'd1',
			revision: 1,
			deletedAt: null,
			record: { kind: 'collection', name: id, parentId },
		});
	items.metas.set('i1', {
		folderId: null,
		tags: [],
		favorite: false,
		lastUsedAt: null,
		collections: ['c1', 'c2'],
	});
	await mountFrame();
	expect(q('[data-testid=collection-c1]')!.textContent).toMatch(/c1\s*1$/);
	expect(node('c1').getAttribute('aria-expanded')).toBe('false');
	useNavStore().filter = {
		kind: 'collection',
		scope: { kind: 'user' },
		id: 'c2',
	};
	await flushPromises();
	expect(node('c1').getAttribute('aria-expanded')).toBe('true');
	expect(node('c2').getAttribute('aria-selected')).toBe('true');
	// Neither level has buttons of its own in the sidebar.
	expect(q('[data-testid=collection-rename]')).toBeNull();
	expect(q('[data-testid=folder-new]')).toBeNull();
});

test('Ctrl K opens the quick search; an item opens, the lock action locks', async () => {
	const router = await mountFrame();
	document.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true })
	);
	await flushPromises();
	const dialog = q('[role=dialog]')!;
	expect(dialog).not.toBeNull();
	const option = [...dialog.querySelectorAll<HTMLElement>('[role=option]')];
	expect(option.map((o) => o.textContent)).toEqual([
		expect.stringContaining('Router config'),
		expect.stringContaining(en.layout.lockVault),
	]);
	option[0].click();
	await flushPromises();
	expect(router.currentRoute.value.fullPath).toBe('/items/i1');

	q<HTMLButtonElement>('[data-testid=quick-search]')!.click();
	await flushPromises();
	[...q('[role=dialog]')!.querySelectorAll<HTMLElement>('[role=option]')]
		.find((o) => o.textContent?.includes(en.layout.lockVault))!
		.click();
	await flushPromises();
	expect(useVaultStore().status).toBe('locked');
});

test('the account menu names the account, leads to the settings and signs out through the host', async () => {
	await mountFrame();
	q<HTMLButtonElement>('[data-testid=account-menu]')!.click();
	await flushPromises();
	const menu = q('[role=menu]')!;
	expect(menu.textContent).toContain('Signed in as ann@example.test');
	expect(menu.textContent).toContain(en.home.settings);
	[...menu.querySelectorAll<HTMLElement>('[role=menuitem]')]
		.find((i) => i.textContent?.trim() === en.home.signOut)!
		.click();
	await flushPromises();
	expect(signOut).toHaveBeenCalledOnce();
});
