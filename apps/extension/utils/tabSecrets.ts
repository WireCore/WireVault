import { storage } from 'wxt/utils/storage';
import { openSecret, sealSecret, type Stored } from './unlocked';

/// Background: one value per tab (or other key) in `storage.session`,
/// sealed like the account key (utils/unlocked.ts): it outlasts the service
/// worker, which the browser stops after about 30 s without events, ends
/// with the browser, and content scripts cannot read it.
export function tabSecrets<T>(prefix: string) {
	const keyOf = (tabId: number | string) =>
		`session:${prefix}:${tabId}` as const;
	return {
		async get(tabId: number | string): Promise<T | null> {
			const stored = await storage.getItem<Stored>(keyOf(tabId));
			if (!stored) return null;
			const json = new TextDecoder().decode(await openSecret(stored));
			return JSON.parse(json) as T;
		},
		async set(tabId: number | string, value: T) {
			const json = new TextEncoder().encode(JSON.stringify(value));
			await storage.setItem(keyOf(tabId), await sealSecret(json));
		},
		remove: (tabId: number | string) => storage.removeItem(keyOf(tabId)),
		async clear() {
			const all = await browser.storage.session.get(null);
			await browser.storage.session.remove(
				Object.keys(all).filter((key) => key.startsWith(`${prefix}:`))
			);
		},
	};
}
