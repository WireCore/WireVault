// `utils/idb.ts` in memory: Node has no IndexedDB. The E2E runs the real one.
const values = new Map<string, unknown>();

export const idbItem = <T>(key: string) => ({
	// A copy, as IndexedDB reads one.
	getValue: async () =>
		(structuredClone(values.get(key)) ?? null) as T | null,
	setValue: async (value: T) => void values.set(key, structuredClone(value)),
	removeValue: async () => void values.delete(key),
});

export const resetIdb = () => values.clear();
