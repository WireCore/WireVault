import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { initSync, type ItemJs } from '@wirevault/core-wasm';
import { setCryptoBackend } from '@wirevault/client/crypto/cryptoApi';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import { ApiError } from '@wirevault/client/lib/errors';
import type { DecryptedItem, VaultInfo } from '@wirevault/client/stores/items';
import { extras } from '../utils/extras';
import {
	askPasskey,
	confirmPasskey,
	passkeysOff,
	passkeysOn,
	relyingParty,
	setPasskeysOn,
	switchOff,
	switchOn,
	writeCounts,
} from '../utils/passkeys';
import type { Store } from '../utils/saving';
import { createCredential, type PasskeyValue } from '../utils/webauthn';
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
beforeEach(() => {
	resetIdb();
	// Chrome: `storage.session` is kept from content scripts (no sealing).
	fakeBrowser.reset();
	Object.assign(fakeBrowser.storage.session, { setAccessLevel: vi.fn() });
});

const check = {
	urlMatches: async (...args: Parameters<typeof extras.urlMatches>) =>
		extras.urlMatches(...args),
	isHttpDowngrade: async (value: string, page: string) =>
		extras.isHttpDowngrade(value, page),
};

const sender = (url: string, frameId = 0, top = url, origin?: string) =>
	({
		url,
		origin: origin ?? new URL(url).origin,
		frameId,
		tab: { id: 7, url: top },
	}) as unknown as Browser.runtime.MessageSender;

test('rpId: the frame host or a registrable suffix of it, never a public suffix or a foreign site', () => {
	const at = (url: string, rpId: string | null) =>
		relyingParty(sender(url), rpId);
	expect(at('https://bank.example/login', null)).toEqual({
		origin: 'https://bank.example',
		rpId: 'bank.example',
		host: 'bank.example',
	});
	expect(at('https://login.bank.example', 'bank.example')).toEqual({
		origin: 'https://login.bank.example',
		rpId: 'bank.example',
		host: 'login.bank.example',
	});
	expect(at('https://a.login.bank.example', 'login.bank.example')).toEqual(
		expect.objectContaining({ rpId: 'login.bank.example' })
	);
	expect(at('http://localhost:5174/', 'localhost')).toEqual(
		expect.objectContaining({ origin: 'http://localhost:5174' })
	);
	expect(at('https://10.0.0.1/', '10.0.0.1')).toEqual(
		expect.objectContaining({ rpId: '10.0.0.1' })
	);
	// Review Focus 5 and its relatives.
	for (const [url, rpId] of [
		['https://evil.test/', 'bank.example'],
		['https://bank.example.evil.test/', 'bank.example'],
		['https://bank-example.test/', 'bank.example'],
		['https://bank.example/', 'login.bank.example'],
		['https://bank.example/', 'example'],
		['https://a.github.io/', 'github.io'],
		['https://a.github.io/', 'b.github.io'],
		['https://shop.co.uk/', 'co.uk'],
		['https://10.0.0.1/', '0.0.1'],
		['https://xbank.example/', 'bank.example'],
		['https://bank.example/', ''],
	])
		expect(at(url, rpId)).toBe('refused');
});

test('frames: the browser answers for a foreign or opaque frame, never WireVault', () => {
	const top = 'https://bank.example/';
	expect(
		relyingParty(sender('https://bank.example/frame', 3, top), null)
	).toEqual(expect.objectContaining({ rpId: 'bank.example' }));
	expect(relyingParty(sender('https://ads.test/', 3, top), null)).toBe(
		'browser'
	);
	expect(
		relyingParty(sender('https://login.bank.example/', 3, top), null)
	).toBe('browser');
	// A sandboxed frame: opaque origin, whatever its URL says.
	expect(
		relyingParty(sender('https://bank.example/', 3, top, 'null'), null)
	).toBe('browser');
	expect(relyingParty({ url: top, origin: top }, null)).toBe('browser');
});

const field = (id: string, type: string, role: string | null, value = '') => ({
	id,
	type,
	role,
	label: null,
	value,
});
const login = (user = '', url = '', passkeys: PasskeyValue[] = []): ItemJs => ({
	type: 'login',
	templateVersion: 1,
	title: `Login ${user}`,
	sections: [
		{
			id: 'main',
			label: null,
			fields: [
				field('username', 'text', 'username', user),
				field('password', 'concealed', 'password'),
				field('url', 'url', null, url),
				...passkeys.map((value, i) => ({
					id: `pk${i}`,
					type: 'passkey',
					role: null,
					label: null,
					value,
				})),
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
		vaults: [vault('p', 'manage'), vault('r', 'read', { orgId: 'org' })],
		create: vi.fn(async (_type: string, vaultId?: string) =>
			entry('new', login(), vaultId)
		),
		save: vi.fn(async (draft: DecryptedItem) => {
			store.items.set(draft.id, draft);
			return draft;
		}),
	};
	return store as typeof store & Store;
}
const open = (store: Store | null) => async () => store;

const BANK = 'https://bank.example/login';
const challenge = 'AAECAwQFBgcICQoLDA0ODw';
const user = { id: 'AQIDBA', name: 'ann@bank.example', displayName: 'Ann' };
const createReq = (extra: object = {}) => ({
	type: 'create',
	rpId: 'bank.example',
	challenge,
	user,
	algs: [-7],
	exclude: [],
	...extra,
});
const getReq = (extra: object = {}) => ({
	type: 'get',
	rpId: 'bank.example',
	challenge,
	allow: [],
	...extra,
});
const passkey = async (rpId = 'bank.example', name = 'ann@bank.example') =>
	(
		await createCredential({
			rpId,
			origin: `https://${rpId}`,
			challenge,
			user: { ...user, name },
		})
	).value;

test('a foreign rpId is refused before anything else; locked, switched off or not ES256 goes to the browser', async () => {
	const store = storeWith(entry('a', login('ann', BANK, [await passkey()])));
	const ask = (url: string, request: object, vault = open(store)) =>
		askPasskey(sender(url), request, vault, check);
	const refused = { error: 'NotAllowedError' };
	const browser = { browser: true };

	expect(await ask('https://evil.test/', getReq())).toEqual(refused);
	expect(await ask('https://evil.test/', getReq(), open(null))).toEqual(
		refused
	);
	// Only the typed request: its own origin claim is never read.
	expect(
		await ask('https://evil.test/', {
			...getReq(),
			origin: 'https://bank.example',
		})
	).toEqual(refused);
	expect(await ask(BANK, { type: 'fill', id: 'a' })).toEqual(refused);

	expect(await ask(BANK, getReq(), open(null))).toEqual(browser);
	expect(await ask(BANK, createReq({ algs: [-257] }))).toEqual(browser);
	expect(await ask(BANK, getReq({ allow: ['AAAA'] }))).toEqual(browser);
	expect(await ask(BANK, getReq({ rpId: 'other.example' }))).toEqual(refused);
	expect(await ask('https://other.example/', getReq({ rpId: null }))).toEqual(
		browser
	);

	await switchOff(sender(BANK));
	expect(await passkeysOff()).toEqual(['bank.example']);
	expect(await ask(BANK, getReq())).toEqual(browser);
	await switchOn('bank.example');
	expect(await ask(BANK, getReq())).toEqual(
		expect.objectContaining({ kind: 'get' })
	);
	expect(await passkeysOn()).toBe(true);
	await setPasskeysOn(false);
	expect(await ask(BANK, getReq())).toEqual(browser);
	expect(await ask(BANK, createReq())).toEqual(browser);
});

test('create offers the fitting writable entries with fewer than 8 passkeys, and refuses an excluded credential', async () => {
	const own = await passkey();
	const full = await Promise.all(
		Array.from({ length: 8 }, () => passkey('other.example'))
	);
	const store = storeWith(
		entry('a', login('ann@bank.example', BANK, [own])),
		entry('b', login('bob', BANK)),
		entry('full', login('cy', BANK, full)),
		entry('ro', login('dee', BANK), 'r'),
		entry('shop', login('fay', 'https://shop.example'))
	);
	const ask = (request: object, url = BANK) =>
		askPasskey(sender(url), request, open(store), check);

	expect(await ask(createReq())).toEqual({
		kind: 'create',
		host: 'bank.example',
		user: 'ann@bank.example',
		targets: [
			{
				id: 'a',
				title: 'Login ann@bank.example',
				user: 'ann@bank.example',
			},
			{ id: 'b', title: 'Login bob', user: 'bob' },
		],
	});
	// An https entry on an http page is no target.
	expect(await ask(createReq(), 'http://bank.example/')).toEqual(
		expect.objectContaining({ targets: [] })
	);
	// An excluded credential in the vault: no answer without the user's
	// consent (a page could probe silently), only a question; after the
	// click InvalidStateError, and nothing is saved.
	const excluded = createReq({ exclude: ['AAAA', own.credentialId] });
	expect(await ask(excluded)).toEqual({
		kind: 'exists',
		host: 'bank.example',
	});
	expect(
		await confirmPasskey(sender(BANK), excluded, 'ok', open(store), check)
	).toEqual({ error: 'InvalidStateError' });
	expect(store.save).not.toHaveBeenCalled();
	// Another site's credential id excludes nothing.
	expect(await ask(createReq({ exclude: [full[0].credentialId] }))).toEqual(
		expect.objectContaining({ kind: 'create' })
	);
});

test('create stores the key in the chosen entry or a new one before the page gets public data only', async () => {
	const store = storeWith(entry('b', login('bob', BANK)));
	const confirm = (choice: string) =>
		confirmPasskey(sender(BANK), createReq(), choice, open(store), check);

	const reply = await confirm('b');
	expect(store.save).toHaveBeenCalledTimes(1);
	const saved = store.items.get('b')!.item.sections[0].fields.at(-1)!;
	const value = saved.value as PasskeyValue;
	expect(saved.type).toBe('passkey');
	expect(value).toEqual(
		expect.objectContaining({
			rpId: 'bank.example',
			userHandle: user.id,
			userName: user.name,
			userDisplayName: 'Ann',
			algorithm: -7,
			signCount: 0,
			discoverable: true,
		})
	);
	expect(reply).toEqual({
		credential: expect.objectContaining({
			credentialId: value.credentialId,
		}),
	});
	expect(JSON.stringify(reply)).not.toContain(value.privateKey);
	const data = JSON.parse(
		new TextDecoder().decode(
			Buffer.from(
				(reply as { credential: { clientDataJSON: string } }).credential
					.clientDataJSON,
				'base64url'
			)
		)
	) as { origin: string };
	expect(data.origin).toBe('https://bank.example');

	expect(await confirm('new')).toEqual({ credential: expect.anything() });
	expect(store.create).toHaveBeenCalledWith('login', 'p');
	const fresh = store.items.get('new')!.item;
	expect(fresh.title).toBe('bank.example');
	const values = fresh.sections[0].fields.map((f) => f.value);
	expect(values).toEqual(
		expect.arrayContaining([
			'ann@bank.example',
			'https://bank.example',
			expect.objectContaining({ rpId: 'bank.example' }),
		])
	);
	// Not offered: the browser.
	expect(await confirm('ro')).toEqual({ browser: true });
});

test('create: a refused save is said in the dialog, the page gets nothing', async () => {
	const store = storeWith(entry('b', login('bob', BANK)));
	store.save.mockRejectedValueOnce(
		new ApiError('WC-SUS', 409, {
			code: 'WC-SUS',
			details: { scope: 'org' },
		})
	);
	expect(
		await confirmPasskey(sender(BANK), createReq(), 'b', open(store), check)
	).toEqual({ failed: { code: 'WC-SUS', details: { scope: 'org' } } });
});

test('get offers the passkeys of the rpId (and allowCredentials), signs with a counter that grows, also when saving fails', async () => {
	const ann = await passkey();
	const bob = await passkey('bank.example', 'bob');
	const store = storeWith(
		entry('a', login('ann', BANK, [ann])),
		entry('b', { ...login('bob', 'https://elsewhere.example', [bob]) }),
		entry('o', login('o', BANK, [await passkey('other.example')]))
	);
	const ask = (request: object) =>
		askPasskey(sender(BANK), request, open(store), check);
	expect(await ask(getReq())).toEqual({
		kind: 'get',
		host: 'bank.example',
		passkeys: [
			{
				id: ann.credentialId,
				user: 'ann@bank.example',
				title: 'Login ann',
			},
			{ id: bob.credentialId, user: 'bob', title: 'Login bob' },
		],
	});
	expect(await ask(getReq({ allow: [bob.credentialId] }))).toEqual(
		expect.objectContaining({
			passkeys: [expect.objectContaining({ id: bob.credentialId })],
		})
	);

	const counter = (reply: unknown) =>
		Buffer.from(
			(reply as { credential: { authenticatorData: string } }).credential
				.authenticatorData,
			'base64url'
		).readUInt32BE(33);
	const signIn = () =>
		confirmPasskey(
			sender(BANK),
			getReq(),
			ann.credentialId,
			open(store),
			check
		);
	const stored = () =>
		(
			store.items.get('a')!.item.sections[0].fields.at(-1)!
				.value as PasskeyValue
		).signCount;

	expect(counter(await signIn())).toBe(1);
	await writeCounts(store);
	expect(stored()).toBe(1);

	// WireCloud refuses the write: the sign-in still counts, the counter is
	// kept (storage.session) and written on the next sync.
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	store.save.mockRejectedValue(new ApiError('WC-SUS', 409));
	const second = await signIn();
	expect(counter(second)).toBe(2);
	expect(JSON.stringify(second)).not.toContain(ann.privateKey);
	await writeCounts(store);
	expect(warn).toHaveBeenCalled();
	expect(stored()).toBe(1);
	expect(counter(await signIn())).toBe(3);
	store.save.mockReset();
	store.save.mockImplementation(async (draft: DecryptedItem) => {
		store.items.set(draft.id, draft);
		return draft;
	});
	await writeCounts(store);
	expect(stored()).toBe(3);
	// Nothing kept once written (a locked vault leaves storage.session empty).
	expect(await fakeBrowser.storage.session.get(null)).toEqual({});
	expect(counter(await signIn())).toBe(4);
	warn.mockRestore();

	// Not one of the offered passkeys.
	expect(
		await confirmPasskey(sender(BANK), getReq(), 'AAAA', open(store), check)
	).toEqual({ browser: true });
});
