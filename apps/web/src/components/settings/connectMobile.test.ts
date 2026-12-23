import { expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import { QrCode } from '@wirecore/wirelayer-vue';
import { de, en } from '../../locales';
import ConnectMobile from './ConnectMobile.vue';

test('the QR code holds only the server address and shows after a click', async () => {
	const w = mount(ConnectMobile, {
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
	expect(w.findComponent(QrCode).exists()).toBe(false);
	await w.get('[data-testid="mobile-qr-toggle"]').trigger('click');
	expect(w.findComponent(QrCode).props('value')).toBe(window.location.origin);
	await w.get('[data-testid="mobile-qr-toggle"]').trigger('click');
	expect(w.findComponent(QrCode).exists()).toBe(false);
});
