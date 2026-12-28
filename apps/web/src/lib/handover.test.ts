import { afterEach, beforeEach, expect, test, vi } from 'vitest';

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
const exportKey = vi.hoisted(() => vi.fn<() => Promise<Uint8Array>>());
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => store,
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { exportKey },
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

// The listeners of one page, so that each test has a page of its own.
let page: AbortController;
async function load() {
	const add = window.addEventListener.bind(window);
	vi.spyOn(window, 'addEventListener').mockImplementation(
		(type: string, listener: unknown) =>
			add(type, listener as EventListener, { signal: page.signal })
	);
	startHandover(reload);
	vi.restoreAllMocks();
	await settled();
}
const workers = (value: unknown) =>
	Object.defineProperty(navigator, 'serviceWorker', {
		value,
		configurable: true,
	});

beforeEach(async () => {
	workers({
		register: async () => registration,
		ready: Promise.resolve(registration),
		getRegistration: async () => registration,
	});
	page = new AbortController();
	kept.clear();
	sessionStorage.clear();
	exportKey.mockImplementation(async () => new Uint8Array([1, 2, 3]));
	store.unlockWithKey.mockClear();
	reload.mockClear();
	store.status = 'unlocked';
	await load();
});
afterEach(() => page.abort());

test('the next page opens with the key the last one left, once', async () => {
	leave();
	expect(kept.size).toBe(1);
	await resume();
	expect(store.unlockWithKey).toHaveBeenCalledOnce();
	await resume();
	expect(store.unlockWithKey).toHaveBeenCalledOnce();
});

test('a page brought back from the cache starts again and opens with the key it left', async () => {
	leave();
	comeBack();
	expect(reload).toHaveBeenCalledOnce();
	leave();
	expect(kept.size).toBe(1);
	await resume();
	expect(store.unlockWithKey).toHaveBeenCalledOnce();
	expect(kept.size).toBe(0);
});

test('a page brought back after a later page was locked opens nothing', async () => {
	leave();
	// The later page of the tab took the key and was locked: it left none.
	await resume();
	store.unlockWithKey.mockClear();
	comeBack();
	expect(reload).toHaveBeenCalledOnce();
	leave();
	expect(kept.size).toBe(0);
	await resume();
	expect(store.unlockWithKey).not.toHaveBeenCalled();
});

test('nor does one whose key arrives only after it was brought back', async () => {
	page.abort();
	page = new AbortController();
	let answer!: (key: Uint8Array) => void;
	exportKey.mockImplementation(() => new Promise((done) => (answer = done)));
	await load();
	leave();
	comeBack();
	answer(new Uint8Array([1, 2, 3]));
	await settled();
	leave();
	expect(kept.size).toBe(0);
});

test('without service workers a page brought back starts again too', async () => {
	page.abort();
	page = new AbortController();
	delete (navigator as { serviceWorker?: unknown }).serviceWorker;
	await load();
	comeBack();
	expect(reload).toHaveBeenCalledOnce();
});
