// @vitest-environment jsdom
import { useItemsStore } from '@wirevault/client/stores/items';
import { createPinia, setActivePinia } from 'pinia';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';
import { useStoreVersion } from './storeBridge';
import { selectLists, vaultLists } from './vaultData';

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The own list is filled by opening an org's keys, which is not the point.
const orgs = shallowRef([{ id: 'o1', name: 'Nordlicht' }]);
vi.mock('@wirevault/client/stores/orgs', () => ({
	useOrgsStore: () => ({
		get orgs() {
			return orgs.value;
		},
	}),
}));

it('the lists hold folders, places and collections, and notice their changes', () => {
	setActivePinia(createPinia());
	const items = useItemsStore();
	const vault = (id: string, orgId: string | null) => ({
		id,
		name: id,
		folders: [],
		foldersUnreadable: false,
		role: 'manage',
		revision: 1,
		keyVersion: 1,
		orgId,
		keyStale: false,
		exposedAt: null,
		rotating: null,
	});
	items.vaults = [vault('v1', null)];
	items.dataVaults = [vault('own', null), vault('orgs', 'o1')];
	expect(vaultLists().collections).toEqual([]);

	let version = 0;
	let renders = 0;
	function Probe() {
		version = useStoreVersion(items, selectLists);
		renders++;
		return null;
	}
	const root = createRoot(document.createElement('div'));
	act(() => root.render(createElement(Probe)));
	const noticed = (change: () => void) => {
		const before = version;
		act(change);
		return version > before;
	};

	const folder = { id: 'f1', parentId: null, name: 'Netzwerk' };
	expect(noticed(() => void (items.vaults[0].folders = [folder]))).toBe(true);
	expect(
		noticed(
			() =>
				void items.orgMetas.set('i1', {
					folderId: 'f1',
					collections: [],
				})
		)
	).toBe(true);
	const record = (id: string, vaultId: string, name: string) => ({
		id,
		vaultId,
		revision: 1,
		deletedAt: null,
		record: { kind: 'collection' as const, name },
	});
	expect(
		noticed(
			() => void items.records.set('c1', record('c1', 'own', 'Kunden'))
		)
	).toBe(true);
	expect(
		noticed(
			() => void items.records.set('c2', record('c2', 'orgs', 'Betrieb'))
		)
	).toBe(true);
	expect(
		noticed(
			() => void items.records.set('c1', record('c1', 'own', 'Privates'))
		)
	).toBe(true);
	expect(renders).toBeGreaterThan(1);

	// A load replaces the orgs before it opens the entries: no reason to
	// compute the lists from the old ones. A new name comes with the records.
	expect(
		noticed(() => void (orgs.value = [{ id: 'o1', name: 'Nordlicht' }]))
	).toBe(false);
	expect(
		noticed(() => void (orgs.value = [{ id: 'o1', name: 'Südlicht' }]))
	).toBe(false);
	expect(noticed(() => void (items.records = new Map(items.records)))).toBe(
		true
	);
	act(() => root.unmount());

	const lists = vaultLists();
	expect(lists.vaults[0].folders).toEqual([folder]);
	expect(lists.orgMetas.get('i1')?.folderId).toBe('f1');
	expect(lists.collections).toEqual([
		{
			orgId: null,
			name: null,
			nodes: [{ id: 'c1', parentId: null, name: 'Privates' }],
		},
		{
			orgId: 'o1',
			name: 'Südlicht',
			nodes: [{ id: 'c2', parentId: null, name: 'Betrieb' }],
		},
	]);
});
