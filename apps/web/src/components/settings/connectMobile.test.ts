import { beforeEach, expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { QrCode } from '@wirecore/wirelayer-vue';
import { de, en } from '../../locales';
import { useSessionStore } from '@wirevault/client/stores/session';
import ConnectMobile from './ConnectMobile.vue';

beforeEach(() => setActivePinia(createPinia()));

const mountIt = () =>
	mount(ConnectMobile, {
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

test('the QR code holds only the server address and shows after a click', async () => {
	const w = mountIt();
	expect(w.findComponent(QrCode).exists()).toBe(false);
	await w.get('[data-testid="mobile-qr-toggle"]').trigger('click');
	expect(w.findComponent(QrCode).props('value')).toBe(window.location.origin);
	await w.get('[data-testid="mobile-qr-toggle"]').trigger('click');
	expect(w.findComponent(QrCode).exists()).toBe(false);
});

test("behind a proxy the QR code holds the server's PUBLIC_URL", async () => {
	useSessionStore().instance = {
		registration: 'invite',
		mail: false,
		publicUrl: 'https://vault.example.com',
	};
	const w = mountIt();
	await w.get('[data-testid="mobile-qr-toggle"]').trigger('click');
	expect(w.findComponent(QrCode).props('value')).toBe(
		'https://vault.example.com'
	);
});
