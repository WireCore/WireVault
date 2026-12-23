import { run } from './idb';

/// Where a host keeps the client's local values (offline copy, pending queue,
/// ...). Default: the app's IndexedDB; the mobile app injects expo-sqlite /
/// secure storage with `setKeyValueStore`.
export interface KeyValueStore {
	get(key: string): Promise<Uint8Array | string | undefined>;
	set(key: string, value: Uint8Array | string): Promise<void>;
	delete(key: string): Promise<void>;
	keys(prefix: string): Promise<string[]>;
}

const indexedDbStore: KeyValueStore = {
	get: (key) => run('readonly', (s) => s.get(key)),
	set: (key, value) =>
		run<void>('readwrite', (s) => s.put(value, key)).then(() => {}),
	delete: (key) =>
		run<void>('readwrite', (s) => s.delete(key)).then(() => {}),
	keys: async (prefix) =>
		(await run<IDBValidKey[]>('readonly', (s) => s.getAllKeys()))
			.map(String)
			.filter((k) => k.startsWith(prefix)),
};

let store: KeyValueStore = indexedDbStore;
export const setKeyValueStore = (next: KeyValueStore) => void (store = next);

/// Like `idbItem`, over the host's `KeyValueStore`: values are JSON text.
/// Fits `KeptStore` and `PendingStore`.
export const kvItem = <T>(key: string) => ({
	getValue: async (): Promise<T | null> => {
		const raw = await store.get(key);
		if (raw === undefined) return null;
		return JSON.parse(
			typeof raw === 'string' ? raw : new TextDecoder().decode(raw)
		) as T;
	},
	setValue: (value: T) => store.set(key, JSON.stringify(value)),
	removeValue: () => store.delete(key),
});

export const keyValueKeys = (prefix: string) => store.keys(prefix);
