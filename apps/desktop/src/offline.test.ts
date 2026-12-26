import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { offline, offlineFetch, typeErrors } from './offline';
import { disconnect, resetForTests, session } from './session';

// The WebView's IndexedDB in memory (jsdom has none).
const idb = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@wirevault/client/lib/idb', () => ({
	idbItem: (key: string) => ({
		getValue: async () => idb.get(key) ?? null,
		setValue: async (value: unknown) => void idb.set(key, value),
		removeValue: async () => void idb.delete(key),
	}),
}));

const A = { server: 'https://vault.example', userId: 'u1' };
const B = { server: 'https://vault.example', userId: 'u2' };
const C = { server: 'https://other.example', userId: 'u1' };
const SYNC = '/api/v1/sync';

let answer: () => Promise<Response>;
const send = vi.fn((input: RequestInfo | URL) => {
	void input;
	return answer();
});
const unreachable = () =>
	// The HTTP plugin rejects with a string (docs/spikes/desktop.md).
	// eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
	Promise.reject('error sending request for url (https://vault.example/)');

const as = (account: typeof A) =>
	Object.assign(session, { ...account, state: 'connected' });
// The copy is written after the answer: one macrotask lets it finish.
const read = async (account: typeof A) => {
	const response = await offlineFetch(typeErrors(send))(
		account.server + SYNC
	);
	await new Promise((done) => setTimeout(done));
	return response;
};
const body = async (r: Promise<Response>) => (await r).json() as unknown;
const stale = () => vi.setSystemTime(Date.now() + 31_000);

beforeEach(() => {
	idb.clear();
	resetForTests();
	offline.value = false;
	vi.useFakeTimers({ toFake: ['Date'] });
	answer = async () => Response.json({ items: ['wv1.sealed'] });
});
afterEach(() => {
	vi.useRealTimers();
	clearMocks();
	localStorage.clear();
});

test("the plugin's string rejection becomes a TypeError, as the browser's fetch; the scope's refusal and real errors stay", async () => {
	await expect(typeErrors(unreachable)('https://x')).rejects.toBeInstanceOf(
		TypeError
	);
	const scope = 'url not allowed on the configured scope: https://evil';
	await expect(
		// eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
		typeErrors(() => Promise.reject(scope))('https://evil')
	).rejects.toBe(scope);
	const abort = new DOMException('aborted', 'AbortError');
	await expect(
		typeErrors(() => Promise.reject(abort))('https://x')
	).rejects.toBe(abort);
});

test('unreachable, reads come from the copy and the app shows "Offline"; back online it goes', async () => {
	as(A);
	await read(A);
	expect(offline.value).toBe(false);
	stale();
	answer = unreachable;
	expect(await body(read(A))).toEqual({ items: ['wv1.sealed'] });
	expect(offline.value).toBe(true);
	stale();
	answer = async () => Response.json({ items: [] });
	expect(await body(read(A))).toEqual({ items: [] });
	expect(offline.value).toBe(false);
});

test('each account has its own copy: another account or server sees none', async () => {
	as(A);
	await read(A);
	stale();
	answer = unreachable;
	for (const other of [B, C]) {
		as(other);
		await expect(read(other)).rejects.toBeInstanceOf(TypeError);
	}
	as(A);
	expect(await body(read(A))).toEqual({ items: ['wv1.sealed'] });
	expect(idb.size).toBe(1);
});

test("a 401 drops the current account's copy only", async () => {
	as(B);
	await read(B);
	as(A);
	await read(A);
	stale();
	answer = async () => Response.json({ code: 'A-NA' }, { status: 401 });
	expect((await read(A)).status).toBe(401);
	answer = unreachable;
	await expect(read(A)).rejects.toBeInstanceOf(TypeError);
	as(B);
	expect(await body(read(B))).toEqual({ items: ['wv1.sealed'] });
});

test("disconnecting deletes the account's copy and the hint, not another account's", async () => {
	mockIPC(() => null);
	offlineFetch(send);
	as(B);
	await read(B);
	as(A);
	await read(A);
	offline.value = true;
	localStorage.setItem(
		'wirevault:connection',
		JSON.stringify({ ...A, sessionId: 's1' })
	);
	expect(await disconnect()).toBe(true);
	expect(session.leftovers).toEqual([]);
	expect(offline.value).toBe(false);
	expect([...idb.keys()]).toEqual([`cache ${B.server} ${B.userId}`]);
});

test('not connected, nothing is kept', async () => {
	await read(A);
	expect(idb.size).toBe(0);
});

test('an answer that arrives after another account connected stays with the account that asked', async () => {
	as(B);
	await read(B);
	const kept = idb.get(`cache ${B.server} ${B.userId}`);
	for (const late of [
		Response.json({ items: ['wv1.of-a'] }),
		Response.json({ code: 'A-NA' }, { status: 401 }),
	]) {
		stale();
		let arrive!: (r: Response) => void;
		answer = () => new Promise((resolve) => (arrive = resolve));
		as(A);
		const pending = read(A);
		await vi.waitFor(() => expect(arrive).toBeDefined());
		as(B);
		arrive(late);
		await pending;
		expect(idb.get(`cache ${B.server} ${B.userId}`)).toBe(kept);
	}
	expect(idb.has(`cache ${A.server} ${A.userId}`)).toBe(false);
});

test('after item writes the copy fetches the sync again (once for a burst): edited online, offline the edit shows', async () => {
	as(A);
	let server = { items: ['wv1.before'] };
	let down = false;
	const net = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
		if (down) throw new TypeError('offline');
		if (init?.method === 'PUT') {
			server = { items: ['wv1.edited'] };
			return Response.json({ revision: 2 });
		}
		return Response.json(server);
	});
	const call = offlineFetch(net);
	await call(A.server + SYNC);
	// Proving the key changes nothing the sync returns.
	await call(A.server + '/api/v1/keys/me/proof', { method: 'POST' });
	for (const id of ['i1', 'i2', 'i3'])
		await call(`${A.server}/api/v1/items/${id}`, {
			method: 'PUT',
			headers: { authorization: 'Bearer t' },
		});
	await vi.waitFor(() => expect(net).toHaveBeenCalledTimes(6), {
		timeout: 2000,
	});
	await new Promise((done) => setTimeout(done, 600));
	expect(net).toHaveBeenCalledTimes(6);
	const [url, init] = net.mock.calls[5];
	expect((url as URL).href).toBe(A.server + SYNC);
	expect(init).toMatchObject({
		headers: { authorization: 'Bearer t' },
		cache: 'no-store',
	});

	down = true;
	stale();
	expect(await body(call(A.server + SYNC))).toEqual({
		items: ['wv1.edited'],
	});
	expect(offline.value).toBe(true);
});

test('an unreachable write marks the app offline; the next answer of any request ends it', async () => {
	as(A);
	answer = unreachable;
	await expect(
		offlineFetch(typeErrors(send))(`${A.server}/api/v1/items/i1`, {
			method: 'PUT',
		})
	).rejects.toBeInstanceOf(TypeError);
	expect(offline.value).toBe(true);
	answer = async () => Response.json({ registration: 'open' });
	await offlineFetch(typeErrors(send))(`${A.server}/api/v1/instance`);
	expect(offline.value).toBe(false);
});
