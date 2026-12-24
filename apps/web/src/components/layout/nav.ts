import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import type { DataScope } from '@wirevault/client/stores/data';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';
import type { Filter } from '../vault/model';

/// What the sidebar asks the vault page to do (its dialogs live there).
export type NavAction =
	| { kind: 'folder'; action: 'new' | 'rename' | 'move' | 'delete' }
	| { kind: 'createVault'; orgId: string }
	| {
			kind: 'collection';
			action: 'new' | 'rename' | 'delete';
			scope: DataScope;
	  }
	| {
			kind: 'drop';
			target: { kind: 'folder' | 'vault'; id: string };
			ids: string[];
	  };

// A pending action older than this is dropped: the vault page should have
// opened long before.
export const ACTION_TTL_MS = 10_000;

/// The sidebar's filter of the vault list and its pending action, shared by
/// the app frame of every page: chosen elsewhere, the vault opens with it.
/// Locking, signing out or another account drops the action (and the filter
/// with the account).
export const useNavStore = defineStore('nav', () => {
	const filter = ref<Filter>({ kind: 'all' });
	const action = ref<NavAction | null>(null);
	let actionAt = 0;

	function request(next: NavAction) {
		action.value = next;
		actionAt = Date.now();
	}
	/// The pending action, once, if it is still fresh.
	function take() {
		const next = action.value;
		action.value = null;
		return next && Date.now() - actionAt < ACTION_TTL_MS ? next : null;
	}

	const vault = useVaultStore();
	const session = useSessionStore();
	watch(
		() => vault.status,
		(status) => {
			if (status !== 'unlocked') action.value = null;
		}
	);
	watch(
		() => session.user?.id,
		() => {
			action.value = null;
			filter.value = { kind: 'all' };
		}
	);
	return { filter, action, request, take };
});
