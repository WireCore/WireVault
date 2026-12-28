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
			folders: [],
			foldersUnreadable: false,
		},
	];
	items.folders = [
		{ id: 'f1', parentId: null, name: 'Alpha', revision: 1 },
		{ id: 'f2', parentId: null, name: 'Beta', revision: 1 },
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

test('the folder tree of the sidebar works with the keyboard', async () => {
	await mountFrame();
	const tree = q('[role=tree]')!;
	const [alpha, beta] = [
		...tree.querySelectorAll<HTMLElement>('[data-part=branch-control]'),
	];
	alpha.focus();
	alpha.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
	);
	await flushPromises();
	expect(document.activeElement).toBe(beta);
	beta.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
	);
	await flushPromises();
	expect(useNavStore().filter).toEqual({ kind: 'folder', value: 'f2' });
});

test('a filter chosen on another page opens the vault with it', async () => {
	const router = await mountFrame('/settings');
	q<HTMLButtonElement>('[data-testid=vault-v1]')!.click();
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('home');
	expect(useNavStore().filter).toEqual({ kind: 'vault', value: 'v1' });
});

test('exactly one link is current: the filter on the vault page, the page elsewhere', async () => {
	const router = await mountFrame();
	const current = () =>
		[...body().querySelectorAll('[aria-current=page]')].map((e) =>
			e.textContent?.trim()
		);
	expect(current()).toEqual([en.vault.filterAll]);
	await router.push('/settings');
	await flushPromises();
	expect(current()).toEqual([en.home.settings]);
	expect(q('[data-testid=vault-v1]')!.getAttribute('aria-pressed')).toBe(
		'false'
	);
});

test('an action of the sidebar chosen on another page opens the vault, which runs it', async () => {
	const router = await mountFrame('/settings');
	q<HTMLButtonElement>('[data-testid=folder-new]')!.click();
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('home');
	expect(useNavStore().action).toEqual({ kind: 'folder', action: 'new' });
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
	q<HTMLButtonElement>('[data-testid=folder-new]')!.click();
	useVaultStore().status = 'locked';
	await flushPromises();
	expect(useNavStore().action).toBeNull();
});

test('a pending action goes when a guard sends the navigation elsewhere', async () => {
	const router = await mountFrame('/settings');
	redirectHome = true;
	q<HTMLButtonElement>('[data-testid=folder-new]')!.click();
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('unlock');
	expect(useNavStore().action).toBeNull();
});

test('another account drops the pending action and the filter', async () => {
	await mountFrame();
	const nav = useNavStore();
	nav.request({ kind: 'folder', action: 'new' });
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
		nav.request({ kind: 'folder', action: 'new' });
		vi.setSystemTime(Date.now() + ACTION_TTL_MS);
		expect(nav.take()).toBeNull();
		nav.request({ kind: 'folder', action: 'new' });
		expect(nav.take()).toEqual({ kind: 'folder', action: 'new' });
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
