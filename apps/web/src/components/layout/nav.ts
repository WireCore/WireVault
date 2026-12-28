import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { DataScope } from '@wirevault/client/stores/data';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';
import type { Filter } from '../vault/model';

/// What the sidebar and the header ask the vault page to do (its dialogs live there).
export type NavAction =
	| { kind: 'newItem' }
	| { kind: 'folder'; action: 'new'; vaultId: string }
	| { kind: 'createVault'; orgId: string }
	| {
			kind: 'collection';
			action: 'new';
			scope: DataScope;
	  }
	| {
			kind: 'drop';
			target:
				| { kind: 'folder'; vaultId: string; id: string }
				| { kind: 'vault' | 'collection'; id: string };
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
	// The open nodes of the sidebar's trees, for this session: `vaults` holds
	// the vaults that show their folders, a vault's id its open folders, a
	// collection group's id its open collections.
	const open = ref<Record<string, string[]>>({});
	function reveal(tree: string, ids: string[]) {
		open.value[tree] = [...new Set([...(open.value[tree] ?? []), ...ids])];
	}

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
			open.value = {};
		}
	);
	return { filter, action, open, request, reveal, take };
});

/// Runs an action of the frame. The dialogs live on the vault page: it is
/// opened first. A navigation that ends elsewhere (a guard sent it to the
/// unlock page, say) drops the action.
export function useNavAct() {
	const nav = useNavStore();
	const route = useRoute();
	const router = useRouter();
	const onVault = (name: unknown) => name === 'home' || name === 'item';
	return (next: NavAction) => {
		nav.request(next);
		if (onVault(route.name)) return;
		const done = router.afterEach((to, _from, failure) => {
			done();
			if (failure || !onVault(to.name)) nav.action = null;
		});
		void router.push({ name: 'home' }).catch(() => (nav.action = null));
	};
}
