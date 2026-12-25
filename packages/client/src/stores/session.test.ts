import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const order: string[] = [];
const lockAll = vi.hoisted(() => vi.fn());
const signOut = vi.hoisted(() => vi.fn());
const getSession = vi.hoisted(() => vi.fn());
const listUserPasskeys = vi.hoisted(() => vi.fn());
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: { lockAll } }));
vi.mock('../lib/keysApi', () => ({}));
vi.mock('../lib/authClient', () => ({
	authClient: { signOut, getSession, passkey: { listUserPasskeys } },
}));

import { useSessionStore } from './session';

beforeEach(() => {
	order.length = 0;
	setActivePinia(createPinia());
	lockAll.mockReset().mockImplementation(async () => void order.push('lock'));
	signOut.mockReset().mockImplementation(async () => void order.push('out'));
});

test('sign-out calls lockAll before better-auth signOut', async () => {
	const session = useSessionStore();
	session.user = { id: 'u', email: 'a@b.c' };
	await session.signOut();
	expect(order).toEqual(['lock', 'out']);
	expect(session.user).toBeNull();
});

test('sign-out still signs out when locking fails (no WASM)', async () => {
	lockAll.mockRejectedValue(new Error('wasm failed'));
	const session = useSessionStore();
	session.user = { id: 'u', email: 'a@b.c' };
	await session.signOut().catch(() => {});
	expect(signOut).toHaveBeenCalledOnce();
	expect(session.user).toBeNull();
});

test('sign-out clears the local state even when the server sign-out fails, passkeysUnknown included', async () => {
	signOut.mockRejectedValue(new Error('offline'));
	const session = useSessionStore();
	session.user = { id: 'u', email: 'a@b.c' };
	session.passkeys = [{ id: 'p' }];
	session.passkeysUnknown = true;
	await session.signOut().catch(() => {});
	expect(session.user).toBeNull();
	expect(session.passkeys).toEqual([]);
	expect(session.passkeysUnknown).toBe(false);
});

test('wirecloud: sign-out asks for the end-session form first and returns it; local mode does not ask', async () => {
	const end = {
		endpoint: 'https://cloud.example/end',
		params: { id_token_hint: 'jwt', client_id: 'wirevault' },
	};
	const fetch = vi.fn(async () => {
		order.push('ask');
		return Response.json(end);
	});
	vi.stubGlobal('fetch', fetch);
	try {
		const session = useSessionStore();
		session.user = { id: 'u', email: 'a@b.c' };
		session.instance = {
			authMode: 'wirecloud',
			registration: 'closed',
			mail: false,
		};
		expect(await session.signOut()).toEqual(end);
		expect(order).toEqual(['ask', 'lock', 'out']);
		expect(fetch).toHaveBeenCalledWith('/api/v1/wirecloud/end-session', {
			signal: expect.any(AbortSignal) as AbortSignal,
		});

		// Unreachable: the sign-out stays local.
		fetch.mockRejectedValueOnce(new Error('offline'));
		expect(await session.signOut()).toBeNull();
		// No endpoint (no `sid`, no discovery): local too.
		fetch.mockResolvedValueOnce(Response.json({ endpoint: null }));
		expect(await session.signOut()).toBeNull();

		fetch.mockClear();
		session.instance = {
			authMode: 'local',
			registration: 'closed',
			mail: false,
		};
		expect(await session.signOut()).toBeNull();
		expect(fetch).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllGlobals();
	}
});

test('wirecloud: a hanging end-session request times out after 5 s and the sign-out stays local', async () => {
	const timeout = new AbortController();
	const spy = vi
		.spyOn(AbortSignal, 'timeout')
		.mockReturnValue(timeout.signal);
	vi.stubGlobal(
		'fetch',
		vi.fn(
			(_url: string, init: RequestInit) =>
				new Promise((_, reject) =>
					init.signal!.addEventListener('abort', () =>
						reject(new Error('aborted'))
					)
				)
		)
	);
	try {
		const session = useSessionStore();
		session.instance = {
			authMode: 'wirecloud',
			registration: 'closed',
			mail: false,
		};
		const out = session.signOut();
		timeout.abort();
		expect(await out).toBeNull();
		expect(spy).toHaveBeenCalledWith(5000);
		expect(order).toEqual(['lock', 'out']);
	} finally {
		vi.unstubAllGlobals();
		spy.mockRestore();
	}
});

test('load lists the passkeys for the 2fa setup only in local mode (WireCloud owns the factors there)', async () => {
	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c', twoFactorEnabled: false } },
	});
	listUserPasskeys.mockResolvedValue({ data: [], error: null });
	let authMode = 'wirecloud';
	vi.stubGlobal(
		'fetch',
		vi.fn(async () =>
			Response.json({
				authMode,
				registration: 'closed',
				mail: false,
				require2fa: true,
			})
		)
	);
	try {
		await useSessionStore().load();
		expect(listUserPasskeys).not.toHaveBeenCalled();
		authMode = 'local';
		await useSessionStore().load();
		expect(listUserPasskeys).toHaveBeenCalledOnce();
	} finally {
		vi.unstubAllGlobals();
	}
});
