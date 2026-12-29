import { afterEach, beforeEach, expect, test, vi, type Mock } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { appHostKey, type AppHost } from '@web/host';
import SettingsView from './SettingsView.vue';
import { autoLockMinutes } from '../autoLock';
import { i18n } from '../i18n';
import { resetForTests, session } from '../session';
import { sections } from '../settings/sections';
import { checkForUpdates, updates, type UpdateStatus } from '../updates';

let host: AppHost;
let signOut: Mock<() => Promise<void>>;
let openWebApp: Mock<(path: string) => void>;

beforeEach(() => {
	// The SSH agent's section reads the vault's keys.
	setActivePinia(createPinia());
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
	Object.assign(updates, {
		status: null,
		checking: false,
		installing: false,
		error: null,
	});
});
afterEach(() => clearMocks());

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
			stubs: { AppFrame: { template: '<div><slot /></div>' } },
			plugins: [router, i18n],
			provide: { [appHostKey as symbol]: host },
		},
	});
	await flushPromises();
	return page;
}

test('the settings are a list of sections, one after another (later tasks add theirs)', async () => {
	expect(sections.length).toBe(10);
	const page = await mountView();
	expect(page.findAll('h2').map((h) => h.text())).toEqual([
		'SSH-Agent',
		'Server und Konto',
		'Automatisch sperren',
		'Programme auf diesem Rechner',
		'KI-Zugriffe (MCP)',
		'Browser-Extension',
		'Farbschema',
		'Schließen ins Tray',
		'Updates',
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
		'läuft WireVault im Tray weiter, solange der SSH-Agent, die Desktop-Integration oder „Gemeinsam entsperren“ für die Browser-Extension an ist'
	);
	page.unmount();
});

// What Rust's `update_check` answers, one after another; `update_install`
// fails (success would restart the app).
function rust(...answers: Partial<UpdateStatus>[]) {
	const calls: string[] = [];
	mockIPC((cmd) => {
		// The section of the AI programs reads its log.
		if (cmd === 'mcp_log') return '';
		calls.push(cmd);
		if (cmd === 'update_install') throw new Error('install');
		return {
			enabled: true,
			reason: null,
			current: '0.1.0',
			update: null,
			failed: false,
			...answers.shift(),
		};
	});
	return calls;
}
const button = (page: Awaited<ReturnType<typeof mountView>>, label: string) =>
	page.findAll('button').find((b) => b.text() === label);

test('updates: without a built-in key the updater is off, and the section says so', async () => {
	rust({ enabled: false, reason: 'key' });
	await checkForUpdates();
	const page = await mountView();
	expect(page.text()).toContain('Version 0.1.0');
	expect(page.text()).toContain('Der Updater ist in diesem Build aus');
	expect(button(page, 'Nach Updates suchen')).toBeUndefined();
	page.unmount();
});

test('updates: "Nach Updates suchen" without a newer version says it is the newest', async () => {
	const calls = rust({}, {});
	await checkForUpdates();
	const page = await mountView();
	await button(page, 'Nach Updates suchen')!.trigger('click');
	await flushPromises();
	expect(calls).toEqual(['update_check', 'update_check']);
	expect(page.text()).toContain('Du hast die neueste Version.');
	page.unmount();
});

test('updates: a found version shows with its notes and installs only on "Installieren und neu starten"', async () => {
	const calls = rust({
		update: { version: '0.2.0', notes: 'Neu: Updates' },
	});
	await checkForUpdates();
	const page = await mountView();
	expect(page.text()).toContain('Version 0.2.0 ist verfügbar.');
	expect(page.text()).toContain('Neu: Updates');
	expect(calls).toEqual(['update_check']);
	await button(page, 'Installieren und neu starten')!.trigger('click');
	await flushPromises();
	expect(calls).toEqual(['update_check', 'update_install']);
	expect(page.text()).toContain('Das Update ließ sich nicht installieren.');
	page.unmount();
});

test('updates: a failed check is silent at start and shown on "Nach Updates suchen"', async () => {
	rust({ failed: true }, { failed: true });
	await checkForUpdates();
	const page = await mountView();
	expect(page.text()).not.toContain('Keine Verbindung zum Update-Server');
	expect(page.text()).not.toContain('Du hast die neueste Version.');
	await button(page, 'Nach Updates suchen')!.trigger('click');
	await flushPromises();
	expect(page.text()).toContain('Keine Verbindung zum Update-Server.');
	page.unmount();
});

test('updates: a broken release config leaves the updater off, and the section says why', async () => {
	rust({ enabled: false, reason: 'config' });
	await checkForUpdates();
	const page = await mountView();
	expect(page.text()).toContain(
		'Die Update-Einstellungen dieser Version sind fehlerhaft'
	);
	expect(page.text()).not.toContain('Der Updater ist in diesem Build aus');
	expect(button(page, 'Nach Updates suchen')).toBeUndefined();
	page.unmount();
});
