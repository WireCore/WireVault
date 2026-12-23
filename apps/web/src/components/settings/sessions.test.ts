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

test('a desktop session is named as such', async () => {
	api.listSessions.mockResolvedValue([
		row('a', true, FIREFOX),
		row('b', false, 'WireVault desktop'),
	]);
	const wrapper = await mountList();
	const items = wrapper.findAll('[data-testid="session"]');
	expect(items[0].text()).not.toContain('desktop');
	expect(items[1].text()).toContain('WireVault desktop app (Unknown device)');
});

test('a CLI session is named with its operating system', async () => {
	api.listSessions.mockResolvedValue([
		row('a', true, FIREFOX),
		row('b', false, 'WireVault CLI; WireVault CLI/0.1.0 (macos)'),
		row('c', false, 'WireVault CLI'),
	]);
	const wrapper = await mountList();
	const items = wrapper.findAll('[data-testid="session"]');
	expect(items[0].text()).not.toContain('CLI');
	expect(items[1].text()).toContain('WireVault CLI (macOS)');
	expect(items[2].text()).toContain('WireVault CLI (Unknown device)');
});

test('a mobile session is named with its system', async () => {
	api.listSessions.mockResolvedValue([
		row('a', true, FIREFOX),
		row(
			'b',
			false,
			'WireVault mobile; WireVault mobile/0.1.0 (Android 15)'
		),
		row('c', false, 'WireVault mobile'),
	]);
	const wrapper = await mountList();
	const items = wrapper.findAll('[data-testid="session"]');
	expect(items[1].text()).toContain('WireVault mobile (Android)');
	expect(items[2].text()).toContain('WireVault mobile (Unknown device)');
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

test('loading shows until the list is there; "last active" is a date only', async () => {
	let answer: (rows: unknown[]) => void = () => {};
	api.listSessions.mockReturnValueOnce(
		new Promise((done) => {
			answer = done;
		})
	);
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
	expect(wrapper.find('[data-testid="sessions-loading"]').exists()).toBe(
		true
	);
	expect(wrapper.find('ul').attributes('aria-busy')).toBe('true');
	answer([row('a', true, FIREFOX)]);
	await flushPromises();
	expect(wrapper.find('[data-testid="sessions-loading"]').exists()).toBe(
		false
	);
	expect(wrapper.find('ul').attributes('aria-busy')).toBe('false');
	const last = new Date('2026-12-02T10:00:00.000Z');
	const shown = wrapper.get('[data-testid="session"]').text();
	expect(shown).toContain(`Last active: ${last.toLocaleDateString()}`);
	expect(shown).not.toContain(last.toLocaleString());
	expect(en.sessions.hint).toContain('only accurate to the day');
});

test('a failed load shows the error and no list', async () => {
	api.listSessions.mockRejectedValueOnce(
		Object.assign(new Error('RL'), { code: 'RL' })
	);
	const wrapper = await mountList();
	expect(wrapper.get('[data-testid="sessions-error"]').text()).toBe(
		en.errors.RL
	);
	expect(wrapper.find('[data-testid="sessions-loading"]').exists()).toBe(
		false
	);
	expect(wrapper.findAll('[data-testid="session"]')).toHaveLength(0);
	// Ending a session fails too: the error is shown, the list stays.
	api.listSessions.mockResolvedValueOnce([
		row('a', true, FIREFOX),
		row('b', false, FIREFOX),
	]);
	const again = await mountList();
	api.revokeSession.mockRejectedValueOnce(
		Object.assign(new Error('S-NF'), { code: 'S-NF' })
	);
	await again
		.findAll('[data-testid="session"]')[1]
		.get('button')
		.trigger('click');
	await flushPromises();
	expect(again.find('[data-testid="sessions-error"]').exists()).toBe(true);
	expect(again.findAll('[data-testid="session"]')).toHaveLength(2);
});
