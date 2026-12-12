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
const created = { token: TOKEN, sessionId: 's1', userId: 'u1' };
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

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	localStorage.clear();
	sessionStorage.clear();
	posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});

test('posts the token to its own origin only and shows success only after the extension answers', async () => {
	api.createExtensionSession.mockResolvedValue(created);
	const { router, wrapper } = await mountView();
	// Nothing happens without the click.
	expect(api.createExtensionSession).not.toHaveBeenCalled();

	await connectButton(wrapper).trigger('click');
	await flushPromises();
	expect(posted).toHaveBeenCalledOnce();
	expect(posted).toHaveBeenCalledWith(
		{
			type: 'wirevault:connect',
			token: TOKEN,
			sessionId: 's1',
			userId: 'u1',
			server: window.location.origin,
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
	await connectButton(wrapper).trigger('click');
	await flushPromises();
	expect(posted).not.toHaveBeenCalled();
	const prompt = wrapper.findComponent(ReauthPrompt);
	expect(prompt.exists()).toBe(true);

	prompt.vm.$emit('done');
	await flushPromises();
	expect(api.createExtensionSession).toHaveBeenCalledTimes(2);
	expect(posted).toHaveBeenCalledOnce();
	expect(wrapper.findComponent(ReauthPrompt).exists()).toBe(false);
});

test('other failures are shown and post nothing', async () => {
	api.createExtensionSession.mockRejectedValue(new ApiError('RL', 429));
	const { wrapper } = await mountView();
	await connectButton(wrapper).trigger('click');
	await flushPromises();
	expect(posted).not.toHaveBeenCalled();
	expect(wrapper.find('[data-testid="connect-error"]').exists()).toBe(true);
});
