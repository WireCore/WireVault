import { beforeEach, expect, test, vi } from 'vitest';
import {
	AUTO_LOCK_MINUTES,
	lockIfDue,
	lockOnLeave,
	setLockOnLeave,
	startLocking,
	withoutLeaveLock,
} from './locking';
import { localStorageShim } from './storage';

const app = vi.hoisted((): { listener: (state: string) => void } => ({
	listener: () => {},
}));
vi.mock('react-native', () => ({
	AppState: {
		addEventListener: (_: string, listener: (s: string) => void) => {
			app.listener = listener;
			return { remove: () => {} };
		},
	},
}));
const vault = vi.hoisted(() => ({
	status: 'unlocked',
	lock: vi.fn(async () => {}),
	reset: vi.fn(),
}));
const minutes = vi.hoisted(() => vi.fn());
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => vault,
	setAutoLockMinutes: minutes,
	autoLockMinutes: () => 5,
}));

beforeEach(() => {
	globalThis.localStorage = localStorageShim as unknown as Storage;
	setLockOnLeave(false);
	vault.status = 'unlocked';
	vault.lock.mockClear();
	vault.reset.mockClear();
});

test('the auto-lock waits the five minutes of M-Einstellungen', () => {
	startLocking();
	expect(minutes).toHaveBeenCalledWith(AUTO_LOCK_MINUTES);
	expect(AUTO_LOCK_MINUTES).toBe(5);
});

test('"Sperren beim Verlassen" locks as soon as the app goes to the background', async () => {
	startLocking();
	app.listener('background');
	expect(vault.lock).not.toHaveBeenCalled();

	setLockOnLeave(true);
	expect(lockOnLeave()).toBe(true);
	app.listener('inactive');
	app.listener('active');
	expect(vault.lock).not.toHaveBeenCalled();
	app.listener('background');
	await Promise.resolve();
	expect(vault.lock).toHaveBeenCalledOnce();
	expect(vault.reset).toHaveBeenCalledOnce();

	vault.status = 'locked';
	app.listener('background');
	expect(vault.lock).toHaveBeenCalledOnce();
});

test('an in-app picker holds "Sperren beim Verlassen" while it is open', async () => {
	startLocking();
	setLockOnLeave(true);
	let close = () => {};
	const picking = withoutLeaveLock(
		() => new Promise<string>((done) => (close = () => done('file')))
	);
	app.listener('background');
	await Promise.resolve();
	expect(vault.lock).not.toHaveBeenCalled();
	app.listener('active');
	close();
	await expect(picking).resolves.toBe('file');
	// Leaving after the picker closed locks again.
	app.listener('background');
	await Promise.resolve();
	expect(vault.lock).toHaveBeenCalledOnce();
});

test('the hold ends also when the picker fails', async () => {
	startLocking();
	setLockOnLeave(true);
	await expect(
		withoutLeaveLock(() => Promise.reject(new Error('picker')))
	).rejects.toThrow('picker');
	app.listener('background');
	await Promise.resolve();
	expect(vault.lock).toHaveBeenCalledOnce();
});

test('a question in the background locks first once the auto-lock is due', async () => {
	vi.useFakeTimers();
	try {
		startLocking();
		app.listener('background');
		vi.advanceTimersByTime(5 * 60_000);
		await lockIfDue();
		expect(vault.lock).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		await lockIfDue();
		expect(vault.lock).toHaveBeenCalledOnce();
		// Back in front: nothing is due.
		vault.lock.mockClear();
		app.listener('active');
		vi.advanceTimersByTime(10 * 60_000);
		await lockIfDue();
		expect(vault.lock).not.toHaveBeenCalled();
	} finally {
		vi.useRealTimers();
	}
});
