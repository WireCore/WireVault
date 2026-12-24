import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { de, en } from '../locales';
import { ApiError } from '@wirevault/client/lib/errors';

const api = vi.hoisted(() => ({ createDesktopCode: vi.fn() }));
vi.mock('@wirevault/client/lib/sessionApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('../lib/authClient', () => ({ authClient: {} }));

import ConnectCliView from './ConnectCliView.vue';
import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
import { useSessionStore } from '@wirevault/client/stores/session';

const STATE = 'abcdefghijklmnopqrstuv';
const CHALLENGE = 'A'.repeat(43);
const loopback = {
	mode: 'loopback',
	port: '45123',
	state: STATE,
	challenge: CHALLENGE,
};
const paste = { mode: 'paste', state: STATE, challenge: CHALLENGE };
let assign: ReturnType<typeof vi.fn>;
let writeText: ReturnType<typeof vi.fn>;

async function mountView(query: Record<string, string>) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: ['connect-cli', 'login'].map((name) => ({
			path: `/${name}`,
			name,
			component: { template: '<div />' },
		})),
	});
	await router.push({ name: 'connect-cli', query });
	const wrapper = mount(ConnectCliView, {
		attachTo: document.body,
		global: {
			plugins: [
				router,
				createI18n({
					legacy: false,
					locale: 'en',
					messages: { en, de },
				}),
			],
		},
	});
	await flushPromises();
	return { wrapper, router };
}

const button = (w: ReturnType<typeof mount>) =>
	w.find('[data-testid="connect-cli"]');
const code = (w: ReturnType<typeof mount>) =>
	w.find('[data-testid="connect-code"]');

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	assign = vi.fn();
	writeText = vi.fn();
	vi.stubGlobal('location', { ...window.location, assign });
	vi.stubGlobal('navigator', { clipboard: { writeText } });
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
});

test.each([loopback, paste])(
	'without a click nothing is requested and nobody is redirected (%j)',
	async (query) => {
		const { wrapper } = await mountView(query);
		expect(button(wrapper).exists()).toBe(true);
		expect(wrapper.text()).toContain(en.connectCli.hint);
		expect(api.createDesktopCode).not.toHaveBeenCalled();
		expect(assign).not.toHaveBeenCalled();
		expect(code(wrapper).exists()).toBe(false);
	}
);

test('loopback: a click asks with kind cli and redirects with code and state', async () => {
	api.createDesktopCode.mockResolvedValue('the-code_-');
	const { wrapper } = await mountView(loopback);
	await button(wrapper).trigger('click');
	await flushPromises();
	expect(api.createDesktopCode).toHaveBeenCalledExactlyOnceWith(
		CHALLENGE,
		'cli'
	);
	expect(assign).toHaveBeenCalledExactlyOnceWith(
		`http://127.0.0.1:45123/callback?code=the-code_-&state=${STATE}`
	);
	expect(code(wrapper).exists()).toBe(false);
});

test('paste: a click shows the code with a copy button and does not redirect', async () => {
	api.createDesktopCode.mockResolvedValue('the-code_-');
	const { wrapper, router } = await mountView(paste);
	await button(wrapper).trigger('click');
	await flushPromises();
	expect(api.createDesktopCode).toHaveBeenCalledExactlyOnceWith(
		CHALLENGE,
		'cli'
	);
	expect(assign).not.toHaveBeenCalled();
	expect(code(wrapper).text()).toBe('the-code_-');
	expect(wrapper.text()).toContain(en.connectCli.hint);
	expect(en.connectCli.hint).toMatch(/only paste.*own CLI/i);
	expect(wrapper.text()).toContain(en.connectCli.validFor);
	expect(router.currentRoute.value.fullPath).not.toContain('the-code');
	await wrapper.get('[data-testid="connect-copy"]').trigger('click');
	expect(writeText).toHaveBeenCalledExactlyOnceWith('the-code_-');
});

test('paste: the code is gone after 60 seconds', async () => {
	vi.useFakeTimers();
	api.createDesktopCode.mockResolvedValue('the-code_-');
	const { wrapper } = await mountView(paste);
	await button(wrapper).trigger('click');
	await flushPromises();
	await vi.advanceTimersByTimeAsync(59_000);
	expect(code(wrapper).exists()).toBe(true);
	await vi.advanceTimersByTimeAsync(1_000);
	expect(code(wrapper).exists()).toBe(false);
	expect(wrapper.text()).not.toContain('the-code_-');
	expect(wrapper.find('[data-testid="connect-expired"]').exists()).toBe(true);
});

test('paste: the code is cleared when the page is left', async () => {
	vi.useFakeTimers();
	api.createDesktopCode.mockResolvedValue('the-code_-');
	const { wrapper } = await mountView(paste);
	await button(wrapper).trigger('click');
	await flushPromises();
	wrapper.unmount();
	expect(vi.getTimerCount()).toBe(0);
	expect(document.body.textContent).not.toContain('the-code_-');
});

test('paste: the code is not kept in localStorage', async () => {
	api.createDesktopCode.mockResolvedValue('the-code_-');
	const { wrapper } = await mountView(paste);
	await button(wrapper).trigger('click');
	await flushPromises();
	expect(JSON.stringify({ ...localStorage })).not.toContain('the-code');
});

test.each([
	['missing mode', { ...loopback, mode: undefined }],
	['unknown mode', { ...loopback, mode: 'other' }],
	['loopback without port', { ...loopback, port: undefined }],
	['loopback with port 1023', { ...loopback, port: '1023' }],
	['loopback with port 65536', { ...loopback, port: '65536' }],
	['loopback with port +45123', { ...loopback, port: '+45123' }],
	['paste with a bad state', { ...paste, state: 'short' }],
	['loopback with a bad state', { ...loopback, state: `${STATE}=` }],
	['paste with a bad challenge', { ...paste, challenge: 'A'.repeat(42) }],
	['paste without challenge', { ...paste, challenge: undefined }],
	['loopback without state', { ...loopback, state: undefined }],
])('%s shows an error, no button, no request', async (_name, query) => {
	const q = Object.fromEntries(
		Object.entries(query).filter(([, v]) => v !== undefined)
	) as Record<string, string>;
	const { wrapper } = await mountView(q);
	expect(wrapper.find('[data-testid="connect-error"]').text()).toBe(
		en.connectCli.invalid
	);
	expect(button(wrapper).exists()).toBe(false);
	expect(api.createDesktopCode).not.toHaveBeenCalled();
	expect(assign).not.toHaveBeenCalled();
});

test('paste ignores a port that comes along', async () => {
	api.createDesktopCode.mockResolvedValue('c1');
	const { wrapper } = await mountView({ ...paste, port: 'junk' });
	await button(wrapper).trigger('click');
	await flushPromises();
	expect(code(wrapper).text()).toBe('c1');
	expect(assign).not.toHaveBeenCalled();
});

test('an old sign-in asks for a fresh one first, then connects', async () => {
	api.createDesktopCode
		.mockRejectedValueOnce(new ApiError('A-RA', 403))
		.mockResolvedValueOnce('code2');
	const { wrapper } = await mountView(loopback);
	await button(wrapper).trigger('click');
	await flushPromises();
	expect(assign).not.toHaveBeenCalled();
	const prompt = wrapper.findComponent(ReauthPrompt);
	expect(prompt.exists()).toBe(true);
	prompt.vm.$emit('done');
	await flushPromises();
	expect(assign).toHaveBeenCalledExactlyOnceWith(
		`http://127.0.0.1:45123/callback?code=code2&state=${STATE}`
	);
});

test('other failures are shown and nothing happens', async () => {
	api.createDesktopCode.mockRejectedValue(new ApiError('RL', 429));
	const { wrapper } = await mountView(paste);
	await button(wrapper).trigger('click');
	await flushPromises();
	expect(code(wrapper).exists()).toBe(false);
	expect(wrapper.find('[data-testid="connect-error"]').exists()).toBe(true);
	expect(button(wrapper).exists()).toBe(true);
});
