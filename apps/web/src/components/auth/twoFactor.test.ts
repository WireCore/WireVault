import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { de, en } from '../../locales';

const authClient = vi.hoisted(() => ({
	signIn: { email: vi.fn() },
	signUp: { email: vi.fn() },
	signOut: vi.fn(),
	getSession: vi.fn(),
	twoFactor: {
		verifyTotp: vi.fn(),
		verifyBackupCode: vi.fn(),
		enable: vi.fn(),
		disable: vi.fn(),
		generateBackupCodes: vi.fn(),
	},
}));
vi.mock('../../lib/authClient', () => ({ authClient }));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn() },
}));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));

import LoginView from '../../views/LoginView.vue';
import SettingsView from '../../views/SettingsView.vue';
import TwoFactorSettings from './TwoFactorSettings.vue';
import { reauthenticate } from '../../lib/reauth';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const URI = `otpauth://totp/WireVault:a%40b.c?secret=${SECRET}&issuer=WireVault`;
const CODES = Array.from({ length: 10 }, (_, i) => `code${i}-abcde`);

const pages = [
	'home',
	'login',
	'recovery-codes',
	'settings',
	'transfer',
	'admin',
].map((name) => ({
	path: `/${name}`,
	name,
	component: { template: '<div />' },
}));

async function mountView(view: object, locale = 'en', url = '/login') {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: pages,
	});
	await router.push(url);
	const wrapper = mount(view, {
		global: {
			stubs: { AppFrame: { template: '<div><slot /></div>' } },
			plugins: [
				router,
				createI18n({
					legacy: false,
					locale,
					messages: { en, de },
				}),
			],
		},
	});
	return { router, wrapper };
}

const button = (w: ReturnType<typeof mount>, text: string) =>
	w.findAll('button').find((b) => b.text() === text)!;
const link = (w: ReturnType<typeof mount>, text: string) =>
	w.findAll('button, a').find((b) => b.text() === text)!;

async function signInToTotpStep(wrapper: ReturnType<typeof mount>) {
	authClient.signIn.email.mockResolvedValue({
		data: { twoFactorRedirect: true },
		error: null,
	});
	await wrapper.find('input[type=email]').setValue('a@b.c');
	await wrapper.find('input[type=password]').setValue('login-pw');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
}

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	authClient.getSession.mockResolvedValue({
		data: { user: { id: 'u1', email: 'a@b.c' } },
	});
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				new Response(JSON.stringify({ registration: 'invite' }))
			)
		)
	);
});

test('login with 2fa shows the totp step; a correct code reaches the vault, a wrong one shows an error', async () => {
	const { wrapper, router } = await mountView(LoginView);
	await signInToTotpStep(wrapper);
	expect(wrapper.text()).toContain(en.twoFactor.stepTitle);
	expect(wrapper.find('input[type=password]').exists()).toBe(false);

	authClient.twoFactor.verifyTotp.mockResolvedValueOnce({
		data: null,
		error: { code: 'INVALID_CODE', status: 401 },
	});
	await wrapper.find('input').setValue('000000');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(wrapper.text()).toContain(en.twoFactor.invalidCode);
	expect(router.currentRoute.value.name).not.toBe('home');

	authClient.twoFactor.verifyTotp.mockResolvedValueOnce({
		data: {},
		error: null,
	});
	await wrapper.find('input').setValue('123456');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	// Never asks the server to trust the device.
	expect(authClient.twoFactor.verifyTotp).toHaveBeenLastCalledWith({
		code: '123456',
	});
	expect(router.currentRoute.value.name).toBe('home');
});

test('a rate-limited verify says so', async () => {
	const { wrapper } = await mountView(LoginView);
	await signInToTotpStep(wrapper);
	authClient.twoFactor.verifyTotp.mockResolvedValue({
		data: null,
		error: { status: 429 },
	});
	await wrapper.find('input').setValue('123456');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(wrapper.text()).toContain(en.twoFactor.rateLimited);
});

test('backup code link switches the input and signs in', async () => {
	const { wrapper, router } = await mountView(LoginView);
	await signInToTotpStep(wrapper);
	await link(wrapper, en.twoFactor.useBackup).trigger('click');
	expect(wrapper.text()).toContain(en.twoFactor.backupLabel);
	authClient.twoFactor.verifyBackupCode.mockResolvedValue({
		data: {},
		error: null,
	});
	await wrapper.find('input').setValue('abcde-fghij');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(authClient.twoFactor.verifyBackupCode).toHaveBeenCalledWith({
		code: 'abcde-fghij',
	});
	expect(authClient.twoFactor.verifyTotp).not.toHaveBeenCalled();
	expect(router.currentRoute.value.name).toBe('home');
});

test('enable flow: password → qr and secret → confirm code → backup codes shown once', async () => {
	const session = useSessionStore();
	session.user = { id: 'u1', email: 'a@b.c' };
	authClient.twoFactor.enable.mockResolvedValue({
		data: { method: 'totp', totpURI: URI, backupCodes: CODES },
		error: null,
	});
	authClient.twoFactor.verifyTotp.mockResolvedValue({
		data: {},
		error: null,
	});
	const { wrapper } = await mountView(TwoFactorSettings);
	expect(wrapper.text()).toContain(en.twoFactor.title);
	expect(wrapper.text()).toContain(en.twoFactor.off);

	await button(wrapper, en.twoFactor.enable).trigger('click');
	await wrapper.find('input[type=password]').setValue('login-pw');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(authClient.twoFactor.enable).toHaveBeenCalledWith({
		password: 'login-pw',
	});
	// QR as SVG, secret as text in blocks of four, codes still hidden.
	expect(wrapper.find('svg').exists()).toBe(true);
	expect(wrapper.text()).toContain('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP');
	expect(wrapper.text()).not.toContain(CODES[0]);

	await wrapper.find('input').setValue('123456');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(authClient.twoFactor.verifyTotp).toHaveBeenCalledWith({
		code: '123456',
	});
	for (const code of CODES) expect(wrapper.text()).toContain(code);
	// Wording differs from the vault recovery codes.
	expect(wrapper.text()).toContain(en.twoFactor.codesTitle);
	expect(wrapper.text()).toContain(en.twoFactor.codesNote);

	const done = button(wrapper, en.twoFactor.codesDone);
	expect(done.attributes('disabled')).toBeDefined();
});

test('disable asks for the login password', async () => {
	const session = useSessionStore();
	session.user = { id: 'u1', email: 'a@b.c', twoFactorEnabled: true };
	authClient.twoFactor.disable.mockResolvedValue({ data: {}, error: null });
	const { wrapper } = await mountView(TwoFactorSettings);
	expect(wrapper.text()).toContain(en.twoFactor.on);
	await button(wrapper, en.twoFactor.disable).trigger('click');
	expect(authClient.twoFactor.disable).not.toHaveBeenCalled();
	expect(wrapper.text()).toContain(en.auth.loginPassword);
	await wrapper.find('input[type=password]').setValue('login-pw');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(authClient.twoFactor.disable).toHaveBeenCalledWith({
		password: 'login-pw',
	});
});

test('new backup codes need the login password and are shown', async () => {
	useSessionStore().user = {
		id: 'u1',
		email: 'a@b.c',
		twoFactorEnabled: true,
	};
	authClient.twoFactor.generateBackupCodes.mockResolvedValue({
		data: { backupCodes: CODES },
		error: null,
	});
	const { wrapper } = await mountView(TwoFactorSettings);
	await button(wrapper, en.twoFactor.newCodes).trigger('click');
	await wrapper.find('input[type=password]').setValue('login-pw');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(authClient.twoFactor.generateBackupCodes).toHaveBeenCalledWith({
		password: 'login-pw',
	});
	expect(wrapper.text()).toContain(CODES[3]);
});

test('reauth after A-RA includes the totp step', async () => {
	authClient.signIn.email.mockResolvedValue({
		data: { twoFactorRedirect: true },
		error: null,
	});
	expect(await reauthenticate('a@b.c', 'login-pw')).toBe('two-factor');
	authClient.signIn.email.mockResolvedValue({ data: {}, error: null });
	expect(await reauthenticate('a@b.c', 'login-pw')).toBe(true);
	authClient.signIn.email.mockResolvedValue({
		data: null,
		error: { code: 'INVALID_EMAIL_OR_PASSWORD' },
	});
	expect(await reauthenticate('a@b.c', 'login-pw')).toBe(false);

	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	const change = vi
		.fn()
		.mockRejectedValueOnce(
			Object.assign(new Error('A-RA'), { code: 'A-RA' })
		)
		.mockResolvedValueOnce(undefined);
	useVaultStore().changeMasterPassword = change;
	authClient.signIn.email.mockResolvedValue({
		data: { twoFactorRedirect: true },
		error: null,
	});
	authClient.twoFactor.verifyTotp.mockResolvedValue({
		data: {},
		error: null,
	});
	const { wrapper } = await mountView(SettingsView, 'en', '/home?tab=master');
	const form = wrapper.find('form[data-testid=master-form]');
	const [a, b] = form.findAll('input[type=password]');
	await a.setValue('new master password 1!');
	await b.setValue('new master password 1!');
	await form.trigger('submit');
	await flushPromises();

	const reauth = wrapper.find('form[data-testid=reauth-form]');
	await reauth.find('input[type=password]').setValue('login-pw');
	await reauth.trigger('submit');
	await flushPromises();
	expect(change).toHaveBeenCalledOnce();
	expect(wrapper.text()).toContain(en.twoFactor.stepTitle);

	await wrapper.find('form[data-testid=totp-form] input').setValue('123456');
	await wrapper.find('form[data-testid=totp-form]').trigger('submit');
	await flushPromises();
	expect(authClient.twoFactor.verifyTotp).toHaveBeenCalledWith({
		code: '123456',
	});
	expect(change).toHaveBeenCalledTimes(2);
});

test('the second step has a way back to the password form', async () => {
	const { wrapper } = await mountView(LoginView);
	await signInToTotpStep(wrapper);
	await button(wrapper, en.twoFactor.back).trigger('click');
	expect(wrapper.find('form[data-testid=totp-form]').exists()).toBe(false);
	expect(wrapper.find('input[type=password]').exists()).toBe(true);
});

test('cancelling the second step in settings abandons the reauth state and signs out (the session is gone)', async () => {
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	useVaultStore().changeMasterPassword = vi
		.fn()
		.mockRejectedValue(Object.assign(new Error('A-RA'), { code: 'A-RA' }));
	authClient.signIn.email.mockResolvedValue({
		data: { twoFactorRedirect: true },
		error: null,
	});
	const { wrapper, router } = await mountView(
		SettingsView,
		'en',
		'/home?tab=master'
	);
	const form = wrapper.find('form[data-testid=master-form]');
	const [a, b] = form.findAll('input[type=password]');
	await a.setValue('new master password 1!');
	await b.setValue('new master password 1!');
	await form.trigger('submit');
	await flushPromises();
	const reauth = wrapper.find('form[data-testid=reauth-form]');
	await reauth.find('input[type=password]').setValue('login-pw');
	await reauth.trigger('submit');
	await flushPromises();
	await button(wrapper, en.twoFactor.back).trigger('click');
	await flushPromises();
	expect(authClient.signOut).toHaveBeenCalled();
	expect(router.currentRoute.value.name).toBe('login');
});

test('a wrong login password is named as such', async () => {
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	authClient.twoFactor.enable.mockResolvedValue({
		data: null,
		error: { code: 'INVALID_PASSWORD', status: 400 },
	});
	const { wrapper } = await mountView(TwoFactorSettings);
	await button(wrapper, en.twoFactor.enable).trigger('click');
	await wrapper.find('input[type=password]').setValue('nope');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(wrapper.text()).toContain(en.twoFactor.wrongPassword);
	expect(wrapper.text()).not.toContain(en.errors.generic);
});

test('cancel in the code step drops the held-back backup codes', async () => {
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	authClient.twoFactor.enable.mockResolvedValue({
		data: { method: 'totp', totpURI: URI, backupCodes: CODES },
		error: null,
	});
	const { wrapper } = await mountView(TwoFactorSettings);
	await button(wrapper, en.twoFactor.enable).trigger('click');
	await wrapper.find('input[type=password]').setValue('login-pw');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	await button(wrapper, en.twoFactor.cancel).trigger('click');
	expect(wrapper.text()).not.toContain(CODES[0]);
	// The held-back codes are gone, not just hidden: a wrong code step later
	// must not reveal them. Confirming now has no setup to confirm.
	expect(wrapper.find('svg').exists()).toBe(false);
	expect(
		(wrapper.vm as unknown as { $: { setupState: { codes: string[] } } }).$
			.setupState.codes
	).toEqual([]);
});
