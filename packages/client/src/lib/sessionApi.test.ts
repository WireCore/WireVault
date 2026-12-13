import { expect, test, vi } from 'vitest';
import {
	DESKTOP_AGENT as SERVER_DESKTOP,
	EXTENSION_AGENT as SERVER_AGENT,
} from '../../../../apps/server/src/lib/clientSession';
import {
	DESKTOP_AGENT,
	EXTENSION_AGENT,
	createDesktopCode,
	exchangeDesktopCode,
	isDesktopAgent,
	isExtensionAgent,
} from './sessionApi';

test('the extension agent is the one the server gives extension sessions', () => {
	expect(EXTENSION_AGENT).toBe(SERVER_AGENT);
	expect(isExtensionAgent(`${SERVER_AGENT}; Mozilla/5.0`)).toBe(true);
	expect(isExtensionAgent('Mozilla/5.0')).toBe(false);
	expect(isExtensionAgent(null)).toBe(false);
});

test('the desktop agent is the one the server gives desktop sessions', () => {
	expect(DESKTOP_AGENT).toBe(SERVER_DESKTOP);
	expect(isDesktopAgent(`${SERVER_DESKTOP}; WireVault/0.1`)).toBe(true);
	expect(isDesktopAgent(`${SERVER_AGENT}; Mozilla/5.0`)).toBe(false);
	expect(isDesktopAgent(null)).toBe(false);
});

test('createDesktopCode posts the challenge and returns the code', async () => {
	const fetchMock = vi.fn(() =>
		Promise.resolve(
			new Response(JSON.stringify({ code: 'c0de' }), { status: 201 })
		)
	);
	vi.stubGlobal('fetch', fetchMock);
	expect(await createDesktopCode('ch')).toBe('c0de');
	const [url, init] = fetchMock.mock.calls[0] as unknown as [
		string,
		RequestInit,
	];
	expect(url).toContain('/api/v1/desktop/codes');
	expect(init.method).toBe('POST');
	expect(JSON.parse(init.body as string)).toEqual({ challenge: 'ch' });
});

test('exchangeDesktopCode posts code and verifier and returns the session', async () => {
	const created = { token: 't.sig', sessionId: 's1', userId: 'u1' };
	const fetchMock = vi.fn(() =>
		Promise.resolve(new Response(JSON.stringify(created), { status: 201 }))
	);
	vi.stubGlobal('fetch', fetchMock);
	expect(await exchangeDesktopCode('c0de', 'v3rifier')).toEqual(created);
	const [url, init] = fetchMock.mock.calls[0] as unknown as [
		string,
		RequestInit,
	];
	expect(url).toContain('/api/v1/desktop/sessions');
	expect(init.method).toBe('POST');
	expect(JSON.parse(init.body as string)).toEqual({
		code: 'c0de',
		verifier: 'v3rifier',
	});
});
