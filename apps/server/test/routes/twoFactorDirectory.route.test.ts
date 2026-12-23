import { beforeEach, expect, test, vi } from 'vitest';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

import { call } from '../helpers/app';
import { loginAs, logout } from '../helpers/auth';
import {
	refreshDirectory,
	scheduleDirectory,
} from '../../src/services/TwoFactorDirectoryService';

// Shape of https://api.2fa.directory/v3/totp.json, cut down.
const FIXTURE = JSON.stringify([
	['GitHub', { domain: 'github.com', tfa: ['totp', 'u2f'] }],
	[
		'Example',
		{
			domain: 'Example.com',
			'additional-domains': ['example.org'],
			tfa: ['totp'],
		},
	],
	['Broken', 'nope'],
]);

const log = vi.fn();
beforeEach(() => {
	fetchMock.mockReset();
	log.mockReset();
	loginAs();
});

const load = (body: string | Error, init?: ResponseInit) => {
	if (body instanceof Error) fetchMock.mockRejectedValue(body);
	else fetchMock.mockResolvedValue(new Response(body, init));
	return refreshDirectory(log);
};

test('serves the domains, lower-cased and sorted, with cache headers', async () => {
	await load(FIXTURE);
	expect(fetchMock.mock.calls[0][0]).toBe(
		'https://api.2fa.directory/v3/totp.json'
	);
	const r = await call('GET', '/api/v1/twofactor-directory');
	expect(r.statusCode).toBe(200);
	expect(r.json()).toEqual({
		domains: ['example.com', 'example.org', 'github.com'],
	});
	expect(r.headers['cache-control']).toBe('private, max-age=86400');
	const again = await call('GET', '/api/v1/twofactor-directory', {
		headers: { 'if-none-match': r.headers.etag as string },
	});
	expect(again.statusCode).toBe(304);
});

test('without a session → 401 A-NA', async () => {
	logout();
	const r = await call('GET', '/api/v1/twofactor-directory');
	expect([r.statusCode, r.json().code]).toEqual([401, 'A-NA']);
});

test.each([
	['invalid JSON', () => load('{not json')],
	['not an array', () => load('{"a":1}')],
	['network error', () => load(new Error('offline'))],
	['HTTP error', () => load('x', { status: 503 })],
	[
		'timeout',
		() => load(Object.assign(new Error('t'), { name: 'TimeoutError' })),
	],
	[
		'oversize by header',
		() => load(FIXTURE, { headers: { 'content-length': '6000000' } }),
	],
	['oversize by stream', () => load('x'.repeat(5 * 1024 * 1024 + 1))],
])('%s keeps the last good copy and logs once', async (_name, fail) => {
	await load(FIXTURE);
	await fail();
	await fail();
	expect(log).toHaveBeenCalledTimes(1);
	const r = await call('GET', '/api/v1/twofactor-directory');
	expect(r.json().domains).toHaveLength(3);
});

test('fetch is made with a timeout signal and redirects as errors', async () => {
	await load(FIXTURE);
	const init = fetchMock.mock.calls[0][1] as RequestInit;
	expect(init.signal).toBeInstanceOf(AbortSignal);
	expect(init.redirect).toBe('error');
});

test('the timeout signal aborts the fetch and keeps the list', async () => {
	await load(FIXTURE);
	const timeout = new AbortController();
	const spy = vi
		.spyOn(AbortSignal, 'timeout')
		.mockReturnValue(timeout.signal);
	fetchMock.mockImplementation(
		(_url: string, init: RequestInit) =>
			new Promise((_resolve, reject) =>
				init.signal!.addEventListener('abort', () =>
					reject(new Error('aborted'))
				)
			)
	);
	const done = refreshDirectory(log);
	expect(spy).toHaveBeenCalledWith(10_000);
	timeout.abort();
	expect(await done).toBe(false);
	spy.mockRestore();
	expect(
		(await call('GET', '/api/v1/twofactor-directory')).json().domains
	).toHaveLength(3);
});

test('concurrent refreshes share one fetch', async () => {
	fetchMock.mockImplementation(async () => new Response(FIXTURE));
	await Promise.all([refreshDirectory(log), refreshDirectory(log)]);
	expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('a failed start is retried after 5 and 15 minutes, then daily after success', async () => {
	vi.useFakeTimers();
	fetchMock.mockRejectedValueOnce(new Error('network down'));
	fetchMock.mockRejectedValueOnce(new Error('network down'));
	fetchMock.mockImplementation(async () => new Response(FIXTURE));
	scheduleDirectory(log);
	await vi.advanceTimersByTimeAsync(0);
	expect(fetchMock).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(5 * 60_000);
	expect(fetchMock).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(15 * 60_000);
	expect(fetchMock).toHaveBeenCalledTimes(3);
	await vi.advanceTimersByTimeAsync(23 * 3_600_000);
	expect(fetchMock).toHaveBeenCalledTimes(3);
	await vi.advanceTimersByTimeAsync(3_600_000);
	expect(fetchMock).toHaveBeenCalledTimes(4);
	vi.useRealTimers();
});
