import { useHealthStore } from '@wirevault/client/stores/health';
import { useItemsStore } from '@wirevault/client/stores/items';
import { reactive } from 'vue';
import { perf } from './perf';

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
/// What the vault screens list (for `useStoreVersion`).
export const selectLists = (s: Items) => [
	s.items,
	s.metas,
	s.folders,
	s.vaults,
	s.shared,
];
