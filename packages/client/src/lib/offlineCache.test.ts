import { beforeEach, expect, test, vi } from 'vitest';
import { createOfflineCache, unreachable, type Kept } from './offlineCache';

// The host's store (the extension's and the app's IndexedDB) in memory.
let kept: Kept | null = null;
const cache = {
	getValue: async () => kept,
	setValue: async (value: Kept) => void (kept = structuredClone(value)),
	removeValue: async () => void (kept = null),
};
const resetIdb = () => (kept = null);
const { cachedFetch, isOffline, drop } = createOfflineCache(cache);

const SYNC = 'http://localhost:8080/api/v1/sync';
const KEYS = 'http://localhost:8080/api/v1/keys/me';
const body = (r: Response) => r.json() as Promise<unknown>;

beforeEach(() => {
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

test('a gateway error (502, 503, 504) counts as offline like a network error', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ items: [] }))
	);
	await cachedFetch(SYNC);
	vi.useFakeTimers({ now: Date.now() + 31_000 });
	for (const status of [502, 503, 504]) {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('Bad Gateway', { status }))
		);
		expect(await body(await cachedFetch(SYNC))).toEqual({ items: [] });
		expect(isOffline()).toBe(true);
	}
	// Nothing kept: the answer goes to the caller.
	expect((await cachedFetch(KEYS)).status).toBe(504);
	// Any other error is the server's answer.
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ code: 'X' }, { status: 500 }))
	);
	expect((await cachedFetch(SYNC)).status).toBe(500);
	expect(isOffline()).toBe(false);
});

test('a 401 (the session ended) drops the offline copy', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ items: [] }))
	);
	await cachedFetch(SYNC);
	vi.useFakeTimers({ now: Date.now() + 31_000 });
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ code: 'A-NA' }, { status: 401 }))
	);
	expect((await cachedFetch(KEYS)).status).toBe(401);
	expect(await cache.getValue()).toBeNull();
});

test('after a 401 no answer still on its way writes the copy again; a call after it does', async () => {
	let late: (answer: Response) => void = () => {};
	vi.stubGlobal(
		'fetch',
		vi.fn(
			(input: string, init?: RequestInit) =>
				new Promise<Response>((done) => {
					if (input === SYNC && init?.method === undefined)
						late = done;
					else if (input === KEYS)
						done(Response.json({ code: 'A-NA' }, { status: 401 }));
					else done(Response.json({}));
				})
		)
	);
	const sync = cachedFetch(SYNC);
	await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
	expect((await cachedFetch(KEYS)).status).toBe(401);
	late(Response.json({ items: ['wv1.old-session'] }));
	await sync;
	expect(await cache.getValue()).toBeNull();
	// The next session's calls keep it again.
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ items: [] }))
	);
	await cachedFetch(SYNC);
	expect(await cache.getValue()).not.toBeNull();
});

test('drop (a disconnect) removes the copy, and a sync still on its way does not write it back', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ items: [] }))
	);
	await cachedFetch(KEYS);
	let late: (answer: Response) => void = () => {};
	vi.stubGlobal(
		'fetch',
		vi.fn(() => new Promise<Response>((done) => (late = done)))
	);
	const sync = cachedFetch(SYNC);
	await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
	await drop();
	expect(await cache.getValue()).toBeNull();
	late(Response.json({ items: ['wv1.old-session'] }));
	await sync;
	expect(await cache.getValue()).toBeNull();
});

test("cache: 'no-store' asks the server even within 30 s; offline the copy answers", async () => {
	const fetchMock = vi.fn(async () => Response.json({ n: 1 }));
	vi.stubGlobal('fetch', fetchMock);
	await cachedFetch(KEYS);
	await cachedFetch(KEYS, { cache: 'no-store' });
	expect(fetchMock).toHaveBeenCalledTimes(2);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			throw new TypeError('Failed to fetch');
		})
	);
	expect(await body(await cachedFetch(KEYS, { cache: 'no-store' }))).toEqual({
		n: 1,
	});
});

test('a failure wrapped around an unreachable server counts as unreachable', () => {
	expect(unreachable(new Error('x', { cause: new TypeError('fetch') }))).toBe(
		true
	);
	expect(unreachable(new Error('x', { cause: new Error('y') }))).toBe(false);
	expect(unreachable(new Error('x'))).toBe(false);
});
