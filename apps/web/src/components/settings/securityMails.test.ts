import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import { de, en } from '../../locales';

const api = vi.hoisted(() => ({
	getSecurityMails: vi.fn(),
	setSecurityMails: vi.fn(),
}));
vi.mock('@wirevault/client/lib/auditApi', async (original) => ({
	...(await original<object>()),
	...api,
}));

import { ApiError } from '@wirevault/client/lib/errors';
import ReauthPrompt from '../auth/ReauthPrompt.vue';
import SecurityMails from './SecurityMails.vue';

beforeEach(() => {
	vi.clearAllMocks();
	api.getSecurityMails.mockResolvedValue({ newDevice: true, export: true });
});

async function mountIt() {
	const wrapper = mount(SecurityMails, {
		global: {
			plugins: [
				createI18n({
					legacy: false,
					locale: 'en',
					messages: { en, de },
				}),
			],
			stubs: { ReauthPrompt: true },
		},
	});
	await flushPromises();
	return wrapper;
}

test('two switches, each sends only its own change', async () => {
	api.setSecurityMails.mockResolvedValue({ newDevice: true, export: false });
	const w = await mountIt();
	expect(w.text()).toContain(en.securityMails.newDevice);
	expect(w.text()).toContain(en.securityMails.export);
	await w.get('[data-testid=security-mail-export]').trigger('click');
	await flushPromises();
	expect(api.setSecurityMails).toHaveBeenCalledExactlyOnceWith({
		export: false,
	});
});

test('switching off after an old sign-in asks for a fresh one, then switches', async () => {
	api.setSecurityMails
		.mockRejectedValueOnce(new ApiError('A-RA', 403))
		.mockResolvedValueOnce({ newDevice: false, export: true });
	const w = await mountIt();
	await w.get('[data-testid=security-mail-new-device]').trigger('click');
	await flushPromises();
	const prompt = w.findComponent(ReauthPrompt);
	expect(prompt.exists()).toBe(true);
	prompt.vm.$emit('done');
	await flushPromises();
	expect(api.setSecurityMails).toHaveBeenCalledTimes(2);
	expect(api.setSecurityMails).toHaveBeenLastCalledWith({ newDevice: false });
	expect(w.findComponent(ReauthPrompt).exists()).toBe(false);
});

test('texts exist in en and de', () => {
	expect(Object.keys(de.securityMails)).toEqual(
		Object.keys(en.securityMails)
	);
});
