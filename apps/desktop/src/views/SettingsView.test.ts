import { beforeEach, expect, test, vi, type Mock } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { appHostKey, type AppHost } from '@web/host';
import SettingsView from './SettingsView.vue';
import { autoLockMinutes } from '../autoLock';
import { i18n } from '../i18n';
import { resetForTests, session } from '../session';
import { sections } from '../settings/sections';

let host: AppHost;
let signOut: Mock<() => Promise<void>>;
let openWebApp: Mock<(path: string) => void>;

beforeEach(() => {
	localStorage.clear();
	resetForTests();
	Object.assign(session, {
		state: 'connected',
		server: 'https://vault.example',
		userId: 'u1',
	});
	signOut = vi.fn(async () => {});
	openWebApp = vi.fn();
	host = { kind: 'desktop', signOut, openWebApp };
	i18n.global.locale.value = 'de';
});

async function mountView() {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: { template: '<div />' } },
			{ path: '/settings', name: 'settings', component: SettingsView },
		],
	});
	await router.push('/settings');
	const page = mount(SettingsView, {
		attachTo: document.body,
		global: {
			plugins: [router, i18n],
			provide: { [appHostKey as symbol]: host },
		},
	});
	await flushPromises();
	return page;
}

test('the settings are a list of sections, one after another (later tasks add theirs)', async () => {
	expect(sections.length).toBe(3);
	const page = await mountView();
	expect(page.findAll('h2').map((h) => h.text())).toEqual([
		'Server und Konto',
		'Automatisch sperren',
		'Schließen ins Tray',
	]);
	page.unmount();
});

test('server and account: address, account, the account pages in the web app and disconnecting', async () => {
	const page = await mountView();
	const text = page.text();
	expect(text).toContain('https://vault.example');
	expect(text).toContain('u1');
	await page.get('[data-testid="account-web"]').trigger('click');
	expect(openWebApp).toHaveBeenCalledWith('/settings');
	await page.get('[data-testid="disconnect"]').trigger('click');
	expect(signOut).toHaveBeenCalledOnce();
	page.unmount();
});

test('auto-lock: 15 minutes by default, 1 to 240 or only on quit, stored per account', async () => {
	const account = { server: 'https://vault.example', userId: 'u1' };
	const other = { server: 'https://vault.example', userId: 'u2' };
	expect(autoLockMinutes(account)).toBe(15);
	const page = await mountView();
	const input = page.get<HTMLInputElement>('[data-testid="auto-lock"]');
	expect(input.element.value).toBe('15');

	await input.setValue('30');
	expect(autoLockMinutes(account)).toBe(30);
	// Out of range, or emptied while typing: never "only on quit".
	for (const value of ['999', '', '0']) {
		await input.setValue(value);
		expect(autoLockMinutes(account)).toBe(30);
	}
	await page.get('[data-testid="auto-lock-quit"]').trigger('click');
	await flushPromises();
	expect(autoLockMinutes(account)).toBe(0);
	expect(autoLockMinutes(other)).toBe(15);
	page.unmount();
});

test('close to tray: says when the app keeps running in the tray', async () => {
	const page = await mountView();
	expect(page.text()).toContain(
		'läuft WireVault im Tray weiter, solange der SSH-Agent oder die Desktop-Integration an ist'
	);
	page.unmount();
});
