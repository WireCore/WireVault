import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { initSync, type ItemJs } from '@wirevault/core-wasm';
import { setCryptoBackend } from '@wirevault/client/crypto/cryptoApi';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import { ApiError } from '@wirevault/client/lib/errors';
import type { DecryptedItem, VaultInfo } from '@wirevault/client/stores/items';
import { extras } from '../utils/extras';
import {
	forgetAllGenerated,
	forgetGenerated,
	generate,
} from '../utils/generator';
import {
	askAgain,
	capture,
	dismiss,
	forgetCapture,
	forgetCaptures,
	neverHere,
	neverHosts,
	offerFor,
	withdraw,
	write,
	type Store,
} from '../utils/saving';
import { resetIdb } from './idbMemory';

vi.mock('../utils/idb', () => import('./idbMemory'));

// The real core and Public Suffix List, as in candidates.test.ts.
beforeAll(() => {
	const wasm = readFileSync(
		fileURLToPath(import.meta.resolve('@wirevault/core-wasm/core_bg.wasm'))
	);
	initSync({ module: wasm });
	setCryptoBackend(() => createInProcessBackend(wasm));
});
beforeEach(async () => {
	resetIdb();
	await forgetCaptures();
	// Chrome: `storage.session` is kept from content scripts (no sealing).
	fakeBrowser.reset();
	Object.assign(fakeBrowser.storage.session, { setAccessLevel: vi.fn() });
});
afterEach(() => vi.useRealTimers());

const check = {
	urlMatches: async (...args: Parameters<typeof extras.urlMatches>) =>
		extras.urlMatches(...args),
	isHttpDowngrade: async (value: string, page: string) =>
		extras.isHttpDowngrade(value, page),
};

const sender = (url: string, frameId = 0, top = url, tabId = 7) =>
	({
		url,
		origin: new URL(url).origin,
		frameId,
		tab: { id: tabId, url: top },
	}) as unknown as Browser.runtime.MessageSender;

const field = (id: string, type: string, role: string | null, value = '') => ({
	id,
	type,
	role,
	label: null,
	value,
});
const login = (user = '', password = '', url = ''): ItemJs => ({
	type: 'login',
	templateVersion: 1,
	title: '',
	sections: [
		{
			id: 'main',
			label: null,
			fields: [
				field('username', 'text', 'username', user),
				field('password', 'concealed', 'password', password),
				field('url', 'url', null, url),
				field('notes', 'multiline', null),
			],
		},
	],
});
const vault = (id: string, role: string, extra: Partial<VaultInfo> = {}) =>
	({ id, name: `Vault ${id}`, role, orgId: null, ...extra }) as VaultInfo;
const entry = (id: string, item: ItemJs, vaultId = 'p'): DecryptedItem => ({
	id,
	vaultId,
	revision: 3,
	item,
	deletedAt: null,
	updatedAt: '2026-12-12T00:00:00Z',
});

function storeWith(...entries: DecryptedItem[]) {
	const store = {
		items: new Map(entries.map((e) => [e.id, e])),
		vaults: [
			vault('p', 'manage'),
			vault('o', 'write', { orgId: 'org' }),
			vault('r', 'read', { orgId: 'org' }),
			vault('s', 'write', { suspended: true }),
		],
		create: vi.fn(async (_type: string, vaultId?: string) =>
			entry('new', login(), vaultId)
		),
		save: vi.fn(async (draft: DecryptedItem) => draft),
	};
	return store as typeof store & Store;
}

const BANK = 'https://bank.example/login';
const sent = (
	user: string,
	password: string,
	from = sender(BANK),
	kind = 'login'
) => capture(from, { kind, user, password });

test('a new login is offered for saving in the writable vaults, the private one first', async () => {
	const store = storeWith();
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
	await sent('ann@bank.test', 'Secret-1');
	// Another page of the site, after the sign-in sent the form.
	const next = sender('https://www.bank.example/home');
	expect(await offerFor(next, store, check)).toEqual({
		kind: 'save',
		host: 'bank.example',
		user: 'ann@bank.test',
		vaults: [
			{ id: 'p', name: 'Vault p' },
			{ id: 'o', name: 'Vault o' },
		],
		vault: 'p',
	});
	// Only the top frame of that tab and site asks.
	expect(await offerFor(sender(BANK, 2), store, check)).toBe(null);
	expect(await offerFor(sender(BANK, 0, BANK, 8), store, check)).toBe(null);
	expect(await offerFor(sender('https://evil.test/'), store, check)).toBe(
		null
	);

	// The chosen vault (one of the offered), the login from memory with the
	// frame's origin as its address (default matching).
	expect(await write(next, 'o', store, check)).toBe(null);
	expect(store.create).toHaveBeenCalledWith('login', 'o');
	const [draft, base] = store.save.mock.calls[0] as unknown as [
		DecryptedItem,
		ItemJs,
	];
	expect(base).toBe(draft.item);
	expect(draft.item).toEqual({
		...login('ann@bank.test', 'Secret-1', 'https://bank.example'),
		title: 'bank.example',
	});
	// Done: nothing kept.
	expect(await offerFor(next, store, check)).toBe(null);
});

test('a vault the page names that is not offered falls back to the default', async () => {
	const store = storeWith();
	await sent('ann@bank.test', 'Secret-1');
	await write(sender(BANK), 'r', store, check);
	expect(store.create).toHaveBeenCalledWith('login', 'p');
});

test('the entry of the same user name is offered for an update; its own password gives no question', async () => {
	const old = entry('e1', login('ann@bank.test', 'Old-1', 'bank.example'));
	const other = entry('e2', login('bob@bank.test', 'Bob-1', 'bank.example'));
	const store = storeWith(old, other);
	await sent('ann@bank.test', 'Old-1');
	expect(await offerFor(sender(BANK), store, check)).toBe(null);

	await sent('ann@bank.test', 'New-2');
	expect(await offerFor(sender(BANK), store, check)).toEqual({
		kind: 'update',
		host: 'bank.example',
		user: 'ann@bank.test',
	});
	expect(await write(sender(BANK), 'o', store, check)).toBe(null);
	expect(store.create).not.toHaveBeenCalled();
	// The entry as stored is the base; no merge: a 409 asks again.
	expect(store.save).toHaveBeenCalledWith(
		{ ...old, item: login('ann@bank.test', 'New-2', 'bank.example') },
		old.item,
		false
	);
});

test('a 409 asks again with the reloaded entry, or not at all if it has the password now', async () => {
	const old = entry('e1', login('ann@bank.test', 'Old-1', 'bank.example'));
	const store = storeWith(old);
	await sent('ann@bank.test', 'New-2');
	// The store put the newer version in (items.ts, save without merge).
	store.save.mockImplementationOnce(async () => {
		store.items.set('e1', {
			...old,
			revision: 5,
			item: login('ann@bank.test', 'Web-3', 'bank.example'),
		});
		throw new ApiError('S-CF', 409);
	});
	expect(await write(sender(BANK), undefined, store, check)).toEqual({
		kind: 'update',
		host: 'bank.example',
		user: 'ann@bank.test',
		changed: true,
	});
	store.save.mockImplementationOnce(async () => {
		store.items.set('e1', {
			...old,
			revision: 6,
			item: login('ann@bank.test', 'New-2', 'bank.example'),
		});
		throw new ApiError('S-CF', 409);
	});
	expect(await write(sender(BANK), undefined, store, check)).toBe(null);
});

test('a second click while the first save runs saves nothing more', async () => {
	const store = storeWith();
	await sent('ann@bank.test', 'Secret-1');
	let finish = () => {};
	store.save.mockImplementationOnce(
		(draft: DecryptedItem) =>
			new Promise((done) => (finish = () => done(draft)))
	);
	const first = write(sender(BANK), 'p', store, check);
	await vi.waitFor(() => expect(store.save).toHaveBeenCalledOnce());
	expect(await write(sender(BANK), 'p', store, check)).toBe(null);
	finish();
	expect(await first).toBe(null);
	expect(store.create).toHaveBeenCalledOnce();
	expect(store.save).toHaveBeenCalledOnce();
	// Another tab is not held up.
	await sent('ann@bank.test', 'Secret-1', sender(BANK, 0, BANK, 8));
	expect(await write(sender(BANK, 0, BANK, 8), 'p', store, check)).toBe(null);
	expect(store.create).toHaveBeenCalledTimes(2);
});

test('a suspended area or a plan limit is said in the question; nothing is lost', async () => {
	const store = storeWith();
	await sent('ann@bank.test', 'Secret-1');
	store.save.mockRejectedValueOnce(
		new ApiError('WC-SUS', 409, {
			code: 'WC-SUS',
			details: { scope: 'org' },
		})
	);
	expect(await write(sender(BANK), 'p', store, check)).toMatchObject({
		kind: 'save',
		error: { code: 'WC-SUS', details: { scope: 'org' } },
	});
	store.save.mockRejectedValueOnce(new ApiError('WC-LIM', 409));
	expect(await write(sender(BANK), 'p', store, check)).toMatchObject({
		error: { code: 'WC-LIM' },
	});
	// Still kept: the user may try again.
	expect(await offerFor(sender(BANK), store, check)).toMatchObject({
		kind: 'save',
	});
});

test('no question for a foreign frame; one for a frame of the same site', async () => {
	const store = storeWith();
	const top = 'https://bank.example/';
	await sent(
		'ann@ads.test',
		'Ads-1',
		sender('https://ads.test/login', 3, top)
	);
	expect(await offerFor(sender(top), store, check)).toBe(null);
	await sent(
		'ann@bank.test',
		'Secret-1',
		sender('https://login.bank.example/', 3, top)
	);
	expect(await offerFor(sender(top), store, check)).toMatchObject({
		kind: 'save',
		host: 'login.bank.example',
	});
});

test('"never" keeps the host from asking again; "not now" and closing the tab forget', async () => {
	const store = storeWith();
	await sent('ann@bank.test', 'Secret-1');
	await neverHere(sender(BANK));
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
	await sent('bob@bank.test', 'Secret-2');
	expect(await offerFor(sender(BANK), store, check)).toBe(null);

	await sent('cy@shop.test', 'Shop-1', sender('https://shop.test/'));
	await dismiss(sender('https://shop.test/'));
	expect(await offerFor(sender('https://shop.test/'), store, check)).toBe(
		null
	);
	await sent('cy@shop.test', 'Shop-1', sender('https://shop.test/'));
	await forgetCapture(7);
	expect(await offerFor(sender('https://shop.test/'), store, check)).toBe(
		null
	);
});

test('kept for 2 minutes; only what a sign-in, registration or change form sends', async () => {
	vi.useFakeTimers();
	const store = storeWith();
	await sent('ann@bank.test', 'Secret-1', sender(BANK), 'code');
	await capture(sender(BANK), { kind: 'login', user: 'ann', password: 42 });
	await sent('ann@bank.test', '');
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
	await sent('ann@bank.test', 'Fresh-1', sender(BANK), 'register');
	vi.advanceTimersByTime(119_000);
	expect(await offerFor(sender(BANK), store, check)).toMatchObject({
		kind: 'save',
	});
	vi.advanceTimersByTime(2_000);
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
});

test('from an http page, an https entry is neither updated nor a reason to stay quiet', async () => {
	const secure = entry(
		'e1',
		login('ann@bank.test', 'Old-1', 'https://bank.example')
	);
	const store = storeWith(secure);
	const http = sender('http://bank.example/login');
	for (const password of ['New-2', 'Old-1']) {
		await sent('ann@bank.test', password, http);
		expect(await offerFor(http, store, check)).toMatchObject({
			kind: 'save',
		});
	}
	await write(http, 'p', store, check);
	expect(store.save).not.toHaveBeenCalledWith(
		expect.objectContaining({ id: 'e1' }),
		expect.anything(),
		false
	);
	expect(store.create).toHaveBeenCalledWith('login', 'p');
});

test('a change form updates the entry of its user, or without a user field the only entry of the site', async () => {
	const ann = entry('e1', login('ann@bank.test', 'Old-1', 'bank.example'));
	const store = storeWith(ann);
	await sent('', 'New-2', sender(BANK), 'change');
	expect(await offerFor(sender(BANK), store, check)).toEqual({
		kind: 'update',
		host: 'bank.example',
		user: 'ann@bank.test',
	});
	expect(await write(sender(BANK), undefined, store, check)).toBe(null);
	expect(store.save).toHaveBeenCalledWith(
		{ ...ann, item: login('ann@bank.test', 'New-2', 'bank.example') },
		ann.item,
		false
	);
	// Its own password: no question.
	await sent('', 'Old-1', sender(BANK), 'change');
	expect(await offerFor(sender(BANK), store, check)).toBe(null);

	// Two entries and no user name: which one is unclear, so save.
	const bob = entry('e2', login('bob@bank.test', 'Bob-1', 'bank.example'));
	const both = storeWith(ann, bob);
	await sent('', 'New-3', sender(BANK), 'change');
	expect(await offerFor(sender(BANK), both, check)).toMatchObject({
		kind: 'save',
		user: '',
	});
	await sent('bob@bank.test', 'New-3', sender(BANK), 'change');
	expect(await offerFor(sender(BANK), both, check)).toEqual({
		kind: 'update',
		host: 'bank.example',
		user: 'bob@bank.test',
	});
});

test('from an http page, a change form does not update the only https entry', async () => {
	const secure = entry(
		'e1',
		login('ann@bank.test', 'Old-1', 'https://bank.example')
	);
	const store = storeWith(secure);
	const http = sender('http://bank.example/settings');
	await sent('', 'New-2', http, 'change');
	expect(await offerFor(http, store, check)).toMatchObject({
		kind: 'save',
	});
});

test('a generated password counts only if the background gave it to this tab and site', async () => {
	vi.useFakeTimers();
	const store = storeWith();
	const made = await generate(sender(BANK), check);
	// As the web app's generator opens: 20 characters.
	expect(made).toHaveLength(20);
	const claim = (password: string, from = sender(BANK)) =>
		capture(from, {
			kind: 'register',
			user: 'ann@bank.test',
			password,
			generated: true,
		});

	// A value the page put in after the fill.
	await claim('Page-1');
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
	// Another tab, another site in the same tab.
	const other = sender(BANK, 0, BANK, 8);
	await claim(made!, other);
	expect(await offerFor(other, store, check)).toBe(null);
	const evil = sender('https://evil.test/');
	await claim(made!, evil);
	expect(await offerFor(evil, store, check)).toBe(null);

	// A frame of the same site in that tab: the generated password.
	await claim(made!, sender('https://login.bank.example/', 3, BANK));
	expect(await offerFor(sender(BANK), store, check)).toMatchObject({
		kind: 'save',
		host: 'login.bank.example',
	});
	await claim(made!);
	await write(sender(BANK), 'p', store, check);
	const [draft] = store.save.mock.calls[0];
	expect(draft.item).toEqual({
		...login('ann@bank.test', made!, 'https://bank.example'),
		title: 'bank.example',
	});

	// Saved: used up. Forgotten with the tab or the lock.
	await claim(made!);
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
	const again = await generate(sender(BANK), check);
	await forgetGenerated(7);
	await claim(again!);
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
	const third = await generate(sender(BANK), check);
	await forgetAllGenerated();
	await claim(third!);
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
});

test('a foreign frame gets no password; the top site keeps its own', async () => {
	const store = storeWith();
	const made = await generate(sender(BANK), check);
	expect(
		await generate(sender('https://ads.test/signup', 3, BANK), check)
	).toBe(null);
	await capture(sender(BANK), {
		kind: 'register',
		user: 'ann@bank.test',
		password: made,
		generated: true,
	});
	expect(await offerFor(sender(BANK), store, check)).toMatchObject({
		kind: 'save',
	});
});

test('the never list shows its hosts; a host taken off asks again', async () => {
	const store = storeWith();
	expect(await neverHosts()).toEqual([]);
	await sent('ann@bank.test', 'Secret-1');
	await neverHere(sender(BANK));
	await sent('cy@shop.test', 'Shop-1', sender('https://shop.test/'));
	await neverHere(sender('https://shop.test/'));
	expect(await neverHosts()).toEqual(['bank.example', 'shop.test']);
	await askAgain('bank.example');
	expect(await neverHosts()).toEqual(['shop.test']);
	await sent('ann@bank.test', 'Secret-1');
	expect(await offerFor(sender(BANK), store, check)).toMatchObject({
		kind: 'save',
	});
});

test('a capture outlasts a stopped service worker and is asked about on the next page', async () => {
	await sent('ann@bank.test', 'Secret-1');
	// The worker starts again: its modules fresh, storage.session kept.
	vi.resetModules();
	const restarted = await import('../utils/saving');
	const next = sender('https://www.bank.example/home');
	expect(await restarted.offerFor(next, storeWith(), check)).toMatchObject({
		kind: 'save',
		user: 'ann@bank.test',
	});
	await restarted.write(next, 'p', storeWith(), check);
	expect(await restarted.offerFor(next, storeWith(), check)).toBe(null);
});

test('the lock forgets every capture; nothing is in storage.session then', async () => {
	await sent('ann@bank.test', 'Secret-1');
	await sent(
		'bob@shop.test',
		'Shop-1',
		sender('https://shop.test/', 0, 'https://shop.test/', 8)
	);
	await forgetCaptures();
	expect(await offerFor(sender(BANK), storeWith(), check)).toBe(null);
	expect(await fakeBrowser.storage.session.get(null)).toEqual({});
});

test('a capture the page changed afterwards is dropped, typed or generated', async () => {
	const store = storeWith();
	await sent('ann@bank.test', 'Typed-1');
	await withdraw(sender(BANK));
	expect(await offerFor(sender(BANK), store, check)).toBe(null);

	const made = await generate(sender(BANK), check);
	const claim = (password: string) =>
		capture(sender(BANK), {
			kind: 'register',
			user: 'ann@bank.test',
			password,
			generated: true,
		});
	await claim(made!);
	await claim('Page-2');
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
});
