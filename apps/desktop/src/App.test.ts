import { mount } from '@vue/test-utils';
import { expect, test } from 'vitest';
import App from './App.vue';
import { i18n } from './i18n';

test('the start page shows a web component with WireLayer and the desktop texts', () => {
	i18n.global.locale.value = 'de';
	const page = mount(App, { global: { plugins: [i18n] } });
	expect(page.find('h2').text()).toBe('WireVault');
	expect(page.text()).toContain('Noch mit keinem Server verbunden.');
	expect(page.find('button').text()).toBe('Verbinden');
});
