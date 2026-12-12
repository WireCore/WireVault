import { expect, test, vi } from 'vitest';
import { ApiError } from './errors';
import {
	apiFetch,
	setFetch,
	setTransport,
	setUnauthenticatedHandler,
} from './http';

const reply = (body: unknown, status: number) =>
	Promise.resolve(new Response(JSON.stringify(body), { status }));

test('apiFetch sends If-Match as quoted revision and maps 409 to ApiError with body.current', async () => {
	const fetchMock = vi.fn(() =>
		reply({ code: 'S-CF', current: { revision: 7 } }, 409)
	);
	vi.stubGlobal('fetch', fetchMock);
	const error = (await apiFetch('/api/v1/items/x', {
		method: 'PUT',
		ifMatch: 3,
		body: { a: 1 },
	}).catch((e: unknown) => e)) as ApiError;
	expect(error).toBeInstanceOf(ApiError);
	expect(error).toMatchObject({ status: 409, code: 'S-CF' });
	expect((error.body as { current: unknown }).current).toEqual({
		revision: 7,
	});
	const [, init] = fetchMock.mock.calls[0] as unknown as [
		string,
		RequestInit,
	];
	expect(init.headers).toMatchObject({
		'if-match': '"3"',
		'content-type': 'application/json',
	});
	expect(init.body).toBe('{"a":1}');
});

test('any 401 calls the unauthenticated handler once and rejects', async () => {
	const handler = vi.fn();
	setUnauthenticatedHandler(handler);
	vi.stubGlobal(
		'fetch',
		vi.fn(() => reply({ code: 'A-UN' }, 401))
	);
	await expect(apiFetch('/api/v1/sync')).rejects.toMatchObject({
		status: 401,
	});
	expect(handler).toHaveBeenCalledOnce();
	setUnauthenticatedHandler(() => {});
});

test('an answer without a body resolves to undefined', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))
	);
	expect(await apiFetch('/x', { method: 'DELETE' })).toBeUndefined();
});

test('a 429 carries the seconds of Retry-After', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				new Response(JSON.stringify({ code: 'RL' }), {
					status: 429,
					headers: { 'retry-after': '7' },
				})
			)
		)
	);
	await expect(apiFetch('/api/v1/sync')).rejects.toMatchObject({
		code: 'RL',
		status: 429,
		retryAfter: 7,
	});
});

test('bearer: the token goes into Authorization, the path after the base URL', async () => {
	let token: string | null = 'tok.sig';
	setTransport('https://vault.example', {
		kind: 'bearer',
		token: () => token,
	});
	const fetchMock = vi.fn(() =>
		Promise.resolve(new Response(null, { status: 204 }))
	);
	vi.stubGlobal('fetch', fetchMock);
	try {
		await apiFetch('/api/v1/sessions/s1', { method: 'DELETE' });
		token = null;
		await apiFetch('/api/v1/sync');
	} finally {
		setTransport('', { kind: 'cookie' });
	}
	const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
	expect(calls[0][0]).toBe('https://vault.example/api/v1/sessions/s1');
	expect(calls[0][1].headers).toEqual({ authorization: 'Bearer tok.sig' });
	// No token (not connected): no header at all.
	expect(calls[1][0]).toBe('https://vault.example/api/v1/sync');
	expect(calls[1][1].headers).toEqual({});
});

test('cookie: same origin, no Authorization header', async () => {
	const fetchMock = vi.fn(() =>
		Promise.resolve(new Response(null, { status: 204 }))
	);
	vi.stubGlobal('fetch', fetchMock);
	await apiFetch('/api/v1/sync');
	const [url, init] = fetchMock.mock.calls[0] as unknown as [
		string,
		RequestInit,
	];
	expect(url).toBe('/api/v1/sync');
	expect(init.headers).toEqual({});
});

test('a host fetch (the offline cache of the extension) takes every API call', async () => {
	const host = vi.fn(() => reply({ ok: 1 }, 200));
	const global = vi.fn(() => reply({}, 500));
	vi.stubGlobal('fetch', global);
	setFetch(host);
	try {
		expect(await apiFetch('/api/v1/sync')).toEqual({ ok: 1 });
	} finally {
		setFetch(undefined);
	}
	expect(host).toHaveBeenCalledOnce();
	expect(global).not.toHaveBeenCalled();
});
