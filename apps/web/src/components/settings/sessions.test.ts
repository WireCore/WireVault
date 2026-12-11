import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import { de, en } from '../../locales';

const api = vi.hoisted(() => ({
	listSessions: vi.fn(),
	revokeSession: vi.fn(),
	revokeOtherSessions: vi.fn(),
}));
vi.mock('@wirevault/client/lib/sessionApi', async (original) => ({
	...(await original<object>()),
	...api,
}));

import SessionList from './SessionList.vue';
import { describeAgent } from '@wirevault/client/lib/sessionApi';

const row = (id: string, current: boolean, userAgent: string | null) => ({
	id,
	createdAt: '2026-12-01T10:00:00.000Z',
	lastActiveAt: '2026-12-02T10:00:00.000Z',
	ipAddress: '10.0.0.1',
	userAgent,
	current,
});
const FIREFOX =
	'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0';

beforeEach(() => {
	vi.clearAllMocks();
	api.revokeSession.mockResolvedValue(undefined);
	api.revokeOtherSessions.mockResolvedValue(undefined);
});

const mountList = async () => {
	const wrapper = mount(SessionList, {
		global: {
			plugins: [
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
};

test('session list renders and revokes', async () => {
	api.listSessions
		.mockResolvedValueOnce([row('a', true, FIREFOX), row('b', false, null)])
		.mockResolvedValueOnce([row('a', true, FIREFOX)]);
	const wrapper = await mountList();

	const items = wrapper.findAll('[data-testid="session"]');
	expect(items).toHaveLength(2);
	expect(items[0].text()).toContain('Firefox, Linux');
	expect(items[0].text()).toContain('this session');
	expect(items[0].text()).toContain('10.0.0.1');
	// The current session has no button of its own.
	expect(items[0].find('button').exists()).toBe(false);
	// Not "Sign out": that is the app's own. Its name says which session.
	const button = items[1].find('button');
	expect(button.text()).toBe('End session');
	const date = new Date('2026-12-01T10:00:00.000Z').toLocaleString();
	expect(button.attributes('aria-label')).toBe(
		`End session: Unknown device, signed in ${date}`
	);

	await button.trigger('click');
	await flushPromises();
	expect(api.revokeSession).toHaveBeenCalledWith('b');
	expect(wrapper.findAll('[data-testid="session"]')).toHaveLength(1);
});

test('end all other sessions', async () => {
	api.listSessions.mockResolvedValue([
		row('a', true, FIREFOX),
		row('b', false, FIREFOX),
	]);
	const wrapper = await mountList();
	expect(
		wrapper
			.findAll('[data-testid="session"] button')[0]
			.attributes('aria-label')
	).toContain('End session: Firefox, Linux, signed in');
	const all = wrapper
		.findAll('button')
		.find((b) => b.text() === 'End all other sessions')!;
	await all.trigger('click');
	await flushPromises();
	expect(api.revokeOtherSessions).toHaveBeenCalled();
});

test('an extension session is named as such', async () => {
	api.listSessions.mockResolvedValue([
		row('a', true, FIREFOX),
		row('b', false, `WireVault extension; ${FIREFOX}`),
		row('c', false, 'WireVault extension'),
	]);
	const wrapper = await mountList();
	const items = wrapper.findAll('[data-testid="session"]');
	expect(items[0].text()).not.toContain('extension');
	expect(items[1].text()).toContain('WireVault extension (Firefox, Linux)');
	expect(items[2].text()).toContain('WireVault extension (Unknown device)');
});

test('user agent shows browser and system coarsely', () => {
	expect(
		describeAgent(
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36 Edg/126.0'
		)
	).toBe('Edge, Windows');
	expect(describeAgent('curl/8')).toBe('');
	expect(describeAgent(null)).toBe('');
});
