import { afterEach, beforeEach, expect, test, vi, type Mock } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { apiFetch } from '@wirevault/client/lib/http';
import {
	DESKTOP_AGENT,
	describeAgent,
	isDesktopAgent,
} from '@wirevault/client/lib/sessionApi';
import {
	appAgent,
	cancel,
	confirmDisconnect,
	disconnect,
	expire,
	finish,
	onDisconnect,
	resetForTests,
	restore,
	session,
	start,
	withAgent,
} from './session';

const SERVER = 'https://vault.example';
const CREATED = { token: 't0ken.sig', sessionId: 's1', userId: 'u1' };

type Calls = { cmd: string; args: Record<string, unknown> }[];
let calls: Calls;
let keyring: Map<string, string> | null;
let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;

// The Rust side: the listener calls back at once; `keyring` null means no
// keystore.
function mockRust() {
	let connected: string | null = null;
	mockIPC((cmd, args) => {
		calls.push({ cmd, args: (args ?? {}) as Record<string, unknown> });
		const a = args as Record<string, string>;
		switch (cmd) {
			case 'connect_start':
				// Tauri rejects with the command's error string.
				// eslint-disable-next-line @typescript-eslint/only-throw-error
				if (a.server === 'bad') throw 'address';
				connected = SERVER;
				return { server: SERVER, insecure: false };
			case 'connect_wait':
				return { code: 'c0de', verifier: 'v3rifier' };
			case 'session_store':
				if (!keyring) return false;
				keyring.set(connected!, a.token);
				return true;
			case 'session_token':
				// eslint-disable-next-line @typescript-eslint/only-throw-error
				if (!keyring) throw 'no_keystore';
				connected = a.server;
				return keyring.get(a.server) ?? null;
			case 'session_forget':
				keyring?.delete(connected!);
				return null;
		}
	});
}

const reply = (status: number, body?: unknown) =>
	Promise.resolve(
		new Response(body === undefined ? null : JSON.stringify(body), {
			status,
		})
	);

beforeEach(() => {
	calls = [];
	keyring = new Map();
	localStorage.clear();
	resetForTests();
	mockRust();
	fetchMock = vi.fn((url: string) =>
		url.endsWith('/api/v1/desktop/sessions')
			? reply(201, CREATED)
			: reply(204)
	);
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
	clearMocks();
	vi.unstubAllGlobals();
});

const connect = async (input = 'vault.example') => {
	await start(input);
	await finish(SERVER);
};

test('connecting exchanges code and verifier, keeps the token in the keyring only', async () => {
	expect(await start('vault.example')).toEqual({
		server: SERVER,
		insecure: false,
	});
	await finish(SERVER);

	const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
	expect(url).toBe(`${SERVER}/api/v1/desktop/sessions`);
	expect(JSON.parse(init.body as string)).toEqual({
		code: 'c0de',
		verifier: 'v3rifier',
	});
	expect(calls.map((c) => c.cmd)).toEqual([
		'connect_start',
		'connect_wait',
		'session_store',
	]);
	expect(keyring!.get(SERVER)).toBe(CREATED.token);
	expect(session).toMatchObject({
		state: 'connected',
		server: SERVER,
		userId: 'u1',
		sessionId: 's1',
		noKeystore: false,
	});
	// Nothing secret in localStorage.
	expect(JSON.stringify({ ...localStorage })).not.toContain('t0ken');

	// API calls go to the server with the bearer token.
	await apiFetch('/api/v1/keys/me');
	const [next, nextInit] = fetchMock.mock.calls[1] as [string, RequestInit];
	expect(next).toBe(`${SERVER}/api/v1/keys/me`);
	expect((nextInit.headers as Record<string, string>).authorization).toBe(
		`Bearer ${CREATED.token}`
	);
});

test('without a keystore nothing is stored, the app says so and connects on every start', async () => {
	keyring = null;
	await connect();
	expect(session.state).toBe('connected');
	expect(session.noKeystore).toBe(true);

	resetForTests();
	await restore();
	expect(session.state).toBe('disconnected');
	expect(session.noKeystore).toBe(true);
	// The address is offered again.
	expect(session.server).toBe(SERVER);

	// A locked keyring answers "no entry" when read: still said.
	keyring = new Map();
	resetForTests();
	await restore();
	expect(session.state).toBe('disconnected');
	expect(session.noKeystore).toBe(true);
});

test('a stored token restores the connection on start', async () => {
	await connect();
	resetForTests();
	await restore();
	expect(session).toMatchObject({
		state: 'connected',
		server: SERVER,
		userId: 'u1',
		sessionId: 's1',
	});
	expect(calls.at(-1)).toEqual({
		cmd: 'session_token',
		args: { server: SERVER },
	});

	// The keyring lost it: not connected, nothing else changes.
	keyring!.clear();
	resetForTests();
	await restore();
	expect(session.state).toBe('disconnected');
	expect(session.noKeystore).toBe(false);
});

test('a refused address and a cancel surface as the Rust error names', async () => {
	await expect(start('bad')).rejects.toBe('address');
	cancel();
	await vi.waitFor(() => expect(calls.at(-1)?.cmd).toBe('connect_cancel'));
});

test('a 401 forgets the token, keeps the account and asks to connect again', async () => {
	await connect();
	expire();
	expect(session.state).toBe('expired');
	expect(session.userId).toBe('u1');
	await vi.waitFor(() => expect(keyring!.size).toBe(0));
});

test('disconnecting ends the session at the server, forgets the token and runs every cleanup', async () => {
	await connect();
	const done: string[] = [];
	onDisconnect('offline', (account) => {
		done.push(`offline ${account.server} ${account.userId}`);
	});
	onDisconnect('broken', () => Promise.reject(new Error('disk')));
	onDisconnect('queue', async () => {
		done.push('queue');
	});

	expect(await disconnect()).toBe(true);

	const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
	expect(url).toBe(`${SERVER}/api/v1/sessions/s1`);
	expect(init.method).toBe('DELETE');
	expect((init.headers as Record<string, string>).authorization).toBe(
		`Bearer ${CREATED.token}`
	);
	expect(keyring!.size).toBe(0);
	// A failing cleanup stops none of the others and is reported.
	expect(done).toEqual([`offline ${SERVER} u1`, 'queue']);
	expect(session.leftovers).toEqual(['broken']);
	expect(session).toMatchObject({
		state: 'disconnected',
		userId: null,
		sessionId: null,
	});
	expect(localStorage.length).toBe(0);
});

test('an unreachable server or an ended session does not stop disconnecting', async () => {
	await connect();
	fetchMock.mockImplementation(() =>
		Promise.reject(new TypeError('offline'))
	);
	expect(await disconnect()).toBe(true);
	expect(session.state).toBe('disconnected');
	expect(keyring!.size).toBe(0);
});

test('a store that must ask first can keep the connection', async () => {
	await connect();
	const cleanup = vi.fn();
	onDisconnect('queue', cleanup);
	const order: string[] = [];
	const ask = vi.fn(() => {
		order.push('ask');
		return Promise.resolve(false);
	});
	confirmDisconnect('queue', ask);
	const before = vi.fn(async () => void order.push('lock'));

	expect(await disconnect(before)).toBe(false);
	expect(ask).toHaveBeenCalledWith({ server: SERVER, userId: 'u1' });
	expect(before).not.toHaveBeenCalled();
	expect(cleanup).not.toHaveBeenCalled();
	expect(session.state).toBe('connected');
	expect(keyring!.get(SERVER)).toBe(CREATED.token);
	expect(fetchMock).toHaveBeenCalledTimes(1);

	ask.mockImplementation(() => {
		order.push('ask');
		return Promise.resolve(true);
	});
	cleanup.mockImplementation(() => void order.push('cleanup'));
	expect(await disconnect(before)).toBe(true);
	expect(cleanup).toHaveBeenCalledOnce();
	// Asked first, then `before` (the host locks), then the rest.
	expect(order).toEqual(['ask', 'ask', 'lock', 'cleanup']);
});

test('connecting another account runs the old account cleanups first, marked as a switch; the same account runs none', async () => {
	await connect();
	expire();
	const cleanup = vi.fn();
	onDisconnect('queue', cleanup);

	// The same account again: its data stays.
	await connect();
	expect(cleanup).not.toHaveBeenCalled();

	expire();
	fetchMock.mockImplementation((url: string) =>
		url.endsWith('/api/v1/desktop/sessions')
			? reply(201, { ...CREATED, userId: 'u2', sessionId: 's2' })
			: reply(204)
	);
	await connect();
	expect(cleanup).toHaveBeenCalledExactlyOnceWith(
		{ server: SERVER, userId: 'u1' },
		true
	);
	expect(session).toMatchObject({ state: 'connected', userId: 'u2' });
});

test('a restart while the old account is cleaned up (its dialog open) starts with the new account and its token, never the old account with it', async () => {
	await connect();
	expire();
	let release: (() => void) | undefined;
	onDisconnect('queue', () => new Promise<void>((done) => (release = done)));
	fetchMock.mockImplementation((url: string) =>
		url.endsWith('/api/v1/desktop/sessions')
			? reply(201, { ...CREATED, token: 'b.token', userId: 'u2' })
			: reply(204)
	);
	const connecting = connect();
	await vi.waitFor(() => expect(release).toBeDefined());

	// The app ends here; the next start reads what is stored.
	resetForTests();
	await restore();
	expect(session).toMatchObject({ state: 'connected', userId: 'u2' });
	expect(keyring!.get(SERVER)).toBe('b.token');
	release!();
	await connecting;
});

test.each([
	['X11; Linux x86_64', 'Linux'],
	['Windows NT 10.0; Win64; x64', 'Windows'],
	['Macintosh; Intel Mac OS X 10_15_7', 'macOS'],
])(
	'the session list names the desktop session by its system (%s)',
	(platform, system) => {
		const webview = `Mozilla/5.0 (${platform}) AppleWebKit/605.1.15 (KHTML, like Gecko)`;
		const agent = appAgent(webview);
		expect(agent).toMatch(/^WireVault desktop\/\d+\.\d+\.\d+ \(/);
		// As the server stores it (`createClientSession`).
		const stored = `${DESKTOP_AGENT}; ${agent}`;
		expect(isDesktopAgent(stored)).toBe(true);
		expect(describeAgent(stored)).toBe(system);
	}
);

test('every request carries the app agent', async () => {
	const send = vi.fn(() => reply(204));
	await withAgent(send)('https://x/y', {
		method: 'POST',
		headers: { authorization: 'Bearer t' },
	});
	expect(send).toHaveBeenCalledWith('https://x/y', {
		method: 'POST',
		headers: {
			authorization: 'Bearer t',
			'user-agent': appAgent(),
		},
	});
});
