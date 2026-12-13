import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { ApiError } from '@wirevault/client/lib/errors';

const mocks = vi.hoisted(() => ({
	start: vi.fn(),
	finish: vi.fn(),
	cancel: vi.fn(),
	disconnect: vi.fn(),
	session: null as unknown as Record<string, unknown>,
}));
vi.mock('../session', () => mocks);

import ConnectView from './ConnectView.vue';
import { i18n } from '../i18n';

beforeEach(() => {
	vi.clearAllMocks();
	mocks.session = reactive({
		state: 'disconnected',
		server: null,
		noKeystore: false,
		leftovers: [],
	});
	i18n.global.locale.value = 'de';
});

const mountView = () =>
	mount(ConnectView, {
		global: { plugins: [i18n] },
		attachTo: document.body,
	});

async function submit(
	page: ReturnType<typeof mountView>,
	address = 'vault.example'
) {
	await page.find('input').setValue(address);
	await page.find('form').trigger('submit');
	await flushPromises();
}

test('connecting opens the browser and waits for the click there', async () => {
	mocks.start.mockResolvedValue({
		server: 'https://vault.example',
		insecure: false,
	});
	let callback: () => void = () => {};
	mocks.finish.mockReturnValue(
		new Promise<void>((done) => (callback = done))
	);
	const page = mountView();
	expect(page.find('button[type="submit"]').text()).toBe(
		'Im Browser verbinden'
	);

	await submit(page);
	expect(mocks.start).toHaveBeenCalledWith('vault.example');
	expect(mocks.finish).toHaveBeenCalledWith('https://vault.example');
	expect(page.text()).toContain('Warte auf die Bestätigung im Browser');
	expect(page.text()).not.toContain('nicht verschlüsselt');

	callback();
	await flushPromises();
	expect(page.find('[data-testid="connect-error"]').exists()).toBe(false);
});

test('plain http to a private address is warned about while waiting', async () => {
	mocks.start.mockResolvedValue({
		server: 'http://192.168.1.20',
		insecure: true,
	});
	mocks.finish.mockReturnValue(new Promise(() => {}));
	const page = mountView();
	await submit(page, 'http://192.168.1.20');
	expect(page.find('[data-testid="connect-insecure"]').text()).toContain(
		'Die Verbindung zu http://192.168.1.20 ist nicht verschlüsselt.'
	);
});

test('cancel ends the wait without an error', async () => {
	mocks.start.mockResolvedValue({
		server: 'https://vault.example',
		insecure: false,
	});
	let fail: (e: unknown) => void = () => {};
	mocks.finish.mockReturnValue(new Promise((_, no) => (fail = no)));
	const page = mountView();
	await submit(page);

	await page.find('[data-testid="connect-cancel"]').trigger('click');
	expect(mocks.cancel).toHaveBeenCalled();
	fail('cancelled');
	await flushPromises();
	expect(page.find('[data-testid="connect-error"]').exists()).toBe(false);
	expect(page.find('button[type="submit"]').exists()).toBe(true);
});

test.each([
	['address', 'keine gültige Server-Adresse'],
	['timeout', 'Die Zeit ist abgelaufen'],
	['something', 'Das Verbinden ist fehlgeschlagen'],
])('the Rust error %s is shown in German', async (name, text) => {
	mocks.start.mockRejectedValue(name);
	const page = mountView();
	await submit(page);
	expect(page.find('[data-testid="connect-error"]').text()).toContain(text);
	expect(mocks.finish).not.toHaveBeenCalled();
});

test('a used code from the server is shown with its error text', async () => {
	mocks.start.mockResolvedValue({
		server: 'https://vault.example',
		insecure: false,
	});
	mocks.finish.mockRejectedValue(new ApiError('DC-CODE', 400, null));
	const page = mountView();
	await submit(page);
	expect(page.find('[data-testid="connect-error"]').text()).toContain(
		'Der Code ist nicht mehr gültig.'
	);
});

test('the last server is offered; no keystore, an ended session and leftovers are said', async () => {
	Object.assign(mocks.session, {
		state: 'expired',
		server: 'https://vault.example',
		noKeystore: true,
		leftovers: ['offline'],
	});
	const page = mountView();
	expect((page.find('input').element as HTMLInputElement).value).toBe(
		'https://vault.example'
	);
	expect(page.find('[data-testid="connect-expired"]').text()).toContain(
		'Die Sitzung für https://vault.example ist beendet.'
	);
	expect(page.find('[data-testid="connect-no-keystore"]').text()).toContain(
		'keinen Schlüsselspeicher'
	);
	expect(page.find('[data-testid="connect-leftovers"]').text()).toContain(
		'offline'
	);
});

test('an ended session can be disconnected instead of connecting again; otherwise there is no such button', async () => {
	const page = mountView();
	expect(page.find('[data-testid="connect-disconnect"]').exists()).toBe(
		false
	);
	mocks.session.state = 'expired';
	await flushPromises();
	const button = page.find('[data-testid="connect-disconnect"]');
	expect(button.text()).toBe('Trennen');
	await button.trigger('click');
	expect(mocks.disconnect).toHaveBeenCalledOnce();
});
