import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { en } from '../locales';

const crypto = vi.hoisted(() => ({
	generatePassword: vi.fn(),
	generatePassphrase: vi.fn(),
	lockAll: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('@wirevault/client/lib/authClient', () => ({ authClient: {} }));
vi.mock('../components/layout/AppFrame.vue', () => ({
	default: { template: '<div><slot /></div>' },
}));

import GeneratorView from './GeneratorView.vue';
import { useGeneratorStore } from '@wirevault/client/stores/generator';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

let count = 0;
beforeEach(() => {
	count = 0;
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'ada@example.com' };
	crypto.generatePassword.mockImplementation(
		async (o: { length: number }) => ({
			value: `pw${++count}`.padEnd(o.length, 'x'),
			entropyBits: 100,
		})
	);
	crypto.generatePassphrase.mockResolvedValue({
		value: 'anker moos kran',
		entropyBits: 30,
	});
});

async function open() {
	const wrapper = mount(GeneratorView, {
		global: {
			plugins: [
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
		attachTo: document.body,
	});
	await flushPromises();
	const value = () => wrapper.find('[data-testid=gen-value]').text();
	const choose = async (selector: string) => {
		wrapper.get<HTMLElement>(selector).element.click();
		await flushPromises();
	};
	return { wrapper, value, choose };
}

test('a replaced value goes to the history, which ends with the lock', async () => {
	const { wrapper, value } = await open();
	const first = value();
	await wrapper.get('[data-testid=gen-again]').trigger('click');
	await flushPromises();
	expect(value()).not.toBe(first);
	expect(useGeneratorStore().history.map((h) => h.value)).toEqual([first]);
	expect(wrapper.get('[data-testid=gen-history]').text()).toContain(first);
	await useVaultStore().lock();
	expect(useGeneratorStore().history).toEqual([]);
});

test('user names: a word, an address with a suffix and a catch-all address', async () => {
	const { wrapper, value, choose } = await open();
	await choose('input[type=radio][value=username]');
	expect(value()).toBe('anker');
	await choose('input[type=radio][value=plus]');
	expect(value()).toMatch(/^ada\+pw\d+x+@example\.com$/);
	await choose('input[type=radio][value=catchAll]');
	// No domain yet: a hint instead of a value.
	expect(wrapper.text()).toContain(en.editor.generator.needsDomain);
	expect(wrapper.find('[data-testid=gen-value]').exists()).toBe(false);
	await wrapper.get('input[data-testid=gen-domain]').setValue('mail.example');
	await flushPromises();
	expect(value()).toMatch(/^pw\d+x+@mail\.example$/);
});
