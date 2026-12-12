import { beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { cache, cachedFetch, isOffline } from '../utils/offline';
import { resetIdb } from './idbMemory';

vi.mock('../utils/idb', () => import('./idbMemory'));

const SYNC = 'http://localhost:8080/api/v1/sync';
const KEYS = 'http://localhost:8080/api/v1/keys/me';
const body = (r: Response) => r.json() as Promise<unknown>;

beforeEach(() => {
	fakeBrowser.reset();
	resetIdb();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

test('sync and keys answers are kept as the server sent them; offline they are read back', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ items: ['wv1.sealed'] }))
	);
	expect(await body(await cachedFetch(SYNC))).toEqual({
		items: ['wv1.sealed'],
	});
	expect(isOffline()).toBe(false);
	expect((await cache.getValue())?.['/api/v1/sync']?.body).toBe(
		'{"items":["wv1.sealed"]}'
	);
	// Not where content scripts can read it.
	expect(await fakeBrowser.storage.local.get(null)).toEqual({});

	vi.useFakeTimers({ now: Date.now() + 31_000 });
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			throw new TypeError('Failed to fetch');
		})
	);
	expect(await body(await cachedFetch(SYNC))).toEqual({
		items: ['wv1.sealed'],
	});
	expect(isOffline()).toBe(true);
	// Nothing kept: the error goes to the caller.
	await expect(cachedFetch(KEYS)).rejects.toThrow('Failed to fetch');
});

test('within 30 s of the last sync the cache answers; a write sends the next read to the server', async () => {
	const fetchMock = vi.fn(async () => Response.json({ n: 1 }));
	vi.stubGlobal('fetch', fetchMock);
	await cachedFetch(SYNC);
	await cachedFetch(SYNC);
	expect(fetchMock).toHaveBeenCalledOnce();

	await cachedFetch('http://localhost:8080/api/v1/key-requests/r1', {
		method: 'POST',
	});
	await cachedFetch(SYNC);
	expect(fetchMock).toHaveBeenCalledTimes(3);
});

test('only good answers of the two reads are kept', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ code: 'K-PR' }, { status: 403 }))
	);
	expect((await cachedFetch(SYNC)).status).toBe(403);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ x: 1 }))
	);
	await cachedFetch('http://localhost:8080/api/v1/orgs/o1/members');
	expect(await cache.getValue()).toBeNull();
});
