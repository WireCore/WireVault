// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ApiError } from '@wirevault/client/lib/errors';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';
import App from '../entrypoints/popup/App.vue';
import { i18n } from '../utils/i18n';

const SERVER = 'https://vault.example';
const session = vi.hoisted(() => ({
	status: vi.fn(),
	connect: vi.fn(),
	disconnect: vi.fn(),
	connection: {
		getValue: async () => ({
			server: 'https://vault.example',
			userId: 'u1',
		}),
	},
}));
vi.mock('../utils/session', () => session);
const vault = vi.hoisted(() => ({
	lock: vi.fn(),
	restore: vi.fn(async () => true),
	unlock: vi.fn(),
}));
vi.mock('../utils/vault', () => vault);
const desktop = vi.hoisted(() => ({ available: vi.fn(async () => false) }));
vi.mock('../utils/desktop', () => desktop);

test("a 401 in the popup's sync (the session ended) offers to connect again, from the click", async () => {
	fakeBrowser.reset();
	const pinia = createPinia();
	setActivePinia(pinia);
	session.status
		.mockResolvedValueOnce({ server: SERVER, state: 'connected' })
		.mockResolvedValue({ server: SERVER, state: 'expired' });
	const load = vi
		.spyOn(useItemsStore(), 'load')
		.mockRejectedValue(new ApiError('A-NA', 401));
	const request = vi.fn(async () => true);
	Object.assign(fakeBrowser, { permissions: { request } });
	const wrapper = mount(App, {
		global: {
			plugins: [pinia, i18n],
			stubs: { SiteAccess: true, VaultView: true },
		},
	});
	await flushPromises();
	// The writes after a sync are the background's (it syncs on unlock).
	expect(load).toHaveBeenCalledWith({ afterSync: false });
	expect(wrapper.find('[data-testid="expired"]').exists()).toBe(true);
	expect(wrapper.find('[data-testid="popup-error"]').exists()).toBe(false);

	await wrapper.find('[data-testid="reconnect"]').trigger('click');
	await flushPromises();
	expect(request).toHaveBeenCalledWith({
		origins: ['https://vault.example/*'],
	});
	expect(session.connect).toHaveBeenCalledWith(SERVER);
});

test('"Mit Desktop-App entsperren" shows only when the paired app answers, and unlocks through it', async () => {
	fakeBrowser.reset();
	const pinia = createPinia();
	setActivePinia(pinia);
	session.status.mockResolvedValue({ server: SERVER, state: 'connected' });
	vault.restore.mockResolvedValue(false);
	const mountApp = async () => {
		const wrapper = mount(App, {
			global: {
				plugins: [pinia, i18n],
				stubs: { SiteAccess: true, VaultView: true },
			},
		});
		await flushPromises();
		return wrapper;
	};
	// Without the app (or a pairing): the password form only, no error.
	desktop.available.mockResolvedValue(false);
	let wrapper = await mountApp();
	expect(wrapper.find('[data-testid="unlock-form"]').exists()).toBe(true);
	expect(wrapper.find('[data-testid="unlock-desktop"]').exists()).toBe(false);
	expect(wrapper.find('[data-testid="popup-error"]').exists()).toBe(false);
	wrapper.unmount();

	desktop.available.mockResolvedValue(true);
	vi.spyOn(useItemsStore(), 'load').mockResolvedValue();
	wrapper = await mountApp();
	expect(desktop.available).toHaveBeenLastCalledWith({
		server: SERVER,
		userId: 'u1',
	});
	// The background unlocks (the app's dialog closes the popup); the popup
	// then opens the vault from the unlocked state.
	const sendMessage = vi
		.spyOn(fakeBrowser.runtime, 'sendMessage')
		.mockResolvedValueOnce({ error: 'DESKTOP_DENIED' } as never)
		.mockResolvedValueOnce({ ok: true } as never);
	await wrapper.find('[data-testid="unlock-desktop"]').trigger('click');
	await flushPromises();
	expect(wrapper.find('[data-testid="popup-error"]').text()).toBe(
		'Refused in the desktop app.'
	);
	vault.restore.mockClear();
	await wrapper.find('[data-testid="unlock-desktop"]').trigger('click');
	await flushPromises();
	expect(sendMessage).toHaveBeenCalledWith({
		type: 'wirevault:desktop-unlock',
	});
	expect(sendMessage).toHaveBeenCalledTimes(2);
	expect(vault.restore).toHaveBeenCalled();
	expect(wrapper.find('[data-testid="popup-error"]').exists()).toBe(false);
	wrapper.unmount();
});

test('the gear toggles the settings page of the unlocked popup and a lock closes it', async () => {
	fakeBrowser.reset();
	const pinia = createPinia();
	setActivePinia(pinia);
	session.status.mockResolvedValue({ server: SERVER, state: 'connected' });
	const vaultStore = useVaultStore();
	vaultStore.status = 'unlocked';
	vi.spyOn(useItemsStore(), 'load').mockResolvedValue();
	const wrapper = mount(App, {
		global: {
			plugins: [pinia, i18n],
			stubs: { SiteAccess: true, VaultView: true },
		},
	});
	await flushPromises();
	const settings = (): unknown =>
		wrapper.findComponent({ name: 'VaultView' }).props('settings');
	expect(settings()).toBe(false);
	await wrapper.find('[data-testid="settings"]').trigger('click');
	expect(settings()).toBe(true);
	expect(
		wrapper.find('[data-testid="settings"]').attributes('aria-label')
	).toBe('Back');
	vaultStore.status = 'locked';
	await flushPromises();
	vaultStore.status = 'unlocked';
	await flushPromises();
	expect(settings()).toBe(false);
	wrapper.unmount();
});

test("the locked popup's avatar shows the account's initials, else the server's", async () => {
	fakeBrowser.reset();
	const pinia = createPinia();
	setActivePinia(pinia);
	vault.restore.mockResolvedValue(false);
	const avatar = async () => {
		const wrapper = mount(App, {
			global: {
				plugins: [pinia, i18n],
				stubs: { SiteAccess: true, VaultView: true },
			},
		});
		await flushPromises();
		const text = wrapper.find('[data-testid="account"]').text();
		wrapper.unmount();
		return text;
	};
	session.status.mockResolvedValue({
		server: SERVER,
		state: 'connected',
		name: 'Ann Example',
	});
	expect(await avatar()).toBe('AE');
	session.status.mockResolvedValue({ server: SERVER, state: 'connected' });
	expect(await avatar()).toBe('V');
});
