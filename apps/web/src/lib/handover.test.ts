import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { nextTick } from 'vue';

const store = await vi.hoisted(async () => {
	const { reactive } = await import('vue');
	return reactive({
		status: 'locked',
		unlockedKeys: () => ({ handle: 1 }),
		unlockWithKey: vi.fn(async () => {
			store.status = 'unlocked';
		}),
	});
});
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => store,
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { exportKey: async () => new Uint8Array([1, 2, 3]) },
}));

import { resume, startHandover } from './handover';

// As public/handover.js: gives a key out once.
const kept = new Map<string, Uint8Array>();
const active = {
	postMessage(
		{ token, key }: { token: string; key?: Uint8Array },
		ports?: MessagePort[]
	) {
		if (key) return void kept.set(token, key.slice());
		ports![0].postMessage(kept.get(token));
		kept.delete(token);
	},
};
const registration = { active };

const reload = vi.fn();
const settled = () => new Promise((done) => setTimeout(done));
const leave = () => window.dispatchEvent(new Event('pagehide'));
const comeBack = () =>
	window.dispatchEvent(
		Object.assign(new Event('pageshow'), { persisted: true })
	);

beforeAll(async () => {
	Object.defineProperty(navigator, 'serviceWorker', {
		value: {
			register: async () => registration,
			ready: Promise.resolve(registration),
			getRegistration: async () => registration,
		},
	});
	startHandover(reload);
	await settled();
});
beforeEach(async () => {
	store.status = 'locked';
	await nextTick();
	store.status = 'unlocked';
	await nextTick();
	await settled();
	store.unlockWithKey.mockClear();
	reload.mockClear();
});

test('the next page opens with the key the last one left, once', async () => {
	leave();
	expect(kept.size).toBe(1);
	await resume();
	expect(store.unlockWithKey).toHaveBeenCalledOnce();
	await resume();
	expect(store.unlockWithKey).toHaveBeenCalledOnce();
});

test('an open page brought back from the cache starts again and opens with the key it left', async () => {
	leave();
	comeBack();
	expect(reload).toHaveBeenCalledOnce();
	leave();
	expect(kept.size).toBe(1);
	await resume();
	expect(store.unlockWithKey).toHaveBeenCalledOnce();
	expect(kept.size).toBe(0);
});

test('an open page brought back after a later page was locked opens nothing', async () => {
	leave();
	// The later page of the tab took the key and was locked: it left none.
	await resume();
	store.unlockWithKey.mockClear();
	comeBack();
	expect(reload).toHaveBeenCalledOnce();
	leave();
	await resume();
	expect(kept.size).toBe(0);
	expect(store.unlockWithKey).not.toHaveBeenCalled();
});

test('a locked page brought back from the cache drops the key a later page left', async () => {
	leave();
	store.status = 'locked';
	await nextTick();
	comeBack();
	await vi.waitFor(() => expect(kept.size).toBe(0));
	expect(reload).not.toHaveBeenCalled();
	await resume();
	expect(store.unlockWithKey).not.toHaveBeenCalled();
});
