import { expect, test } from 'vitest';
import { mount, shallowMount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import type { ItemJs } from '@wirevault/core-wasm';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import { de, en } from '../../locales';
import WifiQr from './WifiQr.vue';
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
	expect(w.html()).not.toContain('hunter2');
	await w.get('[data-testid="wifi-qr-toggle"]').trigger('click');
	expect(w.html()).toContain(label);
	await w.get('[data-testid="wifi-qr-toggle"]').trigger('click');
	expect(w.html()).not.toContain(label);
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
