import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

// The app's network under the client: Expo's fetch fails with its own
// error, which must reach the client as the `TypeError` it treats as
// offline; the way back online sends the queue (not while only reading).

const store = vi.hoisted(() => ({
	flushPending: vi.fn(),
	status: 'unlocked',
}));
vi.mock('react-native', () => ({
	AppState: { currentState: 'background', addEventListener: vi.fn() },
}));
vi.mock('expo-constants', () => ({
	default: { expoConfig: { version: '0.1.0' } },
}));
vi.mock('expo-secure-store', () => ({}));
vi.mock('expo-crypto', () => ({ getRandomValues: vi.fn() }));
vi.mock('./nativeCrypto', () => ({ createNativeBackend: vi.fn() }));
vi.mock('./vaultData', () => ({ loadVault: vi.fn() }));
vi.mock('@wirevault/client/stores/items', () => ({
	useItemsStore: () => ({ flushPending: store.flushPending }),
}));
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => ({ status: store.status }),
}));

import { unreachable } from '@wirevault/client/lib/offlineCache';
import { compat } from './compat';
import { offline, offlineFetch, startOffline } from './offline';
import { localStorageShim } from './storage';

/// What expo/fetch rejects with (expo/build/winter/fetch/FetchErrors.js).
class FetchError extends Error {
	constructor(message: string) {
		super(`fetch failed: ${message}`);
	}
}
const URL_ = 'http://localhost:8088/api/v1/items/a';

beforeEach(() => {
	vi.unstubAllGlobals();
	globalThis.localStorage = localStorageShim as unknown as Storage;
	offline.on = false;
	compat.readOnly = false;
	store.flushPending.mockReset();
});

describe('offlineFetch', () => {
	it("turns Expo's fetch error into a TypeError, keeps its cause, and goes offline", async () => {
		const cause = new FetchError(
			'java.net.ConnectException: Failed to connect to localhost/127.0.0.1:8088'
		);
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(cause));
		const failed = await offlineFetch(URL_).catch((e: unknown) => e);
		expect(failed).toBeInstanceOf(TypeError);
		expect((failed as Error).cause).toBe(cause);
		expect(unreachable(failed)).toBe(true);
		expect(offline.on).toBe(true);
	});

	it('leaves an abort an abort', async () => {
		const abort = new DOMException('aborted', 'AbortError');
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abort));
		await expect(offlineFetch(URL_)).rejects.toBe(abort);
	});

	it('is online again with the next answer; a gateway answer counts as offline', async () => {
		offline.on = true;
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(new Response('{}', { status: 200 }))
		);
		await offlineFetch(URL_);
		expect(offline.on).toBe(false);
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(new Response('', { status: 502 }))
		);
		await offlineFetch(URL_);
		expect(offline.on).toBe(true);
	});
});

describe('startOffline', () => {
	it('sends the queue when the server is back, not while the app only reads', async () => {
		startOffline();
		offline.on = true;
		await nextTick();
		offline.on = false;
		await nextTick();
		expect(store.flushPending).toHaveBeenCalledTimes(1);

		compat.readOnly = true;
		offline.on = true;
		await nextTick();
		offline.on = false;
		await nextTick();
		expect(store.flushPending).toHaveBeenCalledTimes(1);
	});
});
