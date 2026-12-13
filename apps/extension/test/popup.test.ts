// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { ApiError } from '@wirevault/client/lib/errors';
import { useItemsStore } from '@wirevault/client/stores/items';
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
	restore: vi.fn(async () => true),
	unlock: vi.fn(),
	unlockWithDesktop: vi.fn(),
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
	vault.unlockWithDesktop.mockRejectedValueOnce(new Error('DESKTOP_DENIED'));
	await wrapper.find('[data-testid="unlock-desktop"]').trigger('click');
	await flushPromises();
	expect(wrapper.find('[data-testid="popup-error"]').text()).toBe(
		'Refused in the desktop app.'
	);
	await wrapper.find('[data-testid="unlock-desktop"]').trigger('click');
	await flushPromises();
	expect(vault.unlockWithDesktop).toHaveBeenCalledTimes(2);
	expect(wrapper.find('[data-testid="popup-error"]').exists()).toBe(false);
	wrapper.unmount();
});
