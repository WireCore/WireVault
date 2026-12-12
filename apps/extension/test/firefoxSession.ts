import { fakeBrowser } from 'wxt/testing/fake-browser';

// Firefox: `storage.session` without access levels, so utils/unlocked.ts
// seals what it keeps there with a key in the extension's IndexedDB. Node
// has no IndexedDB: the little that wrappingKey() uses, in memory.
export function firefoxSession() {
	delete (fakeBrowser.storage.session as { setAccessLevel?: unknown })
		.setAccessLevel;
	const keys = new Map<string, unknown>();
	const later = <T>(result: () => T) => {
		const request = {} as {
			result?: T;
			onsuccess?: () => void;
			onupgradeneeded?: () => void;
		};
		queueMicrotask(() => {
			request.result = result();
			request.onsuccess?.();
		});
		return request;
	};
	const store = {
		get: (key: string) => later(() => keys.get(key)),
		add: (value: unknown, key: string) =>
			later(() => void (keys.has(key) || keys.set(key, value))),
	};
	const db = {
		createObjectStore: () => store,
		transaction: () => ({ objectStore: () => store }),
		close: () => {},
	};
	Object.assign(globalThis, {
		indexedDB: { open: () => later(() => db) },
	});
	return () => {
		delete (globalThis as { indexedDB?: unknown }).indexedDB;
	};
}
