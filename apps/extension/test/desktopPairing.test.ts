// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import DesktopPairing from '../entrypoints/popup/DesktopPairing.vue';
import { pairingState } from '../utils/desktop';
import { i18n } from '../utils/i18n';

vi.mock('../utils/idb', () => import('./idbMemory'));
vi.mock('../utils/vault', () => ({ core: vi.fn() }));
vi.mock('../utils/session', () => ({
	connection: {
		getValue: async () => ({
			server: 'https://vault.example',
			userId: 'u1',
		}),
	},
}));

test('the popup starts the pairing in the background and shows its code and end, also when opened again', async () => {
	fakeBrowser.reset();
	const request = vi.fn(async () => true);
	Object.assign(fakeBrowser, { permissions: { request } });
	const sendMessage = vi
		.spyOn(fakeBrowser.runtime, 'sendMessage')
		.mockResolvedValue(undefined);
	const mountIt = async () => {
		const wrapper = mount(DesktopPairing, { global: { plugins: [i18n] } });
		await flushPromises();
		return wrapper;
	};
	let wrapper = await mountIt();
	await wrapper.find('[data-testid="desktop-pair"]').trigger('click');
	await flushPromises();
	expect(request).toHaveBeenCalledWith({ permissions: ['nativeMessaging'] });
	expect(sendMessage).toHaveBeenCalledWith({
		type: 'wirevault:desktop-pair',
	});
	await pairingState.setValue({ phase: 'code', code: '042137' });
	await flushPromises();
	expect(wrapper.find('[data-testid="desktop-code"]').text()).toContain(
		'042137'
	);
	// The app's dialog closes the popup; opened again, it shows the code
	// while the pairing goes on, and its end.
	wrapper.unmount();
	wrapper = await mountIt();
	expect(wrapper.find('[data-testid="desktop-code"]').text()).toContain(
		'042137'
	);
	await pairingState.setValue({ phase: 'failed', error: 'DESKTOP_DENIED' });
	await flushPromises();
	expect(wrapper.find('[data-testid="desktop-error"]').text()).toBe(
		'Refused in the desktop app.'
	);
	wrapper.unmount();
	// A finished pairing is not shown again.
	wrapper = await mountIt();
	expect(wrapper.find('[data-testid="desktop-error"]').exists()).toBe(false);
	expect(await pairingState.getValue()).toBeNull();
	// Without the permission: nothing starts.
	request.mockResolvedValueOnce(false);
	sendMessage.mockClear();
	await wrapper.find('[data-testid="desktop-pair"]').trigger('click');
	await flushPromises();
	expect(sendMessage).not.toHaveBeenCalled();
	expect(wrapper.find('[data-testid="desktop-error"]').exists()).toBe(true);
	wrapper.unmount();
});
