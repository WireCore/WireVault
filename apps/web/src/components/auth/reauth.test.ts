import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { de, en } from '../../locales';

const authClient = vi.hoisted(() => ({
	signIn: { email: vi.fn(), passkey: vi.fn(), sso: vi.fn() },
	signUp: { email: vi.fn() },
	signOut: vi.fn(),
	getSession: vi.fn(),
	twoFactor: {
		enable: vi.fn(),
		verifyTotp: vi.fn(),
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
import RecoverView from '../../views/RecoverView.vue';
import SettingsView from '../../views/SettingsView.vue';
import ReauthPrompt from './ReauthPrompt.vue';
import TwoFactorSettings from './TwoFactorSettings.vue';
import { reauthenticate, reauthenticateWithPasskey } from '../../lib/reauth';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

const pages = [
	'home',
	'login',
	'unlock',
	'recovery-codes',
	'recover',
	'recovery-wait',
	'settings',
	'transfer',
	'admin',
].map((name) => ({
	path: `/${name}`,
	name,
	component: { template: '<div />' },
}));

async function mountView(view: object, url = '/home') {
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
					locale: 'en',
					messages: { en, de },
				}),
			],
		},
	});
	await flushPromises();
	return { router, wrapper };
}

const button = (w: ReturnType<typeof mount>, text: string) =>
	w.findAll('button').find((b) => b.text() === text)!;
const ok = (data: unknown = {}) => ({ data, error: null });
const refused = (code: string, status = 403) => ({
	data: null,
	error: { code, status },
});
const reauthRequired = () => Object.assign(new Error('A-RA'), { code: 'A-RA' });

beforeEach(() => {
	vi.resetAllMocks();
	vi.unstubAllGlobals();
	setActivePinia(createPinia());
	useSessionStore().user = {
		id: 'u1',
		email: 'a@b.c',
		twoFactorEnabled: true,
	};
	authClient.signOut.mockResolvedValue(ok());
});

/// Settings with a master password change that wants a fresh session once.
async function settingsAtReauth() {
	const change = vi
		.fn()
		.mockRejectedValueOnce(reauthRequired())
		.mockResolvedValueOnce(undefined);
	useVaultStore().changeMasterPassword = change;
	const mounted = await mountView(SettingsView, '/home?tab=master');
	const form = mounted.wrapper.find('form[data-testid=master-form]');
	for (const input of form.findAll('input[type=password]'))
		await input.setValue('new master password 1!');
	await form.trigger('submit');
	await flushPromises();
	return { ...mounted, change };
}

async function submitLoginPassword(wrapper: ReturnType<typeof mount>) {
	const reauth = wrapper.find('form[data-testid=reauth-form]');
	await reauth.find('input[type=password]').setValue('login-pw');
	await reauth.trigger('submit');
	await flushPromises();
}

test('reauthenticate maps A-PK to passkey; a passkey sign-in counts only for the same account', async () => {
	authClient.signIn.email.mockResolvedValue(refused('A-PK'));
	expect(await reauthenticate('a@b.c', 'pw')).toBe('passkey');

	authClient.signIn.passkey.mockResolvedValue(ok({ user: { id: 'u1' } }));
	expect(await reauthenticateWithPasskey('u1')).toBe(true);
	expect(authClient.signOut).not.toHaveBeenCalled();

	authClient.signIn.passkey.mockResolvedValue(ok({ user: { id: 'u2' } }));
	expect(await reauthenticateWithPasskey('u1')).toBe('foreign');

	authClient.signIn.passkey.mockResolvedValue(refused('AUTH_FAILED', 400));
	expect(await reauthenticateWithPasskey('u1')).toBe(false);
});

test('login: a password sign-in refused with A-PK says the account uses a passkey and offers the passkey button', async () => {
	vi.stubGlobal('PublicKeyCredential', class {});
	useSessionStore().user = null;
	authClient.signIn.email.mockResolvedValue(refused('A-PK'));
	const { wrapper } = await mountView(LoginView, '/login');
	await wrapper.find('input[type=email]').setValue('a@b.c');
	await wrapper.find('input[type=password]').setValue('login-pw');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(wrapper.text()).toContain(en.errors['A-PK']);
	expect(button(wrapper, en.passkey.signIn).exists()).toBe(true);
});

test('fresh-session step: A-PK switches to the passkey at once, and the action runs again', async () => {
	authClient.signIn.email.mockResolvedValue(refused('A-PK'));
	authClient.signIn.passkey.mockResolvedValue(ok({ user: { id: 'u1' } }));
	const { wrapper, change } = await settingsAtReauth();
	await submitLoginPassword(wrapper);
	expect(authClient.signIn.passkey).toHaveBeenCalledOnce();
	expect(change).toHaveBeenCalledTimes(2);
	expect(wrapper.find('form[data-testid=reauth-form]').exists()).toBe(false);
});

test('fresh-session step: a failed passkey after A-PK names it; "Confirm with a passkey" then works', async () => {
	vi.stubGlobal('PublicKeyCredential', class {});
	authClient.signIn.email.mockResolvedValue(refused('A-PK'));
	authClient.signIn.passkey
		.mockResolvedValueOnce(refused('AUTH_CANCELLED', 400))
		.mockResolvedValueOnce(ok({ user: { id: 'u1' } }));
	const { wrapper, change } = await settingsAtReauth();
	await submitLoginPassword(wrapper);
	expect(wrapper.text()).toContain(en.errors['A-PK']);
	expect(change).toHaveBeenCalledOnce();

	await button(wrapper, en.passkey.confirm).trigger('click');
	await flushPromises();
	expect(change).toHaveBeenCalledTimes(2);
});

test('fresh-session step: "Confirm with a passkey" without the password', async () => {
	vi.stubGlobal('PublicKeyCredential', class {});
	authClient.signIn.passkey.mockResolvedValue(ok({ user: { id: 'u1' } }));
	const { wrapper, change } = await settingsAtReauth();
	await button(wrapper, en.passkey.confirm).trigger('click');
	await flushPromises();
	expect(authClient.signIn.email).not.toHaveBeenCalled();
	expect(change).toHaveBeenCalledTimes(2);
});

test('cancelling the totp step after the password step signs out cleanly and the login page says why', async () => {
	authClient.signIn.email.mockResolvedValue(ok({ twoFactorRedirect: true }));
	const { wrapper, router } = await settingsAtReauth();
	await submitLoginPassword(wrapper);
	await button(wrapper, en.twoFactor.back).trigger('click');
	await flushPromises();
	expect(authClient.signOut).toHaveBeenCalled();
	expect(useSessionStore().user).toBeNull();
	expect(router.currentRoute.value.name).toBe('login');
	expect(router.currentRoute.value.query.signedOut).toBe('1');

	const login = await mountView(LoginView, '/login?signedOut=1');
	expect(login.wrapper.text()).toContain(en.auth.signedOut);
});

test('fresh-session step: a passkey of another account signs out locally and goes to the login, even if the server sign-out fails', async () => {
	vi.stubGlobal('PublicKeyCredential', class {});
	authClient.signIn.passkey.mockResolvedValue(ok({ user: { id: 'u2' } }));
	authClient.signOut.mockRejectedValue(new Error('offline'));
	const { wrapper, router, change } = await settingsAtReauth();
	await button(wrapper, en.passkey.confirm).trigger('click');
	await flushPromises();
	expect(authClient.signOut).toHaveBeenCalledOnce();
	expect(useSessionStore().user).toBeNull();
	expect(router.currentRoute.value.name).toBe('login');
	expect(router.currentRoute.value.query.signedOut).toBe('1');
	expect(change).toHaveBeenCalledOnce();
});

test('cancelling before the password step only closes the prompt', async () => {
	const { wrapper, router } = await settingsAtReauth();
	await button(wrapper, en.twoFactor.cancel).trigger('click');
	await flushPromises();
	expect(authClient.signOut).not.toHaveBeenCalled();
	expect(wrapper.find('form[data-testid=reauth-form]').exists()).toBe(false);
	expect(router.currentRoute.value.name).toBe('home');
});

test.each([
	['codes', en.twoFactor.newCodes, authClient.twoFactor.generateBackupCodes],
	['disable', en.twoFactor.disable, authClient.twoFactor.disable],
] as const)(
	'2fa settings (%s): A-RA asks for a fresh sign-in, then runs again with the same password',
	async (kind, label, call) => {
		call.mockResolvedValueOnce(refused('A-RA')).mockResolvedValueOnce(
			ok({ backupCodes: ['c1-abcde'] })
		);
		authClient.signIn.email.mockResolvedValue(ok());
		authClient.getSession.mockResolvedValue(ok({ user: {} }));
		vi.stubGlobal(
			'fetch',
			vi.fn(() => Promise.resolve(new Response('{}')))
		);
		const { wrapper } = await mountView(TwoFactorSettings);
		await button(wrapper, label).trigger('click');
		await wrapper.find('input[type=password]').setValue('login-pw');
		await wrapper.find('form').trigger('submit');
		await flushPromises();
		expect(wrapper.find('form[data-testid=reauth-form]').exists()).toBe(
			true
		);
		expect(wrapper.text()).not.toContain(en.errors.generic);

		await submitLoginPassword(wrapper);
		expect(call).toHaveBeenCalledTimes(2);
		expect(call).toHaveBeenLastCalledWith({
			password: 'login-pw',
		});
		expect(wrapper.find('form[data-testid=reauth-form]').exists()).toBe(
			false
		);
		if (kind === 'codes') expect(wrapper.text()).toContain('c1-abcde');
	}
);

test('2fa settings (enable): A-RA asks for a fresh sign-in, then runs again and shows the setup', async () => {
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	authClient.twoFactor.enable
		.mockResolvedValueOnce(refused('A-RA'))
		.mockResolvedValueOnce(
			ok({
				method: 'totp',
				totpURI: 'otpauth://totp/WireVault:a?secret=ABCDEFGH',
				backupCodes: ['c1-abcde'],
			})
		);
	authClient.signIn.email.mockResolvedValue(ok());
	const { wrapper } = await mountView(TwoFactorSettings);
	await button(wrapper, en.twoFactor.enable).trigger('click');
	await wrapper.find('input[type=password]').setValue('login-pw');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(wrapper.find('form[data-testid=reauth-form]').exists()).toBe(true);

	await submitLoginPassword(wrapper);
	expect(authClient.twoFactor.enable).toHaveBeenCalledTimes(2);
	expect(authClient.twoFactor.enable).toHaveBeenLastCalledWith({
		password: 'login-pw',
	});
	expect(wrapper.text()).toContain(en.twoFactor.scan);
	expect(wrapper.text()).toContain('ABCD EFGH');
});

test('2fa settings: turning off the last factor (A-2FL) gets the last-factor message', async () => {
	authClient.twoFactor.disable.mockResolvedValue(refused('A-2FL'));
	const { wrapper } = await mountView(TwoFactorSettings);
	await button(wrapper, en.twoFactor.disable).trigger('click');
	await wrapper.find('input[type=password]').setValue('login-pw');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(wrapper.text()).toContain(en.passkey.last);
});

test('recover: a rate-limited or failed re-sign-in is named, not silently stuck; then the recovery runs again', async () => {
	const recover = vi
		.fn()
		.mockRejectedValueOnce(reauthRequired())
		.mockResolvedValueOnce({ marked: true });
	useVaultStore().recover = recover;
	const { wrapper } = await mountView(RecoverView, '/unlock');
	await wrapper.find('input[autocomplete=off]').setValue('AAAA-1');
	for (const input of wrapper.findAll('input[type=password]'))
		await input.setValue('a master password 123!');
	await wrapper.find('form').trigger('submit');
	await flushPromises();

	authClient.signIn.email.mockResolvedValueOnce({
		data: null,
		error: { status: 429 },
	});
	await submitLoginPassword(wrapper);
	expect(wrapper.text()).toContain(en.twoFactor.rateLimited);

	authClient.signIn.email.mockResolvedValueOnce(refused('BOOM', 500));
	await submitLoginPassword(wrapper);
	expect(wrapper.text()).toContain(en.errors.generic);
	expect(recover).toHaveBeenCalledOnce();

	authClient.signIn.email.mockResolvedValueOnce(ok());
	await submitLoginPassword(wrapper);
	expect(recover).toHaveBeenCalledTimes(2);
	expect(wrapper.text()).toContain(en.vault.recovered);
});

test('wirecloud mode: settings have no 2fa and no passkeys; the fresh-session step goes through WireCloud back to this page', async () => {
	useSessionStore().instance = {
		authMode: 'wirecloud',
		wirecloudUrl: 'https://cloud.example.com',
		registration: 'closed',
		mail: false,
		require2fa: false,
	};
	authClient.signIn.sso.mockResolvedValue(ok());
	const { wrapper, router, change } = await settingsAtReauth();
	// The sign-in sections sit on the first tab.
	await router.push('/home');
	await flushPromises();
	expect(wrapper.find('[data-testid=two-factor]').exists()).toBe(false);
	expect(wrapper.find('[data-testid=passkeys]').exists()).toBe(false);
	const prompt = wrapper.get('[data-testid=reauth-wirecloud]');
	expect(prompt.text()).toContain(en.wirecloud.reauthNote);
	expect(prompt.find('input[type=password]').exists()).toBe(false);
	await button(wrapper, en.wirecloud.reauth).trigger('click');
	await flushPromises();
	expect(authClient.signIn.sso).toHaveBeenCalledWith({
		providerId: 'wirecloud',
		// Back through the unlock to this page.
		callbackURL: '/unlock?to=/home',
		errorCallbackURL: '/login',
	});
	expect(authClient.signIn.email).not.toHaveBeenCalled();
	expect(change).toHaveBeenCalledTimes(1);
});

test('wirecloud mode: from the recovery views (no master password there) the new sign-in comes straight back', async () => {
	useSessionStore().instance = {
		authMode: 'wirecloud',
		wirecloudUrl: 'https://cloud.example.com',
		registration: 'closed',
		mail: false,
	};
	authClient.signIn.sso.mockResolvedValue(ok());
	for (const url of ['/recover', '/recovery-wait']) {
		const { wrapper } = await mountView(ReauthPrompt, url);
		await button(wrapper, en.wirecloud.reauth).trigger('click');
		await flushPromises();
		expect(authClient.signIn.sso).toHaveBeenLastCalledWith(
			expect.objectContaining({ callbackURL: url })
		);
		wrapper.unmount();
	}
});

test('local mode: settings keep 2fa and passkeys, the fresh-session step asks for the password', async () => {
	const { wrapper, router } = await settingsAtReauth();
	await router.push('/home');
	await flushPromises();
	expect(wrapper.find('[data-testid=two-factor]').exists()).toBe(true);
	expect(wrapper.find('[data-testid=passkeys]').exists()).toBe(true);
	expect(wrapper.find('[data-testid=reauth-wirecloud]').exists()).toBe(false);
	expect(wrapper.find('form[data-testid=reauth-form]').exists()).toBe(true);
});
