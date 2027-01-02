// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { i18n } from '../utils/i18n';
import SiteAccess from '../entrypoints/popup/SiteAccess.vue';

const ALL = { origins: ['<all_urls>'] };

beforeEach(() => {
	fakeBrowser.reset();
	vi.restoreAllMocks();
});

const mounted = async (granted: boolean) => {
	const contains = vi
		.spyOn(fakeBrowser.permissions, 'contains')
		.mockResolvedValue(granted as never);
	const wrapper = mount(SiteAccess, { global: { plugins: [i18n] } });
	await flushPromises();
	expect(contains).toHaveBeenCalledWith(ALL);
	return wrapper;
};

test('hidden while page access is granted', async () => {
	const wrapper = await mounted(true);
	expect(wrapper.find('[data-testid="site-access"]').exists()).toBe(false);
});

test('without page access: the click asks the browser at once; granted hides it, declined keeps it', async () => {
	const wrapper = await mounted(false);
	expect(wrapper.find('[data-testid="site-access"]').exists()).toBe(true);
	let answer: (yes: boolean) => void = () => {};
	const request = vi
		.spyOn(fakeBrowser.permissions, 'request')
		// eslint-disable-next-line @typescript-eslint/no-misused-promises -- the browser's types name the callback form
		.mockImplementation(() => new Promise((done) => (answer = done)));

	// Declined.
	await wrapper.find('[data-testid="site-access-allow"]').trigger('click');
	// Called in the click itself, before anything was awaited.
	expect(request).toHaveBeenCalledWith(ALL);
	answer(false);
	await flushPromises();
	expect(wrapper.find('[data-testid="site-access"]').exists()).toBe(true);

	// Granted.
	await wrapper.find('[data-testid="site-access-allow"]').trigger('click');
	answer(true);
	await flushPromises();
	expect(wrapper.find('[data-testid="site-access"]').exists()).toBe(false);
});
