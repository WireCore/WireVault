// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import {
	acceptConnect,
	hostPattern,
	relayConnect,
	serverOrigin,
} from '../utils/connect';

const SERVER = window.location.origin;
const message = {
	type: 'wirevault:connect',
	token: 'tok.sig',
	sessionId: 's1',
	userId: 'u1',
	server: SERVER,
	name: 'Ann Example',
	email: 'ann@example.test',
};

const event = (data: unknown, origin: string, source: unknown) =>
	new MessageEvent('message', {
		data,
		origin,
		source: source as Window | null,
	});

afterEach(() => vi.restoreAllMocks());

test('the content script drops messages of other origins and other windows', async () => {
	const send = vi.fn(async () => true);
	const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
	relayConnect(event(message, 'https://evil.test', window), send);
	relayConnect(event(message, SERVER, null), send);
	// A frame's window is not this window, even on the same origin.
	const frame = document.createElement('iframe');
	document.body.append(frame);
	relayConnect(event(message, SERVER, frame.contentWindow), send);
	relayConnect(event({ ...message, type: 'other' }, SERVER, window), send);
	relayConnect(event('wirevault:connect', SERVER, window), send);
	await Promise.resolve();
	expect(send).not.toHaveBeenCalled();
	expect(posted).not.toHaveBeenCalled();
	frame.remove();
});

test('the content script relays the page message and answers only to its own origin', async () => {
	const send = vi.fn(async () => true);
	const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
	relayConnect(event({ ...message, extra: 'x' }, SERVER, window), send);
	await vi.waitFor(() => expect(posted).toHaveBeenCalled());
	expect(send).toHaveBeenCalledWith(message);
	expect(posted).toHaveBeenCalledWith(
		{ type: 'wirevault:connected' },
		SERVER
	);
});

test('the content script relays the hello and answers ready only to its own origin', async () => {
	const send = vi.fn(async () => true);
	const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
	relayConnect(
		event({ type: 'wirevault:hello', token: 'x' }, SERVER, window),
		send
	);
	await vi.waitFor(() => expect(posted).toHaveBeenCalled());
	expect(send).toHaveBeenCalledWith({ type: 'wirevault:hello' });
	expect(posted).toHaveBeenCalledWith({ type: 'wirevault:ready' }, SERVER);

	// The same pre-filter as for the token.
	send.mockClear();
	relayConnect(
		event({ type: 'wirevault:hello' }, 'https://evil.test', window),
		send
	);
	relayConnect(event({ type: 'wirevault:hello' }, SERVER, null), send);
	relayConnect(event({ type: 'wirevault:ready' }, SERVER, window), send);
	await Promise.resolve();
	expect(send).not.toHaveBeenCalled();
});

test('the content script stays silent when the background refuses', async () => {
	const send = vi.fn(async () => false);
	const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
	relayConnect(event(message, SERVER, window), send);
	await vi.waitFor(() => expect(send).toHaveBeenCalled());
	await Promise.resolve();
	expect(posted).not.toHaveBeenCalled();
});

test('the background accepts only the exact server origin, from the sender and the message', () => {
	const server = 'https://vault.example';
	const ok = { ...message, server };
	expect(acceptConnect(ok, server, server)).toEqual({
		token: 'tok.sig',
		sessionId: 's1',
		userId: 'u1',
		name: 'Ann Example',
		email: 'ann@example.test',
	});
	// The account's name and e-mail only as text; an older server sends
	// none.
	expect(
		acceptConnect({ ...ok, name: { html: 1 }, email: 5 }, server, server)
	).toEqual({ token: 'tok.sig', sessionId: 's1', userId: 'u1' });
	expect(
		acceptConnect(
			{ ...ok, name: undefined, email: undefined },
			server,
			server
		)
	).toEqual({
		token: 'tok.sig',
		sessionId: 's1',
		userId: 'u1',
	});
	// The match pattern ignores the port; this check does not.
	expect(acceptConnect(ok, 'https://vault.example:8443', server)).toBeNull();
	expect(acceptConnect(ok, 'http://vault.example', server)).toBeNull();
	expect(acceptConnect(ok, 'https://evil.vault.example', server)).toBeNull();
	expect(acceptConnect(ok, undefined, server)).toBeNull();
	expect(acceptConnect(ok, server, null)).toBeNull();
	expect(
		acceptConnect(
			{ ...ok, server: 'https://other.example' },
			server,
			server
		)
	).toBeNull();
	expect(acceptConnect({ ...ok, type: 'x' }, server, server)).toBeNull();
	expect(acceptConnect({ ...ok, token: '' }, server, server)).toBeNull();
	expect(acceptConnect({ ...ok, sessionId: 5 }, server, server)).toBeNull();
	expect(acceptConnect({ ...ok, userId: '' }, server, server)).toBeNull();
	expect(acceptConnect(null, server, server)).toBeNull();
});

test('server address: https, or http on this machine only; the origin alone', () => {
	expect(serverOrigin('https://vault.example/some/path?x')).toBe(
		'https://vault.example'
	);
	expect(serverOrigin(' vault.example:8443 ')).toBe(
		'https://vault.example:8443'
	);
	expect(serverOrigin('http://localhost:8080/')).toBe(
		'http://localhost:8080'
	);
	expect(serverOrigin('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
	expect(serverOrigin('http://vault.example')).toBeNull();
	expect(serverOrigin('ftp://vault.example')).toBeNull();
	expect(serverOrigin('https://user:pw@vault.example')).toBeNull();
	expect(serverOrigin('')).toBeNull();
	expect(serverOrigin('not a url')).toBeNull();
});

test('the match pattern is the host without the port', () => {
	expect(hostPattern('http://localhost:8080')).toBe('http://localhost/*');
	expect(hostPattern('https://vault.example')).toBe(
		'https://vault.example/*'
	);
});
