import { beforeEach, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

const calls: string[] = [];
const platform = { OS: 'android' };
vi.mock('react-native', () => ({ Platform: platform }));
vi.mock('expo-screen-capture', () => ({
	preventScreenCaptureAsync: async () => void calls.push('prevent'),
	allowScreenCaptureAsync: async () => void calls.push('allow'),
	enableAppSwitcherProtectionAsync: async () => void calls.push('cover'),
	disableAppSwitcherProtectionAsync: async () => void calls.push('uncover'),
}));

const { guardScreen } = await import('./screen');

beforeEach(() => {
	calls.length = 0;
});

it('protects the screen exactly while the vault is unlocked', async () => {
	const vault = reactive({ status: 'locked' });
	const stop = guardScreen(vault);
	vault.status = 'unlocked';
	await Promise.resolve();
	vault.status = 'locked';
	await Promise.resolve();
	expect(calls).toEqual(['allow', 'prevent', 'allow']);
	stop();
	vault.status = 'unlocked';
	expect(calls).toHaveLength(3);
});

it('covers the app switcher on iOS', async () => {
	platform.OS = 'ios';
	const vault = reactive({ status: 'unlocked' });
	guardScreen(vault);
	await Promise.resolve();
	vault.status = 'locked';
	await new Promise((r) => setTimeout(r));
	expect(calls).toEqual(['prevent', 'cover', 'allow', 'uncover']);
	platform.OS = 'android';
});
