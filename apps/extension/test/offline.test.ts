import { beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { cache, cachedFetch, settled } from '../utils/offline';
import { resetIdb } from './idbMemory';

vi.mock('../utils/idb', () => import('./idbMemory'));

// The copy's behaviour: packages/client/src/lib/offlineCache.test.ts.

beforeEach(() => {
	fakeBrowser.reset();
	resetIdb();
	vi.unstubAllGlobals();
});

test("the copy is kept in the extension's IndexedDB, not where content scripts can read it", async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ items: ['wv1.sealed'] }))
	);
	await cachedFetch('http://localhost:8080/api/v1/sync');
	await settled();
	expect((await cache.getValue())?.['/api/v1/sync']?.body).toBe(
		'{"items":["wv1.sealed"]}'
	);
	expect(await fakeBrowser.storage.local.get(null)).toEqual({});
});
