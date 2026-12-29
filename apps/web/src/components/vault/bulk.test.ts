import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { h } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import type { ItemJs } from '@wirevault/core-wasm';
import { de, en } from '../../locales';

/// Multi-selection and bulk actions of the item list (phase 6, task 14).

const crypto = vi.hoisted(() => ({
	totpCode: vi.fn(),
	lockAll: vi.fn().mockResolvedValue(undefined),
	newItem: vi.fn(),
	validateItem: vi.fn(),
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
const vaultApi = vi.hoisted(() => ({ listItemGrants: vi.fn() }));
vi.mock('@wirevault/client/lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...vaultApi,
}));
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));

import VaultView from '../../views/VaultView.vue';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { useNavStore } from '../layout/nav';
import { DRAG_TYPE } from './selection';

const item = (title: string): ItemJs => ({
	type: 'note',
	templateVersion: 1,
	title,
	sections: [],
});
const vault = (id: string, name: string, role = 'manage') => ({
	id,
	name,
	role,
	orgId: null,
	revision: 1,
	keyVersion: 1,
	keyStale: false,
	exposedAt: null,
	rotating: null,
	folders: [] as { id: string; parentId: string | null; name: string }[],
	foldersUnreadable: false,
});
function put(id: string, title: string, vaultId = 'v1') {
	useItemsStore().items.set(id, {
		id,
		vaultId,
		revision: 1,
		item: item(title),
		deletedAt: null,
		updatedAt: '2026-01-01T00:00:00Z',
	});
}

let mounted: ReturnType<typeof mount> | undefined;
async function mountVault() {
	const stub = { template: '<div />' };
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: VaultView },
			{ path: '/items/:id', name: 'item', component: VaultView },
			...['settings', 'health', 'transfer', 'sends', 'admin'].map(
				(name) => ({ path: `/${name}`, name, component: stub })
			),
		],
	});
	await router.push('/');
	const wrapper = mount(() => h(RouterView), {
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
	mounted = wrapper;
	return { wrapper, router };
}
const q = <T extends Element = HTMLElement>(sel: string) =>
	document.body.querySelector<T>(sel);
const link = (title: string) =>
	[...document.body.querySelectorAll<HTMLElement>('li[data-id] a')].find(
		(a) => a.textContent.includes(title)
	)!;
const picked = () =>
	[...document.body.querySelectorAll<HTMLElement>('li[data-picked]')].map(
		(li) => li.dataset.id
	);
const count = () => q('[data-testid=bulk-count]')!.textContent.trim();
async function press(el: HTMLElement, key: string, extra: object = {}) {
	el.dispatchEvent(
		new KeyboardEvent('keydown', { key, bubbles: true, ...extra })
	);
	await flushPromises();
}
async function clickWith(el: HTMLElement, extra: object = {}) {
	el.dispatchEvent(
		new MouseEvent('click', { bubbles: true, cancelable: true, ...extra })
	);
	await flushPromises();
}
async function choose(sel: string, value: string) {
	const select = q<HTMLSelectElement>(sel)!;
	select.value = value;
	select.dispatchEvent(new Event('change', { bubbles: true }));
	await flushPromises();
}

const click = async (sel: string) => {
	q(sel)!.click();
	await flushPromises();
};
// The action's button opens a dialog with the targets.
async function moveTo(action: 'folder' | 'vault', value: string) {
	await click(`[data-testid=bulk-${action}]`);
	await choose('[data-testid=bulk-target]', value);
	await click('[data-testid=bulk-confirm]');
}
const offered = () => [
	...document.body.querySelectorAll<HTMLOptionElement>(
		'[data-testid=bulk-target] option'
	),
];

beforeEach(() => {
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	useItemsStore().vaults = [
		vault('v1', 'Private'),
		vault('v2', 'Work'),
		vault('v3', 'Read only', 'read'),
	];
	useVaultStore().status = 'unlocked';
	ui.confirm.mockReset();
	// Sorted by name: A, B, C, D.
	put('a', 'A');
	put('b', 'B');
	put('c', 'C');
	put('d', 'D', 'v3');
});
afterEach(() => {
	mounted?.unmount();
	document.body.innerHTML = '';
});

test('Ctrl/Cmd+click toggles and Shift+click selects a range, without opening an item; the count is announced', async () => {
	const { router } = await mountVault();
	expect(q('[data-testid=bulk-count]')!.getAttribute('role')).toBe('status');
	await clickWith(link('A'), { ctrlKey: true });
	await clickWith(link('C'), { metaKey: true });
	expect(picked()).toEqual(['a', 'c']);
	// A picked row is told from the open one by its ring, not the same fill.
	expect(
		document.body
			.querySelector('li[data-picked]')!
			.classList.contains('bg-line')
	).toBe(false);
	expect(count()).toBe('2 items selected');
	await clickWith(link('C'), { ctrlKey: true });
	expect(picked()).toEqual(['a']);
	expect(count()).toBe('1 item selected');
	// From the anchor (C, the last toggled) up to A.
	await clickWith(link('A'), { shiftKey: true });
	expect(picked()).toEqual(['a', 'b', 'c']);
	expect(router.currentRoute.value.name).toBe('home');
	// A plain click still opens the item.
	await clickWith(link('B'));
	expect(router.currentRoute.value.params.id).toBe('b');

	// The check boxes say the same and toggle, too.
	const boxes = [
		...document.body.querySelectorAll<HTMLInputElement>(
			'[data-testid=item-pick]'
		),
	];
	expect(boxes.map((b) => b.checked)).toEqual([true, true, true, false]);
	expect(boxes[3].getAttribute('aria-label')).toBe('Select “D”');
	boxes[0].click();
	await flushPromises();
	expect(picked()).toEqual(['b', 'c']);
});

test('keyboard: Space toggles, Shift+arrows extend, Ctrl+A selects all, Escape clears', async () => {
	await mountVault();
	const a = link('A');
	a.focus();
	await press(a, ' ');
	expect(picked()).toEqual(['a']);
	await press(a, 'ArrowDown', { shiftKey: true });
	expect(document.activeElement).toBe(link('B'));
	await press(link('B'), 'ArrowDown', { shiftKey: true });
	expect(picked()).toEqual(['a', 'b', 'c']);
	// A plain arrow only moves the focus.
	await press(link('C'), 'ArrowUp');
	expect(document.activeElement).toBe(link('B'));
	expect(picked()).toEqual(['a', 'b', 'c']);
	await press(link('B'), 'Escape');
	expect(picked()).toEqual([]);
	await press(link('B'), 'a', { ctrlKey: true });
	expect(picked()).toEqual(['a', 'b', 'c', 'd']);
	expect(count()).toBe('4 items selected');
});

test('bulk actions go item by item, skip what they do not fit and report failures', async () => {
	const items = useItemsStore();
	const setMeta = vi.spyOn(items, 'setMeta').mockResolvedValue(undefined);
	const move = vi
		.spyOn(items, 'moveToVault')
		.mockResolvedValue(undefined)
		.mockResolvedValueOnce(undefined)
		.mockRejectedValueOnce(
			Object.assign(new Error('IT-EXP'), {
				code: 'IT-EXP',
				status: 403,
				body: null,
			})
		);
	const trash = vi.spyOn(items, 'trash').mockResolvedValue(undefined);
	await mountVault();
	await press(link('A'), 'a', { ctrlKey: true });

	q('[data-testid=bulk-favorite]')!.click();
	await flushPromises();
	expect(setMeta).toHaveBeenLastCalledWith('d', { favorite: true });

	// Only writable vaults are offered; the read-only item is skipped, the
	// one already there too.
	await click('[data-testid=bulk-vault]');
	expect(offered().map((o) => o.getAttribute('value'))).not.toContain('v3');
	// Nothing happens before the dialog is confirmed.
	await choose('[data-testid=bulk-target]', 'v2');
	expect(move).not.toHaveBeenCalled();
	await click('[data-testid=bulk-confirm]');
	// The dialog leaves the page a moment after the click.
	await vi.waitFor(() => {
		expect(q('[data-testid=bulk-target]')).toBeNull();
		expect(q('[data-testid=bulk-result]')).not.toBeNull();
	});
	expect(move.mock.calls).toEqual([
		['a', 'v2'],
		['b', 'v2'],
		['c', 'v2'],
	]);
	const result = q('[data-testid=bulk-result]')!.textContent;
	expect(result).toContain('1 of 3 items failed');
	expect(result).toContain(en.errors['IT-EXP']);
	expect(result).toContain('1 item does not fit this action');

	q('[data-testid=bulk-trash]')!.click();
	await flushPromises();
	expect(trash.mock.calls).toEqual([['a'], ['b'], ['c']]);
});

test('dragging an entry onto a vault or folder of the sidebar moves it, with the rest of the selection if it is picked', async () => {
	const items = useItemsStore();
	const [, work] = items.vaults;
	items.vaults[0].folders = [{ id: 'f1', parentId: null, name: 'Mine' }];
	work.folders = [{ id: 'f2', parentId: null, name: 'Theirs' }];
	const move = vi.spyOn(items, 'moveToVault').mockResolvedValue(undefined);
	const place = vi.spyOn(items, 'placeItem').mockResolvedValue(undefined);
	const collect = vi
		.spyOn(items, 'setCollection')
		.mockResolvedValue(undefined);
	items.dataVaults = [vault('d1', '')];
	items.records.set('c1', {
		id: 'c1',
		vaultId: 'd1',
		revision: 1,
		deletedAt: null,
		record: { kind: 'collection', name: 'Clients' },
	});
	await mountVault();
	q('[data-testid=vault-open-v1]')!.click();
	q('[data-testid=vault-open-v2]')!.click();
	await flushPromises();
	const data = new Map<string, string>();
	const transfer = {
		setData: (t: string, v: string) => data.set(t, v),
		getData: (t: string) => data.get(t) ?? '',
		get types() {
			return [...data.keys()];
		},
		effectAllowed: '',
		dropEffect: '',
	};
	const drag = async (from: HTMLElement, to: HTMLElement) => {
		data.clear();
		for (const [el, type] of [
			[from, 'dragstart'],
			[to, 'dragover'],
			[to, 'drop'],
		] as const) {
			const event = new Event(type, { bubbles: true, cancelable: true });
			Object.assign(event, { dataTransfer: transfer });
			el.dispatchEvent(event);
		}
		await flushPromises();
	};
	await drag(link('A'), q('[data-testid=vault-v2]')!);
	expect(JSON.parse(data.get(DRAG_TYPE)!)).toEqual(['a']);
	expect(move.mock.calls).toEqual([['a', 'v2']]);

	await clickWith(link('B'), { ctrlKey: true });
	await clickWith(link('C'), { ctrlKey: true });
	await drag(link('C'), q('[data-testid=folder-f1]')!);
	expect(place.mock.calls).toEqual([
		['b', 'f1'],
		['c', 'f1'],
	]);

	// Into a folder of another vault: one move with vault and folder.
	move.mockClear();
	await drag(link('B'), q('[data-testid=folder-f2]')!);
	expect(move.mock.calls).toEqual([
		['b', 'v2', 'f2'],
		['c', 'v2', 'f2'],
	]);
	await drag(link('B'), q('[data-testid=collection-c1]')!);
	expect(collect.mock.calls).toEqual([
		['b', 'c1', true],
		['c', 'c1', true],
	]);
});

test('"move to folder" is there only while all picked entries lie in one writable vault, with its folders', async () => {
	const items = useItemsStore();
	items.vaults[0].folders = [
		{ id: 'f1', parentId: null, name: 'Net' },
		{ id: 'f2', parentId: 'f1', name: 'LAN' },
	];
	items.vaults[1].folders = [{ id: 'f3', parentId: null, name: 'Other' }];
	items.vaults[2].folders = [{ id: 'f4', parentId: null, name: 'Locked' }];
	put('e', 'E', 'v2');
	const place = vi.spyOn(items, 'placeItem').mockResolvedValue(undefined);
	await mountVault();
	await clickWith(link('A'), { ctrlKey: true });
	await clickWith(link('B'), { ctrlKey: true });
	await click('[data-testid=bulk-folder]');
	expect(offered().map((o) => o.textContent.trim())).toEqual([
		en.bulk.choose,
		en.organize.noFolder,
		'Net',
		'Net / LAN',
	]);
	await choose('[data-testid=bulk-target]', 'f2');
	await click('[data-testid=bulk-confirm]');
	await moveTo('folder', '-');
	expect(place.mock.calls).toEqual([
		['a', 'f2'],
		['b', 'f2'],
		['a', null],
		['b', null],
	]);

	await clickWith(link('E'), { ctrlKey: true });
	expect(q('[data-testid=bulk-folder]')).toBeNull();
	// Read only: no folder to move to either.
	for (const title of ['A', 'B', 'E'])
		await clickWith(link(title), { ctrlKey: true });
	await clickWith(link('D'), { ctrlKey: true });
	expect(q('[data-testid=bulk-folder]')).toBeNull();
});

test('a drop into a folder of another org asks as a move does; an entry that moved without its place says so', async () => {
	const items = useItemsStore();
	items.vaults.push({
		...vault('o1', 'Org A'),
		orgId: 'org1',
	});
	items.vaults[0].folders = [{ id: 'f1', parentId: null, name: 'Net' }];
	put('e', 'E', 'o1');
	vaultApi.listItemGrants.mockResolvedValue([{ id: 'g1' }]);
	const move = vi
		.spyOn(items, 'moveToVault')
		.mockRejectedValue(new Error('MOVE_PLACE_FAILED'));
	await mountVault();
	const drop = async () => {
		useNavStore().request({
			kind: 'drop',
			target: { kind: 'folder', vaultId: 'v1', id: 'f1' },
			ids: ['e'],
		});
		await flushPromises();
	};
	ui.confirm.mockResolvedValueOnce(false);
	await drop();
	expect(move).not.toHaveBeenCalled();
	ui.confirm.mockResolvedValueOnce(true);
	await drop();
	expect(move.mock.calls).toEqual([['e', 'v1', 'f1']]);
	expect(q('[data-testid=bulk-result]')!.textContent).toContain(
		en.errors.MOVE_PLACE_FAILED
	);
});

test('a move into another org or the private area asks first, naming the shares and collection assignments that go', async () => {
	const items = useItemsStore();
	items.vaults.push(
		{ ...vault('o1', 'Org A'), orgId: 'org1' },
		{ ...vault('o2', 'Org B', 'write'), orgId: 'org1' }
	);
	put('e', 'E', 'o1');
	put('f', 'F', 'o2');
	items.orgMetas.set('e', { collections: ['c1'], folderId: null });
	vaultApi.listItemGrants.mockResolvedValue([{ id: 'g1' }, { id: 'g2' }]);
	const move = vi.spyOn(items, 'moveToVault').mockResolvedValue(undefined);
	await mountVault();
	await clickWith(link('E'), { ctrlKey: true });
	await clickWith(link('F'), { ctrlKey: true });

	// Declined: nothing moves.
	ui.confirm.mockResolvedValueOnce(false);
	await moveTo('vault', 'v1');
	expect(ui.confirm).toHaveBeenCalledTimes(1);
	const asked = ui.confirm.mock.calls[0][0] as {
		title: string;
		description: string;
	};
	expect(asked.title).toBe('Move 2 items to another area?');
	expect(asked.description).toContain('2 individual shares');
	expect(asked.description).toContain('collection assignments of 1 items');
	// F's vault is not managed here: its grants cannot be listed.
	expect(asked.description).toContain('shares of 1 item;');
	expect(vaultApi.listItemGrants).toHaveBeenCalledWith('e');
	expect(move).not.toHaveBeenCalled();

	ui.confirm.mockResolvedValueOnce(true);
	await moveTo('vault', 'v1');
	expect(move.mock.calls).toEqual([
		['e', 'v1'],
		['f', 'v1'],
	]);

	// Within the org nothing is lost: no question.
	move.mockClear();
	await clickWith(link('F'), { ctrlKey: true });
	await moveTo('vault', 'o2');
	expect(ui.confirm).toHaveBeenCalledTimes(2);
	expect(move.mock.calls).toEqual([['e', 'o2']]);
});
