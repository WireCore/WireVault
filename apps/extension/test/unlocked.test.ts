import { beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { clearKey, loadKey, open, saveKey, seal } from '../utils/unlocked';

const KEY = new Uint8Array(32).map((_, i) => i + 1);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

beforeEach(() => {
	fakeBrowser.reset();
});

test('Chrome (access levels): the account key stays in storage.session until the lock', async () => {
	Object.assign(fakeBrowser.storage.session, { setAccessLevel: vi.fn() });
	expect(await loadKey()).toBeNull();
	await saveKey(KEY);
	expect(await loadKey()).toEqual(KEY);
	await clearKey();
	expect(await loadKey()).toBeNull();
	expect(await fakeBrowser.storage.session.get(null)).toEqual({});
});

test('Firefox (no access levels): sealed with a non-extractable key, nothing readable in storage.session', async () => {
	const wrap = await crypto.subtle.generateKey(
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);
	const stored = await seal(KEY, wrap);
	expect(JSON.stringify(stored)).not.toContain(b64(KEY));
	expect(await open(stored, wrap)).toEqual(KEY);
	// Another key (a new profile, a content script's guess) opens nothing.
	const other = await crypto.subtle.generateKey(
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);
	await expect(open(stored, other)).rejects.toThrow();
	// Without the wrapping key the plain form is used, and only then.
	expect(await seal(KEY, null)).toEqual({ key: b64(KEY) });
	await expect(open(stored, null)).rejects.toThrow();
});
