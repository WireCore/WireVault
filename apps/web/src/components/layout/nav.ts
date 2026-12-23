import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { DataScope } from '@wirevault/client/stores/data';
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

/// The sidebar's filter of the vault list and its pending action, shared by
/// the app frame of every page: chosen elsewhere, the vault opens with it.
export const useNavStore = defineStore('nav', () => {
	const filter = ref<Filter>({ kind: 'all' });
	const action = ref<NavAction | null>(null);
	return { filter, action };
});
