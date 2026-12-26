import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import type { PendingEntry } from '@wirevault/client/lib/pendingQueue';

// The queue of offline edits per account, and what disconnecting and
// connecting another account do with it.

const idb = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@wirevault/client/lib/idb', () => ({
	idbItem: (key: string) => ({
		getValue: async () => idb.get(key) ?? null,
		setValue: async (value: unknown) => void idb.set(key, value),
		removeValue: async () => void idb.delete(key),
	}),
}));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));

import { pendingQueue } from './pending';
import { disconnect, finish, resetForTests, session } from './session';
import { i18n } from './i18n';

const SERVER = 'https://vault.example';
const KEY_A = `pending ${SERVER} u1`;
const entry: PendingEntry = {
	id: 'e1',
	kind: 'update',
	itemId: 'i1',
	vaultId: 'v1',
	revision: 3,
	body: { data: 'wv1.xc20p.a.b', schemaVersion: 1 },
	base: 'wv1.xc20p.c.d',
};

let userId: string;
let requests: string[];
beforeEach(() => {
	idb.clear();
	resetForTests();
	localStorage.clear();
	ui.confirm.mockReset();
	i18n.global.locale.value = 'de';
	userId = 'u1';
	requests = [];
	mockIPC((cmd) => {
		if (cmd === 'connect_wait')
			return { token: 't', sessionId: `s-${userId}`, userId };
		if (cmd === 'session_store') return true;
		return null;
	});
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			requests.push(`${init?.method ?? 'GET'} ${url}`);
			return new Response(null, { status: 204 });
		})
	);
});
afterEach(() => {
	clearMocks();
	vi.unstubAllGlobals();
});

const connectAs = async (id: string) => {
	userId = id;
	await finish(SERVER);
};

test('each account has its own queue; not connected, there is none', async () => {
	const queue = pendingQueue();
	await queue().setValue([entry]);
	expect(idb.size).toBe(0);

	await connectAs('u1');
	await queue().setValue([entry]);
	expect([...idb.keys()]).toEqual([KEY_A]);
	session.userId = 'u2';
	expect(await queue().getValue()).toBeNull();
	session.server = 'https://other.example';
	session.userId = 'u1';
	expect(await queue().getValue()).toBeNull();
});

test("the merges' collisions are kept beside the account's queue and go with it", async () => {
	const queue = pendingQueue();
	await connectAs('u1');
	await queue().conflicts!.setValue([['i1', ['title']]]);
	expect(idb.get(`conflicts ${SERVER} u1`)).toEqual([['i1', ['title']]]);
	session.userId = 'u2';
	expect(await queue().conflicts!.getValue()).toBeNull();
	session.userId = 'u1';
	expect(await disconnect()).toBe(true);
	expect(idb.has(`conflicts ${SERVER} u1`)).toBe(false);
});

test('disconnecting with nothing waiting asks nothing', async () => {
	pendingQueue();
	await connectAs('u1');
	expect(await disconnect()).toBe(true);
	expect(ui.confirm).not.toHaveBeenCalled();
});

test('disconnecting with edits waiting asks first: no keeps everything, yes discards them and disconnects', async () => {
	const queue = pendingQueue();
	await connectAs('u1');
	await queue().setValue([entry]);
	const before = vi.fn();

	ui.confirm.mockResolvedValue(false);
	expect(await disconnect(before)).toBe(false);
	expect(ui.confirm).toHaveBeenCalledWith(
		expect.objectContaining({
			title: '1 Änderung verwerfen und trennen?',
		})
	);
	expect(before).not.toHaveBeenCalled();
	expect(session.state).toBe('connected');
	expect(idb.get(KEY_A)).toEqual([entry]);
	expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual([]);

	ui.confirm.mockResolvedValue(true);
	expect(await disconnect(before)).toBe(true);
	expect(before).toHaveBeenCalledOnce();
	expect(session.state).toBe('disconnected');
	expect(idb.has(KEY_A)).toBe(false);
});

test('an expired account disconnects with its cleanups; the queue goes only if confirmed', async () => {
	const queue = pendingQueue();
	await connectAs('u1');
	await queue().setValue([entry]);
	session.state = 'expired';

	ui.confirm.mockResolvedValue(true);
	expect(await disconnect()).toBe(true);
	expect(session.state).toBe('disconnected');
	expect(idb.has(KEY_A)).toBe(false);
	expect(localStorage.length).toBe(0);
});

test.each([
	[false, 'keeps'],
	[true, 'discards'],
])(
	'connecting another account runs the old one cleanups first; its queue (discard %s) %s, and the new account never sees it',
	async (discard) => {
		const queue = pendingQueue();
		await connectAs('u1');
		await queue().setValue([entry]);
		session.state = 'expired';

		ui.confirm.mockResolvedValue(discard);
		await connectAs('u2');
		expect(ui.confirm).toHaveBeenCalledWith(
			expect.objectContaining({
				title: 'Ausstehende Änderungen des bisherigen Kontos verwerfen?',
			})
		);
		expect(session).toMatchObject({ state: 'connected', userId: 'u2' });
		expect(await queue().getValue()).toBeNull();
		expect(idb.has(KEY_A)).toBe(!discard);
	}
);

test('the same account connecting again keeps its queue without asking', async () => {
	const queue = pendingQueue();
	await connectAs('u1');
	await queue().setValue([entry]);
	session.state = 'expired';
	await connectAs('u1');
	expect(ui.confirm).not.toHaveBeenCalled();
	expect(await queue().getValue()).toEqual([entry]);
});
