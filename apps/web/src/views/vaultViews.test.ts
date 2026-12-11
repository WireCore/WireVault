import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import en from '../locales/en.json';

vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn() },
}));
vi.mock('../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));

import RecoveryCodesView from './RecoveryCodesView.vue';
import { useVaultStore } from '@wirevault/client/stores/vault';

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
	const revoke = vi.fn();
	URL.revokeObjectURL = revoke;
	vi.useFakeTimers();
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
	// Firefox can cancel the download if the URL dies right after the click.
	expect(revoke).not.toHaveBeenCalled();
	await vi.runAllTimersAsync();
	expect(revoke).toHaveBeenCalledWith('blob:x');
	vi.useRealTimers();
	expect((await blobs[0].text()).trim().split('\n')).toEqual(CODES);
});

async function mountWith(view: object, setup?: () => void) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: view },
			{ path: '/recover', name: 'recover', component: view },
			{ path: '/unlock', name: 'unlock', component: view },
		],
	});
	setup?.();
	return mount(view, {
		global: {
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
}

test('unlock shows the "keys already exist" hint after a lost setup response', async () => {
	const UnlockView = (await import('./UnlockView.vue')).default;
	const wrapper = await mountWith(UnlockView, () => {
		useVaultStore().keysExisted = true;
	});
	expect(wrapper.text()).toContain(en.vault.keysExisted);
});

test.each(['KEY_MISMATCH', 'KDF_PARAMS'])(
	'recover maps %s to the server-mismatch warning',
	async (code) => {
		const RecoverView = (await import('./RecoverView.vue')).default;
		const wrapper = await mountWith(RecoverView, () => {
			useVaultStore().recover = vi
				.fn()
				.mockRejectedValue(new Error(code));
		});
		await wrapper.find('input[autocomplete=off]').setValue('AAAA-1');
		for (const input of wrapper.findAll('input[type=password]'))
			await input.setValue('a master password 123!');
		await wrapper.find('form').trigger('submit');
		await flushPromises();
		expect(wrapper.text()).toContain(en.vault.serverMismatch);
		expect(wrapper.text()).not.toContain(en.errors.generic);
	}
);

test('recover links back to /unlock', async () => {
	const RecoverView = (await import('./RecoverView.vue')).default;
	const wrapper = await mountWith(RecoverView);
	expect(wrapper.find('a[href="/unlock"]').text()).toBe(
		en.vault.backToUnlock
	);
});
