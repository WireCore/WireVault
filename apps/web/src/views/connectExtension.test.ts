import {
	afterEach,
	beforeEach,
	expect,
	test,
	vi,
	type MockInstance,
} from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { de, en } from '../locales';
import { ApiError } from '@wirevault/client/lib/errors';

const api = vi.hoisted(() => ({ createExtensionSession: vi.fn() }));
vi.mock('@wirevault/client/lib/sessionApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('../lib/authClient', () => ({ authClient: {} }));

import ConnectExtensionView from './ConnectExtensionView.vue';
import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
import { useSessionStore } from '@wirevault/client/stores/session';

const TOKEN = 'raw-token.signature';
const created = {
	token: TOKEN,
	sessionId: 's1',
	userId: 'u1',
	name: 'Ann Example',
	email: 'ann@example.test',
};
let posted: MockInstance;

async function mountView() {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: ['connect-extension', 'login', 'unlock'].map((name) => ({
			path: `/${name}`,
			name,
			component: { template: '<div />' },
		})),
	});
	await router.push('/connect-extension');
	const wrapper = mount(ConnectExtensionView, {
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
	return { router, wrapper };
}

const connectButton = (wrapper: ReturnType<typeof mount>) =>
	wrapper.find('[data-testid="connect-extension"]');

/// A message as the content script (or anyone else) would post it.
async function answer(data: unknown, origin: string, source: unknown) {
	window.dispatchEvent(
		new MessageEvent('message', {
			data,
			origin,
			source: source as Window | null,
		})
	);
	await flushPromises();
}

/// What the page posted of `type`.
const sent = (type: string) =>
	posted.mock.calls.filter(([m]) => (m as { type?: string }).type === type);

/// The extension's answer to the hello, from this window.
const ready = () =>
	answer({ type: 'wirevault:ready' }, window.location.origin, window);

/// Clicks and lets the extension answer the hello.
async function clickConnect(wrapper: ReturnType<typeof mount>) {
	await connectButton(wrapper).trigger('click');
	await flushPromises();
	await ready();
}

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	localStorage.clear();
	sessionStorage.clear();
	posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

test('creates the session only after the extension answers the hello, posts the token to its own origin only and shows success only after the extension confirms', async () => {
	api.createExtensionSession.mockResolvedValue(created);
	const { router, wrapper } = await mountView();
	// Nothing happens without the click.
	expect(api.createExtensionSession).not.toHaveBeenCalled();

	await connectButton(wrapper).trigger('click');
	await flushPromises();
	expect(posted).toHaveBeenCalledExactlyOnceWith(
		{ type: 'wirevault:hello' },
		window.location.origin
	);
	// Other origins, other windows and other types are no answer.
	await answer({ type: 'wirevault:ready' }, 'https://evil.test', window);
	await answer({ type: 'wirevault:ready' }, window.location.origin, null);
	await answer(
		{ type: 'wirevault:connected' },
		window.location.origin,
		window
	);
	expect(api.createExtensionSession).not.toHaveBeenCalled();

	await ready();
	expect(api.createExtensionSession).toHaveBeenCalledOnce();
	expect(sent('wirevault:connect')).toHaveLength(1);
	expect(posted).toHaveBeenLastCalledWith(
		{
			type: 'wirevault:connect',
			token: TOKEN,
			sessionId: 's1',
			userId: 'u1',
			server: window.location.origin,
			name: 'Ann Example',
			email: 'ann@example.test',
		},
		window.location.origin
	);
	const success = () => wrapper.find('[data-testid="connect-done"]');
	expect(success().exists()).toBe(false);
	expect(wrapper.find('[data-testid="connect-waiting"]').exists()).toBe(true);

	// Other origins, other windows and other types do not count.
	await answer({ type: 'wirevault:connected' }, 'https://evil.test', window);
	await answer({ type: 'wirevault:connected' }, window.location.origin, null);
	await answer({ type: 'other' }, window.location.origin, window);
	expect(success().exists()).toBe(false);

	await answer(
		{ type: 'wirevault:connected' },
		window.location.origin,
		window
	);
	expect(success().exists()).toBe(true);

	// The token never lands in the address or in storage.
	expect(router.currentRoute.value.fullPath).not.toContain(TOKEN);
	expect(window.location.href).not.toContain(TOKEN);
	expect(JSON.stringify({ ...localStorage })).not.toContain(TOKEN);
	expect(JSON.stringify({ ...sessionStorage })).not.toContain(TOKEN);
	expect(wrapper.html()).not.toContain(TOKEN);
});

test('an old sign-in asks for a fresh one first, then connects', async () => {
	api.createExtensionSession
		.mockRejectedValueOnce(new ApiError('A-RA', 403))
		.mockResolvedValueOnce(created);
	const { wrapper } = await mountView();
	await clickConnect(wrapper);
	expect(sent('wirevault:connect')).toHaveLength(0);
	const prompt = wrapper.findComponent(ReauthPrompt);
	expect(prompt.exists()).toBe(true);

	prompt.vm.$emit('done');
	await flushPromises();
	await ready();
	expect(api.createExtensionSession).toHaveBeenCalledTimes(2);
	expect(sent('wirevault:connect')).toHaveLength(1);
	expect(wrapper.findComponent(ReauthPrompt).exists()).toBe(false);
});

test('other failures are shown and post nothing', async () => {
	api.createExtensionSession.mockRejectedValue(new ApiError('RL', 429));
	const { wrapper } = await mountView();
	await clickConnect(wrapper);
	expect(sent('wirevault:connect')).toHaveLength(0);
	expect(wrapper.find('[data-testid="connect-error"]').exists()).toBe(true);
});

test('without an extension that answers, no session is created and the page says so', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	const { wrapper } = await mountView();
	await connectButton(wrapper).trigger('click');
	await flushPromises();
	vi.advanceTimersByTime(4999);
	await flushPromises();
	expect(wrapper.find('[data-testid="connect-error"]').exists()).toBe(false);

	vi.advanceTimersByTime(1);
	await flushPromises();
	expect(api.createExtensionSession).not.toHaveBeenCalled();
	expect(sent('wirevault:connect')).toHaveLength(0);
	expect(wrapper.find('[data-testid="connect-error"]').text()).toBe(
		en.connectExtension.notFound
	);
	// A late answer changes nothing.
	await ready();
	expect(api.createExtensionSession).not.toHaveBeenCalled();
	expect(connectButton(wrapper).exists()).toBe(true);
});
