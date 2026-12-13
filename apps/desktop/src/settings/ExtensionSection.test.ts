import { afterEach, beforeEach, expect, test } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import ExtensionSection from './ExtensionSection.vue';
import { extension } from '../ipc/extension';
import { resetForTests, session } from '../session';
import { i18n } from '../i18n';

let switched: boolean[];

beforeEach(() => {
	localStorage.clear();
	resetForTests();
	Object.assign(session, {
		state: 'connected',
		server: 'https://a.example',
		userId: 'A',
	});
	i18n.global.locale.value = 'de';
	switched = [];
	mockIPC((cmd, args) => {
		if (cmd !== 'ipc_extension') return;
		const on = (args as { on: boolean }).on;
		switched.push(on);
		return { running: on, address: '/run/desktop.sock', error: null };
	});
	Object.assign(extension, {
		enabled: false,
		status: null,
		settings: { trust: false, pairings: [] },
	});
});
afterEach(() => {
	clearMocks();
	document.body.innerHTML = '';
});

async function mountSection() {
	const page = mount(ExtensionSection, {
		attachTo: document.body,
		global: { plugins: [i18n] },
	});
	await flushPromises();
	return page;
}

test('off by default; on it asks every time until the user trusts the paired extension', async () => {
	const page = await mountSection();
	expect(page.find('h2').text()).toBe('Browser-Extension');
	expect(page.find('[data-testid="extension-mode"]').exists()).toBe(false);
	await page.get('[data-testid="extension-enabled"]').trigger('click');
	await flushPromises();
	expect(switched).toEqual([true]);
	expect(localStorage.getItem('wirevault:extension:enabled')).toBe('1');
	expect(page.text()).toContain('Jedes Mal fragen');
	expect(page.get('[data-testid="extension-none"]').text()).toBe(
		'Noch keine.'
	);
	await page.get('[data-testid="extension-trust"]').trigger('click');
	await flushPromises();
	expect(extension.settings.trust).toBe(true);
	expect(
		JSON.parse(
			localStorage.getItem('wirevault:extension:https://a.example|A')!
		)
	).toMatchObject({ trust: true });
	page.unmount();
});

test('a paired extension can be unpaired here', async () => {
	extension.enabled = true;
	extension.settings.pairings = [
		{ id: 'p1', publicKey: 'pk', label: 'Firefox', pairedAt: '' },
	];
	const page = await mountSection();
	expect(page.get('[data-testid="extension-pairing"]').text()).toContain(
		'Firefox'
	);
	await page.get('[data-testid="extension-unpair"]').trigger('click');
	await flushPromises();
	expect(extension.settings.pairings).toEqual([]);
	expect(page.find('[data-testid="extension-pairing"]').exists()).toBe(false);
	page.unmount();
});

test('without a keyring it says that pairing is not possible', async () => {
	session.noKeystore = true;
	const page = await mountSection();
	expect(page.get('[data-testid="extension-no-keystore"]').text()).toContain(
		'keinen Schlüsselspeicher'
	);
	page.unmount();
});
