/// Values for the extension's own pages and background only: its IndexedDB,
/// which content scripts (running with the page's origin) cannot open. Chrome
/// lets every content script of the extension read `storage.local`.

function run<T>(
	mode: IDBTransactionMode,
	op: (store: IDBObjectStore) => IDBRequest
) {
	return new Promise<T>((resolve, reject) => {
		const request = indexedDB.open('wirevault-local', 1);
		request.onupgradeneeded = () =>
			request.result.createObjectStore('values');
		request.onerror = () => reject(request.error ?? new Error('INDEXEDDB'));
		request.onsuccess = () => {
			const db = request.result;
			let tx: IDBTransaction;
			let result: IDBRequest;
			try {
				tx = db.transaction('values', mode);
				result = op(tx.objectStore('values'));
			} catch (error) {
				// No such store (the database was made elsewhere): fail, not hang.
				db.close();
				reject(error instanceof Error ? error : new Error('INDEXEDDB'));
				return;
			}
			// Committed, so the next read sees it.
			tx.oncomplete = () => {
				db.close();
				resolve(result.result as T);
			};
			tx.onerror = tx.onabort = () => {
				db.close();
				reject(tx.error ?? new Error('INDEXEDDB'));
			};
		};
	});
}

/// Like `storage.defineItem` with the fallback null.
export const idbItem = <T>(key: string) => ({
	getValue: async () =>
		(await run<T | undefined>('readonly', (s) => s.get(key))) ?? null,
	setValue: (value: T) =>
		run<void>('readwrite', (s) => s.put(value, key)).then(() => {}),
	removeValue: () =>
		run<void>('readwrite', (s) => s.delete(key)).then(() => {}),
});
