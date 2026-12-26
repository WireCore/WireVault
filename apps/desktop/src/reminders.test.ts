import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { createPinia, setActivePinia } from 'pinia';
import { useHealthStore } from '@wirevault/client/stores/health';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { flushPromises } from '@vue/test-utils';

const expiring = vi.hoisted(() => vi.fn());
vi.mock('@wirevault/client/lib/health', () => ({ findExpiring: expiring }));

import {
	forgetReminder,
	remindOnce,
	reminderBody,
	startReminders,
} from './reminders';
import { session } from './session';

const account = { server: 'https://a.example', userId: 'A' };
const t = (k: string, n: number) => `${k}:${n}`;
let sent: unknown[];

beforeEach(() => {
	setActivePinia(createPinia());
	localStorage.clear();
	sent = [];
	mockIPC((cmd, args) => {
		if (cmd === 'notify') sent.push(args);
	});
	useItemsStore().items = new Map([
		['a', { id: 'a', item: { title: 'Secret bank' } }],
	]) as never;
	useHealthStore().stale = () => ['a'];
	expiring.mockResolvedValue([{ itemId: 'a' }, { itemId: 'b' }]);
});
afterEach(() => clearMocks());

test('reminderBody names counts only, and nothing when there are none', () => {
	expect(reminderBody(2, 1, t)).toBe(
		'desktop.reminder.expiring:2\ndesktop.reminder.stale:1'
	);
	expect(reminderBody(0, 0, t)).toBeNull();
});

test('shows once per local day, with counts and no item title', async () => {
	const morning = new Date(2026, 11, 23, 8);
	expect(await remindOnce(account, morning)).toBe(true);
	expect(JSON.stringify(sent)).not.toContain('Secret bank');
	expect(await remindOnce(account, new Date(2026, 11, 23, 20))).toBe(false);
	expect(sent).toHaveLength(1);
	expect(await remindOnce(account, new Date(2026, 11, 24, 8))).toBe(true);
	expect(sent).toHaveLength(2);
});

test('another account has its own day; nothing to say sends nothing and does not use up the day', async () => {
	const now = new Date(2026, 11, 23, 8);
	await remindOnce(account, now);
	expect(await remindOnce({ ...account, userId: 'B' }, now)).toBe(true);
	localStorage.clear();
	expiring.mockResolvedValue([]);
	useHealthStore().stale = () => [];
	sent = [];
	expect(await remindOnce(account, now)).toBe(false);
	expect(sent).toHaveLength(0);
	expiring.mockResolvedValue([{ itemId: 'a' }]);
	expect(await remindOnce(account, now)).toBe(true);
});

test('two triggers at once show one notification', async () => {
	const now = new Date(2026, 11, 23, 8);
	const both = await Promise.all([
		remindOnce(account, now),
		remindOnce(account, now),
	]);
	expect(both).toEqual([true, true]);
	expect(sent).toHaveLength(1);
});

test('a failed send gives the day back', async () => {
	const now = new Date(2026, 11, 23, 8);
	mockIPC(() => {
		throw new Error('no notifications');
	});
	expect(await remindOnce(account, now)).toBe(false);
	mockIPC((cmd, args) => void sent.push(args));
	expect(await remindOnce(account, now)).toBe(true);
});

test('items that are still loading say nothing and do not use up the day; their load does', async () => {
	vi.useFakeTimers({ toFake: ['setInterval'] });
	try {
		const items = useItemsStore();
		items.items = new Map() as never;
		Object.assign(session, account);
		useVaultStore().status = 'unlocked';
		startReminders();
		await flushPromises();
		expect(expiring).not.toHaveBeenCalled();
		expect(sent).toHaveLength(0);
		expect(Object.keys(localStorage)).toEqual([]);
		// The first load replaces the map: now it is checked.
		items.items = new Map([
			['a', { id: 'a', item: { title: 'Secret bank' } }],
		]) as never;
		await flushPromises();
		expect(sent).toHaveLength(1);
	} finally {
		vi.useRealTimers();
	}
});

test('forgetting an account takes its day out of the storage and leaves the other account alone', async () => {
	const now = new Date(2026, 11, 23, 8);
	await remindOnce(account, now);
	await remindOnce({ ...account, userId: 'B' }, now);
	expect(Object.keys(localStorage)).toHaveLength(2);
	forgetReminder(account);
	expect(Object.keys(localStorage)).toHaveLength(1);
	expect(Object.keys(localStorage)[0]).toContain('|B');
});
