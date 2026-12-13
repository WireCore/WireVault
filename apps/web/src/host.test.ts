import { expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';

const authSignOut = vi.hoisted(() => vi.fn());
vi.mock('./lib/authClient', () => ({
	authClient: { signOut: authSignOut },
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn() },
}));

import { createWebHost } from './host';
import * as endSession from './endSession';
import { useSessionStore } from '@wirevault/client/stores/session';

const routes = ['login', 'other'].map((name) => ({
	path: `/${name}`,
	name,
	component: { template: '<div />' },
}));

test('web host signs out locally and goes to the login page', async () => {
	setActivePinia(createPinia());
	authSignOut.mockResolvedValue({});
	const router = createRouter({ history: createMemoryHistory(), routes });
	const host = createWebHost(router);
	expect(host.kind).toBe('web');
	await host.signOut();
	expect(authSignOut).toHaveBeenCalled();
	expect(router.currentRoute.value.name).toBe('login');
});

test('web host goes to the WireCloud end-session address when the store returns one', async () => {
	setActivePinia(createPinia());
	const end = { endpoint: 'https://cloud.test/end', params: { a: 'b' } };
	vi.spyOn(useSessionStore(), 'signOut').mockResolvedValue(end);
	const post = vi.spyOn(endSession, 'postEndSession').mockReturnValue();
	const router = createRouter({ history: createMemoryHistory(), routes });
	await router.push('/other');
	await createWebHost(router).signOut();
	expect(post).toHaveBeenCalledWith(end);
	expect(router.currentRoute.value.name).toBe('other');
});

test('web host opens web app paths in the same tab', async () => {
	const router = createRouter({ history: createMemoryHistory(), routes });
	createWebHost(router).openWebApp('/other');
	await router.isReady();
	await vi.waitFor(() =>
		expect(router.currentRoute.value.path).toBe('/other')
	);
});
