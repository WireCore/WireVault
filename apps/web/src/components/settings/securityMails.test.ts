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

test('texts exist in en and de', () => {
	expect(Object.keys(de.securityMails)).toEqual(
		Object.keys(en.securityMails)
	);
});
