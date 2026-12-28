import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory } from 'vue-router';

const getSession = vi.fn<() => Promise<unknown>>();
vi.mock('./lib/authClient', () => ({
	authClient: { getSession: () => getSession(), signOut: vi.fn() },
}));
const getMyKeys = vi.fn<() => Promise<unknown>>();
vi.mock('@wirevault/client/lib/keysApi', () => ({
	getMyKeys: () => getMyKeys(),
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn() },
}));

import { createAppRouter } from './router';
import { useVaultStore } from '@wirevault/client/stores/vault';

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

async function go(path: string, resume?: () => Promise<void>) {
	setActivePinia(createPinia());
	const router = createAppRouter(createMemoryHistory(), resume);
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

test('a page load that resumes the vault stays on its address; without a session or keys nothing is resumed', async () => {
	instance('invite');
	const resume = vi.fn(() => {
		useVaultStore().status = 'unlocked';
		return Promise.resolve();
	});
	expect(await go('/generator', resume)).toBe('/login');
	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c' } },
	});
	getMyKeys.mockResolvedValueOnce(null);
	expect(await go('/generator', resume)).toBe('/master-password');
	expect(resume).not.toHaveBeenCalled();
	expect(await go('/generator', resume)).toBe('/generator');
	expect(await go('/generator', () => Promise.resolve())).toBe('/unlock');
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

test('admin route is hidden and guarded for non-admins', async () => {
	instance('invite');
	const open = async (role: string) => {
		getSession.mockResolvedValue({
			data: { user: { id: 'u', email: 'a@b.c', instanceRole: role } },
		});
		setActivePinia(createPinia());
		const vault = useVaultStore();
		vault.checked = true;
		vault.status = 'unlocked';
		const router = createAppRouter(createMemoryHistory());
		await router.push('/admin');
		return router.currentRoute.value.path;
	};
	expect(await open('user')).toBe('/');
	expect(await open('admin')).toBe('/admin');
});

test('reset-password is reachable without a session', async () => {
	instance('invite');
	expect(await go('/reset-password/TOK')).toBe('/reset-password/TOK');
});

test('a network error in vault.init leads to /offline instead of a blank page', async () => {
	instance('invite');
	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c' } },
	});
	getMyKeys.mockRejectedValue(new TypeError('Failed to fetch'));
	expect(await go('/settings')).toBe('/offline');
	// "Try again" goes back to the wanted page once the server answers.
	getMyKeys.mockResolvedValue({
		keyId: 1,
		publicKey: new Uint8Array(),
		wraps: [],
	});
	expect(await go('/settings')).toBe('/unlock');
});

test('router redirects every route except setup, sign-out and public ones while 2fa is missing', async () => {
	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c', instanceRole: 'admin' } },
	});
	const passkeys = vi.fn();
	// Only the passkey list tells whether the account has a second factor.
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				new Response(
					JSON.stringify({
						registration: 'invite',
						mail: false,
						require2fa: true,
					})
				)
			)
		)
	);
	const { authClient } = await import('./lib/authClient');
	(authClient as unknown as { passkey: unknown }).passkey = {
		listUserPasskeys: passkeys,
	};
	passkeys.mockResolvedValue({ data: [], error: null });
	for (const path of ['/', '/settings', '/admin', '/items/x', '/login'])
		expect(await go(path)).toBe('/two-factor-setup');
	expect(await go('/two-factor-setup')).toBe('/two-factor-setup');
	expect(await go('/reset-password/TOK')).toBe('/reset-password/TOK');
	// With a passkey the account is let through.
	passkeys.mockResolvedValue({ data: [{ id: 'p' }], error: null });
	expect(await go('/settings')).toBe('/unlock');
});

test('a failing passkey list counts as unknown: no redirect to the setup', async () => {
	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c', instanceRole: 'admin' } },
	});
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				new Response(
					JSON.stringify({
						registration: 'invite',
						mail: false,
						require2fa: true,
					})
				)
			)
		)
	);
	const { authClient } = await import('./lib/authClient');
	(authClient as unknown as { passkey: unknown }).passkey = {
		listUserPasskeys: vi
			.fn()
			.mockResolvedValue({ data: null, error: { status: 500 } }),
	};
	expect(await go('/settings')).toBe('/unlock');
});

test('the org invitation page is open to signed-out visitors and sends keyless users to the key setup and back', async () => {
	instance('invite');
	expect(await go('/invite/org/inv1')).toBe('/invite/org/inv1');
	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c' } },
	});
	getMyKeys.mockResolvedValue(null);
	setActivePinia(createPinia());
	const router = createAppRouter(createMemoryHistory());
	await router.push('/invite/org/inv1');
	expect(router.currentRoute.value.path).toBe('/master-password');
	expect(router.currentRoute.value.query.to).toBe('/invite/org/inv1');
});

test('wirecloud mode: the local sign-up, setup, reset, 2fa, invitation and admin pages lead to /login or /', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				new Response(
					JSON.stringify({
						authMode: 'wirecloud',
						wirecloudUrl: 'https://cloud.example.com',
						registration: 'closed',
						mail: false,
						require2fa: false,
					})
				)
			)
		)
	);
	for (const path of [
		'/register',
		'/setup',
		'/reset-password/TOK',
		'/two-factor-setup',
		'/invite/org/inv1',
		'/admin',
	])
		expect(await go(path)).toBe('/login');
	expect(await go('/login')).toBe('/login');

	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c', instanceRole: 'admin' } },
	});
	const open = async (path: string) => {
		setActivePinia(createPinia());
		const vault = useVaultStore();
		vault.checked = true;
		vault.status = 'unlocked';
		const router = createAppRouter(createMemoryHistory());
		await router.push(path);
		return router.currentRoute.value.path;
	};
	for (const path of [
		'/register',
		'/setup',
		'/reset-password/TOK',
		'/two-factor-setup',
		'/invite/org/inv1',
		'/admin',
	])
		expect(await open(path)).toBe('/');
	expect(await open('/settings')).toBe('/settings');
});

test('the extension connect page needs a sign-in but no unlocked vault', async () => {
	instance('invite');
	expect(await go('/connect-extension')).toBe('/login');
	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c' } },
	});
	expect(await go('/connect-extension')).toBe('/connect-extension');
});

test('the desktop connect page needs a sign-in but no unlocked vault and keeps its query through the sign-in', async () => {
	instance('invite');
	const path = '/connect-desktop?port=45123&state=s&challenge=c';
	setActivePinia(createPinia());
	const router = createAppRouter(createMemoryHistory());
	await router.push(path);
	expect(router.currentRoute.value.path).toBe('/login');
	expect(router.currentRoute.value.query.to).toBe(path);

	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c' } },
	});
	expect(await go('/connect-desktop')).toBe('/connect-desktop');
});

test('the CLI connect page needs a sign-in but no unlocked vault and keeps its query through the sign-in', async () => {
	instance('invite');
	const path = '/connect-cli?mode=paste&state=s&challenge=c';
	setActivePinia(createPinia());
	const router = createAppRouter(createMemoryHistory());
	await router.push(path);
	expect(router.currentRoute.value.path).toBe('/login');
	expect(router.currentRoute.value.query.to).toBe(path);

	getSession.mockResolvedValue({
		data: { user: { id: 'u', email: 'a@b.c' } },
	});
	expect(await go('/connect-cli')).toBe('/connect-cli');
});
