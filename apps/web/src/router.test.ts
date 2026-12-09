import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory } from 'vue-router';

const getSession = vi.fn<() => Promise<unknown>>();
vi.mock('./lib/authClient', () => ({
	authClient: { getSession: () => getSession(), signOut: vi.fn() },
}));
const getMyKeys = vi.fn<() => Promise<unknown>>();
vi.mock('./lib/keysApi', () => ({ getMyKeys: () => getMyKeys() }));
vi.mock('./crypto/cryptoApi', () => ({ cryptoApi: { lockAll: vi.fn() } }));

import { createAppRouter } from './router';

function instance(registration: string) {
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				new Response(JSON.stringify({ registration, mail: false }))
			)
		)
	);
}

async function go(path: string) {
	setActivePinia(createPinia());
	const router = createAppRouter(createMemoryHistory());
	await router.push(path);
	return router.currentRoute.value.path;
}

beforeEach(() => {
	getMyKeys.mockResolvedValue({
		keyId: 1,
		publicKey: new Uint8Array(),
		wraps: [],
	});
	getSession.mockResolvedValue({ data: null });
});

test('router sends everyone to /setup while the instance has no account', async () => {
	instance('setup');
	expect(await go('/')).toBe('/setup');
	expect(await go('/login')).toBe('/setup');
});

test('router sends unauthenticated users to /login otherwise', async () => {
	instance('invite');
	expect(await go('/')).toBe('/login');
	expect(await go('/setup')).toBe('/login');
});

test('router lets a signed-in user in and keeps them off /login', async () => {
	instance('invite');
	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c' } },
	});
	expect(await go('/login')).toBe('/unlock');
});

test('router keeps a signed-in user with keys on /unlock until unlocked, and without keys on /master-password', async () => {
	instance('invite');
	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c' } },
	});
	expect(await go('/')).toBe('/unlock');
	expect(await go('/recover')).toBe('/recover');
	getMyKeys.mockResolvedValue(null);
	expect(await go('/')).toBe('/master-password');
	expect(await go('/unlock')).toBe('/master-password');
});
