import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { de, en } from '../../locales';

const authClient = vi.hoisted(() => ({
	signIn: { email: vi.fn(), passkey: vi.fn() },
	signOut: vi.fn(),
	getSession: vi.fn(),
	passkey: {
		addPasskey: vi.fn(),
		listUserPasskeys: vi.fn(),
		updatePasskey: vi.fn(),
		deletePasskey: vi.fn(),
	},
	twoFactor: {},
}));
const admin = vi.hoisted(() => ({
	listUsers: vi.fn(),
	listInvites: vi.fn(),
	setRequire2fa: vi.fn(),
	reset2fa: vi.fn(),
	getStorageLimits: vi.fn(),
	getStorageSweep: vi.fn(),
}));
const ui = vi.hoisted(() => ({ confirm: vi.fn(), prompt: vi.fn() }));
const reauthenticate = vi.hoisted(() => vi.fn());
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
	prompt: ui.prompt,
}));
vi.mock('../../lib/authClient', () => ({ authClient }));
vi.mock('@wirevault/client/lib/adminApi', () => admin);
vi.mock('../../lib/reauth', () => ({ reauthenticate }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn() },
}));

import LoginView from '../../views/LoginView.vue';
import AdminView from '../../views/AdminView.vue';
import TwoFactorSetupView from '../../views/TwoFactorSetupView.vue';
import PasskeySettings from './PasskeySettings.vue';
import {
	apiFetch,
	setTwoFactorRequiredHandler,
} from '@wirevault/client/lib/http';
import { ApiError } from '@wirevault/client/lib/errors';
import { useSessionStore } from '@wirevault/client/stores/session';

const pages = [
	'home',
	'login',
	'two-factor-setup',
	'items',
	'settings',
	'transfer',
	'admin',
].map((name) => ({
	path: `/${name}`,
	name,
	component: { template: '<div />' },
}));

async function mountView(view: object, url = '/home', props = {}) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: pages,
	});
	await router.push(url);
	const wrapper = mount(view, {
		props,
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
const ok = (data: unknown = null) => ({ data, error: null });
const list = (...names: string[]) =>
	ok(names.map((name, i) => ({ id: `p${i}`, name })));

beforeEach(() => {
	vi.resetAllMocks();
	vi.unstubAllGlobals();
	// The admin page loads the file limits with the users.
	const limits = {
		sendMaxFileBytes: 1,
		sendQuotaPerAccountBytes: 1,
		attachmentMaxFileBytes: 1,
		attachmentQuotaPerOwnerBytes: 1,
	};
	admin.getStorageLimits.mockResolvedValue({ limits, max: limits });
	admin.getStorageSweep.mockResolvedValue({ at: null, missingFiles: 0 });
	setActivePinia(createPinia());
	useSessionStore().user = {
		id: 'u1',
		email: 'a@b.c',
		instanceRole: 'admin',
	};
	authClient.passkey.listUserPasskeys.mockResolvedValue(list());
});

test('passkey button hidden without PublicKeyCredential', async () => {
	vi.stubGlobal('PublicKeyCredential', undefined);
	const { wrapper } = await mountView(LoginView, '/login');
	expect(wrapper.text()).not.toContain(en.passkey.signIn);

	vi.stubGlobal('PublicKeyCredential', class {});
	const shown = await mountView(LoginView, '/login');
	authClient.signIn.passkey.mockResolvedValue(ok({}));
	authClient.getSession.mockResolvedValue({
		data: { user: { id: 'u1', email: 'a@b.c' } },
	});
	vi.stubGlobal(
		'fetch',
		vi.fn(() => Promise.resolve(new Response('{}')))
	);
	await button(shown.wrapper, en.passkey.signIn).trigger('click');
	await flushPromises();
	expect(authClient.signIn.passkey).toHaveBeenCalledOnce();
	expect(shown.router.currentRoute.value.name).toBe('home');
});

test('adding, renaming and deleting a passkey; A-2FL shows the last-factor message', async () => {
	authClient.passkey.listUserPasskeys.mockResolvedValue(list('Laptop'));
	authClient.passkey.addPasskey.mockResolvedValue(ok({}));
	authClient.passkey.updatePasskey.mockResolvedValue(ok({}));
	authClient.passkey.deletePasskey.mockResolvedValue(ok({}));
	const { wrapper } = await mountView(PasskeySettings);
	expect(wrapper.text()).toContain('Laptop');

	await wrapper.find('input').setValue('Phone');
	await button(wrapper, en.passkey.add).trigger('click');
	await flushPromises();
	expect(authClient.passkey.addPasskey).toHaveBeenCalledWith({
		name: 'Phone',
	});

	ui.prompt.mockResolvedValue('Work laptop');
	await button(wrapper, en.passkey.rename).trigger('click');
	await flushPromises();
	expect(authClient.passkey.updatePasskey).toHaveBeenCalledWith({
		id: 'p0',
		name: 'Work laptop',
	});

	ui.confirm.mockResolvedValue(true);
	await button(wrapper, en.passkey.delete).trigger('click');
	await flushPromises();
	expect(authClient.passkey.deletePasskey).toHaveBeenCalledWith({ id: 'p0' });

	authClient.passkey.deletePasskey.mockResolvedValue({
		data: null,
		error: { code: 'A-2FL', status: 403 },
	});
	await button(wrapper, en.passkey.delete).trigger('click');
	await flushPromises();
	expect(wrapper.text()).toContain(en.passkey.last);
});

test('adding a passkey with an old session asks for the login password and retries', async () => {
	authClient.passkey.addPasskey
		.mockResolvedValueOnce({
			data: null,
			error: { code: 'A-RA', status: 403 },
		})
		.mockResolvedValueOnce(ok({}));
	reauthenticate.mockResolvedValue(true);
	const { wrapper } = await mountView(PasskeySettings);
	await button(wrapper, en.passkey.add).trigger('click');
	await flushPromises();
	const form = wrapper.find('form[data-testid=reauth-form]');
	await form.find('input[type=password]').setValue('login-pw');
	await form.trigger('submit');
	await flushPromises();
	expect(reauthenticate).toHaveBeenCalledWith('a@b.c', 'login-pw');
	expect(authClient.passkey.addPasskey).toHaveBeenCalledTimes(2);
	expect(wrapper.find('form[data-testid=reauth-form]').exists()).toBe(false);
});

test('403 A-2FA anywhere sends the user to /two-factor-setup; after setup the original target loads', async () => {
	const handler = vi.fn();
	setTwoFactorRequiredHandler(handler);
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				new Response(JSON.stringify({ code: 'A-2FA' }), { status: 403 })
			)
		)
	);
	await expect(apiFetch('/api/v1/vaults')).rejects.toBeInstanceOf(ApiError);
	expect(handler).toHaveBeenCalledOnce();

	// Once the account has a passkey, "Continue" goes on to the target.
	authClient.passkey.listUserPasskeys.mockResolvedValue(list('Laptop'));
	const { wrapper, router } = await mountView(
		TwoFactorSetupView,
		'/two-factor-setup?to=/items'
	);
	await button(wrapper, en.twoFactorSetup.continue).trigger('click');
	await flushPromises();
	expect(router.currentRoute.value.path).toBe('/items');
});

test('admin toggle shows A-2FS message; reset-2fa asks and refreshes the list', async () => {
	const session = useSessionStore();
	session.instance = {
		registration: 'invite',
		mail: false,
		require2fa: false,
	};
	admin.listUsers.mockResolvedValue([
		{ id: 'u1', email: 'a@b.c', instanceRole: 'admin', twoFactor: false },
		{ id: 'u2', email: 'n@b.c', instanceRole: 'user', twoFactor: true },
	]);
	admin.listInvites.mockResolvedValue([]);
	const { wrapper } = await mountView(AdminView);
	expect(
		wrapper.findAll('[data-testid=two-factor]').map((e) => e.text())
	).toEqual([en.admin.missing, en.admin.on]);

	admin.setRequire2fa.mockRejectedValueOnce(new ApiError('A-2FS', 409));
	await wrapper.find('input[type=checkbox]').trigger('click');
	await flushPromises();
	expect(admin.setRequire2fa).toHaveBeenCalledWith(true);
	expect(wrapper.text()).toContain(en.admin.selfFirst);

	admin.setRequire2fa.mockResolvedValueOnce(undefined);
	await wrapper.find('input[type=checkbox]').trigger('click');
	await flushPromises();
	expect(session.instance.require2fa).toBe(true);

	ui.confirm.mockResolvedValueOnce(false);
	const resetButtons = wrapper
		.findAll('button')
		.filter((b) => b.text() === en.admin.reset2fa);
	await resetButtons[0].trigger('click');
	await flushPromises();
	expect(admin.reset2fa).not.toHaveBeenCalled();

	ui.confirm.mockResolvedValueOnce(true);
	admin.reset2fa.mockResolvedValue(undefined);
	const callsBefore = admin.listUsers.mock.calls.length;
	await resetButtons[0].trigger('click');
	await flushPromises();
	expect(admin.reset2fa).toHaveBeenCalledWith('u2');
	expect(admin.listUsers.mock.calls.length).toBeGreaterThan(callsBefore);
});

test('setup page: Continue stays disabled while the backup codes are shown, enabled after confirming', async () => {
	const session = useSessionStore();
	const total = {
		verifyTotp: vi.fn().mockResolvedValue(ok({})),
		enable: vi.fn().mockResolvedValue(
			ok({
				method: 'totp',
				totpURI:
					'otpauth://totp/WireVault:a%40b.c?secret=JBSWY3DPEHPK3PXP',
				backupCodes: ['code0-abcde', 'code1-abcde'],
			})
		),
	};
	Object.assign(authClient.twoFactor, total);
	authClient.getSession.mockImplementation(async () => ({
		data: { user: { id: 'u1', email: 'a@b.c', twoFactorEnabled: true } },
	}));
	vi.stubGlobal(
		'fetch',
		vi.fn(() => Promise.resolve(new Response('{}')))
	);
	const { wrapper } = await mountView(
		TwoFactorSetupView,
		'/two-factor-setup'
	);
	await button(wrapper, en.twoFactor.enable).trigger('click');
	await wrapper.find('input[type=password]').setValue('login-pw');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	await wrapper.find('input[autocomplete=one-time-code]').setValue('123456');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(session.hasSecondFactor).toBe(true);
	expect(wrapper.text()).toContain('code0-abcde');
	expect(
		button(wrapper, en.twoFactorSetup.continue).attributes('disabled')
	).toBeDefined();

	await wrapper.find('input[type=checkbox]').trigger('click');
	await button(wrapper, en.twoFactor.codesDone).trigger('click');
	await flushPromises();
	expect(
		button(wrapper, en.twoFactorSetup.continue).attributes('disabled')
	).toBeUndefined();
});

test.each([
	[false, en.errors.INVALID_EMAIL_OR_PASSWORD],
	['rate-limited', en.twoFactor.rateLimited],
	['error', en.errors.generic],
])('reauth failure %s shows the matching message', async (result, text) => {
	authClient.passkey.addPasskey.mockResolvedValue({
		data: null,
		error: { code: 'A-RA', status: 403 },
	});
	reauthenticate.mockResolvedValue(result);
	const { wrapper } = await mountView(PasskeySettings);
	await button(wrapper, en.passkey.add).trigger('click');
	await flushPromises();
	const form = wrapper.find('form[data-testid=reauth-form]');
	await form.find('input[type=password]').setValue('x');
	await form.trigger('submit');
	await flushPromises();
	expect(wrapper.get('[role=alert]').text()).toBe(text);

	reauthenticate.mockRejectedValue(new TypeError('network'));
	await form.trigger('submit');
	await flushPromises();
	expect(wrapper.get('[role=alert]').text()).toBe(en.errors.generic);
});

test('enabling require-2fa refreshes the passkey list', async () => {
	useSessionStore().instance = {
		registration: 'invite',
		mail: false,
		require2fa: false,
	};
	admin.listUsers.mockResolvedValue([]);
	admin.listInvites.mockResolvedValue([]);
	admin.setRequire2fa.mockResolvedValue(undefined);
	authClient.passkey.listUserPasskeys.mockResolvedValue(list('Laptop'));
	const { wrapper } = await mountView(AdminView);
	authClient.passkey.listUserPasskeys.mockClear();
	await wrapper.find('input[type=checkbox]').trigger('click');
	await flushPromises();
	expect(authClient.passkey.listUserPasskeys).toHaveBeenCalledOnce();
	expect(useSessionStore().hasSecondFactor).toBe(true);
});
