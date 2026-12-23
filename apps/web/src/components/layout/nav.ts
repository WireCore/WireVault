import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { Filter } from '../vault/model';

/// The sidebar's filter of the vault list, shared by the app frame of every
/// page: a filter chosen elsewhere opens the vault with it.
export const useNavStore = defineStore('nav', () => {
	const filter = ref<Filter>({ kind: 'all' });
	return { filter };
});
