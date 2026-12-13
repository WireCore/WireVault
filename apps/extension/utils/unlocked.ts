import { storage } from 'wxt/utils/storage';

/// The unlocked state: the account key, which the popup unlocked with the
/// master password (Argon2id in its worker). It lives in `storage.session`:
/// in memory only, gone when the browser ends, but it outlasts the service
/// worker, which the browser stops after about 30 s without events. Locking
/// removes it; every context of the extension that watches it locks too.
/// Never in `storage.local`, never readable by content scripts.

export type Stored = { key: string } | { iv: string; data: string };

const item = storage.defineItem<Stored | null>('session:unlocked', {
	fallback: null,
});

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) =>
	Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/// Plain in `storage.session` where content scripts are kept out of it
/// (Chrome: access level TRUSTED_CONTEXTS, set by the background), else
/// (Firefox has no access levels) sealed with `wrap` (AES-GCM).
export async function seal(
	key: Uint8Array,
	wrap: CryptoKey | null
): Promise<Stored> {
	if (!wrap) return { key: toB64(key) };
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const data = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv },
		wrap,
		key as Uint8Array<ArrayBuffer>
	);
	return { iv: toB64(iv), data: toB64(new Uint8Array(data)) };
}

export async function open(
	stored: Stored,
	wrap: CryptoKey | null
): Promise<Uint8Array> {
	if ('key' in stored) {
		if (wrap) throw new Error('UNSEALED');
		return fromB64(stored.key);
	}
	if (!wrap) throw new Error('SEALED');
	return new Uint8Array(
		await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: fromB64(stored.iv) },
			wrap,
			fromB64(stored.data)
		)
	);
}

// The wrapping key of browsers without storage access levels: created once,
// not extractable, in the extension's IndexedDB, which content scripts
// (running with the page's origin) cannot open. Created when first needed:
// `runtime.onStartup` does not fire on install or update.
async function wrappingKey(): Promise<CryptoKey | null> {
	if ('setAccessLevel' in browser.storage.session) return null;
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open('wirevault', 1);
		request.onupgradeneeded = () =>
			request.result.createObjectStore('keys');
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error('INDEXEDDB'));
	});
	const run = <T>(
		mode: IDBTransactionMode,
		op: (s: IDBObjectStore) => IDBRequest
	) =>
		new Promise<T>((resolve, reject) => {
			const request = op(
				db.transaction('keys', mode).objectStore('keys')
			);
			request.onsuccess = () => resolve(request.result as T);
			request.onerror = () =>
				reject(request.error ?? new Error('INDEXEDDB'));
		});
	try {
		const found = await run<CryptoKey | undefined>('readonly', (s) =>
			s.get('session')
		);
		if (found) return found;
		const key = await crypto.subtle.generateKey(
			{ name: 'AES-GCM', length: 256 },
			false,
			['encrypt', 'decrypt']
		);
		// `add`, not `put`: if the popup and the background race, both use
		// the key that was stored first.
		await run('readwrite', (s) => s.add(key, 'session')).catch(() => {});
		return await run<CryptoKey>('readonly', (s) => s.get('session'));
	} finally {
		db.close();
	}
}

/// A secret for `storage.session`, protected like the account key (the
/// generated password, utils/generator.ts too).
export const sealSecret = async (secret: Uint8Array) =>
	seal(secret, await wrappingKey());
export const openSecret = async (stored: Stored) =>
	open(stored, await wrappingKey());

export async function saveKey(key: Uint8Array) {
	await item.setValue(await sealSecret(key));
}

/// The account key, or null while locked.
export async function loadKey(): Promise<Uint8Array | null> {
	const stored = await item.getValue();
	return stored && openSecret(stored);
}

export const clearKey = () => item.removeValue();

/// Whether there is an unlocked state, without opening it.
export const isUnlocked = async () => !!(await item.getValue());

/// Calls `locked` when the state goes away (lock in any context) and
/// `unlocked` when it comes.
export const watchKey = (change: (unlocked: boolean) => void) =>
	item.watch((value) => change(!!value));
