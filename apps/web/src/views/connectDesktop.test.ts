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

import ConnectDesktopView from './ConnectDesktopView.vue';
import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
import { useSessionStore } from '@wirevault/client/stores/session';

const STATE = 'abcdefghijklmnopqrstuv'; // 22
const CHALLENGE = 'A'.repeat(43);
const ok = { port: '45123', state: STATE, challenge: CHALLENGE };
let assign: ReturnType<typeof vi.fn>;

async function mountView(query: Record<string, string> = ok) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: ['connect-desktop', 'login'].map((name) => ({
			path: `/${name}`,
			name,
			component: { template: '<div />' },
		})),
	});
	await router.push({ name: 'connect-desktop', query });
	const wrapper = mount(ConnectDesktopView, {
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
	return wrapper;
}

const button = (w: ReturnType<typeof mount>) =>
	w.find('[data-testid="connect-desktop"]');

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	assign = vi.fn();
	vi.stubGlobal('location', { ...window.location, assign });
});

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = '';
});

test('without a click nothing is created and nobody is redirected', async () => {
	const wrapper = await mountView();
	expect(button(wrapper).exists()).toBe(true);
	expect(wrapper.text()).toContain(en.connectDesktop.hint);
	expect(api.createDesktopCode).not.toHaveBeenCalled();
	expect(assign).not.toHaveBeenCalled();
});

test('a click asks for the code with the challenge and goes to the loopback callback only', async () => {
	api.createDesktopCode.mockResolvedValue('the-code_-');
	const wrapper = await mountView();
	await button(wrapper).trigger('click');
	await flushPromises();
	expect(api.createDesktopCode).toHaveBeenCalledExactlyOnceWith(CHALLENGE);
	expect(assign).toHaveBeenCalledExactlyOnceWith(
		`http://127.0.0.1:45123/callback?code=the-code_-&state=${STATE}`
	);
	expect(wrapper.find('[data-testid="connect-done"]').exists()).toBe(true);
});

test.each([
	['port', '1023'],
	['port', '65536'],
	['port', '+45123'],
	['port', '-5000'],
	['port', ' 45123'],
	['port', '45123.5'],
	['port', '0x1f90'],
	['port', ''],
	['state', 'short'],
	['state', 'a'.repeat(65)],
	['state', `${STATE}=`],
	['challenge', 'A'.repeat(42)],
	['challenge', 'A'.repeat(44)],
	['challenge', `${'A'.repeat(42)}+`],
])(
	'an invalid %s (%j) shows an error, no button, no redirect',
	async (key, value) => {
		const wrapper = await mountView({ ...ok, [key]: value });
		expect(wrapper.find('[data-testid="connect-error"]').text()).toBe(
			en.connectDesktop.invalid
		);
		expect(button(wrapper).exists()).toBe(false);
		expect(api.createDesktopCode).not.toHaveBeenCalled();
		expect(assign).not.toHaveBeenCalled();
	}
);

test.each(['port', 'state', 'challenge'])(
	'a missing %s is invalid',
	async (key) => {
		const query = Object.entries(ok).filter(([k]) => k !== key);
		const wrapper = await mountView(Object.fromEntries(query));
		expect(button(wrapper).exists()).toBe(false);
	}
);

test('boundary ports 1024 and 65535 are accepted', async () => {
	for (const port of ['1024', '65535'])
		expect(button(await mountView({ ...ok, port })).exists()).toBe(true);
});

test('an old sign-in asks for a fresh one first, then connects', async () => {
	api.createDesktopCode
		.mockRejectedValueOnce(new ApiError('A-RA', 403))
		.mockResolvedValueOnce('code2');
	const wrapper = await mountView();
	await button(wrapper).trigger('click');
	await flushPromises();
	expect(assign).not.toHaveBeenCalled();
	const prompt = wrapper.findComponent(ReauthPrompt);
	expect(prompt.exists()).toBe(true);

	prompt.vm.$emit('done');
	await flushPromises();
	expect(api.createDesktopCode).toHaveBeenCalledTimes(2);
	expect(assign).toHaveBeenCalledExactlyOnceWith(
		`http://127.0.0.1:45123/callback?code=code2&state=${STATE}`
	);
});

test('other failures are shown and redirect nowhere', async () => {
	api.createDesktopCode.mockRejectedValue(new ApiError('RL', 429));
	const wrapper = await mountView();
	await button(wrapper).trigger('click');
	await flushPromises();
	expect(assign).not.toHaveBeenCalled();
	expect(wrapper.find('[data-testid="connect-error"]').exists()).toBe(true);
	expect(button(wrapper).exists()).toBe(true);
});
