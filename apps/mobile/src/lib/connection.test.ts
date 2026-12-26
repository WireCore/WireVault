import { createHash, getRandomValues } from 'node:crypto';
import { apiFetch, setFetch } from '@wirevault/client/lib/http';
import { setKeyValueStore } from '@wirevault/client/lib/storage';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import type { ItemJs } from '@wirevault/core-wasm';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
	completeConnect,
	connectError,
	connecting,
	connection,
	describeServer,
	disconnect,
	expire,
	finishConnect,
	onAccountGone,
	resetForTests,
	resolveSwitch,
	restore,
	serverOrigin,
	startConnect,
} from './connection';
import { draftFor, keepDraft } from './editing';
import { offlineFetch } from './offline';
import { keyValueStore, localStorageShim } from './storage';

const secure = vi.hoisted(() => new Map<string, string>());
vi.mock('expo-secure-store', () => ({
	getItemAsync: async (key: string) => secure.get(key) ?? null,
	setItemAsync: async (key: string, value: string) =>
		void secure.set(key, value),
	deleteItemAsync: async (key: string) => void secure.delete(key),
}));
vi.mock('expo-crypto', () => ({
	getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => getRandomValues(bytes),
}));
// offline.ts (the app's fetch) and what it imports.
vi.mock('react-native', () => ({
	AppState: { currentState: 'active', addEventListener: vi.fn() },
}));
vi.mock('expo-constants', () => ({
	default: { expoConfig: { version: '0.1.0' } },
}));
// The core's SHA-256, here Node's.
vi.mock('./nativeCrypto', () => ({
	createNativeBackend:
		() =>
		async ({ args }: { args: [Uint8Array] }) =>
			new Uint8Array(createHash('sha256').update(args[0]).digest()),
}));

const SERVER = 'https://vault.example';
type Call = { url: string; method: string; headers: Headers; body: unknown };
let calls: Call[];
let answer: (call: Call) => Response | Promise<Response>;

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	});
const created = (userId = 'u1') =>
	json(201, {
		token: `token-${userId}`,
		sessionId: `s-${userId}`,
		userId,
		name: 'Jona Beck',
		email: 'jona@example.com',
	});

beforeEach(() => {
	globalThis.localStorage = localStorageShim as unknown as Storage;
	setKeyValueStore(keyValueStore);
	resetForTests();
	secure.clear();
	calls = [];
	answer = () => created();
	vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
		const call = {
			url,
			method: init.method ?? 'GET',
			headers: new Headers(init.headers),
			body: init.body
				? (JSON.parse(init.body as string) as unknown)
				: undefined,
		};
		calls.push(call);
		return answer(call);
	});
});
afterEach(async () => {
	vi.unstubAllGlobals();
	for (const key of await keyValueStore.keys(''))
		await keyValueStore.delete(key);
	localStorage.removeItem('wirevault:connection');
	localStorage.removeItem('wirevault.autoLockMinutes');
});

// The browser part: the app's page URL, then the web app's redirect.
async function browse(server = SERVER) {
	const url = new URL(await startConnect(server));
	return {
		url,
		state: url.searchParams.get('state')!,
		challenge: url.searchParams.get('challenge')!,
	};
}

test('the server address: https by default, http only to this device or a private network', () => {
	expect(serverOrigin(' vault.example ')).toBe('https://vault.example');
	expect(serverOrigin('https://vault.example:8443/web/?x=1')).toBe(
		'https://vault.example:8443'
	);
	expect(serverOrigin('http://localhost:8088')).toBe('http://localhost:8088');
	expect(serverOrigin('http://192.168.1.20')).toBe('http://192.168.1.20');
	expect(serverOrigin('http://nas.local')).toBe('http://nas.local');
	expect(serverOrigin('http://vault.example')).toBeNull();
	expect(serverOrigin('https://user:pw@vault.example')).toBeNull();
	expect(serverOrigin('ftp://vault.example')).toBeNull();
	expect(serverOrigin('not a url')).toBeNull();
});

test('a server that answers as WireVault is described; anything else is unreachable', async () => {
	answer = () => json(200, { registration: 'open', mail: false });
	await expect(describeServer(SERVER)).resolves.toMatchObject({
		registration: 'open',
	});
	expect(calls[0].url).toBe(`${SERVER}/api/v1/instance`);
	answer = () => new Response('<html>', { status: 200 });
	await expect(describeServer(SERVER)).rejects.toThrow('unreachable');
	answer = () => json(404, { code: 'X' });
	await expect(describeServer(SERVER)).rejects.toThrow('unreachable');
	answer = () => Promise.reject(new TypeError('Network request failed'));
	await expect(describeServer(SERVER)).rejects.toThrow('unreachable');
});

test('connecting: the page gets state and S256 challenge, the redirect trades code and verifier for a stored session', async () => {
	const { url, state, challenge } = await browse();
	expect(`${url.origin}${url.pathname}`).toBe(`${SERVER}/connect-mobile`);
	const { verifier } = JSON.parse(secure.get('wirevault.connect')!) as {
		verifier: string;
	};
	expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
	expect(challenge).toBe(
		createHash('sha256').update(verifier).digest('base64url')
	);
	expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);

	await finishConnect('C'.repeat(43), state);
	expect(calls).toHaveLength(1);
	expect(calls[0]).toMatchObject({
		url: `${SERVER}/api/v1/desktop/sessions`,
		method: 'POST',
		body: { code: 'C'.repeat(43), verifier },
	});
	expect(connection).toMatchObject({
		state: 'connected',
		server: SERVER,
		userId: 'u1',
		sessionId: 's-u1',
		name: 'Jona Beck',
	});
	expect(secure.get('wirevault.token')).toBe('token-u1');
	expect(secure.has('wirevault.connect')).toBe(false);
	// Every API call now goes to the server with the token.
	answer = () => json(200, []);
	await apiFetch('/api/v1/sessions');
	expect(calls[1].url).toBe(`${SERVER}/api/v1/sessions`);
	expect(calls[1].headers.get('authorization')).toBe('Bearer token-u1');
});

test('the browser result and the deep link bring the same redirect: one exchange', async () => {
	const { state } = await browse();
	const code = 'C'.repeat(43);
	await Promise.all([finishConnect(code, state), finishConnect(code, state)]);
	expect(calls).toHaveLength(1);
	expect(connection.state).toBe('connected');
});

test('a redirect with a foreign state, or none started, is refused without an exchange', async () => {
	await browse();
	await expect(finishConnect('C'.repeat(43), 'other')).rejects.toThrow(
		'failed'
	);
	resetForTests();
	secure.clear();
	await expect(finishConnect('C'.repeat(43), 'x')).rejects.toThrow('failed');
	expect(calls).toHaveLength(0);
	expect(connection.state).toBe('disconnected');
});

test('an old or used code is a timeout, a server that is gone unreachable', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	try {
		const { state } = await browse();
		vi.setSystemTime(Date.now() + 16 * 60_000);
		await expect(finishConnect('C'.repeat(43), state)).rejects.toThrow(
			'timeout'
		);
		expect(calls).toHaveLength(0);
	} finally {
		vi.useRealTimers();
	}
	let { state } = await browse();
	answer = () => json(400, { code: 'DC-CODE' });
	await expect(finishConnect('C'.repeat(43), state)).rejects.toThrow(
		'timeout'
	);
	({ state } = await browse());
	answer = () => Promise.reject(new TypeError('Network request failed'));
	await expect(finishConnect('C'.repeat(43), state)).rejects.toThrow(
		'unreachable'
	);
	expect(connection.state).toBe('disconnected');
	expect(connectError(new Error('timeout'))).toBe('timeout');
	expect(connectError(new Error('DECRYPT_FAILED'))).toBe('failed');
});

test("Expo's own fetch error counts as unreachable too, through the app's fetch", async () => {
	// expo/fetch rejects with a FetchError, not the browser's TypeError.
	class FetchError extends Error {}
	answer = () =>
		Promise.reject(
			new FetchError('fetch failed: java.net.ConnectException')
		);
	// Any failure there is "no WireVault at this address" (one text).
	await expect(describeServer(SERVER)).rejects.toThrow('unreachable');
	const { state } = await browse();
	setFetch(offlineFetch);
	try {
		await expect(finishConnect('C'.repeat(43), state)).rejects.toThrow(
			'unreachable'
		);
	} finally {
		setFetch(undefined);
	}
	expect(connection.state).toBe('disconnected');
});

test('a restart finds the connection again; without its token the session counts as ended', async () => {
	const { state } = await browse();
	await finishConnect('C'.repeat(43), state);
	resetForTests();
	await restore();
	expect(connection).toMatchObject({
		state: 'connected',
		userId: 'u1',
		name: 'Jona Beck',
	});

	resetForTests();
	secure.delete('wirevault.token');
	await restore();
	expect(connection).toMatchObject({
		state: 'expired',
		server: SERVER,
		userId: 'u1',
	});
});

test('an ended session keeps the local data for the same account; another account without waiting changes wipes it', async () => {
	const gone = vi.fn(async () => {});
	onAccountGone(gone);
	let { state } = await browse();
	await finishConnect('C'.repeat(43), state);
	await keyValueStore.set('offline https://vault.example u1', '[1]');
	localStorage.setItem('wirevault.autoLockMinutes', '5');

	expire();
	expect(connection.state).toBe('expired');
	expect(secure.has('wirevault.token')).toBe(false);
	({ state } = await browse());
	await finishConnect('C'.repeat(43), state);
	expect(gone).not.toHaveBeenCalled();
	expect(await keyValueStore.keys('')).toEqual([
		'offline https://vault.example u1',
	]);

	({ state } = await browse());
	answer = () => created('u2');
	await finishConnect('C'.repeat(43), state);
	expect(gone).toHaveBeenCalledWith(
		expect.objectContaining({ server: SERVER, userId: 'u1' })
	);
	expect(await keyValueStore.keys('')).toEqual([]);
	expect(connection.userId).toBe('u2');
	// The new account's record and the device's setting stay.
	resetForTests();
	await restore();
	expect(connection.userId).toBe('u2');
	expect(localStorage.getItem('wirevault.autoLockMinutes')).toBe('5');
});

test('disconnecting ends the server session and deletes token, record and local data', async () => {
	const gone = vi.fn(async () => {});
	onAccountGone(gone);
	const { state } = await browse();
	await finishConnect('C'.repeat(43), state);
	await keyValueStore.set('offline https://vault.example u1', 'x');
	answer = () => new Response(null, { status: 204 });
	await disconnect();
	expect(calls.at(-1)).toMatchObject({
		url: `${SERVER}/api/v1/sessions/s-u1`,
		method: 'DELETE',
	});
	expect(calls.at(-1)!.headers.get('authorization')).toBe('Bearer token-u1');
	expect(gone).toHaveBeenCalledOnce();
	expect(secure.size).toBe(0);
	expect(await keyValueStore.keys('')).toEqual([]);
	expect(connection).toMatchObject({
		state: 'disconnected',
		userId: null,
		server: SERVER,
	});
	resetForTests();
	await restore();
	expect(connection.state).toBe('disconnected');
});

test('disconnecting while the server is gone still forgets everything locally', async () => {
	const { state } = await browse();
	await finishConnect('C'.repeat(43), state);
	answer = () => Promise.reject(new TypeError('Network request failed'));
	await disconnect();
	expect(secure.size).toBe(0);
	expect(connection.state).toBe('disconnected');
});

// An edit kept after a 401 save (editing.ts), of account `userId`.
const keepEdit = (userId = 'u1') =>
	keepDraft({
		account: { server: SERVER, userId },
		entry: { id: 'i' } as DecryptedItem,
		item: { title: 'Kept' } as ItemJs,
		vaultId: 'v',
	});

test('disconnecting drops an edit kept after a 401', async () => {
	const { state } = await browse();
	await finishConnect('C'.repeat(43), state);
	keepEdit();
	expect(draftFor({ server: SERVER, userId: 'u1' })).not.toBeNull();
	answer = () => new Response(null, { status: 204 });
	await disconnect();
	expect(draftFor({ server: SERVER, userId: 'u1' })).toBeNull();
});

test("another account drops the old account's kept edit; the same account keeps it", async () => {
	let { state } = await browse();
	await finishConnect('C'.repeat(43), state);
	keepEdit();
	expire();
	({ state } = await browse());
	await finishConnect('C'.repeat(43), state);
	expect(draftFor({ server: SERVER, userId: 'u1' })).not.toBeNull();

	expire();
	({ state } = await browse());
	answer = () => created('u2');
	await finishConnect('C'.repeat(43), state);
	expect(connection.userId).toBe('u2');
	expect(draftFor({ server: SERVER, userId: 'u1' })).toBeNull();
});

test('a redirect URL finishes the connect; its failure lands in the connect state', async () => {
	const { state } = await browse();
	await completeConnect(
		`wirevault://connect?code=${'C'.repeat(43)}&state=${state}`
	);
	expect(connecting).toMatchObject({ busy: false, error: null });
	expect(connection.state).toBe('connected');

	await browse();
	await completeConnect(`wirevault://connect?code=${'C'.repeat(43)}&state=x`);
	expect(connecting.error).toBe('failed');
	await completeConnect('wirevault://connect');
	expect(calls).toHaveLength(1);
});

// The old account's changes that wait for the server, as the client queues
// them (`kvItem`: JSON text).
const waitingChange = () =>
	keyValueStore.set(
		'pending https://vault.example u1',
		JSON.stringify([
			{ id: '0190f6a0-0000-7000-8000-000000000000', kind: 'update' },
		])
	);

async function expiredWithChanges() {
	const gone = vi.fn(async () => {});
	onAccountGone(gone);
	let { state } = await browse();
	await finishConnect('C'.repeat(43), state);
	await waitingChange();
	expire();
	({ state } = await browse());
	answer = () => created('u2');
	await finishConnect('C'.repeat(43), state);
	return gone;
}

test('another account while changes wait asks first and deletes nothing', async () => {
	const gone = await expiredWithChanges();
	expect(connecting.switching).toHaveLength(1);
	expect(connection).toMatchObject({ state: 'expired', userId: 'u1' });
	expect(secure.has('wirevault.token')).toBe(false);
	expect(gone).not.toHaveBeenCalled();
	expect(await keyValueStore.keys('pending')).toEqual([
		'pending https://vault.example u1',
	]);
});

test('"Verbunden bleiben" ends the new session at the server and keeps the old account and its changes', async () => {
	const gone = await expiredWithChanges();
	answer = () => new Response(null, { status: 204 });
	await resolveSwitch(false);
	expect(calls.at(-1)).toMatchObject({
		url: `${SERVER}/api/v1/sessions/s-u2`,
		method: 'DELETE',
	});
	expect(calls.at(-1)!.headers.get('authorization')).toBe('Bearer token-u2');
	expect(connecting.switching).toBeNull();
	expect(connection).toMatchObject({ state: 'expired', userId: 'u1' });
	expect(gone).not.toHaveBeenCalled();
	expect(await keyValueStore.keys('pending')).toHaveLength(1);
	resetForTests();
	await restore();
	expect(connection).toMatchObject({ state: 'expired', userId: 'u1' });
});

test('"Verwerfen und trennen" drops the old changes and takes the new account', async () => {
	const gone = await expiredWithChanges();
	await resolveSwitch(true);
	expect(gone).toHaveBeenCalledWith(
		expect.objectContaining({ userId: 'u1' })
	);
	expect(await keyValueStore.keys('')).toEqual([]);
	expect(connection).toMatchObject({ state: 'connected', userId: 'u2' });
	expect(secure.get('wirevault.token')).toBe('token-u2');
});

test('"Verbunden bleiben" puts the old account\'s session back: its calls carry its token again', async () => {
	let { state } = await browse();
	await finishConnect('C'.repeat(43), state);
	await waitingChange();
	({ state } = await browse());
	answer = () => created('u2');
	await finishConnect('C'.repeat(43), state);
	expect(connecting.switching).toHaveLength(1);
	answer = () => new Response(null, { status: 204 });
	await resolveSwitch(false);
	expect(connection).toMatchObject({ state: 'connected', userId: 'u1' });
	answer = () => json(200, []);
	await apiFetch('/api/v1/sessions');
	expect(calls.at(-1)!.url).toBe(`${SERVER}/api/v1/sessions`);
	expect(calls.at(-1)!.headers.get('authorization')).toBe('Bearer token-u1');
});

test('a failed exchange leaves the current session in place', async () => {
	let { state } = await browse();
	await finishConnect('C'.repeat(43), state);
	({ state } = await browse());
	answer = () => json(400, { code: 'DC-CODE' });
	await expect(finishConnect('C'.repeat(43), state)).rejects.toThrow(
		'timeout'
	);
	answer = () => json(200, []);
	await apiFetch('/api/v1/sessions');
	expect(calls.at(-1)!.headers.get('authorization')).toBe('Bearer token-u1');
});
