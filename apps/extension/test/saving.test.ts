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
import { askAgain, neverHosts } from '../utils/never';
import {
	capture,
	dismiss,
	forgetCapture,
	forgetCaptures,
	neverHere,
	offerFor,
	withdraw,
	write,
	type Offer,
	type Store,
} from '../utils/saving';
import { firefoxSession } from './firefoxSession';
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
let unlocked = true;
beforeEach(async () => {
	resetIdb();
	unlocked = true;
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
// What a frame's form sent (`form`: the content script's name for it).
const send = (from: Browser.runtime.MessageSender, message: object) =>
	capture(from, message, check, async () => unlocked);
const sent = (
	user: string,
	password: string,
	from = sender(BANK),
	kind = 'login',
	form = 'f1'
) => send(from, { kind, user, password, form });
// The user's click in the question the sender shows now.
async function answer(
	from: Browser.runtime.MessageSender,
	vault: unknown,
	store: Store
) {
	const shown = await offerFor(from, store, check);
	return write(from, vault, shown?.id, store, check);
}

const ID = expect.any(String) as string;

test('a new login is offered for saving in the writable vaults, the private one first', async () => {
	const store = storeWith();
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
	await sent('ann@bank.test', 'Secret-1');
	// Another page of the site, after the sign-in sent the form.
	const next = sender('https://www.bank.example/home');
	expect(await offerFor(next, store, check)).toEqual({
		id: ID,
		kind: 'save',
		host: 'bank.example',
		user: 'ann@bank.test',
		sent: 'ann@bank.test',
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
	expect(await answer(next, 'o', store)).toBe(null);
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
	await answer(sender(BANK), 'r', store);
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
		id: ID,
		kind: 'update',
		several: true,
		host: 'bank.example',
		user: 'ann@bank.test',
		sent: 'ann@bank.test',
	});
	expect(await answer(sender(BANK), 'o', store)).toBe(null);
	expect(store.create).not.toHaveBeenCalled();
	// The entry as stored is the base; no merge: a 409 asks again.
	expect(store.save).toHaveBeenCalledWith(
		{ ...old, item: login('ann@bank.test', 'New-2', 'bank.example') },
		old.item,
		false
	);
});

test('with one vault to write to, neither question has a vault choice', async () => {
	const old = entry('e1', login('ann@bank.test', 'Old-1', 'bank.example'));
	const store = storeWith(old);
	store.vaults = store.vaults.filter((v) => v.id !== 'o');
	await sent('ann@bank.test', 'New-2');
	expect(await offerFor(sender(BANK), store, check)).toMatchObject({
		kind: 'update',
		several: false,
	});
	await sent('bob@bank.test', 'Bob-1');
	expect(await offerFor(sender(BANK), store, check)).toMatchObject({
		kind: 'save',
		vaults: [{ id: 'p' }],
	});
});

test('user names match whatever their case: no duplicate entry', async () => {
	const ann = entry('e1', login('Ann@Bank.test', 'Old-1', 'bank.example'));
	const store = storeWith(ann);
	await sent('ann@bank.test', 'Old-1');
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
	await sent('ANN@bank.test', 'New-2');
	expect(await offerFor(sender(BANK), store, check)).toMatchObject({
		kind: 'update',
	});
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
	expect(await answer(sender(BANK), undefined, store)).toEqual({
		id: ID,
		kind: 'update',
		several: true,
		host: 'bank.example',
		user: 'ann@bank.test',
		sent: 'ann@bank.test',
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
	expect(await answer(sender(BANK), undefined, store)).toBe(null);
});

test('a 409 whose reloaded entry has another user name asks to save, without the "changed" note', async () => {
	const old = entry('e1', login('ann@bank.test', 'Old-1', 'bank.example'));
	const store = storeWith(old);
	await sent('ann@bank.test', 'New-2');
	store.save.mockImplementationOnce(async () => {
		store.items.set('e1', {
			...old,
			revision: 5,
			item: login('bob@bank.test', 'Old-1', 'bank.example'),
		});
		throw new ApiError('S-CF', 409);
	});
	const again = await answer(sender(BANK), undefined, store);
	expect(again).toMatchObject({ kind: 'save', user: 'ann@bank.test' });
	expect(again).not.toHaveProperty('changed');
});

test('a second click while the first save runs saves nothing more', async () => {
	const store = storeWith();
	await sent('ann@bank.test', 'Secret-1');
	let finish = () => {};
	store.save.mockImplementationOnce(
		(draft: DecryptedItem) =>
			new Promise((done) => (finish = () => done(draft)))
	);
	const first = answer(sender(BANK), 'p', store);
	await vi.waitFor(() => expect(store.save).toHaveBeenCalledOnce());
	expect(await answer(sender(BANK), 'p', store)).toBe(null);
	finish();
	expect(await first).toBe(null);
	expect(store.create).toHaveBeenCalledOnce();
	expect(store.save).toHaveBeenCalledOnce();
	// Another tab is not held up.
	await sent('ann@bank.test', 'Secret-1', sender(BANK, 0, BANK, 8));
	expect(await answer(sender(BANK, 0, BANK, 8), 'p', store)).toBe(null);
	expect(store.create).toHaveBeenCalledTimes(2);
});

test('a save that hangs holds the tab until it answers or fails: a click a minute later saves nothing twice', async () => {
	vi.useFakeTimers();
	const store = storeWith();
	await sent('ann@bank.test', 'Secret-1');
	let fail: (error: Error) => void = () => {};
	store.save.mockImplementationOnce(
		() => new Promise((_, reject) => (fail = reject))
	);
	const first = answer(sender(BANK), 'p', store);
	await vi.waitFor(() => expect(store.save).toHaveBeenCalledOnce());
	await vi.advanceTimersByTimeAsync(60_000);
	expect(await answer(sender(BANK), 'p', store)).toBe(null);
	expect(store.save).toHaveBeenCalledOnce();
	// Aborted (the network gave up): the question again, and a click saves.
	fail(new TypeError('Failed to fetch'));
	expect(await first).toMatchObject({ kind: 'save', error: {} });
	expect(await answer(sender(BANK), 'p', store)).toBe(null);
	expect(store.save).toHaveBeenCalledTimes(2);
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
	expect(await answer(sender(BANK), 'p', store)).toMatchObject({
		kind: 'save',
		error: { code: 'WC-SUS', details: { scope: 'org' } },
	});
	store.save.mockRejectedValueOnce(new ApiError('WC-LIM', 409));
	expect(await answer(sender(BANK), 'p', store)).toMatchObject({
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

test("a foreign frame neither replaces nor removes what the tab's own form sent", async () => {
	const store = storeWith();
	await sent('ann@bank.test', 'Secret-1');
	const ads = sender('https://ads.test/login', 3, BANK);
	await sent('ads@ads.test', 'Ads-1', ads, 'login', 'f1');
	await withdraw(ads, { form: 'f1' });
	await send(ads, {
		kind: 'register',
		user: 'ads@ads.test',
		password: 'Not-generated',
		generated: true,
		form: 'f1',
	});
	expect(await offerFor(sender(BANK), store, check)).toMatchObject({
		user: 'ann@bank.test',
	});
});

test('nothing is kept while the vault is locked or for a host that asks no more', async () => {
	const store = storeWith();
	unlocked = false;
	await sent('ann@bank.test', 'Secret-1');
	unlocked = true;
	expect(await offerFor(sender(BANK), store, check)).toBe(null);

	await sent('ann@bank.test', 'Secret-1');
	await neverHere(
		sender(BANK),
		(await offerFor(sender(BANK), store, check))?.id
	);
	await sent('bob@bank.test', 'Secret-2');
	expect(await fakeBrowser.storage.session.get(null)).toEqual({});
	await askAgain('bank.example');
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
});

test('"never" keeps the host from asking again; "not now" and closing the tab forget', async () => {
	const store = storeWith();
	await sent('ann@bank.test', 'Secret-1');
	await neverHere(
		sender(BANK),
		(await offerFor(sender(BANK), store, check))?.id
	);
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
	await sent('bob@bank.test', 'Secret-2');
	expect(await offerFor(sender(BANK), store, check)).toBe(null);

	const shop = sender('https://shop.test/');
	await sent('cy@shop.test', 'Shop-1', shop);
	await dismiss(shop, (await offerFor(shop, store, check))?.id);
	expect(await offerFor(shop, store, check)).toBe(null);
	await sent('cy@shop.test', 'Shop-1', shop);
	await forgetCapture(7);
	expect(await offerFor(shop, store, check)).toBe(null);
});

test('kept for 2 minutes; only what a sign-in, registration or change form sends; expired ones leave storage.session when read', async () => {
	vi.useFakeTimers();
	const store = storeWith();
	await sent('ann@bank.test', 'Secret-1', sender(BANK), 'code');
	await send(sender(BANK), { kind: 'login', user: 'ann', password: 42 });
	await sent('ann@bank.test', '');
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
	await sent('ann@bank.test', 'Fresh-1', sender(BANK), 'register');
	vi.advanceTimersByTime(119_000);
	expect(await offerFor(sender(BANK), store, check)).toMatchObject({
		kind: 'save',
	});
	vi.advanceTimersByTime(2_000);
	expect(await fakeBrowser.storage.session.get(null)).not.toEqual({});
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
	expect(await fakeBrowser.storage.session.get(null)).toEqual({});
});

test('from an http page, an https entry of that user is neither updated nor copied; another user may save', async () => {
	const secure = entry(
		'e1',
		login('ann@bank.test', 'Old-1', 'https://bank.example')
	);
	const store = storeWith(secure);
	const http = sender('http://bank.example/login');
	for (const password of ['New-2', 'Old-1']) {
		await sent('ann@bank.test', password, http);
		expect(await offerFor(http, store, check)).toBe(null);
	}
	await sent('bob@bank.test', 'Bob-1', http);
	expect(await offerFor(http, store, check)).toMatchObject({
		kind: 'save',
		user: 'bob@bank.test',
	});
	await answer(http, 'p', store);
	expect(store.save).not.toHaveBeenCalledWith(
		expect.objectContaining({ id: 'e1' }),
		expect.anything(),
		false
	);
	expect(store.create).toHaveBeenCalledWith('login', 'p');
});

test('from an http page, a regex entry of that user is updated after asking, never saved anew', async () => {
	const pattern = entry('e1', {
		...login('ann@bank.test', 'Old-1'),
		sections: [
			{
				id: 'main',
				label: null,
				fields: [
					field('username', 'text', 'username', 'ann@bank.test'),
					field('password', 'concealed', 'password', 'Old-1'),
					{
						...field(
							'url',
							'url',
							null,
							'^https?://bank\\.example/.*'
						),
						match: 'regex',
					},
				],
			},
		],
	});
	const store = storeWith(pattern);
	const http = sender('http://bank.example/login');
	await sent('ann@bank.test', 'Old-1', http);
	expect(await offerFor(http, store, check)).toBe(null);
	await sent('ann@bank.test', 'New-2', http);
	expect(await offerFor(http, store, check)).toEqual({
		id: ID,
		kind: 'update',
		several: true,
		downgrade: 'regex',
		host: 'bank.example',
		user: 'ann@bank.test',
		sent: 'ann@bank.test',
	});
	expect(await answer(http, undefined, store)).toBe(null);
	expect(store.create).not.toHaveBeenCalled();
	expect(store.save).toHaveBeenCalledWith(
		expect.objectContaining({ id: 'e1' }),
		pattern.item,
		false
	);
});

test('a change form updates the entry of its user, or without a user field the only entry of the site', async () => {
	const ann = entry('e1', login('ann@bank.test', 'Old-1', 'bank.example'));
	const store = storeWith(ann);
	await sent('', 'New-2', sender(BANK), 'change');
	expect(await offerFor(sender(BANK), store, check)).toEqual({
		id: ID,
		kind: 'update',
		several: true,
		host: 'bank.example',
		user: 'ann@bank.test',
		sent: '',
	});
	expect(await answer(sender(BANK), undefined, store)).toBe(null);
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
		id: ID,
		kind: 'update',
		several: true,
		host: 'bank.example',
		user: 'bob@bank.test',
		sent: 'bob@bank.test',
	});
});

test('without a user name and several entries, the entry without one is updated, not saved twice', async () => {
	const ann = entry('e1', login('ann@bank.test', 'Ann-1', 'bank.example'));
	const none = entry('e2', login('', 'Pin-1', 'bank.example'));
	const store = storeWith(ann, none);
	for (const kind of ['change', 'login']) {
		await sent('', 'Pin-2', sender(BANK), kind);
		expect(await offerFor(sender(BANK), store, check), kind).toEqual({
			id: ID,
			kind: 'update',
			several: true,
			host: 'bank.example',
			user: '',
			sent: '',
		});
	}
	expect(await answer(sender(BANK), undefined, store)).toBe(null);
	expect(store.create).not.toHaveBeenCalled();
	expect(store.save).toHaveBeenCalledWith(
		{ ...none, item: login('', 'Pin-2', 'bank.example') },
		none.item,
		false
	);
});

test('from an http page, a change form does not update the only https entry, nor save a copy', async () => {
	const secure = entry(
		'e1',
		login('ann@bank.test', 'Old-1', 'https://bank.example')
	);
	const store = storeWith(secure);
	const http = sender('http://bank.example/settings');
	await sent('', 'New-2', http, 'change');
	expect(await offerFor(http, store, check)).toBe(null);
});

test('a generated password counts only if the background gave it to this tab and site', async () => {
	vi.useFakeTimers();
	const store = storeWith();
	const made = await generate(sender(BANK), check);
	// As the web app's generator opens: 20 characters.
	expect(made).toHaveLength(20);
	const claim = (password: string, from = sender(BANK)) =>
		send(from, {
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
	const framed = await offerFor(sender(BANK), store, check);
	expect(framed).toMatchObject({
		kind: 'save',
		host: 'login.bank.example',
	});
	await dismiss(sender(BANK), framed?.id);
	await claim(made!);
	await answer(sender(BANK), 'p', store);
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

test('a save uses up only the generated password it saved, not a newer one', async () => {
	const store = storeWith();
	const claim = (password: string, form: string) =>
		send(sender(BANK), {
			kind: 'register',
			user: 'ann@bank.test',
			password,
			generated: true,
			form,
		});
	const first = (await generate(sender(BANK), check))!;
	await claim(first, 'a');
	const shown = await offerFor(sender(BANK), store, check);
	// Generated again in another form before answering the first question.
	const second = (await generate(sender(BANK), check))!;
	expect(await write(sender(BANK), 'p', shown?.id, store, check)).toBe(null);
	await claim(second, 'b');
	expect(await offerFor(sender(BANK), store, check)).toMatchObject({
		kind: 'save',
	});
});

test('a foreign frame gets no password; the top site keeps its own', async () => {
	const store = storeWith();
	const made = await generate(sender(BANK), check);
	expect(
		await generate(sender('https://ads.test/signup', 3, BANK), check)
	).toBe(null);
	await send(sender(BANK), {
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
	const never = async (from: Browser.runtime.MessageSender) =>
		neverHere(from, (await offerFor(from, store, check))?.id);
	expect(await neverHosts()).toEqual([]);
	await sent('ann@bank.test', 'Secret-1');
	await never(sender(BANK));
	await sent('cy@shop.test', 'Shop-1', sender('https://shop.test/'));
	await never(sender('https://shop.test/'));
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
	const shown = await restarted.offerFor(next, storeWith(), check);
	expect(shown).toMatchObject({ kind: 'save', user: 'ann@bank.test' });
	await restarted.write(next, 'p', shown?.id, storeWith(), check);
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

test('a lock or a closed tab right after a capture or a generation still forgets it', async () => {
	void sent('ann@bank.test', 'Secret-1');
	void generate(sender(BANK), check);
	await Promise.all([forgetCaptures(), forgetAllGenerated()]);
	expect(await fakeBrowser.storage.session.get(null)).toEqual({});
	void sent('ann@bank.test', 'Secret-1');
	void generate(sender(BANK), check);
	await Promise.all([forgetCapture(7), forgetGenerated(7)]);
	expect(await fakeBrowser.storage.session.get(null)).toEqual({});
});

test('a capture the page changed afterwards is dropped, typed or generated', async () => {
	const store = storeWith();
	await sent('ann@bank.test', 'Typed-1');
	await withdraw(sender(BANK), { form: 'f1' });
	expect(await offerFor(sender(BANK), store, check)).toBe(null);

	const made = await generate(sender(BANK), check);
	const claim = (password: string) =>
		send(sender(BANK), {
			kind: 'register',
			user: 'ann@bank.test',
			password,
			generated: true,
			form: 'f1',
		});
	await claim(made!);
	await claim('Page-2');
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
});

test('one capture per frame and form: the newest is asked about, an answer removes only its own', async () => {
	const store = storeWith();
	const login = sender('https://login.bank.example/', 3, BANK);
	await sent('ann@bank.test', 'Secret-1', sender(BANK), 'login', 'a');
	await sent('bob@bank.test', 'Secret-2', login, 'login', 'b');
	const bob = await offerFor(sender(BANK), store, check);
	expect(bob).toMatchObject({ user: 'bob@bank.test' });
	await dismiss(sender(BANK), bob?.id);
	const ann = await offerFor(sender(BANK), store, check);
	expect(ann).toMatchObject({ user: 'ann@bank.test' });
	// Withdrawn by another form: still there.
	await withdraw(sender(BANK), { form: 'other' });
	expect(await offerFor(sender(BANK), store, check)).toEqual(ann);
	expect(await answer(sender(BANK), 'p', store)).toBe(null);
	expect(await offerFor(sender(BANK), store, check)).toBe(null);
});

test('a click on a question writes only the capture it showed; a newer one is asked about first', async () => {
	const store = storeWith();
	await sent('ann@bank.test', 'Secret-1');
	const shown: Offer | null = await offerFor(sender(BANK), store, check);
	// Typing on the question's page replaced what was sent.
	await sent('ann@bank.test', 'Secret-1-and-more');
	const again = await write(sender(BANK), 'p', shown?.id, store, check);
	expect(again).toMatchObject({ kind: 'save', user: 'ann@bank.test' });
	expect(again?.id).not.toBe(shown?.id);
	expect(store.save).not.toHaveBeenCalled();
	// "Not now" for the old question removes nothing newer.
	await dismiss(sender(BANK), shown?.id);
	expect(await write(sender(BANK), 'p', again?.id, store, check)).toBe(null);
	const [draft] = store.save.mock.calls[0];
	expect(draft.item).toEqual({
		...login('ann@bank.test', 'Secret-1-and-more', 'https://bank.example'),
		title: 'bank.example',
	});
});

test('Firefox: what a tab keeps is sealed in storage.session, the site and time too', async () => {
	const restore = firefoxSession();
	try {
		const store = storeWith();
		await sent('ann@bank.test', 'Secret-1');
		const made = (await generate(sender(BANK), check))!;
		const raw = JSON.stringify(await fakeBrowser.storage.session.get(null));
		for (const plain of [
			'bank.example',
			'ann@bank.test',
			'Secret-1',
			made,
			'"at"',
		])
			expect(raw).not.toContain(plain);
		expect(await offerFor(sender(BANK), store, check)).toMatchObject({
			kind: 'save',
			user: 'ann@bank.test',
		});
		await send(sender(BANK), {
			kind: 'register',
			user: 'ann@bank.test',
			password: made,
			generated: true,
			form: 'g',
		});
		expect(await offerFor(sender(BANK), store, check)).toMatchObject({
			kind: 'save',
			user: 'ann@bank.test',
		});
	} finally {
		restore();
	}
});
