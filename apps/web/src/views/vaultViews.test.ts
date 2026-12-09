import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import en from '../locales/en.json';

vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: { lockAll: vi.fn() } }));
vi.mock('../lib/authClient', () => ({ authClient: {} }));
vi.mock('../lib/keysApi', () => ({}));

import RecoveryCodesView from './RecoveryCodesView.vue';
import { useVaultStore } from '../stores/vault';

const CODES = Array.from(
	{ length: 8 },
	(_, i) => `AAA${i}-BBBB-CCCC-DDDD-EEEE-FFFF`
);

beforeEach(() => {
	setActivePinia(createPinia());
	useVaultStore().recoveryCodes = [...CODES];
});

test('continue is disabled until "saved" is ticked; download produces the 8 codes', async () => {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [{ path: '/', name: 'home', component: RecoveryCodesView }],
	});
	const blobs: Blob[] = [];
	URL.createObjectURL = (b: Blob | MediaSource) => {
		blobs.push(b as Blob);
		return 'blob:x';
	};
	URL.revokeObjectURL = () => {};
	const click = vi
		.spyOn(HTMLAnchorElement.prototype, 'click')
		.mockImplementation(function (this: HTMLAnchorElement) {
			expect(this.download).toBe('wirevault-recovery-codes.txt');
		});
	const wrapper = mount(RecoveryCodesView, {
		global: {
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
	const next = wrapper
		.findAll('button')
		.find((b) => b.text() === en.vault.codesContinue)!;
	expect(
		next.attributes('disabled') ?? next.attributes('aria-disabled')
	).toBeDefined();
	await wrapper.find('input[type=checkbox]').trigger('click');
	await flushPromises();
	expect(next.attributes('disabled')).toBeUndefined();

	await wrapper
		.findAll('button')
		.find((b) => b.text() === en.vault.codesDownload)!
		.trigger('click');
	expect(click).toHaveBeenCalled();
	expect((await blobs[0].text()).trim().split('\n')).toEqual(CODES);
});
