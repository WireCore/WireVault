import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { ApiError } from '@wirevault/client/lib/errors';
import { de, en } from '../../locales';

const api = vi.hoisted(() => ({
	listWebhooks: vi.fn(),
	createWebhook: vi.fn(),
	setWebhookEnabled: vi.fn(),
	deleteWebhook: vi.fn(),
	testWebhook: vi.fn(),
}));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('@wirevault/client/lib/webhookApi', () => api);
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('../../lib/reauth', () => ({ reauthenticate: vi.fn() }));

import SiemWebhooks from './SiemWebhooks.vue';

const SECRET = 'wvh_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG';
const hook = (over: object = {}) => ({
	id: 'h1',
	url: 'https://siem.example.com/in',
	enabled: true,
	failingSince: null,
	createdAt: '2026-12-01T00:00:00Z',
	deliveries: [
		{
			id: 'd1',
			kind: 'vault.delete',
			state: 'pending',
			attempts: 2,
			status: 500,
			error: 'status',
			lastAt: '2026-12-23T10:00:00Z',
			nextAt: '2026-12-23T10:05:00Z',
			createdAt: '2026-12-23T09:59:00Z',
		},
	],
	...over,
});

async function mountIt(
	props: { orgId?: string } = { orgId: 'o1' },
	locale = 'en'
) {
	const wrapper = mount(SiemWebhooks, {
		attachTo: document.body,
		props,
		global: {
			plugins: [
				createI18n({ legacy: false, locale, messages: { en, de } }),
			],
		},
	});
	await flushPromises();
	return wrapper;
}

beforeEach(() => {
	vi.resetAllMocks();
	document.body.innerHTML = '';
	setActivePinia(createPinia());
	api.listWebhooks.mockResolvedValue([hook()]);
});

test('lists the webhooks of the org with their last deliveries', async () => {
	const w = await mountIt();
	expect(api.listWebhooks).toHaveBeenCalledWith('o1');
	expect(w.text()).toContain('https://siem.example.com/in');
	const row = w.find('[data-testid=wh-delivery]').text();
	expect(row).toContain('vault.delete');
	expect(row).toContain(en.webhooks.states.pending);
	expect(row).toContain('500 status');
	expect(w.text()).toContain(en.webhooks.scopeOrg);
});

test('the instance panel uses the admin scope', async () => {
	const w = await mountIt({}, 'de');
	expect(api.listWebhooks).toHaveBeenCalledWith(undefined);
	expect(w.text()).toContain(de.webhooks.scopeInstance);
	expect(de.webhooks.hint).toContain('X-WireVault-Signature');
});

test('creating shows the secret once; done hides it for good', async () => {
	api.listWebhooks.mockResolvedValueOnce([]).mockResolvedValue([hook()]);
	api.createWebhook.mockResolvedValue({ ...hook(), secret: SECRET });
	const w = await mountIt();
	await w
		.find('[data-testid=wh-url]')
		.setValue(' https://siem.example.com/in ');
	await w.find('form').trigger('submit');
	await flushPromises();
	expect(api.createWebhook).toHaveBeenCalledWith(
		'o1',
		'https://siem.example.com/in'
	);
	expect(w.find('[data-testid=wh-secret]').text()).toBe(SECRET);
	expect(w.text()).toContain(en.webhooks.secretOnce);
	expect(
		JSON.stringify({ ...localStorage, ...sessionStorage })
	).not.toContain(SECRET);
	await w.find('[data-testid=wh-secret-done]').trigger('click');
	expect(w.text()).not.toContain(SECRET);
	expect(api.listWebhooks).toHaveBeenCalledTimes(2);
});

test('a refused URL shows the reason', async () => {
	api.createWebhook.mockRejectedValue(new ApiError('WH-PRIV', 400));
	const w = await mountIt();
	await w.find('[data-testid=wh-url]').setValue('https://10.0.0.1/x');
	await w.find('form').trigger('submit');
	await flushPromises();
	expect(w.find('[data-testid=wh-error]').text()).toContain(
		'WEBHOOK_ALLOW_PRIVATE=1'
	);
	expect(w.find('[data-testid=wh-secret]').exists()).toBe(false);
});

test('a stale session asks for the login password first', async () => {
	api.createWebhook.mockRejectedValue(new ApiError('A-RA', 403));
	const w = await mountIt();
	await w.find('[data-testid=wh-url]').setValue('https://siem.example.com');
	await w.find('form').trigger('submit');
	await flushPromises();
	expect(w.find('[data-testid=wh-error]').exists()).toBe(false);
	expect(w.findComponent({ name: 'ReauthPrompt' }).exists()).toBe(true);
});

test('the test event shows its result', async () => {
	api.testWebhook.mockResolvedValueOnce({
		...hook().deliveries[0],
		state: 'delivered',
		status: 200,
		error: null,
	});
	const w = await mountIt();
	await w.find('[data-testid=wh-test]').trigger('click');
	await flushPromises();
	expect(api.testWebhook).toHaveBeenCalledWith('o1', 'h1');
	expect(w.find('[data-testid=wh-test-result]').text()).toBe(
		'Test event delivered (200).'
	);
	api.testWebhook.mockResolvedValueOnce({
		...hook().deliveries[0],
		status: null,
		error: 'timeout',
	});
	await w.find('[data-testid=wh-test]').trigger('click');
	await flushPromises();
	expect(w.find('[data-testid=wh-test-result]').text()).toContain('timeout');
});

test('switching off and deleting (after asking)', async () => {
	api.listWebhooks.mockResolvedValue([
		hook({ failingSince: '2026-12-22T00:00:00Z' }),
	]);
	const w = await mountIt();
	expect(w.find('[data-testid=wh-failing]').exists()).toBe(true);
	await w.find('[data-testid=wh-enabled]').trigger('click');
	await flushPromises();
	expect(api.setWebhookEnabled).toHaveBeenCalledWith('o1', 'h1', false);

	ui.confirm.mockResolvedValueOnce(false);
	await w.find('[data-testid=wh-delete]').trigger('click');
	await flushPromises();
	expect(api.deleteWebhook).not.toHaveBeenCalled();
	ui.confirm.mockResolvedValueOnce(true);
	await w.find('[data-testid=wh-delete]').trigger('click');
	await flushPromises();
	expect(api.deleteWebhook).toHaveBeenCalledWith('o1', 'h1');
});

test('an unreadable secret is named as such', async () => {
	const [d] = hook().deliveries;
	api.listWebhooks.mockResolvedValue([
		hook({ deliveries: [{ ...d, status: null, error: 'secret' }] }),
	]);
	const w = await mountIt();
	expect(w.find('[data-testid=wh-delivery]').text()).toContain(
		en.webhooks.errors.secret
	);
	expect(de.webhooks.errors.secret).toContain('BETTER_AUTH_SECRET');
});
