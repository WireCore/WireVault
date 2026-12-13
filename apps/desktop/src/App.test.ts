import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import type { App } from 'vue';
import { createMemoryHistory, type Router } from 'vue-router';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';

// The whole app as main.ts builds it, against a fake server; only the
// crypto core is stubbed.
const crypto = vi.hoisted(() => ({
	unlockAccount: vi.fn(async () => 1),
	proveKeyPossession: vi.fn(async () => new Uint8Array(32)),
	publicKeyOf: vi.fn(async () => new Uint8Array(3)),
	releaseKey: vi.fn(),
	lockAll: vi.fn(async () => {}),
	fingerprint: vi.fn(async () => 'aa'),
}));
vi.mock('@wirevault/client/crypto/cryptoApi', async (original) => ({
	...(await original<object>()),
	cryptoApi: crypto,
}));

// The WebView's IndexedDB (the offline copy) in memory: jsdom has none.
vi.mock('@wirevault/client/lib/idb', () => {
	const values = new Map<string, unknown>();
	return {
		idbItem: (key: string) => ({
			getValue: async () => values.get(key) ?? null,
			setValue: async (value: unknown) => void values.set(key, value),
			removeValue: async () => void values.delete(key),
		}),
	};
});

import { createDesktopApp } from './app';
import { startClient } from './client';
import { i18n } from './i18n';
import { resetForTests, restore } from './session';
import { useHealthStore } from '@wirevault/client/stores/health';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useVaultStore } from '@wirevault/client/stores/vault';

const SERVER = 'https://vault.example';
const ACCOUNT = { server: SERVER, userId: 'u1', sessionId: 's1' };

let requests: string[];
let rust: { cmd: string; args: unknown }[];
let keysStatus: number;
let app: App;
let router: Router;

const json = (status: number, body?: unknown) =>
	new Response(body === undefined ? null : JSON.stringify(body), {
		status,
	});
// What the server answers; anything else is an empty list.
function server(url: string, init?: RequestInit) {
	const method = init?.method ?? 'GET';
	requests.push(`${method} ${url}`);
	const path = url.replace(SERVER, '');
	if (path === '/api/v1/instance')
		return json(200, { registration: 'open', mail: true });
	if (path === '/api/v1/keys/me')
		return keysStatus === 200
			? json(200, {
					keyId: 1,
					publicKey: 'AAAA',
					wraps: [
						{
							id: 'w1',
							type: 'password',
							label: null,
							usedAt: null,
							kdfSalt: 'AAAA',
							kdfParams: { m: 8, t: 1, p: 1 },
							envelope: 'wv1',
						},
					],
				})
			: json(keysStatus, { code: 'A-NA' });
	if (path === '/api/v1/keys/me/proof/challenge')
		return json(200, { id: 'c1', serverPublicKey: 'AAAA', nonce: 'AAAA' });
	if (method !== 'GET') return json(204);
	return json(200, []);
}

beforeEach(async () => {
	requests = [];
	rust = [];
	keysStatus = 200;
	document.body.innerHTML = '<div id="app"></div>';
	localStorage.clear();
	localStorage.setItem('wirevault:connection', JSON.stringify(ACCOUNT));
	resetForTests();
	mockIPC(
		(cmd, args) => {
			rust.push({ cmd, args });
			return cmd === 'session_token' ? 't0ken' : null;
		},
		{ shouldMockEvents: true }
	);
	const fetch = vi.fn(
		async (url: string | URL | Request, init?: RequestInit) =>
			server(url instanceof Request ? url.url : String(url), init)
	);
	// Global too: a cookie call (better-auth) would go there.
	vi.stubGlobal('fetch', fetch);
	startClient({
		fetch,
		createCryptoBackend: () => () => Promise.reject(new Error('stub')),
	});
	i18n.global.locale.value = 'de';
	await restore();
	({ app, router } = createDesktopApp(createMemoryHistory()));
	vi.spyOn(useItemsStore(), 'load').mockResolvedValue();
	vi.spyOn(useHealthStore(), 'run').mockResolvedValue();
	vi.spyOn(useOrgsStore(), 'start').mockReturnValue();
});
afterEach(() => {
	app.unmount();
	clearMocks();
	vi.unstubAllGlobals();
});

async function open(path: string) {
	app.mount('#app');
	await router.push(path);
	await flushPromises();
}
const text = () => document.body.textContent ?? '';
const has = (id: string) =>
	!!document.body.querySelector(`[data-testid="${id}"]`);
const button = (label: string) =>
	[...document.body.querySelectorAll('button')].find(
		(b) => b.textContent?.trim() === label
	)!;
const cookieCalls = () => requests.filter((r) => r.includes('/api/auth'));
const opened = () =>
	rust.filter((c) => c.cmd === 'open_web_app').map((c) => c.args);

async function unlock(password = 'master password') {
	const input = document.body.querySelector<HTMLInputElement>(
		'input[type="password"]'
	)!;
	input.value = password;
	input.dispatchEvent(new Event('input'));
	document.body.querySelector('form')!.requestSubmit();
	await flushPromises();
	await flushPromises();
}

test('not connected, the app shows the connect page', async () => {
	localStorage.clear();
	resetForTests();
	await open('/');
	expect(document.body.querySelector('h2')?.textContent).toBe('WireVault');
	expect(button('Im Browser verbinden')).toBeTruthy();
});

test('connected and locked, the app asks for the master password; a forgotten one is recovered in the web app', async () => {
	await open('/');
	expect(router.currentRoute.value.name).toBe('unlock');
	expect(text()).toContain('Tresor entsperren');
	button('Master-Passwort vergessen? Recovery-Code verwenden').click();
	await flushPromises();
	expect(opened()).toEqual([{ path: '/recover' }]);
	expect(cookieCalls()).toEqual([]);
});

test('unlocking proves the key for the own session and opens the vault', async () => {
	await open('/');
	await unlock();
	expect(crypto.unlockAccount).toHaveBeenCalledWith(
		'u1',
		1,
		'password',
		'master password',
		expect.anything(),
		expect.anything()
	);
	expect(requests).toContain(`POST ${SERVER}/api/v1/keys/me/proof/challenge`);
	expect(requests).toContain(`POST ${SERVER}/api/v1/keys/me/proof`);
	await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('home'));
	expect(useVaultStore().status).toBe('unlocked');
	expect(button('Sperren')).toBeTruthy();
	expect(cookieCalls()).toEqual([]);
});

test('a 401 while unlocking ends the session: back to connecting, marked expired', async () => {
	keysStatus = 401;
	await open('/');
	await unlock();
	expect(has('connect-expired')).toBe(true);
	expect(text()).toContain(
		'Die Sitzung für https://vault.example ist beendet'
	);
	expect(rust.map((c) => c.cmd)).toContain('session_forget');
	expect(useVaultStore().status).toBe('locked');
});

test.each([
	['/', 'Sperren'],
	['/items/i1', 'Wähle einen Eintrag'],
	['/health', 'Sicherheitsbericht'],
	['/transfer', 'Export und Import'],
	['/orgs', 'Organisationen'],
	['/orgs/o1', 'Acme'],
	['/settings', 'Server und Konto'],
])(
	'unlocked, %s renders without any cookie (/api/auth) call',
	async (path, shows) => {
		await open('/');
		await unlock();
		Object.defineProperty(useOrgsStore(), 'orgs', {
			value: [
				{
					id: 'o1',
					name: 'Acme',
					role: 'owner',
					policy: { adminsSeeAllVaults: false },
					orgKey: null,
					membership: { memberId: 'm1', key: null },
					teams: [],
					status: 'ready',
				},
			],
		});
		await router.push(path);
		await flushPromises();
		expect(router.currentRoute.value.path).toBe(path);
		expect(text()).toContain(shows);
		expect(cookieCalls()).toEqual([]);
	}
);

test('actions that need a fresh cookie session open the web app instead', async () => {
	await open('/');
	await unlock();
	await router.push('/orgs');
	await flushPromises();
	expect(has('org-create')).toBe(false);
	button('In der Web-App öffnen').click();
	await router.push('/settings');
	await flushPromises();
	button('Konto in der Web-App verwalten').click();
	await flushPromises();
	expect(opened()).toEqual([{ path: '/orgs' }, { path: '/settings' }]);
	expect(has('reauth-form')).toBe(false);
	expect(cookieCalls()).toEqual([]);
});

test('the tray item "Sperren" locks the vault and leads to unlocking', async () => {
	const { onTrayLock } = await import('./host');
	await onTrayLock();
	await open('/');
	await unlock();
	const { emit } = await import('@tauri-apps/api/event');
	await emit('vault://lock');
	await flushPromises();
	expect(useVaultStore().status).toBe('locked');
	expect(router.currentRoute.value.name).toBe('unlock');
});

test('settings: disconnecting locks, ends the session and goes back to connecting', async () => {
	await open('/');
	await unlock();
	await router.push('/settings');
	await flushPromises();
	expect(text()).toContain(SERVER);
	expect(text()).toContain('u1');
	button('Trennen').click();
	await flushPromises();
	await flushPromises();
	expect(requests).toContain(`DELETE ${SERVER}/api/v1/sessions/s1`);
	expect(useVaultStore().status).toBe('locked');
	expect(button('Im Browser verbinden')).toBeTruthy();
});

test('offline, the app unlocks with the copy of the keys and shows "Offline"', async () => {
	const { offlineFetch, typeErrors } = await import('./offline');
	const { lockVault } = await import('./host');
	let down = false;
	startClient({
		fetch: offlineFetch(
			typeErrors(async (url, init) => {
				// The HTTP plugin rejects with a string.
				// eslint-disable-next-line @typescript-eslint/only-throw-error
				if (down) throw 'error sending request';
				return server(
					url instanceof Request ? url.url : String(url),
					init
				);
			})
		),
		createCryptoBackend: () => () => Promise.reject(new Error('stub')),
	});
	// As main.ts: the client first, then the stored connection.
	await restore();
	await open('/');
	await unlock();
	await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('home'));
	expect(has('offline')).toBe(false);
	await lockVault();
	await flushPromises();

	down = true;
	vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 });
	try {
		await unlock();
		await vi.waitFor(() =>
			expect(router.currentRoute.value.name).toBe('home')
		);
	} finally {
		vi.useRealTimers();
	}
	expect(useVaultStore().status).toBe('unlocked');
	expect(has('offline')).toBe(true);
	expect(text()).toContain(
		'Offline: Du siehst den zuletzt synchronisierten Stand.'
	);
});
