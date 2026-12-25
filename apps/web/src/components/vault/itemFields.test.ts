import { expect, test, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { de, en } from '../../locales';
import ItemFields from '@wirevault/ui/ItemFields.vue';

vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: {} }));

const entry = (sections: unknown[]) =>
	({
		id: 'i1',
		vaultId: 'v1',
		deletedAt: null,
		item: { type: 'login', title: 'x', sections },
	}) as never;

const field = (id: string, value: unknown) => ({
	id,
	type: 'text',
	value,
});

test('a section without a shown field leaves no frame card', () => {
	const w = mount(ItemFields, {
		props: {
			entry: entry([
				{ id: 'main', label: null, fields: [field('user', 'jona')] },
				{ id: 'empty', label: null, fields: [field('a', '')] },
			]),
		},
		global: {
			plugins: [
				createPinia(),
				createI18n({
					legacy: false,
					locale: 'en',
					messages: { en, de },
				}),
			],
		},
	});
	expect(w.findAll('section')).toHaveLength(1);
	expect(w.findAll('[data-testid^="field-"]')).toHaveLength(1);
});
