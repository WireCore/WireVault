import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { de, en } from '../locales';

const admin = vi.hoisted(() => ({
	listUsers: vi.fn(),
	listInvites: vi.fn(),
	createInvite: vi.fn(),
	revokeInvite: vi.fn(),
	createPasswordReset: vi.fn(),
	getStorageLimits: vi.fn(),
	getStorageSweep: vi.fn(),
	setStorageLimits: vi.fn(),
}));
const reauthenticate = vi.hoisted(() => vi.fn());
const resetPassword = vi.hoisted(() => vi.fn());
vi.mock('@wirevault/client/lib/adminApi', () => admin);
vi.mock('../lib/reauth', () => ({ reauthenticate }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));
vi.mock('@wirevault/client/lib/sessionApi', () => ({
	listSessions: vi.fn(async () => []),
	describeAgent: vi.fn(() => ''),
}));
vi.mock('@wirevault/client/lib/auditApi', () => ({
	getSecurityMails: vi.fn(async () => ({ newDevice: true, export: true })),
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn() },
}));
vi.mock('../lib/authClient', () => ({
	authClient: {
		resetPassword,
		signOut: vi.fn(),
		getSession: vi.fn(),
		passkey: {
			listUserPasskeys: vi.fn(async () => ({ data: [], error: null })),
		},
	},
}));

import SettingsView from './SettingsView.vue';
import AdminView from './AdminView.vue';
import ResetPasswordView from './ResetPasswordView.vue';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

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

async function mountView(
	view: object,
	url = '/home',
	extra: Partial<{ locale: string }> = {}
) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [...pages, { path: '/reset-password/:token', component: view }],
	});
	await router.push(url);
	return {
		router,
		wrapper: mount(view, {
			global: {
				stubs: { AppFrame: { template: '<div><slot /></div>' } },
				plugins: [
					router,
					createI18n({
						legacy: false,
						locale: extra.locale ?? 'en',
						messages: { en, de },
					}),
				],
			},
		}),
	};
}

const MiB = 1024 * 1024;
const STORAGE = {
	limits: {
		sendMaxFileBytes: 25 * MiB,
		sendQuotaPerAccountBytes: 500 * MiB,
		attachmentMaxFileBytes: 25 * MiB,
		attachmentQuotaPerOwnerBytes: 1024 * MiB,
	},
	max: {
		sendMaxFileBytes: 100 * MiB,
		sendQuotaPerAccountBytes: 1024 * MiB,
		attachmentMaxFileBytes: 100 * MiB,
		attachmentQuotaPerOwnerBytes: 1024 * 1024 * MiB,
	},
};

beforeEach(() => {
	vi.resetAllMocks();
	admin.getStorageLimits.mockResolvedValue(STORAGE);
	admin.getStorageSweep.mockResolvedValue({ at: null, missingFiles: 0 });
	setActivePinia(createPinia());
	useSessionStore().user = {
		id: 'u1',
		email: 'a@b.c',
		instanceRole: 'admin',
	};
});

const button = (w: ReturnType<typeof mount>, text: string) =>
	w.findAll('button').find((b) => b.text() === text)!;

test('A-RA triggers a login-password prompt and retries once', async () => {
	const vault = useVaultStore();
	const change = vi
		.fn()
		.mockRejectedValueOnce(
			Object.assign(new Error('A-RA'), { code: 'A-RA' })
		)
		.mockResolvedValueOnce(undefined);
	vault.changeMasterPassword = change;
	reauthenticate.mockResolvedValue(true);
	const { wrapper } = await mountView(SettingsView, '/home?tab=master');

	const form = wrapper.find('form[data-testid=master-form]');
	const [a, b] = form.findAll('input[type=password]');
	await a.setValue('new master password 1!');
	await b.setValue('new master password 1!');
	await form.trigger('submit');
	await flushPromises();
	expect(change).toHaveBeenCalledOnce();

	const reauth = wrapper.find('form[data-testid=reauth-form]');
	await reauth.find('input[type=password]').setValue('login-pw');
	await reauth.trigger('submit');
	await flushPromises();
	expect(reauthenticate).toHaveBeenCalledWith('a@b.c', 'login-pw');
	expect(change).toHaveBeenCalledTimes(2);
	expect(wrapper.find('form[data-testid=reauth-form]').exists()).toBe(false);
	expect(wrapper.text()).toContain(en.settings.masterChanged);
});

test('the tab of the address picks the section', async () => {
	let { wrapper } = await mountView(SettingsView);
	expect(wrapper.find('form[data-testid=master-form]').exists()).toBe(false);
	wrapper.unmount();
	({ wrapper } = await mountView(SettingsView, '/home?tab=master'));
	expect(wrapper.find('form[data-testid=master-form]').exists()).toBe(true);
});

test('regenerate recovery codes goes to the codes view', async () => {
	const vault = useVaultStore();
	vault.regenerateRecoveryCodes = vi.fn().mockResolvedValue(undefined);
	const { wrapper, router } = await mountView(
		SettingsView,
		'/home?tab=master'
	);
	await button(wrapper, en.settings.newCodes).trigger('click');
	await flushPromises();
	expect(vault.regenerateRecoveryCodes).toHaveBeenCalledOnce();
	expect(router.currentRoute.value.name).toBe('recovery-codes');
});

test('a lost recovery code upload that the server did not store says so', async () => {
	const vault = useVaultStore();
	vault.regenerateRecoveryCodes = vi
		.fn()
		.mockRejectedValue(new TypeError('network'));
	const { wrapper, router } = await mountView(
		SettingsView,
		'/home?tab=master'
	);
	await button(wrapper, en.settings.newCodes).trigger('click');
	await flushPromises();
	expect(wrapper.text()).toContain(en.vault.recoveryNotSaved);
	expect(wrapper.text()).not.toContain(en.errors.generic);
	expect(router.currentRoute.value.name).not.toBe('recovery-codes');
});

test('auto-lock time is saved and language switches', async () => {
	const { wrapper, router } = await mountView(SettingsView, '/home?tab=lock');
	await wrapper.find('input[type=number]').setValue('30');
	expect(localStorage.getItem('wirevault.autoLockMinutes')).toBe('30');
	await router.push('/home?tab=appearance');
	await flushPromises();
	await wrapper.get('input[type=radio][value=de]').trigger('click');
	expect(localStorage.getItem('wirevault.locale')).toBe('de');
	expect(wrapper.text()).toContain(de.settings.languageTitle);
});

test('the color scheme is chosen in the settings and kept on the device', async () => {
	const root = document.documentElement;
	const { wrapper } = await mountView(SettingsView, '/home?tab=appearance');
	await wrapper.get('[data-testid=mode-dark]').setValue();
	expect(root.dataset.mode).toBe('dark');
	expect(localStorage.getItem('wirevault.mode')).toBe('dark');
	await wrapper.get('[data-testid=mode-system]').setValue();
	expect(root.dataset.mode).toBeUndefined();
	expect(localStorage.getItem('wirevault.mode')).toBeNull();
});

test('invite without SMTP shows a copyable link; with SMTP shows "sent"', async () => {
	admin.listUsers.mockResolvedValue([]);
	admin.listInvites.mockResolvedValue([]);
	admin.createInvite.mockResolvedValueOnce({
		id: 'i1',
		link: 'https://x/register?invite=T0K',
		expiresAt: '2027-01-01T00:00:00Z',
		mailed: false,
	});
	const { wrapper } = await mountView(AdminView);
	await flushPromises();
	await wrapper.find('form[data-testid=invite-form]').trigger('submit');
	await flushPromises();
	expect(wrapper.text()).toContain('https://x/register?invite=T0K');
	expect(wrapper.text()).not.toContain(en.admin.inviteSent);

	admin.createInvite.mockResolvedValueOnce({
		id: 'i2',
		link: 'https://x/register?invite=T1K',
		expiresAt: '2027-01-01T00:00:00Z',
		mailed: true,
	});
	await wrapper.find('input[type=email]').setValue('n@b.c');
	await wrapper.find('form[data-testid=invite-form]').trigger('submit');
	await flushPromises();
	expect(admin.createInvite).toHaveBeenLastCalledWith('n@b.c');
	expect(wrapper.text()).toContain(en.admin.inviteSent);
	expect(wrapper.text()).not.toContain('T1K');
});

test('admin lists users with hasKeys and revokes open invites', async () => {
	admin.listUsers.mockResolvedValue([
		{ id: 'u1', email: 'a@b.c', instanceRole: 'admin', hasKeys: true },
		{ id: 'u2', email: 'n@b.c', instanceRole: 'user', hasKeys: false },
	]);
	admin.listInvites.mockResolvedValueOnce([
		{ id: 'i1', email: null, expiresAt: '2027-01-01T00:00:00Z' },
	]);
	admin.listInvites.mockResolvedValue([]);
	const { wrapper } = await mountView(AdminView);
	await flushPromises();
	expect(wrapper.text()).toContain('n@b.c');
	expect(
		wrapper.findAll('[data-testid=has-keys]').map((e) => e.text())
	).toEqual([en.admin.yes, en.admin.no]);
	await button(wrapper, en.admin.revoke).trigger('click');
	await flushPromises();
	expect(admin.revokeInvite).toHaveBeenCalledWith('i1');
});

test('admin edits the file limits in MiB and saves them in bytes', async () => {
	admin.listUsers.mockResolvedValue([]);
	admin.listInvites.mockResolvedValue([]);
	const { wrapper } = await mountView(AdminView);
	await flushPromises();
	expect(wrapper.text()).toContain(en.admin.storageTitle);
	const input = (name: string) =>
		wrapper.get<HTMLInputElement>(`input[data-testid=${name}]`);
	expect(input('sendMaxFileBytes').element.value).toBe('25');
	expect(input('attachmentQuotaPerOwnerBytes').element.value).toBe('1024');
	expect(input('sendMaxFileBytes').attributes('max')).toBe('100');
	expect(wrapper.text()).toContain('1 to 100 MiB');

	await input('sendMaxFileBytes').setValue('50');
	await wrapper.find('form[data-testid=storage-form]').trigger('submit');
	await flushPromises();
	expect(admin.setStorageLimits).toHaveBeenCalledWith({
		...STORAGE.limits,
		sendMaxFileBytes: 50 * MiB,
	});
	expect(wrapper.text()).toContain(en.admin.storageSaved);
});

test('a refused file limit shows an error, not "saved"', async () => {
	admin.listUsers.mockResolvedValue([]);
	admin.listInvites.mockResolvedValue([]);
	admin.setStorageLimits.mockRejectedValue(
		Object.assign(new Error('V-IP'), { code: 'V-IP' })
	);
	const { wrapper } = await mountView(AdminView, '/home', { locale: 'de' });
	await flushPromises();
	expect(wrapper.text()).toContain(de.admin.storageTitle);
	await wrapper.find('form[data-testid=storage-form]').trigger('submit');
	await flushPromises();
	expect(wrapper.text()).toContain(de.errors.generic);
	expect(wrapper.text()).not.toContain(de.admin.storageSaved);
});

test('password reset link dialog states that the master password is not affected', async () => {
	admin.listUsers.mockResolvedValue([
		{ id: 'u2', email: 'n@b.c', instanceRole: 'user', hasKeys: true },
	]);
	admin.listInvites.mockResolvedValue([]);
	admin.createPasswordReset.mockResolvedValue({
		link: 'https://x/reset-password/RT',
		mailed: false,
	});
	const { wrapper } = await mountView(AdminView);
	await flushPromises();
	await button(wrapper, en.admin.resetLink).trigger('click');
	await flushPromises();
	expect(admin.createPasswordReset).toHaveBeenCalledWith('u2');
	expect(wrapper.text()).toContain('https://x/reset-password/RT');
	expect(wrapper.text()).toContain(en.admin.resetHint);
	expect(de.admin.resetHint).toBe(
		'Setzt nur das Login-Passwort zurück, nicht das Master-Passwort. Ohne Master-Passwort oder Recovery-Code bleiben die Daten verschlossen.'
	);
});

test('reset-password page resets the login password with the token and goes to /login', async () => {
	resetPassword.mockResolvedValue({ data: {}, error: null });
	const { wrapper, router } = await mountView(
		ResetPasswordView,
		'/reset-password/TOK'
	);
	expect(wrapper.text()).toContain(en.reset.hint);
	const [a, b] = wrapper.findAll('input[type=password]');
	await a.setValue('a-long-new-login-pw');
	await b.setValue('different');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(resetPassword).not.toHaveBeenCalled();
	await b.setValue('a-long-new-login-pw');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(resetPassword).toHaveBeenCalledWith({
		newPassword: 'a-long-new-login-pw',
		token: 'TOK',
	});
	expect(wrapper.text()).toContain(en.reset.done);
	await button(wrapper, en.reset.toLogin).trigger('click');
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('login');
});

test('reset-password page shows an error for a bad token', async () => {
	resetPassword.mockResolvedValue({
		data: null,
		error: { code: 'INVALID_TOKEN' },
	});
	const { wrapper } = await mountView(
		ResetPasswordView,
		'/reset-password/BAD'
	);
	const [a, b] = wrapper.findAll('input[type=password]');
	await a.setValue('a-long-new-login-pw');
	await b.setValue('a-long-new-login-pw');
	await wrapper.find('form').trigger('submit');
	await flushPromises();
	expect(wrapper.text()).toContain(en.reset.invalid);
});

test.each([
	['INVALID_TOKEN', en.reset.invalid],
	['PASSWORD_TOO_SHORT', en.errors.PASSWORD_TOO_SHORT],
	['PASSWORD_TOO_LONG', en.errors.PASSWORD_TOO_LONG],
	['SOMETHING_ELSE', en.errors.generic],
])(
	'reset-password page maps the error %s to its own message',
	async (code, text) => {
		resetPassword.mockResolvedValue({ data: null, error: { code } });
		const { wrapper } = await mountView(
			ResetPasswordView,
			'/reset-password/T'
		);
		const [a, b] = wrapper.findAll('input[type=password]');
		await a.setValue('a-long-new-login-pw');
		await b.setValue('a-long-new-login-pw');
		await wrapper.find('form').trigger('submit');
		await flushPromises();
		expect(wrapper.get('[role=alert]').text()).toBe(text);
	}
);

test('the admin sees when the attachment files were last checked and how many are missing', async () => {
	admin.listUsers.mockResolvedValue([]);
	admin.listInvites.mockResolvedValue([]);
	let { wrapper } = await mountView(AdminView);
	await flushPromises();
	expect(wrapper.get('[data-testid=storage-sweep]').text()).toBe(
		en.admin.sweepNever
	);
	expect(wrapper.find('[data-testid=storage-missing]').exists()).toBe(false);
	wrapper.unmount();

	admin.getStorageSweep.mockResolvedValue({
		at: '2026-12-15T03:00:00.000Z',
		missingFiles: 2,
	});
	({ wrapper } = await mountView(AdminView));
	await flushPromises();
	expect(wrapper.get('[data-testid=storage-sweep]').text()).toContain(
		new Date('2026-12-15T03:00:00.000Z').toLocaleString('en')
	);
	expect(wrapper.get('[data-testid=storage-missing]').text()).toContain(
		'2 attachments have no file'
	);
});
