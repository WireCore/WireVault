import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory } from 'vue-router';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';

vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn() },
}));

import { createDesktopRouter } from './router';
import { resetForTests, session } from './session';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

beforeEach(() => {
	setActivePinia(createPinia());
	resetForTests();
	mockIPC(() => null);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response('{"registration":"open"}'))
	);
});
afterEach(() => {
	clearMocks();
	vi.unstubAllGlobals();
});

const router = () => createDesktopRouter(createMemoryHistory());

test('locked, every page leads to unlocking', async () => {
	const r = router();
	for (const path of ['/', '/items/i1', '/health', '/settings', '/orgs/o1']) {
		await r.push(path);
		expect(r.currentRoute.value.name, path).toBe('unlock');
	}
});

test('unlocked, the pages open and unlocking leads home', async () => {
	useVaultStore().status = 'unlocked';
	const r = router();
	for (const [path, name] of [
		['/', 'home'],
		['/items/i1', 'item'],
		['/health', 'health'],
		['/transfer', 'transfer'],
		['/sends', 'sends'],
		['/orgs', 'orgs'],
		['/orgs/o1', 'org'],
		['/settings', 'settings'],
		['/unlock', 'home'],
		['/admin', 'home'],
	]) {
		await r.push(path);
		expect(r.currentRoute.value.name, path).toBe(name);
	}
});

test('locking (lock button, tray, auto-lock, expired session) goes to unlocking', async () => {
	const vault = useVaultStore();
	vault.status = 'unlocked';
	const r = router();
	await r.push('/health');
	vault.status = 'locked';
	await vi.waitFor(() => expect(r.currentRoute.value.name).toBe('unlock'));
});

test("the unlock screen's account name is the server's host", async () => {
	router();
	Object.assign(session, {
		state: 'connected',
		server: 'https://vault.example:8443',
		userId: 'u1',
	});
	await nextTick();
	expect(useSessionStore().user).toEqual({
		id: 'u1',
		email: '',
		name: 'vault.example:8443',
	});
});

test('the unlock row names the account, the host goes on the second line; the email stands in for a missing name', async () => {
	router();
	const base = {
		state: 'connected',
		server: 'https://vault.example:8443',
		userId: 'u1',
	};
	Object.assign(session, {
		...base,
		name: 'Jona Beck',
		email: 'jona@x.example',
	});
	await nextTick();
	expect(useSessionStore().user).toEqual({
		id: 'u1',
		email: 'jona@x.example',
		name: 'Jona Beck',
		host: 'vault.example:8443',
	});
	Object.assign(session, { userId: 'u2', name: '', email: 'jona@x.example' });
	await nextTick();
	expect(useSessionStore().user).toMatchObject({
		name: 'jona@x.example',
		host: 'vault.example:8443',
	});
	// A record from before has neither: the host stands in as before.
	Object.assign(session, { userId: 'u3', name: null, email: null });
	await nextTick();
	expect(useSessionStore().user).toEqual({
		id: 'u3',
		email: '',
		name: 'vault.example:8443',
	});
});

test("the web stores see the connected account; its instance comes from the app's server", async () => {
	router();
	const store = useSessionStore();
	expect(store.user).toBeNull();
	Object.assign(session, { state: 'connected', userId: 'u1' });
	await nextTick();
	expect(store.user).toEqual({ id: 'u1', email: '' });
	await vi.waitFor(() =>
		expect(store.instance).toEqual({ registration: 'open' })
	);
	Object.assign(session, { state: 'disconnected', userId: null });
	await nextTick();
	expect(store.user).toBeNull();
});
