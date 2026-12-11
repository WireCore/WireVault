import { beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
	connection,
	disconnect,
	receiveConnect,
	server,
	status,
} from '../utils/session';

const SERVER = 'http://localhost:8080';
const message = {
	type: 'wirevault:connect',
	token: 'tok.sig',
	sessionId: 's1',
	server: SERVER,
};
const sender = (origin: string) =>
	({ origin }) as Browser.runtime.MessageSender;

beforeEach(() => {
	fakeBrowser.reset();
	vi.unstubAllGlobals();
});

test('a token from the server origin is stored with server and session id', async () => {
	await server.setValue(SERVER);
	expect(await receiveConnect(message, sender(SERVER))).toEqual({ ok: true });
	expect(await connection.getValue()).toEqual({
		server: SERVER,
		token: 'tok.sig',
		sessionId: 's1',
	});
});

test('a token from another port, another origin or without a pending connect is dropped', async () => {
	expect(await receiveConnect(message, sender(SERVER))).toEqual({
		ok: false,
	});
	await server.setValue(SERVER);
	expect(
		await receiveConnect(message, sender('http://localhost:5174'))
	).toEqual({ ok: false });
	expect(
		await receiveConnect(
			{ ...message, server: 'http://localhost:5174' },
			sender(SERVER)
		)
	).toEqual({ ok: false });
	expect(await connection.getValue()).toBeNull();
});

test('status: a refused token (401) means the session expired; the server stays for reconnecting', async () => {
	await server.setValue(SERVER);
	await connection.setValue({ server: SERVER, token: 't', sessionId: 's1' });
	const fetchMock = vi.fn(async () =>
		Response.json({ code: 'K-NF' }, { status: 404 })
	);
	vi.stubGlobal('fetch', fetchMock);
	expect(await status()).toEqual({ server: SERVER, state: 'connected' });
	expect(fetchMock).toHaveBeenCalledWith(
		`${SERVER}/api/v1/keys/me`,
		expect.objectContaining({ headers: { authorization: 'Bearer t' } })
	);

	vi.stubGlobal(
		'fetch',
		vi.fn(async () => Response.json({ code: 'A-NA' }, { status: 401 }))
	);
	expect(await status()).toEqual({ server: SERVER, state: 'expired' });
	expect(await connection.getValue()).toBeNull();
	expect(await server.getValue()).toBe(SERVER);
	expect(await status()).toEqual({ server: SERVER, state: 'disconnected' });
});

test('disconnect ends the session at the server with its own token and forgets everything', async () => {
	await server.setValue(SERVER);
	await connection.setValue({ server: SERVER, token: 't', sessionId: 's1' });
	const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
	vi.stubGlobal('fetch', fetchMock);
	await disconnect();
	expect(fetchMock).toHaveBeenCalledWith(
		`${SERVER}/api/v1/sessions/s1`,
		expect.objectContaining({
			method: 'DELETE',
			headers: { authorization: 'Bearer t' },
		})
	);
	expect(await connection.getValue()).toBeNull();
	expect(await server.getValue()).toBeNull();
});

test('disconnect forgets everything also when the server cannot be reached', async () => {
	await server.setValue(SERVER);
	await connection.setValue({ server: SERVER, token: 't', sessionId: 's1' });
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			throw new TypeError('Failed to fetch');
		})
	);
	await disconnect();
	expect(await connection.getValue()).toBeNull();
	expect(await server.getValue()).toBeNull();
});
