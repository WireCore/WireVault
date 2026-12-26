import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick, type EffectScope } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import type { StoredKeys } from '@wirevault/client/lib/keysApi';
import { useVaultStore } from '@wirevault/client/stores/vault';
import HelloUnlock from './HelloUnlock.vue';
import BiometricSection from '../settings/BiometricSection.vue';
import {
	biometric,
	disableBiometric,
	startBiometric,
	stampOf,
	unlockWithHello,
} from './biometric';
import { i18n } from '../i18n';
import { disconnect, resetForTests, session } from '../session';

const keys = vi.hoisted(() => ({
	current: null as StoredKeys | null,
	exported: new Uint8Array(0),
	// The master password check: the derived key's handle, or its error.
	openSealedAccount: vi.fn<(...args: unknown[]) => Promise<number>>(
		async () => 42
	),
	releaseKey: vi.fn<(handle: number) => Promise<void>>(async () => {}),
	// Handles the worker freed. Its `unlockAccount` keeps one account handle
	// and frees the vault's (1) for the new one, as crypto.worker.ts does.
	freed: new Set<number>(),
	unlockAccount: vi.fn<(...args: unknown[]) => Promise<number>>(),
}));
vi.mock('@wirevault/client/lib/keysApi', () => ({
	getMyKeys: vi.fn(async () => keys.current),
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: {
		lockAll: vi.fn(async () => {}),
		exportKey: vi.fn(async (handle: number) => {
			if (keys.freed.has(handle)) throw new Error('UNKNOWN_KEY');
			return keys.exported;
		}),
		unlockAccount: keys.unlockAccount,
		openSealedAccount: keys.openSealedAccount,
		releaseKey: keys.releaseKey,
	},
}));

const storedKeys = (keyId: number, envelope: string): StoredKeys => ({
	keyId,
	publicKey: new Uint8Array(32),
	dataKeyWrap: null,
	wraps: [
		{
			id: 'w1',
			type: 'password',
			label: null,
			usedAt: null,
			envelope,
			kdfSalt: new Uint8Array(16),
			kdfParams: { m: 1, t: 1, p: 1 },
		},
	],
	pending: null,
	sealed: [],
});

// The account key as Rust gives it back: base64url of 32 bytes of 7.
const KEY = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc';
// Rust's commands reject with the error's name, a string.
const rejected = (code: string) =>
	// eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
	Promise.reject(code);

type Call = { cmd: string; args: Record<string, unknown> };
let calls: Call[];
let hello: {
	available: boolean;
	wrap: boolean;
	// What `biometric_unlock` rejects with, else it answers KEY.
	error: string | null;
};
let scope: EffectScope;

beforeEach(() => {
	setActivePinia(createPinia());
	localStorage.clear();
	resetForTests();
	Object.assign(session, {
		state: 'connected',
		server: 'https://vault.example',
		userId: 'u1',
		sessionId: 's1',
	});
	localStorage.setItem(
		'wirevault:connection',
		JSON.stringify({
			server: 'https://vault.example',
			userId: 'u1',
			sessionId: 's1',
		})
	);
	i18n.global.locale.value = 'de';
	keys.current = storedKeys(1, 'wv1.argon.one');
	keys.exported = new Uint8Array(32).fill(7);
	keys.freed.clear();
	keys.unlockAccount.mockImplementation(async () => {
		keys.freed.add(1);
		return 43;
	});
	Object.assign(biometric, {
		available: false,
		enabled: false,
		notice: null,
	});
	calls = [];
	hello = { available: true, wrap: true, error: null };
	mockIPC((cmd, args) => {
		calls.push({ cmd, args: args as Record<string, unknown> });
		if (cmd === 'biometric_available') return hello.available;
		if (cmd === 'biometric_status') return hello.wrap;
		if (cmd === 'biometric_unlock')
			return hello.error ? rejected(hello.error) : KEY;
		if (cmd === 'biometric_disable') hello.wrap = false;
		if (cmd === 'biometric_enable') hello.wrap = true;
	});
	scope = effectScope();
});
afterEach(() => {
	scope.stop();
	clearMocks();
	document.body.innerHTML = '';
	vi.restoreAllMocks();
});

const start = () => scope.run(() => startBiometric())!;
// The stamp's digest (WebCrypto) settles outside the microtask queue.
const until = (check: () => unknown) =>
	vi.waitFor(async () => {
		await flushPromises();
		if (!check()) throw new Error('not yet');
	});
const sent = (cmd: string) => calls.filter((c) => c.cmd === cmd);

async function mountUnlock() {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: { render: () => null } },
			{ path: '/unlock', name: 'unlock', component: HelloUnlock },
		],
	});
	await router.push('/unlock');
	const page = mount(HelloUnlock, {
		attachTo: document.body,
		global: { plugins: [router, i18n] },
	});
	await flushPromises();
	return { page, router };
}

async function mountSettings() {
	const page = mount(BiometricSection, {
		attachTo: document.body,
		global: { plugins: [i18n] },
	});
	await flushPromises();
	return page;
}

test('the stamp changes with a new password wrap or a new account key', async () => {
	const one = await stampOf(storedKeys(1, 'wv1.argon.one'));
	expect(await stampOf(storedKeys(1, 'wv1.argon.one'))).toBe(one);
	expect(await stampOf(storedKeys(1, 'wv1.argon.two'))).not.toBe(one);
	expect(await stampOf(storedKeys(2, 'wv1.argon.one'))).not.toBe(one);
});

test('off Windows (Linux, macOS) neither the settings nor the unlock page offer it', async () => {
	hello.available = false;
	await start();
	await flushPromises();
	expect(biometric.available).toBe(false);
	expect(biometric.enabled).toBe(false);
	const settings = await mountSettings();
	expect(settings.find('[data-testid="biometric-section"]').exists()).toBe(
		false
	);
	expect(settings.text()).not.toContain('Windows Hello');
	const { page } = await mountUnlock();
	expect(page.find('[data-testid="hello-unlock"]').exists()).toBe(false);
});

test('the unlock button shows only when this account has a wrap; it unlocks with the unsealed key', async () => {
	hello.wrap = false;
	await start();
	await flushPromises();
	let mounted = await mountUnlock();
	expect(mounted.page.find('[data-testid="hello-unlock"]').exists()).toBe(
		false
	);
	mounted.page.unmount();

	hello.wrap = true;
	session.userId = 'u2';
	await flushPromises();
	expect(biometric.enabled).toBe(true);
	expect(sent('biometric_status').at(-1)?.args).toEqual({
		server: 'https://vault.example',
		userId: 'u2',
	});
	session.userId = 'u1';
	await flushPromises();
	const vault = useVaultStore();
	let given: Uint8Array | undefined;
	const unlockWithKey = vi
		.spyOn(vault, 'unlockWithKey')
		.mockImplementation(async (key) => {
			given = key;
			expect([...key]).toEqual(new Array(32).fill(7));
		});
	mounted = await mountUnlock();
	const button = mounted.page.get('[data-testid="hello-unlock"]');
	expect(button.text()).toBe('Mit Windows Hello entsperren');
	await button.trigger('click');
	await until(() => mounted.router.currentRoute.value.name === 'home');
	expect(sent('biometric_unlock')[0].args).toEqual({
		server: 'https://vault.example',
		userId: 'u1',
		stamp: await stampOf(keys.current!),
	});
	expect(unlockWithKey).toHaveBeenCalledOnce();
	// The key's bytes are wiped once the vault has it.
	expect([...given!]).toEqual(new Array(32).fill(0));
	expect(mounted.router.currentRoute.value.name).toBe('home');
	expect(mounted.page.find('[data-testid="hello-notice"]').exists()).toBe(
		false
	);
});

test('a canceled prompt says nothing and keeps Hello on', async () => {
	await start();
	await flushPromises();
	hello.error = 'canceled';
	const { page, router } = await mountUnlock();
	await page.get('[data-testid="hello-unlock"]').trigger('click');
	await until(() => sent('biometric_unlock').length);
	expect(router.currentRoute.value.name).toBe('unlock');
	expect(page.find('[data-testid="hello-notice"]').exists()).toBe(false);
	expect(biometric.enabled).toBe(true);
	expect(sent('biometric_disable')).toEqual([]);
});

test('after the third failure Rust removed the wrap: back to the password with a notice', async () => {
	await start();
	await flushPromises();
	hello.error = 'failed';
	const { page } = await mountUnlock();
	await page.get('[data-testid="hello-unlock"]').trigger('click');
	await until(() => biometric.notice);
	expect(page.get('[data-testid="hello-notice"]').text()).toContain(
		'nicht geklappt'
	);
	expect(biometric.enabled).toBe(true);
	hello.error = 'removed';
	await page.get('[data-testid="hello-unlock"]').trigger('click');
	await until(() => biometric.notice === 'removed');
	expect(page.get('[data-testid="hello-notice"]').text()).toContain(
		'nach drei Fehlversuchen'
	);
	expect(page.find('[data-testid="hello-unlock"]').exists()).toBe(false);
});

test('a broken wrap file is reported, turns Hello off and leaves it to be set up anew', async () => {
	await start();
	await flushPromises();
	hello.error = 'broken';
	const { page } = await mountUnlock();
	await page.get('[data-testid="hello-unlock"]').trigger('click');
	await until(() => biometric.notice);
	expect(biometric.notice).toBe('broken');
	expect(page.get('[data-testid="hello-notice"]').text()).toContain(
		'beschädigt'
	);
	expect(page.find('[data-testid="hello-unlock"]').exists()).toBe(false);
});

test('a changed master password (Rust saw another stamp) turns it off with a notice', async () => {
	await start();
	await flushPromises();
	keys.current = storedKeys(1, 'wv1.argon.new-password');
	hello.error = 'changed';
	const { page } = await mountUnlock();
	await page.get('[data-testid="hello-unlock"]').trigger('click');
	await until(() => biometric.notice);
	expect(page.get('[data-testid="hello-notice"]').text()).toContain(
		'Master-Passwort oder dein Kontoschlüssel hat sich geändert'
	);
	expect(page.find('[data-testid="hello-unlock"]').exists()).toBe(false);
});

test('a renewed account key (the key check fails) deletes the wrap and falls back to the password', async () => {
	await start();
	await flushPromises();
	vi.spyOn(useVaultStore(), 'unlockWithKey').mockRejectedValue(
		new Error('KEY_MISMATCH')
	);
	const { page, router } = await mountUnlock();
	await page.get('[data-testid="hello-unlock"]').trigger('click');
	await until(() => biometric.notice);
	expect(sent('biometric_disable')[0].args).toEqual({
		server: 'https://vault.example',
		userId: 'u1',
	});
	expect(router.currentRoute.value.name).toBe('unlock');
	expect(page.get('[data-testid="hello-notice"]').text()).toContain(
		'hat sich geändert'
	);
	expect(page.find('[data-testid="hello-unlock"]').exists()).toBe(false);
});

test('an unreachable server keeps the wrap', async () => {
	await start();
	await flushPromises();
	vi.spyOn(useVaultStore(), 'unlockWithKey').mockRejectedValue(
		new TypeError('fetch failed')
	);
	expect(await unlockWithHello()).toBe(false);
	expect(biometric.notice).toBe('failed');
	expect(sent('biometric_disable')).toEqual([]);
});

test('settings: switching on asks for the master password, checks it, then seals the account key', async () => {
	hello.wrap = false;
	await start();
	await flushPromises();
	const vault = useVaultStore();
	vault.status = 'unlocked';
	vi.spyOn(vault, 'unlockedKeys').mockReturnValue({
		handle: 1,
		publicKey: new Uint8Array(32),
		keyId: 1,
		dataKeyWrap: null,
	});
	// The open vault is never unlocked again: only the key is derived.
	const unlock = vi.spyOn(vault, 'unlock');
	keys.openSealedAccount
		.mockRejectedValueOnce(new Error('DECRYPT_FAILED'))
		.mockResolvedValue(42);
	const page = await mountSettings();
	expect(page.get('h2').text()).toBe('Windows Hello');
	expect(page.find('[data-testid="biometric-confirm"]').exists()).toBe(false);
	await page.get('[data-testid="biometric-enabled"]').trigger('click');
	await flushPromises();
	const form = page.get('[data-testid="biometric-confirm"]');
	await form.get('input').setValue('wrong');
	await form.trigger('submit');
	await until(() => page.find('[data-testid="biometric-error"]').exists());
	expect(keys.openSealedAccount).toHaveBeenLastCalledWith(
		'u1',
		1,
		'password',
		'wrong',
		keys.current!.wraps[0],
		keys.current!.publicKey
	);
	expect(page.get('[data-testid="biometric-error"]').text()).toBe(
		'Das Master-Passwort stimmt nicht.'
	);
	expect(sent('biometric_enable')).toEqual([]);
	await page.get('[data-testid="biometric-confirm"] input').setValue('right');
	await page.get('[data-testid="biometric-confirm"]').trigger('submit');
	await until(() => biometric.enabled);
	expect(keys.openSealedAccount.mock.lastCall?.[3]).toBe('right');
	// The open vault's account handle (1) stays alive: no kept unlock.
	expect(keys.unlockAccount).not.toHaveBeenCalled();
	expect(keys.freed.has(1)).toBe(false);
	// The checked key goes at once; the vault stayed as it was.
	expect(keys.releaseKey).toHaveBeenCalledWith(42);
	expect(unlock).not.toHaveBeenCalled();
	expect(sent('biometric_enable')[0].args).toEqual({
		server: 'https://vault.example',
		userId: 'u1',
		stamp: await stampOf(keys.current!),
		accountKey: KEY,
	});
	// The exported bytes are wiped.
	expect([...keys.exported]).toEqual(new Array(32).fill(0));
	expect(biometric.enabled).toBe(true);
	expect(page.find('[data-testid="biometric-confirm"]').exists()).toBe(false);
	expect(page.find('[data-testid="biometric-error"]').exists()).toBe(false);

	// Off: the wrap and the Hello key go.
	await page.get('[data-testid="biometric-enabled"]').trigger('click');
	await flushPromises();
	expect(sent('biometric_disable')).toHaveLength(1);
	expect(biometric.enabled).toBe(false);
});

test('settings: a canceled Hello prompt leaves it off', async () => {
	hello.wrap = false;
	await start();
	await flushPromises();
	const vault = useVaultStore();
	vault.status = 'unlocked';
	vi.spyOn(vault, 'unlockedKeys').mockReturnValue({
		handle: 1,
		publicKey: new Uint8Array(32),
		keyId: 1,
		dataKeyWrap: null,
	});
	vi.spyOn(vault, 'unlock').mockResolvedValue(undefined);
	mockIPC((cmd) => {
		if (cmd === 'biometric_enable') return rejected('canceled');
		return cmd === 'biometric_available';
	});
	const page = await mountSettings();
	await page.get('[data-testid="biometric-enabled"]').trigger('click');
	await flushPromises();
	await page.get('[data-testid="biometric-confirm"] input').setValue('right');
	await page.get('[data-testid="biometric-confirm"]').trigger('submit');
	await until(() => page.find('[data-testid="biometric-error"]').exists());
	expect(page.get('[data-testid="biometric-error"]').text()).toContain(
		'abgebrochen'
	);
	expect(biometric.enabled).toBe(false);
});

test('switching on needs an unlocked vault', async () => {
	await start();
	await flushPromises();
	const { enableBiometric } = await import('./biometric');
	await expect(enableBiometric('pw')).rejects.toThrow('LOCKED');
	expect(sent('biometric_enable')).toEqual([]);
});

test('disconnecting deletes the account wrap and the Hello key', async () => {
	await start();
	await flushPromises();
	expect(await disconnect()).toBe(true);
	expect(sent('biometric_disable').map((c) => c.args)).toEqual([
		{ server: 'https://vault.example', userId: 'u1' },
	]);
	expect(session.leftovers).toEqual([]);
});

test('a renewed account key seen while unlocked (K-PF) deletes the wrap', async () => {
	await start();
	await flushPromises();
	expect(biometric.enabled).toBe(true);
	useVaultStore().keyChanged = true;
	await nextTick();
	await flushPromises();
	expect(sent('biometric_disable')).toHaveLength(1);
	expect(biometric.enabled).toBe(false);
	await disableBiometric();
	expect(sent('biometric_disable')).toHaveLength(2);
});
