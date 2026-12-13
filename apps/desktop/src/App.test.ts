import { afterEach, expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import App from './App.vue';
import { i18n } from './i18n';
import { resetForTests, session } from './session';

afterEach(resetForTests);

const mountApp = () => {
	i18n.global.locale.value = 'de';
	return mount(App, { global: { plugins: [i18n] } });
};

test('not connected, the app shows the connect page with WireLayer and the desktop texts', () => {
	const page = mountApp();
	expect(page.find('h2').text()).toBe('WireVault');
	expect(page.find('button[type="submit"]').text()).toBe(
		'Im Browser verbinden'
	);
});

test('connected, the app names the server and offers to disconnect', () => {
	Object.assign(session, {
		state: 'connected',
		server: 'https://vault.example',
	});
	const page = mountApp();
	expect(page.find('[data-testid="connected"]').text()).toBe(
		'Verbunden mit https://vault.example'
	);
	expect(page.find('[data-testid="disconnect"]').text()).toBe('Trennen');
});
