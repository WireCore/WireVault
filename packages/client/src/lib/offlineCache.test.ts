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
const { cachedFetch, isOffline, drop, settled } = createOfflineCache(cache);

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
	await settled();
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
	await settled();
	await cachedFetch(SYNC);
	await settled();
	expect(fetchMock).toHaveBeenCalledOnce();

	await cachedFetch('http://localhost:8080/api/v1/key-requests/r1', {
		method: 'POST',
	});
	await cachedFetch(SYNC);
	await settled();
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
	await settled();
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
	await settled();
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
	await settled();
	expect(await cache.getValue()).toBeNull();
	// The next session's calls keep it again.
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ items: [] }))
	);
	await cachedFetch(SYNC);
	await settled();
	expect(await cache.getValue()).not.toBeNull();
});

test('drop (a disconnect) removes the copy, and a sync still on its way does not write it back', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ items: [] }))
	);
	await cachedFetch(KEYS);
	await settled();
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
	await settled();
	expect(await cache.getValue()).toBeNull();
});

test("cache: 'no-store' asks the server even within 30 s; offline the copy answers", async () => {
	const fetchMock = vi.fn(async () => Response.json({ n: 1 }));
	vi.stubGlobal('fetch', fetchMock);
	await cachedFetch(KEYS);
	await settled();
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

// A store whose writes wait until `release()`.
const slowStore = () => {
	let release = () => {};
	const gate = new Promise<void>((done) => (release = done));
	return { release, gate };
};

test('a read answers before its copy is written', async () => {
	const { release, gate } = slowStore();
	const store = {
		...cache,
		setValue: (v: Kept) => gate.then(() => cache.setValue(v)),
	};
	const slow = createOfflineCache(store);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ n: 1 }))
	);
	expect(await body(await slow.cachedFetch(SYNC))).toEqual({ n: 1 });
	expect(kept).toBeNull();
	release();
	await slow.settled();
	expect(kept?.['/api/v1/sync']?.body).toBe('{"n":1}');
});

test('copies are written in the order of their answers', async () => {
	let n = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ n: ++n }))
	);
	await cachedFetch(SYNC, { cache: 'no-store' });
	await cachedFetch(SYNC, { cache: 'no-store' });
	await settled();
	expect(kept?.['/api/v1/sync']?.body).toBe('{"n":2}');
});

test('a write after an ended session writes nothing', async () => {
	const { release, gate } = slowStore();
	const store = {
		...cache,
		setValue: (v: Kept) => gate.then(() => cache.setValue(v)),
	};
	const slow = createOfflineCache(store);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ n: 1 }))
	);
	// A first write holds the chain; the second waits behind it.
	await slow.cachedFetch(SYNC);
	await slow.cachedFetch(KEYS);
	await slow.drop();
	release();
	await slow.settled();
	expect(kept).toBeNull();
	// A 401 ends the session the same way.
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ n: 1 }))
	);
	const second = createOfflineCache(store);
	await second.cachedFetch(SYNC);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({}, { status: 401 }))
	);
	await second.cachedFetch(KEYS);
	await second.settled();
	expect(kept).toBeNull();
});

test('a write marks the copy stale before the next read', async () => {
	const { release, gate } = slowStore();
	const fetchMock = vi.fn(async () => Response.json({ n: 1 }));
	vi.stubGlobal('fetch', fetchMock);
	await cachedFetch(SYNC);
	await settled();
	let hold = false;
	const store = {
		...cache,
		setValue: (v: Kept) =>
			(hold ? gate : Promise.resolve()).then(() => cache.setValue(v)),
	};
	const slow = createOfflineCache(store);
	hold = true;
	// The GET's copy write waits; the POST's stale mark queues behind it.
	void slow.cachedFetch(SYNC, { cache: 'no-store' });
	await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
	const post = slow.cachedFetch(
		'http://localhost:8080/api/v1/key-requests/r1',
		{
			method: 'POST',
		}
	);
	release();
	await post;
	hold = false;
	await slow.cachedFetch(SYNC);
	expect(fetchMock).toHaveBeenCalledTimes(4);
});

test('a failing write is no unhandled rejection and does not block later writes', async () => {
	let fail = true;
	const store = {
		...cache,
		setValue: async (v: Kept) => {
			if (fail) throw new Error('disk full');
			await cache.setValue(v);
		},
	};
	const flaky = createOfflineCache(store);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ n: 1 }))
	);
	await flaky.cachedFetch(SYNC);
	await flaky.settled();
	expect(kept).toBeNull();
	fail = false;
	await flaky.cachedFetch(SYNC);
	await flaky.settled();
	expect(kept?.['/api/v1/sync']).toBeDefined();
});
