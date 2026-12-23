import { beforeEach, expect, test, vi } from 'vitest';
import {
	AUTO_LOCK_MINUTES,
	lockOnLeave,
	setLockOnLeave,
	startLocking,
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
