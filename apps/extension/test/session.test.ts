import { beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { setFetch } from '@wirevault/client/lib/http';
import { cache, cachedFetch } from '../utils/offline';
import {
	connect,
	connection,
	disconnect,
	receiveConnect,
	receiveHello,
	server,
	status,
} from '../utils/session';
import { loadKey, saveKey } from '../utils/unlocked';
import { resetIdb } from './idbMemory';

vi.mock('../utils/idb', () => import('./idbMemory'));

const SERVER = 'http://localhost:8080';
const message = {
	type: 'wirevault:connect',
	token: 'tok.sig',
	sessionId: 's1',
	userId: 'u1',
	server: SERVER,
	name: 'Ann Example',
	email: 'ann@example.test',
};
const sender = (origin: string) =>
	({ origin }) as Browser.runtime.MessageSender;

beforeEach(() => {
	fakeBrowser.reset();
	resetIdb();
	vi.unstubAllGlobals();
	// Chrome: the session area is closed to content scripts.
	Object.assign(fakeBrowser.storage.session, { setAccessLevel: vi.fn() });
	fakeBrowser.scripting.registerContentScripts = vi.fn();
	fakeBrowser.scripting.unregisterContentScripts = vi.fn();
	vi.spyOn(fakeBrowser.tabs, 'create').mockResolvedValue({} as never);
});

test('a token from the server origin is stored with server, session id, user id and the account, once', async () => {
	await connect(SERVER);
	expect(await receiveConnect(message, sender(SERVER))).toEqual({ ok: true });
	expect(await connection.getValue()).toEqual({
		server: SERVER,
		token: 'tok.sig',
		sessionId: 's1',
		userId: 'u1',
		name: 'Ann Example',
		email: 'ann@example.test',
	});
	// The connect is over: a second message (any script on the server's
	// host) changes nothing.
	expect(
		await receiveConnect({ ...message, token: 'other.sig' }, sender(SERVER))
	).toEqual({ ok: false });
	expect((await connection.getValue())?.token).toBe('tok.sig');
	// Not where content scripts can read it (Chrome lets them read
	// `storage.local`).
	expect(
		JSON.stringify(await fakeBrowser.storage.local.get(null))
	).not.toContain('tok.sig');
});

test('the hello is answered only while a connect to the exact origin is in progress', async () => {
	expect(await receiveHello(sender(SERVER))).toEqual({ ok: false });
	await connect(SERVER);
	expect(await receiveHello(sender(SERVER))).toEqual({ ok: true });
	expect(await receiveHello(sender('http://localhost:5174'))).toEqual({
		ok: false,
	});
	expect(await receiveHello({})).toEqual({
		ok: false,
	});
	// Once the token is kept, the connect is over.
	await receiveConnect(message, sender(SERVER));
	expect(await receiveHello(sender(SERVER))).toEqual({ ok: false });
});

test('a connect message while no connect is in progress is dropped, even from the server', async () => {
	await server.setValue(SERVER);
	expect(await receiveConnect(message, sender(SERVER))).toEqual({
		ok: false,
	});
	expect(await connection.getValue()).toBeNull();
});

test('a token from another port, another origin or without a pending connect is dropped', async () => {
	expect(await receiveConnect(message, sender(SERVER))).toEqual({
		ok: false,
	});
	await connect(SERVER);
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
	await connection.setValue({
		server: SERVER,
		token: 't',
		sessionId: 's1',
		userId: 'u1',
	});
	const fetchMock = vi.fn(async () =>
		Response.json({ code: 'K-NF' }, { status: 404 })
	);
	vi.stubGlobal('fetch', fetchMock);
	expect(await status()).toEqual({ server: SERVER, state: 'connected' });
	// The account's name for the popup, else its e-mail.
	await connection.setValue({
		...(await connection.getValue())!,
		email: 'ann@example.test',
	});
	expect(await status()).toEqual({
		server: SERVER,
		state: 'connected',
		name: 'ann@example.test',
	});
	await connection.setValue({
		...(await connection.getValue())!,
		name: 'Ann Example',
	});
	expect(await status()).toMatchObject({ name: 'Ann Example' });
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

test('status asks the server even with a fresh offline copy; a 401 forgets the copy too', async () => {
	await server.setValue(SERVER);
	await connection.setValue({
		server: SERVER,
		token: 't',
		sessionId: 's1',
		userId: 'u1',
	});
	setFetch(cachedFetch);
	try {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ keyId: 1 }))
		);
		expect(await status()).toEqual({ server: SERVER, state: 'connected' });
		expect(await cache.getValue()).not.toBeNull();
		// Revoked meanwhile, within the 30 s of the copy.
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ code: 'A-NA' }, { status: 401 }))
		);
		expect(await status()).toEqual({ server: SERVER, state: 'expired' });
		expect(await cache.getValue()).toBeNull();
	} finally {
		setFetch(undefined);
	}
});

test('disconnect ends the session at the server with its own token and forgets everything', async () => {
	await server.setValue(SERVER);
	await connection.setValue({
		server: SERVER,
		token: 't',
		sessionId: 's1',
		userId: 'u1',
	});
	const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
	vi.stubGlobal('fetch', fetchMock);
	await cache.setValue({ '/api/v1/sync': { at: 1, body: '{}' } });
	await saveKey(new Uint8Array(32).fill(1));
	await disconnect();
	// Locked, and the synced state of this account is gone.
	expect(await loadKey()).toBeNull();
	expect(await cache.getValue()).toBeNull();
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

test('a sync still on its way when the user disconnects does not bring the offline copy back', async () => {
	await server.setValue(SERVER);
	await connection.setValue({
		server: SERVER,
		token: 't',
		sessionId: 's1',
		userId: 'u1',
	});
	let late: (answer: Response) => void = () => {};
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string) =>
			url.endsWith('/api/v1/sync')
				? new Promise<Response>((done) => (late = done))
				: Promise.resolve(new Response(null, { status: 204 }))
		)
	);
	const sync = cachedFetch(`${SERVER}/api/v1/sync`);
	await disconnect();
	late(Response.json({ items: ['wv1.sealed'] }));
	await sync;
	expect(await cache.getValue()).toBeNull();
});

test('disconnect forgets everything also when the server cannot be reached', async () => {
	await server.setValue(SERVER);
	await connection.setValue({
		server: SERVER,
		token: 't',
		sessionId: 's1',
		userId: 'u1',
	});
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
