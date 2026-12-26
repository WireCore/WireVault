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
import { errorMessage } from './errors';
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

	it('gives up after 30 s without an answer: the server is not reachable', async () => {
		vi.useFakeTimers();
		try {
			const signals: AbortSignal[] = [];
			vi.stubGlobal(
				'fetch',
				vi.fn(
					(_: unknown, init: RequestInit) =>
						new Promise((_, fail) => {
							signals.push(init.signal!);
							init.signal!.addEventListener('abort', () =>
								fail(new DOMException('aborted', 'AbortError'))
							);
						})
				)
			);
			const failed = offlineFetch(URL_).catch((e: unknown) => e);
			await vi.advanceTimersByTimeAsync(29_999);
			expect(signals[0].aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			const error = await failed;
			expect(error).toBeInstanceOf(TypeError);
			expect(unreachable(error)).toBe(true);
			expect(errorMessage(error)).toBe(
				'Der Server ist gerade nicht erreichbar.'
			);
			expect(offline.on).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("leaves the timeout once the answer is there, and the caller's abort an abort", async () => {
		vi.useFakeTimers();
		try {
			let signal: AbortSignal | undefined;
			vi.stubGlobal(
				'fetch',
				vi.fn(async (_: unknown, init: RequestInit) => {
					signal = init.signal!;
					return new Response('{}', { status: 200 });
				})
			);
			await offlineFetch(URL_);
			await vi.advanceTimersByTimeAsync(60_000);
			expect(signal!.aborted).toBe(false);

			vi.stubGlobal(
				'fetch',
				vi.fn(
					(_: unknown, init: RequestInit) =>
						new Promise((_, fail) =>
							init.signal!.addEventListener('abort', () =>
								fail(new DOMException('aborted', 'AbortError'))
							)
						)
				)
			);
			const own = new AbortController();
			const failed = offlineFetch(URL_, { signal: own.signal }).catch(
				(e: unknown) => e
			);
			own.abort();
			expect(((await failed) as Error).name).toBe('AbortError');
		} finally {
			vi.useRealTimers();
		}
	});

	it('gives an upload body no timeout; a JSON body still times out', async () => {
		vi.useFakeTimers();
		try {
			const UPLOAD = 'http://localhost:8088/api/v1/attachments/x';
			const pending: {
				signal: AbortSignal;
				done: (r: Response) => void;
			}[] = [];
			vi.stubGlobal(
				'fetch',
				vi.fn(
					(_: unknown, init: RequestInit) =>
						new Promise<Response>((done, fail) => {
							pending.push({ signal: init.signal!, done });
							init.signal!.addEventListener('abort', () =>
								fail(new DOMException('aborted', 'AbortError'))
							);
						})
				)
			);
			const upload = offlineFetch(UPLOAD, {
				method: 'PUT',
				body: new Blob([new Uint8Array(1024)]),
			});
			await vi.advanceTimersByTimeAsync(120_000);
			expect(pending[0].signal.aborted).toBe(false);
			pending[0].done(new Response(null, { status: 204 }));
			expect((await upload).status).toBe(204);

			const json = offlineFetch(UPLOAD, {
				method: 'PUT',
				body: '{"a":1}',
			}).catch((e: unknown) => e);
			await vi.advanceTimersByTimeAsync(30_000);
			expect(unreachable(await json)).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("lets the caller's abort stop the body after the headers", async () => {
		let signal: AbortSignal | undefined;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_: unknown, init: RequestInit) => {
				signal = init.signal!;
				return new Response('{}', { status: 200 });
			})
		);
		const own = new AbortController();
		await offlineFetch(URL_, { signal: own.signal });
		expect(signal!.aborted).toBe(false);
		own.abort();
		expect(signal!.aborted).toBe(true);
	});

	it("lets go of the caller's signal once the body is read, at once without a body", async () => {
		const signals: AbortSignal[] = [];
		const answers = [
			() => new Response('{}', { status: 200 }),
			() => new Response('abc', { status: 200 }),
			() => new Response('abc', { status: 200 }),
			() => new Response(null, { status: 204 }),
		];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_: unknown, init: RequestInit) => {
				signals.push(init.signal!);
				return answers[signals.length - 1]();
			})
		);
		const own = new AbortController();
		const remove = vi.spyOn(own.signal, 'removeEventListener');
		await (await offlineFetch(URL_, { signal: own.signal })).json();
		expect(remove).toHaveBeenCalledTimes(1);
		const streamed = await offlineFetch(URL_, { signal: own.signal });
		const reader = streamed.body!.getReader();
		while (!(await reader.read()).done);
		expect(remove).toHaveBeenCalledTimes(2);
		await (await offlineFetch(URL_, { signal: own.signal })).body!.cancel();
		expect(remove).toHaveBeenCalledTimes(3);
		await offlineFetch(URL_, { signal: own.signal });
		expect(remove).toHaveBeenCalledTimes(4);
		own.abort();
		expect(signals.map((s) => s.aborted)).toEqual([
			false,
			false,
			false,
			false,
		]);
	});

	it('leaves an answer without a caller signal as it is, and a failing wrapper is no network error', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('{}', { status: 200 }))
		);
		const plain = await offlineFetch(URL_);
		expect(Object.hasOwn(plain, 'json')).toBe(false);
		expect(Object.hasOwn(plain, 'body')).toBe(false);
		expect(await plain.json()).toEqual({});

		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Object.preventExtensions(new Response('{}', { status: 200 }))
			)
		);
		const own = new AbortController();
		const failed = (await offlineFetch(URL_, {
			signal: own.signal,
		}).catch((e: unknown) => e)) as Error;
		// The wrapper's own error, not one mapped from the network.
		expect(failed.message).toMatch(/extensible/);
		expect(failed.cause).toBeUndefined();
	});

	it("gives a Request's own body no timeout and follows its signal", async () => {
		vi.useFakeTimers();
		try {
			const pending: AbortSignal[] = [];
			vi.stubGlobal(
				'fetch',
				vi.fn(
					(_: unknown, init: RequestInit) =>
						new Promise<Response>((_, fail) => {
							pending.push(init.signal!);
							init.signal!.addEventListener('abort', () =>
								fail(new DOMException('aborted', 'AbortError'))
							);
						})
				)
			);
			const own = new AbortController();
			const upload = offlineFetch(
				new Request('http://localhost:8088/api/v1/attachments/x', {
					method: 'PUT',
					body: new Blob([new Uint8Array(1024)]),
					signal: own.signal,
				})
			).catch((e: unknown) => e);
			await vi.advanceTimersByTimeAsync(120_000);
			expect(pending[0].aborted).toBe(false);
			own.abort();
			expect(((await upload) as Error).name).toBe('AbortError');
		} finally {
			vi.useRealTimers();
		}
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
