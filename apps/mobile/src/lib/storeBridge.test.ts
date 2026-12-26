// @vitest-environment jsdom
import { createPinia, defineStore, setActivePinia } from 'pinia';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { ref, toRaw } from 'vue';

// The real items store for `selectLists`; server and core are stand-ins.
const crypto = vi.hoisted(() => ({
	deriveUserDataKey: vi.fn(),
	unwrapVaultKey: vi.fn(),
	openVaultName: vi.fn(),
	openItemKey: vi.fn(),
	openItem: vi.fn(),
	sealItem: vi.fn(),
	releaseKey: vi.fn(),
}));
const api = vi.hoisted(() => ({ sync: vi.fn(), updateItem: vi.fn() }));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('@wirevault/client/lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('@wirevault/client/lib/orgApi', () => ({}));
vi.mock('@wirevault/client/lib/rotationApi', () => ({}));
vi.mock('@wirevault/client/lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/stores/vault', () => ({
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

import { useItemsStore } from '@wirevault/client/stores/items';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useStore, useStoreVersion } from './storeBridge';
import { selectLists } from './vaultData';

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const useTestStore = defineStore('test', () => {
	const email = ref<string | null>(null);
	const other = ref(0);
	const items = ref<string[]>([]);
	return { email, other, items };
});
type Store = ReturnType<typeof useTestStore>;

let store: Store;
beforeEach(() => {
	setActivePinia(createPinia());
	store = useTestStore();
});

/// Renders `selector(store)` and counts the renders.
function mount<T>(selector: (s: Store) => T) {
	const seen: T[] = [];
	function Probe() {
		seen.push(useStore(store, selector));
		return null;
	}
	const root = createRoot(document.createElement('div'));
	act(() => root.render(createElement(Probe)));
	return { seen, unmount: () => act(() => root.unmount()) };
}

const selectEmail = (s: Store) => s.email;

it('renders again when the selected value changes', () => {
	const { seen } = mount(selectEmail);
	act(() => void (store.email = 'a@example.com'));
	act(() => store.$patch({ email: 'b@example.com' }));
	expect(seen).toEqual([null, 'a@example.com', 'b@example.com']);
});

it('does not render for a change it did not select', () => {
	const { seen } = mount(selectEmail);
	act(() => void store.other++);
	act(() => void (store.email = null));
	expect(seen).toEqual([null]);
});

it('renders a list changed in place', () => {
	const { seen } = mount((s) => s.items.join(','));
	const list = mount((s) => s.items);
	const renders = list.seen.length;
	act(() => void store.items.push('x'));
	expect(seen).toEqual(['', 'x']);
	// Same array, new render: the component sees the pushed entry.
	expect(list.seen).toHaveLength(renders + 1);
	expect(list.seen.at(-1)).toEqual(['x']);
});

it('stops watching the store on unmount', () => {
	const selector = vi.fn(selectEmail);
	const { unmount } = mount(selector);
	unmount();
	selector.mockClear();
	act(() => void (store.email = 'gone@example.com'));
	expect(selector).not.toHaveBeenCalled();
});

it('catches a list changed between render and subscribe', () => {
	const seen: string[] = [];
	function Probe() {
		seen.push(useStore(store, (s) => s.items).join(','));
		return null;
	}
	let done = false;
	// Renders after Probe and before the effects subscribe it.
	function Writer() {
		if (!done) store.items.push('late');
		done = true;
		return null;
	}
	const root = createRoot(document.createElement('div'));
	act(() =>
		root.render(
			createElement(
				'div',
				null,
				createElement(Probe),
				createElement(Writer)
			)
		)
	);
	expect(seen.at(-1)).toBe('late');
});

const useMapStore = defineStore('maps', () => {
	const items = ref(
		new Map<
			string,
			{ title: string; item: { sections: { v: string }[] } }
		>()
	);
	return { items };
});
const selectMaps = (s: ReturnType<typeof useMapStore>) => [s.items];

it('counts changes of entries and their fields, not deeper', () => {
	const maps = useMapStore();
	maps.items.set('a', { title: 'A', item: { sections: [{ v: 'x' }] } });
	const seen: number[] = [];
	function Probe() {
		seen.push(useStoreVersion(maps, selectMaps));
		return null;
	}
	const root = createRoot(document.createElement('div'));
	act(() => root.render(createElement(Probe)));
	const last = () => seen[seen.length - 1];
	const start = last();
	// A replaced entry (the items store's way) and an entry's own field.
	act(() => {
		maps.items.set('b', { title: 'B', item: { sections: [{ v: 'y' }] } });
	});
	expect(last()).toBe(start + 1);
	act(() => void (maps.items.get('a')!.title = 'A2'));
	expect(last()).toBe(start + 2);
	// Deep inside an entry: not watched.
	act(() => void (maps.items.get('a')!.item.sections[0].v = 'z'));
	expect(last()).toBe(start + 2);
	act(() => root.unmount());
});

it('counts each save of an item once and walks no stored item', async () => {
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	const itemDto = (id: string) => ({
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
	});
	api.sync.mockResolvedValue({
		vaults: [
			{
				id: 'v1',
				name: 'sealed-name',
				keyVersion: 1,
				revision: 1,
				role: 'manage',
				grant: { envelope: 'grant', keyVersion: 1 },
				orgId: null,
				via: 'user',
				keyStale: false,
				rotating: null,
			},
		],
		items: [itemDto('a'), itemDto('b')],
		folders: [],
		metas: [],
		orgMetas: [],
		orgs: [],
	});
	let handle = 100;
	crypto.unwrapVaultKey.mockResolvedValue(60);
	crypto.openVaultName.mockResolvedValue('Private');
	crypto.openItemKey.mockImplementation(async () => ++handle);
	crypto.openItem.mockImplementation(async (_k: number, data: string) => ({
		type: 'login',
		templateVersion: 1,
		title: data,
		sections: [],
	}));
	crypto.sealItem.mockResolvedValue('wv1.xc20p.a.b');
	crypto.releaseKey.mockResolvedValue(undefined);
	const items = useItemsStore();
	await items.load({ afterSync: false });
	// A getter on a stored item counts every read of its fields.
	let reads = 0;
	const stored = toRaw(items.items.get('a')!);
	const { vaultId } = stored;
	Object.defineProperty(stored, 'vaultId', {
		enumerable: true,
		get: () => (reads++, vaultId),
	});

	const seen: number[] = [];
	function Probe() {
		seen.push(useStoreVersion(items, selectLists));
		return null;
	}
	const root = createRoot(document.createElement('div'));
	act(() => root.render(createElement(Probe)));
	const start = seen[seen.length - 1];
	reads = 0;
	for (const [title, revision] of [
		['B2', 2],
		['B3', 3],
	] as const) {
		const b = items.items.get('b')!;
		api.updateItem.mockResolvedValueOnce({ revision });
		await act(() =>
			items.save({ ...b, item: { ...b.item, title } }, b.item)
		);
	}
	expect(seen[seen.length - 1]).toBe(start + 2);
	expect(items.items.get('b')?.item.title).toBe('B3');
	expect(reads).toBe(0);
	act(() => root.unmount());
});
