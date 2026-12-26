import { expect, test, vi } from 'vitest';
import { createClient } from '../index';
import { createOfflineCache, type Kept } from './offlineCache';
import type { PendingEntry } from './pendingQueue';
import { keyValueKeys, kvItem, setKeyValueStore } from './storage';
import { createCryptoApi } from '../crypto/cryptoApi';

const map = new Map<string, Uint8Array | string>();
setKeyValueStore({
	get: async (k) => map.get(k),
	set: async (k, v) => void map.set(k, v),
	delete: async (k) => void map.delete(k),
	keys: async (p) => [...map.keys()].filter((k) => k.startsWith(p)),
});

test('offline copy survives a restart over the same store', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ items: ['x'] }))
	);
	const url = 'http://localhost:8080/api/v1/sync';
	const first = createOfflineCache(kvItem<Kept>('offline'));
	await first.cachedFetch(url);
	await first.settled();
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			throw new TypeError('down');
		})
	);
	vi.useFakeTimers({ now: Date.now() + 31_000 });
	const restarted = createOfflineCache(kvItem<Kept>('offline'));
	expect(await (await restarted.cachedFetch(url)).json()).toEqual({
		items: ['x'],
	});
	expect(restarted.isOffline()).toBe(true);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

test('pending queue survives a restart; keys lists by prefix', async () => {
	const entry: PendingEntry = {
		id: '1',
		kind: 'trash',
		itemId: 'i',
		vaultId: 'v',
		revision: 2,
	};
	await kvItem<PendingEntry[]>('pending:u1').setValue([entry]);
	await kvItem<PendingEntry[]>('other').setValue([]);
	expect(await kvItem<PendingEntry[]>('pending:u1').getValue()).toEqual([
		entry,
	]);
	expect(await keyValueKeys('pending:')).toEqual(['pending:u1']);
	await kvItem('pending:u1').removeValue();
	expect(await kvItem('pending:u1').getValue()).toBeNull();
});

test('bytes values read back as JSON text', async () => {
	map.set('b', new TextEncoder().encode('{"a":1}'));
	expect(await kvItem('b').getValue()).toEqual({ a: 1 });
});

test('biometric methods send the native requests', async () => {
	const call = vi.fn(async () => 'ok');
	const api = createCryptoApi(call as never);
	const secret = new Uint8Array(32);
	await api.sealBiometric(3, secret, 'https://o', 'u');
	await api.openBiometric('wv1.x', secret, 'https://o', 'u', secret);
	expect(call).toHaveBeenNthCalledWith(1, {
		type: 'sealBiometric',
		args: [3, secret, 'https://o', 'u'],
	});
	expect(call).toHaveBeenNthCalledWith(2, {
		type: 'openBiometric',
		args: ['wv1.x', secret, 'https://o', 'u', secret],
	});
});

test('corrupt JSON reads as absent', async () => {
	map.set('bad', '{nope');
	expect(await kvItem('bad').getValue()).toBeNull();
});

test('createClient({ keyValueStore }) feeds the offline cache; a new client over the same store restarts with the copy', async () => {
	const mem = new Map<string, string | Uint8Array>();
	const kv = {
		get: async (k: string) => mem.get(k),
		set: async (k: string, v: string | Uint8Array) => void mem.set(k, v),
		delete: async (k: string) => void mem.delete(k),
		keys: async (p: string) =>
			[...mem.keys()].filter((k) => k.startsWith(p)),
	};
	const config = {
		baseUrl: 'http://localhost:8080',
		auth: {} as never,
		onUnauthenticated: () => {},
		authClient: {} as never,
		translate: (k: string) => k,
		createCryptoBackend: (() => {}) as never,
		keyValueStore: kv,
	};
	const url = 'http://localhost:8080/api/v1/sync';
	createClient(config);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ items: ['y'] }))
	);
	const first = createOfflineCache(kvItem<Kept>('offline'));
	await first.cachedFetch(url);
	await first.settled();
	expect(await keyValueKeys('off')).toEqual(['offline']);
	// Restart: a new client, the same store.
	createClient(config);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			throw new TypeError('down');
		})
	);
	vi.useFakeTimers({ now: Date.now() + 31_000 });
	const cache = createOfflineCache(kvItem<Kept>('offline'));
	expect(await (await cache.cachedFetch(url)).json()).toEqual({
		items: ['y'],
	});
	expect(cache.isOffline()).toBe(true);
	vi.useRealTimers();
	vi.unstubAllGlobals();
	createClient({ ...config, keyValueStore: undefined });
});
