import { useDataStore } from '@wirevault/client/stores/data';
import { useHealthStore } from '@wirevault/client/stores/health';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { reactive } from 'vue';
import { perf } from './perf';
import type { CollectionGroup, Lists } from './vaultList';

/// The vault's first load after unlocking, and when the security report
/// last ran (M-Sicherheit "geprüft, vor … Minuten"); both forgotten on lock.
export const vaultData = reactive<{
	state: 'idle' | 'loading' | 'done' | 'failed';
	checkedAt: number;
}>({ state: 'idle', checkedAt: 0 });

let loading: Promise<void> | null = null;

/// Loads (or reloads) the items; a second call while one runs joins it.
export function loadVault() {
	loading ??= (async () => {
		if (vaultData.state !== 'done') vaultData.state = 'loading';
		try {
			await perf.span('load', () => useItemsStore().load());
			vaultData.state = 'done';
		} catch {
			if (vaultData.state !== 'done') vaultData.state = 'failed';
		} finally {
			loading = null;
		}
	})();
	return loading;
}

/// The security report: leak check, weak and reused passwords, reminders.
export async function checkHealth() {
	await useHealthStore().run();
	vaultData.checkedAt = Date.now();
}

export function forgetVaultData() {
	vaultData.state = 'idle';
	vaultData.checkedAt = 0;
}

type Items = ReturnType<typeof useItemsStore>;
/// What the vault screens list (for `useStoreVersion`): what `vaultLists`
/// reads, but not the orgs. A load replaces those before it has opened the
/// entries, and the lists here right after; the names are read then.
export const selectLists = [
	(s: Items) => s.items,
	(s: Items) => s.metas,
	(s: Items) => s.orgMetas,
	(s: Items) => s.vaults,
	(s: Items) => s.shared,
	// The collections.
	(s: Items) => s.records,
	(s: Items) => s.dataVaults,
];

/// The stores' state as the vault list's functions take it.
export function vaultLists(): Lists {
	const { vaults, items, metas, orgMetas, shared } = useItemsStore();
	const { collectionNodes } = useDataStore();
	const groups: CollectionGroup[] = [
		{ orgId: null, name: null, nodes: collectionNodes({ kind: 'user' }) },
		...useOrgsStore().orgs.map(({ id, name }) => ({
			orgId: id,
			name,
			nodes: collectionNodes({ kind: 'org', orgId: id }),
		})),
	];
	return {
		vaults,
		items,
		metas,
		orgMetas,
		shared,
		collections: groups.filter((g) => g.nodes.length),
	};
}
