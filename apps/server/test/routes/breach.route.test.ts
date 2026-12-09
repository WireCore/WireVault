import { beforeEach, expect, test, vi } from 'vitest';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

import { call } from '../helpers/app';
import { loginAs, logout } from '../helpers/auth';

beforeEach(() => {
	loginAs();
	fetchMock.mockReset();
	vi.stubGlobal('fetch', fetchMock);
});

// The cache lives for the whole file, so each test uses its own prefix.
test('online: forwards the prefix upper-cased with Add-Padding and returns the body', async () => {
	fetchMock.mockResolvedValue(
		new Response('0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n', {
			status: 200,
		})
	);
	const r = await call('GET', '/api/v1/breach/range/5baa6');
	expect(r.statusCode).toBe(200);
	expect(r.headers['content-type']).toMatch(/^text\/plain/);
	expect(r.headers['cache-control']).toBe('private, max-age=86400');
	expect(r.body).toBe('0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n');
	expect(fetchMock).toHaveBeenCalledWith(
		'https://api.pwnedpasswords.com/range/5BAA6',
		expect.objectContaining({
			headers: expect.objectContaining({ 'Add-Padding': 'true' }),
		})
	);
});

test('online: a second request for the same prefix is served from the cache', async () => {
	fetchMock.mockResolvedValue(
		new Response('00D4F6E8FA6EECAD2A3AA415EEC418D38EC:2\r\n', {
			status: 200,
		})
	);
	await call('GET', '/api/v1/breach/range/AAAAA');
	const r = await call('GET', '/api/v1/breach/range/aaaaa');
	expect(r.body).toBe('00D4F6E8FA6EECAD2A3AA415EEC418D38EC:2\r\n');
	expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('rejects prefixes that are not 5 hex characters', async () => {
	for (const p of ['5BAA', '5BAA6F', 'ZZZZZ', '..%2F']) {
		expect(
			(await call('GET', `/api/v1/breach/range/${p}`)).statusCode
		).toBe(400);
	}
	expect(fetchMock).not.toHaveBeenCalled();
});

test('upstream error answers 502 B-UP, never an empty list', async () => {
	fetchMock.mockResolvedValue(new Response('', { status: 503 }));
	const r = await call('GET', '/api/v1/breach/range/BBBBB');
	expect(r.statusCode).toBe(502);
	expect(r.json().code).toBe('B-UP');
});

test('upstream timeout answers 502 B-UP', async () => {
	// A plain function: a vi.fn() that rejects makes vitest report the spy's own
	// derived promise as an unhandled rejection.
	vi.stubGlobal('fetch', () =>
		Promise.reject(new DOMException('timeout', 'TimeoutError'))
	);
	const r = await call('GET', '/api/v1/breach/range/CCCCC');
	expect(r.statusCode).toBe(502);
	expect(r.json().code).toBe('B-UP');
});

test('online: an empty 200 answers 502 B-UP and is not cached', async () => {
	fetchMock.mockResolvedValue(new Response('', { status: 200 }));
	const r = await call('GET', '/api/v1/breach/range/DDDDD');
	expect(r.statusCode).toBe(502);
	expect(r.json().code).toBe('B-UP');
	fetchMock.mockResolvedValue(new Response('', { status: 200 }));
	await call('GET', '/api/v1/breach/range/DDDDD');
	expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('online: an HTML 200 answers 502 B-UP', async () => {
	fetchMock.mockResolvedValue(
		new Response('<html>captive portal</html>', { status: 200 })
	);
	const r = await call('GET', '/api/v1/breach/range/EEEEE');
	expect(r.statusCode).toBe(502);
	expect(r.json().code).toBe('B-UP');
});

test('breach range without session → 401 A-NA', async () => {
	logout();
	const r = await call('GET', '/api/v1/breach/range/FFFF0');
	expect(r.statusCode).toBe(401);
	expect(r.json().code).toBe('A-NA');
	expect(fetchMock).not.toHaveBeenCalled();
});

test('rate limit counts per user, not per IP', async () => {
	fetchMock.mockResolvedValue(
		new Response('00D4F6E8FA6EECAD2A3AA415EEC418D38EC:2\r\n', {
			status: 200,
		})
	);
	const get = () =>
		call('GET', '/api/v1/breach/range/FFFF1', {
			remoteAddress: '10.0.0.9',
		});
	loginAs('rl-user-1');
	for (let i = 0; i < 600; i++) expect((await get()).statusCode).toBe(200);
	expect((await get()).statusCode).toBe(429);
	loginAs('rl-user-2');
	expect((await get()).statusCode).toBe(200);
});
