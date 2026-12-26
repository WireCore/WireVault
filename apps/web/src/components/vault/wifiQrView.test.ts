import { expect, test } from 'vitest';
import { mount, shallowMount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import type { ItemJs } from '@wirevault/core-wasm';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import { QrCode } from '@wirecore/wirelayer-vue';
import { de, en } from '../../locales';
import WifiQr from './WifiQr.vue';
import { wifiPayload } from './wifiQr';
import ItemDetail from './ItemDetail.vue';

const i18n = () =>
	createI18n({ legacy: false, locale: 'en', messages: { en, de } });
const wifi = (ssid: string, type = 'wifi'): ItemJs => ({
	type,
	templateVersion: 1,
	title: 'Home',
	sections: [
		{
			id: 'main',
			label: null,
			fields: [
				['ssid', ssid],
				['password', 'hunter2'],
				['security', 'WPA'],
			].map(([id, value]) => ({
				id,
				type: 'text',
				role: null,
				label: null,
				value,
			})),
		},
	],
});
const mountQr = (item: ItemJs) =>
	mount(WifiQr, {
		props: { item },
		global: { plugins: [i18n()] },
	});

test('the QR code is only in the DOM after a click and goes away again', async () => {
	const w = mountQr(wifi('Home'));
	const label = en.wifi.qrLabel;
	expect(w.html()).not.toContain(label);
	await w.get('[data-testid="wifi-qr-toggle"]').trigger('click');
	expect(w.html()).toContain(label);
	await w.get('[data-testid="wifi-qr-toggle"]').trigger('click');
	expect(w.html()).not.toContain(label);
});

test('the shown code holds the password, the DOM never has it as text', async () => {
	const w = mountQr(wifi('Home'));
	const dom = () => document.body.innerHTML + w.html();
	expect(dom()).not.toContain('hunter2');
	await w.get('[data-testid="wifi-qr-toggle"]').trigger('click');
	// The code is drawn from the payload with the password ...
	expect(w.getComponent(QrCode).props('value')).toBe(
		wifiPayload('Home', 'hunter2', 'WPA')
	);
	// ... but neither the password nor the payload is in any text or
	// attribute (the code's default accessible name would be the payload).
	expect(dom()).not.toContain('hunter2');
	expect(dom()).not.toContain('WIFI:');
	await w.get('[data-testid="wifi-qr-toggle"]').trigger('click');
	expect(dom()).not.toContain('hunter2');
});

test('nothing is rendered without an ssid', () => {
	const w = mountQr(wifi(''));
	expect(w.find('[data-testid="wifi-qr-toggle"]').exists()).toBe(false);
});

test('the item detail offers the QR code only for the wifi type', () => {
	const detail = (type: string) =>
		shallowMount(ItemDetail, {
			props: {
				entry: {
					id: 'a',
					vaultId: 'v1',
					deletedAt: null,
					item: wifi('Home', type),
				} as unknown as DecryptedItem,
			},
			global: {
				plugins: [createPinia(), i18n()],
				stubs: { WifiQr: true },
			},
		});
	expect(detail('wifi').findComponent({ name: 'WifiQr' }).exists()).toBe(
		true
	);
	expect(detail('login').findComponent({ name: 'WifiQr' }).exists()).toBe(
		false
	);
});
