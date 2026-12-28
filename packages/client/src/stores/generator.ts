import { defineStore } from 'pinia';
import { ref } from 'vue';

const MAX = 20;

/// The generated values that were used, newest first: one that did not end up
/// in an item is found again. In memory only; the lock clears it.
export const useGeneratorStore = defineStore('generator', () => {
	const history = ref<{ value: string; at: Date }[]>([]);
	function add(value: string) {
		history.value = [
			{ value, at: new Date() },
			...history.value.filter((h) => h.value !== value),
		].slice(0, MAX);
	}
	const clear = () => (history.value = []);
	return { history, add, clear };
});
