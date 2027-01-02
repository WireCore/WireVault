import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { initSync, type ItemJs } from '@wirevault/core-wasm';
import { setCryptoBackend } from '@wirevault/client/crypto/cryptoApi';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import background from '../entrypoints/background';
import { server } from '../utils/session';
import { resetIdb } from './idbMemory';

// The background's routes as the browser calls them: an unlocked vault (the
// background's own store) and the real core for matching.
const store = vi.hoisted(() => {
	const fake: {
		items: Map<string, unknown>;
		vaults: unknown[];
		create?: unknown;
		save?: unknown;
	} = { items: new Map(), vaults: [] };
	return fake;
});
vi.mock('@wirevault/client/stores/items', () => ({
	useItemsStore: () => store,
}));
vi.mock('../utils/idb', () => import('./idbMemory'));
const vault = vi.hoisted(() => ({
	open: true,
	lock: vi.fn(),
	pairWithDesktop: vi.fn(async () => {}),
	pairing: false,
	unlockWithDesktop: vi.fn(async () => {}),
}));
vi.mock('../utils/vault', async () => {
	const { extras } = await import('../utils/extras');
	return {
		lock: vault.lock,
		pairWithDesktop: vault.pairWithDesktop,
		pairingWithDesktop: () => vault.pairing,
		unlockWithDesktop: vault.unlockWithDesktop,
		opened: async () => vault.open,
		sync: async () => true,
		startClient: () => {},
		urlMatches: async (...args: Parameters<typeof extras.urlMatches>) =>
			extras.urlMatches(...args),
		isHttpDowngrade: async (value: string, page: string) =>
			extras.isHttpDowngrade(value, page),
	};
});

beforeAll(() => {
	const wasm = readFileSync(
		fileURLToPath(import.meta.resolve('@wirevault/core-wasm/core_bg.wasm'))
	);
	initSync({ module: wasm });
	setCryptoBackend(() => createInProcessBackend(wasm));
});

const event = () => ({ addListener: () => {} });
beforeEach(async () => {
	resetIdb();
	vault.open = true;
	fakeBrowser.reset();
	// What the fake browser lacks.
	Object.assign(fakeBrowser.storage.session, {
		setAccessLevel: async () => {},
	});
	Object.assign(fakeBrowser, {
		idle: { onStateChanged: event() },
		commands: { onCommand: event() },
		permissions: {
			contains: async () => false,
			onAdded: event(),
			onRemoved: event(),
		},
		scripting: {
			getRegisteredContentScripts: async () => [],
			executeScript: async () => [],
		},
	});
	store.items = new Map(
		[entry('bank', BANK), entry('web', SERVER)].map((e) => [e.id, e])
	);
	store.vaults = [{ id: 'p', name: '', role: 'manage', orgId: null }];
	store.create = vi.fn(async () => entry('new', ''));
	store.save = vi.fn(async (draft: DecryptedItem) => draft);
	await server.setValue(SERVER);
	background.main();
});

const BANK = 'https://bank.example';
const SERVER = 'https://vault.example';

const field = (id: string, type: string, role: string | null, value = '') => ({
	id,
	type,
	role,
	label: null,
	value,
});
const login = (url: string): ItemJs => ({
	type: 'login',
	templateVersion: 1,
	title: url,
	sections: [
		{
			id: 'main',
			label: null,
			fields: [
				field('username', 'text', 'username', 'ann'),
				field('password', 'concealed', 'password', 'Secret-1'),
				field('totp', 'totp', null, 'JBSWY3DPEHPK3PXP'),
				field('url', 'url', null, url),
			],
		},
	],
});
const entry = (id: string, url: string): DecryptedItem => ({
	id,
	vaultId: 'p',
	revision: 1,
	item: login(url),
	deletedAt: null,
	updatedAt: '2026-12-12T00:00:00Z',
});
const sender = (origin: string, top = origin) =>
	({
		url: `${origin}/login`,
		origin,
		frameId: origin === top ? 0 : 3,
		tab: { id: 7, url: `${top}/login` },
	}) as unknown as Browser.runtime.MessageSender;

// A message from a content script; the route's answer, if it gives one.
type Trigger = { trigger(...args: unknown[]): Promise<unknown[]> };
const send = (message: object, from = sender(BANK)) =>
	new Promise<unknown>((done) => {
		void (fakeBrowser.runtime.onMessage as unknown as Trigger)
			.trigger(message, from, done)
			.then((answers) => {
				if (!answers.includes(true)) done(undefined);
			});
	});
// The route starts the timer without waiting for it.
const lockTimer = async () => {
	await new Promise((done) => setTimeout(done, 20));
	return !!(await fakeBrowser.alarms.get('lock'));
};

test("the user's fill, code, generator, save and never restart the auto-lock timer; lookups do not", async () => {
	expect(await send({ type: 'wirevault:candidates' })).toMatchObject({
		state: 'unlocked',
		candidates: [{ id: 'bank' }],
	});
	expect(await send({ type: 'wirevault:generator' })).toEqual({
		state: 'unlocked',
		offered: true,
	});
	expect(await send({ type: 'wirevault:offer' })).toBe(null);
	// An id the frame is not offered fills nothing and is no use.
	expect(await send({ type: 'wirevault:fill', id: 'web' })).toEqual({});
	expect(await lockTimer()).toBe(false);

	expect(
		await send({ type: 'wirevault:fill', id: 'bank', code: true })
	).toEqual({ code: expect.stringMatching(/^\d{6}$/) });
	expect(await lockTimer()).toBe(true);

	for (const action of [
		{ type: 'wirevault:generate' },
		{ type: 'wirevault:save' },
		{ type: 'wirevault:never' },
	]) {
		await fakeBrowser.alarms.clearAll();
		if (action.type !== 'wirevault:generate')
			await send({
				type: 'wirevault:submitted',
				kind: 'login',
				user: 'bob',
				password: 'Secret-2',
			});
		const { id } = ((await send({ type: 'wirevault:offer' })) ?? {}) as {
			id?: string;
		};
		expect(await send({ ...action, id }), action.type).not.toEqual({});
		expect(await lockTimer(), action.type).toBe(true);
	}
	expect(store.create).toHaveBeenCalledOnce();
});

test('the connected WireVault web app itself gets no overlay, no entries, no generator and no save question', async () => {
	const web = sender(SERVER);
	expect(await send({ type: 'wirevault:menu' }, web)).toBe(false);
	expect(await send({ type: 'wirevault:candidates' }, web)).toEqual({
		state: 'unlocked',
		candidates: [],
	});
	expect(await send({ type: 'wirevault:fill', id: 'web' }, web)).toEqual({});
	expect(await send({ type: 'wirevault:generator' }, web)).toEqual({
		state: 'unlocked',
		offered: false,
	});
	expect(await send({ type: 'wirevault:generate' }, web)).toEqual({});
	await send(
		{
			type: 'wirevault:submitted',
			kind: 'register',
			user: 'ann',
			password: 'Master-1',
		},
		web
	);
	expect(await send({ type: 'wirevault:offer' }, web)).toBe(null);

	// Any other site: as always.
	expect(await send({ type: 'wirevault:menu' })).toBe(true);
	expect(await send({ type: 'wirevault:fill', id: 'bank' })).toMatchObject({
		user: 'ann',
		password: 'Secret-1',
	});
});

test('a login with a one-time code: filling copies nothing, the copy after a fill schedules emptying the clipboard in 30 s', async () => {
	const written: unknown[] = [];
	Object.assign(fakeBrowser, {
		offscreen: {
			createDocument: async () => {},
			closeDocument: async () => {},
		},
	});
	vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockImplementation(
		// eslint-disable-next-line @typescript-eslint/no-misused-promises -- the browser's types name the callback form
		async (message: unknown) => void written.push(message)
	);
	expect(await send({ type: 'wirevault:fill', id: 'bank' })).toEqual({
		user: 'ann',
		password: 'Secret-1',
		hasCode: true,
	});
	// Only once the frame filled something (it may find its fields gone).
	expect(written).toEqual([]);
	expect(await fakeBrowser.alarms.get('clipboard')).toBeFalsy();
	expect(await send({ type: 'wirevault:copy-code', id: 'bank' })).toBe(true);
	expect(written).toEqual([
		{
			type: 'wirevault:write-clipboard',
			text: expect.stringMatching(/^\d{6}$/),
		},
	]);
	expect(
		(await fakeBrowser.alarms.get('clipboard'))?.scheduledTime
	).toBeCloseTo(Date.now() + 30_000, -3);
	// By the same rules as the fill: not for another frame's entry.
	expect(await send({ type: 'wirevault:copy-code', id: 'web' })).toBe(false);
	expect(written).toHaveLength(1);
});

test('the start removes what older versions kept in storage.local: token, offline copy, spike passkeys', async () => {
	await fakeBrowser.storage.local.set({
		connection: { token: 'tok.sig' },
		cache: { '/api/v1/sync': { at: 1, body: '{}' } },
		passkeys: [],
	});
	background.main();
	await vi.waitFor(async () =>
		expect(await fakeBrowser.storage.local.get(null)).toEqual({
			server: SERVER,
		})
	);
});

test('a locked icon clicked again focuses the one unlock window instead of opening another', async () => {
	const create = vi.fn(async () => ({ id: 41 }));
	const update = vi.fn(async () => ({ id: 41 }));
	Object.assign(fakeBrowser, {
		action: {
			openPopup: async () => {
				throw new Error('no focused window');
			},
		},
	});
	Object.assign(fakeBrowser.windows, { create, update });
	await send({ type: 'wirevault:unlock' });
	await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
	await send({ type: 'wirevault:unlock' });
	await vi.waitFor(() =>
		expect(update).toHaveBeenCalledWith(41, { focused: true })
	);
	expect(create).toHaveBeenCalledOnce();
	// Closed meanwhile: a new one.
	update.mockRejectedValueOnce(new Error('no window'));
	await send({ type: 'wirevault:unlock' });
	await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
});

test('revoking access to all sites unregisters the autofill and passkey scripts', async () => {
	const listeners: (() => void)[] = [];
	let granted = true;
	let registered = ['autofill', 'passkey-main', 'passkey-relay'];
	const unregister = vi.fn(async ({ ids }: { ids: string[] }) => {
		registered = registered.filter((id) => !ids.includes(id));
	});
	Object.assign(fakeBrowser, {
		permissions: {
			contains: async () => granted,
			onAdded: event(),
			onRemoved: { addListener: (f: () => void) => listeners.push(f) },
		},
		scripting: {
			getRegisteredContentScripts: async () =>
				registered.map((id) => ({ id })),
			registerContentScripts: vi.fn(),
			unregisterContentScripts: unregister,
		},
	});
	background.main();
	await new Promise((done) => setTimeout(done, 20));
	expect(unregister).not.toHaveBeenCalled();
	granted = false;
	for (const listener of listeners) listener();
	await vi.waitFor(() =>
		expect(unregister).toHaveBeenCalledWith({
			ids: ['autofill', 'passkey-main', 'passkey-relay'],
		})
	);
});

test('a foreign frame gets no overlay and no generator; a frame of the same site does', async () => {
	const ads = sender('https://ads.test', BANK);
	expect(await send({ type: 'wirevault:menu' }, ads)).toBe(false);
	expect(await send({ type: 'wirevault:generator' }, ads)).toEqual({
		state: 'unlocked',
		offered: false,
	});
	expect(await send({ type: 'wirevault:generate' }, ads)).toEqual({});
	const own = sender('https://login.bank.example', BANK);
	expect(await send({ type: 'wirevault:menu' }, own)).toBe(true);
	// The check fails: no overlay either.
	const failing = vi
		.spyOn(server, 'getValue')
		.mockRejectedValue(new Error('storage'));
	expect(await send({ type: 'wirevault:menu' }, own)).toBe(false);
	failing.mockRestore();
	expect(await send({ type: 'wirevault:menu' }, own)).toBe(true);
	expect(await send({ type: 'wirevault:generator' }, own)).toEqual({
		state: 'unlocked',
		offered: true,
	});
	vault.open = false;
	expect(await send({ type: 'wirevault:generator' }, own)).toEqual({
		state: 'locked',
	});
	expect(await send({ type: 'wirevault:generate' }, own)).toEqual({
		state: 'locked',
	});
});

test('the autofill script starts with the page (its input recorder comes before any page script); an older registration is updated', async () => {
	const register = vi.fn(async () => {});
	const update = vi.fn(async () => {});
	let registered: { id: string; runAt: string }[] = [];
	Object.assign(fakeBrowser, {
		permissions: {
			contains: async () => true,
			onAdded: event(),
			onRemoved: event(),
		},
		scripting: {
			getRegisteredContentScripts: async () => registered,
			registerContentScripts: register,
			updateContentScripts: update,
			unregisterContentScripts: vi.fn(),
		},
	});
	background.main();
	await vi.waitFor(() => expect(register).toHaveBeenCalledOnce());
	expect(register.mock.calls[0]).toEqual([
		expect.arrayContaining([
			expect.objectContaining({
				id: 'autofill',
				runAt: 'document_start',
				allFrames: true,
			}),
		]),
	]);
	expect(update).not.toHaveBeenCalled();
	registered = [
		{ id: 'autofill', runAt: 'document_idle' },
		{ id: 'passkey-main', runAt: 'document_start' },
		{ id: 'passkey-relay', runAt: 'document_start' },
	];
	register.mockClear();
	background.main();
	await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
	expect(update).toHaveBeenCalledWith([
		expect.objectContaining({ id: 'autofill', runAt: 'document_start' }),
	]);
	expect(register).not.toHaveBeenCalled();
});

test('unlocked through the desktop app, the background locks when the app locks', async () => {
	const posted: unknown[] = [];
	let answer: (message: { id: number }) => void = () => {};
	Object.assign(fakeBrowser.permissions, { contains: async () => true });
	Object.assign(fakeBrowser.tabs, { sendMessage: async () => {} });
	Object.assign(fakeBrowser.runtime, {
		connectNative: () => ({
			onMessage: {
				addListener: (f: (m: object) => void) =>
					(answer = (m) =>
						f({ v: 1, id: m.id, ok: true, locked: true })),
			},
			onDisconnect: { addListener: () => {} },
			postMessage: (m: { id: number }) => posted.push(m),
			disconnect: () => {},
		}),
	});
	const { connection } = await import('../utils/session');
	const { viaDesktop } = await import('../utils/desktop');
	const { saveKey } = await import('../utils/unlocked');
	await connection.setValue({
		server: SERVER,
		token: 't',
		sessionId: 's1',
		userId: 'u1',
	});
	// Unlocked with the password: no port.
	await saveKey(new Uint8Array(32).fill(1));
	await new Promise((done) => setTimeout(done, 10));
	expect(posted).toEqual([]);
	await fakeBrowser.storage.session.remove('unlocked');
	await new Promise((done) => setTimeout(done, 10));
	// Through the app.
	await viaDesktop.setValue(true);
	await saveKey(new Uint8Array(32).fill(1));
	await vi.waitFor(() =>
		expect(posted).toMatchObject([
			{ op: 'extension.lock', server: SERVER, userId: 'u1' },
		])
	);
	expect(vault.lock).not.toHaveBeenCalled();
	answer(posted[0] as { id: number });
	await vi.waitFor(() => expect(vault.lock).toHaveBeenCalled());
});

test('pairing and unlocking through the desktop app run here, asked by the popup only', async () => {
	const popup = {
		url: browser.runtime.getURL('/popup.html'),
	} as Browser.runtime.MessageSender;
	// A content script may not start them.
	for (const type of ['wirevault:desktop-pair', 'wirevault:desktop-unlock'])
		expect(await send({ type })).toBeUndefined();
	expect(vault.pairWithDesktop).not.toHaveBeenCalled();
	expect(vault.unlockWithDesktop).not.toHaveBeenCalled();

	// Started for the popup; it goes on when the popup is gone (no answer
	// is waited for).
	expect(
		await send({ type: 'wirevault:desktop-pair' }, popup)
	).toBeUndefined();
	expect(vault.pairWithDesktop).toHaveBeenCalledTimes(1);
	// A second start while that one runs is told so; nothing starts.
	vault.pairing = true;
	expect(await send({ type: 'wirevault:desktop-pair' }, popup)).toEqual({
		error: 'DESKTOP_BUSY',
	});
	expect(vault.pairWithDesktop).toHaveBeenCalledTimes(1);
	vault.pairing = false;
	expect(await send({ type: 'wirevault:desktop-unlock' }, popup)).toEqual({
		ok: true,
	});
	vault.unlockWithDesktop.mockRejectedValueOnce(new Error('DESKTOP_DENIED'));
	expect(await send({ type: 'wirevault:desktop-unlock' }, popup)).toEqual({
		error: 'DESKTOP_DENIED',
	});
});
