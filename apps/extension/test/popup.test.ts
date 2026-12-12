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
}));
vi.mock('../utils/session', () => session);
vi.mock('../utils/vault', () => ({
	restore: async () => true,
	unlock: vi.fn(),
}));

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
