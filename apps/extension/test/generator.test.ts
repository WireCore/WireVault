import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { initSync } from '@wirevault/core-wasm';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import { extras } from '../utils/extras';
import { firefoxSession } from './firefoxSession';

const wasm = readFileSync(
	fileURLToPath(import.meta.resolve('@wirevault/core-wasm/core_bg.wasm'))
);
const check = {
	urlMatches: async (...args: Parameters<typeof extras.urlMatches>) =>
		extras.urlMatches(...args),
	isHttpDowngrade: async (value: string, page: string) =>
		extras.isHttpDowngrade(value, page),
};
const BANK = 'https://bank.example/register';
const sender = (url: string, tabId = 7) =>
	({
		url,
		origin: new URL(url).origin,
		frameId: 0,
		tab: { id: tabId, url },
	}) as unknown as Browser.runtime.MessageSender;

// A started service worker: its modules fresh, `storage.session` as the
// browser keeps it.
async function startWorker() {
	vi.resetModules();
	const { setCryptoBackend } =
		await import('@wirevault/client/crypto/cryptoApi');
	setCryptoBackend(() => createInProcessBackend(wasm));
	return import('../utils/generator');
}

// The real core and Public Suffix List, as in saving.test.ts.
beforeAll(() => initSync({ module: wasm }));
beforeEach(() => {
	fakeBrowser.reset();
	// Chrome: `storage.session` is kept from content scripts (no sealing).
	Object.assign(fakeBrowser.storage.session, { setAccessLevel: vi.fn() });
});
afterEach(() => vi.useRealTimers());

test('the generated password outlasts a stopped service worker, for 30 minutes from the last generation', async () => {
	vi.useFakeTimers();
	let worker = await startWorker();
	const first = (await worker.generate(sender(BANK), check))!;
	vi.advanceTimersByTime(29 * 60_000);
	const made = (await worker.generate(sender(BANK), check))!;
	expect(made).toHaveLength(20);
	expect(await worker.wasGenerated(sender(BANK), first)).toBe(false);

	worker = await startWorker();
	expect(await worker.wasGenerated(sender(BANK), made)).toBe(true);
	vi.advanceTimersByTime(29 * 60_000);
	expect(await worker.wasGenerated(sender(BANK), made)).toBe(true);
	vi.advanceTimersByTime(60_000);
	expect(await worker.wasGenerated(sender(BANK), made)).toBe(false);
});

test('per tab and site, forgotten with the tab and on lock', async () => {
	const worker = await startWorker();
	const made = (await worker.generate(sender(BANK), check))!;
	const other = (await worker.generate(sender(BANK, 8), check))!;
	expect(await worker.wasGenerated(sender(BANK, 8), made)).toBe(false);
	expect(await worker.wasGenerated(sender('https://shop.test/'), made)).toBe(
		false
	);
	await worker.forgetGenerated(7);
	expect(await worker.wasGenerated(sender(BANK), made)).toBe(false);
	expect(await worker.wasGenerated(sender(BANK, 8), other)).toBe(true);
	// Other values of `storage.session` stay (the unlocked key).
	await fakeBrowser.storage.session.set({ unlocked: { key: 'x' } });
	await worker.forgetAllGenerated();
	expect(await worker.wasGenerated(sender(BANK, 8), other)).toBe(false);
	expect(await fakeBrowser.storage.session.get(null)).toEqual({
		unlocked: { key: 'x' },
	});
});

test('an expired password leaves storage.session when it is read', async () => {
	vi.useFakeTimers();
	const worker = await startWorker();
	const made = (await worker.generate(sender(BANK), check))!;
	vi.advanceTimersByTime(30 * 60_000);
	expect(await fakeBrowser.storage.session.get(null)).not.toEqual({});
	expect(await worker.wasGenerated(sender(BANK), made)).toBe(false);
	expect(await fakeBrowser.storage.session.get(null)).toEqual({});
});

test('Firefox: sealed in storage.session, site and time too, and known after the worker restarts', async () => {
	const restore = firefoxSession();
	try {
		let worker = await startWorker();
		const made = (await worker.generate(sender(BANK), check))!;
		const raw = JSON.stringify(await fakeBrowser.storage.session.get(null));
		for (const plain of [made, 'bank.example', '"site"', '"at"'])
			expect(raw).not.toContain(plain);
		worker = await startWorker();
		expect(await worker.wasGenerated(sender(BANK), made)).toBe(true);
		expect(await worker.wasGenerated(sender(BANK), 'Other-1')).toBe(false);
	} finally {
		restore();
	}
});
