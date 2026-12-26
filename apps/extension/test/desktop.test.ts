import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPinia, setActivePinia } from 'pinia';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
	initSync,
	newKeyPair,
	pairingCode,
	wrapExtensionUnlock,
} from '@wirevault/core-wasm';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import {
	HOST,
	available,
	keyFromDesktop,
	pair,
	paired,
	pairingState,
	unpair,
	viaDesktop,
	watchLock,
	type PairState,
} from '../utils/desktop';
import { extras } from '../utils/extras';
import { connection } from '../utils/session';
import { isUnlocked } from '../utils/unlocked';
import {
	core,
	pairWithDesktop,
	pairingWithDesktop,
	startClient,
	unlockWithDesktop,
} from '../utils/vault';
import { resetIdb } from './idbMemory';

// The extension's side of the shared unlock against a simulated desktop
// app at the native port, both on the real core.
vi.mock('../utils/idb', () => import('./idbMemory'));
// The background's vault: what `unlockWithDesktop` hands the key to.
const vault = vi.hoisted(() => ({
	status: 'locked',
	lock: vi.fn(),
	unlockWithKey: vi.fn<(key: Uint8Array) => Promise<void>>(async () => {}),
}));
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => vault,
}));

const ACCOUNT = { server: 'https://vault.example', userId: 'u1' };
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'));

type Message = Record<string, string | number>;
// The desktop app's answer to one message, or null: the port closes.
type Host = (message: Message) => object | null;

let host: Host;
let ports: { posted: Message[]; disconnect: ReturnType<typeof vi.fn> }[];
let permitted: boolean;

beforeAll(() => {
	const wasm = readFileSync(
		fileURLToPath(import.meta.resolve('@wirevault/core-wasm/core_bg.wasm'))
	);
	initSync({ module: wasm });
	setActivePinia(createPinia());
	startClient(() => createInProcessBackend(wasm, extras));
});

beforeEach(() => {
	fakeBrowser.reset();
	// Chrome's access levels: the unlocked key goes plain into storage.session.
	Object.assign(fakeBrowser.storage.session, { setAccessLevel: vi.fn() });
	resetIdb();
	ports = [];
	permitted = true;
	host = () => null;
	Object.assign(fakeBrowser, {
		permissions: {
			contains: async () => permitted,
			request: async () => true,
		},
	});
	Object.assign(fakeBrowser.runtime, {
		connectNative: vi.fn((name: string) => {
			expect(name).toBe(HOST);
			const onMessage: ((m: object) => void)[] = [];
			const onDisconnect: (() => void)[] = [];
			const port = {
				posted: [] as Message[],
				disconnect: vi.fn(),
				onMessage: {
					addListener: (f: (m: object) => void) => onMessage.push(f),
				},
				onDisconnect: {
					addListener: (f: () => void) => onDisconnect.push(f),
				},
				postMessage(message: Message) {
					port.posted.push(message);
					setTimeout(() => {
						const reply = host(message);
						if (reply === null) onDisconnect.forEach((f) => f());
						else
							onMessage.forEach((f) =>
								f({ v: 1, id: message.id, ...reply })
							);
					});
				},
			};
			ports.push(port);
			return port;
		}),
	});
});

/// The app as `native_messaging` and `ipc/extension.rs` answer: pairing
/// with commitment and code, unlocking with its pairing key.
function desktopApp(confirm = true, forge = false) {
	const app = newKeyPair();
	const accountKey = newKeyPair();
	const shown: string[] = [];
	let offer: { publicKey: Uint8Array; nonce: Uint8Array; revealed?: boolean };
	host = (m) => {
		if (m.op === 'hello')
			return {
				ok: true,
				server: ACCOUNT.server,
				userId: ACCOUNT.userId,
				unlocked: true,
			};
		if (m.op === 'extension.pair') {
			offer = {
				publicKey: unb64(String(m.publicKey)),
				nonce: crypto.getRandomValues(new Uint8Array(32)),
			};
			// The app commits to its nonce before it sees the extension's.
			const commitment = createHash('sha256')
				.update(offer.nonce)
				.digest();
			return {
				ok: true,
				publicKey: b64(app.publicKey),
				commitment: b64(commitment),
			};
		}
		if (m.op === 'extension.reveal') {
			const nonce = unb64(String(m.nonce));
			// The app's dialog shows the code from here on.
			shown.push(
				pairingCode(
					offer.publicKey,
					app.publicKey,
					new Uint8Array([...nonce, ...offer.nonce])
				)
			);
			offer.revealed = true;
			// A forger picks its nonce after seeing the extension's.
			const theirs = forge
				? crypto.getRandomValues(new Uint8Array(32))
				: offer.nonce;
			return { ok: true, nonce: b64(theirs) };
		}
		if (m.op === 'extension.paired') {
			if (!offer.revealed) return { ok: false, error: 'bad_request' };
			return confirm
				? { ok: true, paired: true }
				: { ok: false, error: 'denied' };
		}
		if (m.op === 'extension.unlock') {
			const envelope = wrapExtensionUnlock(
				accountKey.handle,
				app.handle,
				unb64(String(m.publicKey)),
				String(m.server),
				String(m.userId),
				unb64(String(m.nonce))
			);
			return { ok: true, envelope };
		}
		return { ok: false, error: 'unsupported' };
	};
	return { app, accountKey, shown };
}

const publicOf = async (key: Uint8Array) =>
	core<Uint8Array>('publicKeyOf', await core<number>('importKey', key));

test('pairing shows the code the app shows and keeps the private key out of storage.local', async () => {
	const { app, shown } = desktopApp();
	const codes: string[] = [];
	await pair(ACCOUNT, 'Firefox', (code) => codes.push(code));
	expect(codes).toHaveLength(1);
	expect(codes[0]).toMatch(/^\d{6}$/);
	expect(codes).toEqual(shown);
	const stored = await paired(ACCOUNT);
	expect(stored?.desktopKey).toBe(b64(app.publicKey));
	const pairPost = ports[0].posted[0];
	expect(pairPost).toMatchObject({
		op: 'extension.pair',
		label: 'Firefox',
		...ACCOUNT,
	});
	// Our nonce only after the app committed to its own.
	expect(pairPost.nonce).toBeUndefined();
	expect(ports[0].posted.map((m) => m.op)).toEqual([
		'extension.pair',
		'extension.reveal',
		'extension.paired',
	]);
	expect(JSON.stringify(await fakeBrowser.storage.local.get())).not.toContain(
		'"desktop-key'
	);
	expect(ports[0].disconnect).toHaveBeenCalled();
});

test('refused in the app, or a nonce other than the committed one: nothing is kept', async () => {
	desktopApp(false);
	await expect(pair(ACCOUNT, 'Chrome', () => {})).rejects.toThrow(
		'DESKTOP_DENIED'
	);
	expect(await paired(ACCOUNT)).toBeNull();
	desktopApp(true, true);
	const codes: string[] = [];
	await expect(
		pair(ACCOUNT, 'Chrome', (code) => codes.push(code))
	).rejects.toThrow('DESKTOP_FORGED');
	// No code shown, nothing confirmed, nothing kept.
	expect(codes).toEqual([]);
	expect(ports.at(-1)!.posted.map((m) => m.op)).not.toContain(
		'extension.paired'
	);
	expect(await paired(ACCOUNT)).toBeNull();
});

test('the account key opens only from the paired app, for this account and this request', async () => {
	const { accountKey } = desktopApp();
	await pair(ACCOUNT, 'Firefox', () => {});
	const key = await keyFromDesktop(ACCOUNT);
	expect(await publicOf(key)).toEqual(accountKey.publicKey);
	const nonces = ports.slice(1).map((p) => p.posted[0].nonce);
	expect(nonces).toHaveLength(1);

	// A replayed answer to an earlier request.
	const answered = host;
	let first: object | null = null;
	host = (m) => (first ??= answered(m));
	await keyFromDesktop(ACCOUNT);
	await expect(keyFromDesktop(ACCOUNT)).rejects.toThrow('DECRYPT_FAILED');

	// Another sender, or bound to another account.
	for (const forged of [
		(m: Message) => {
			const other = newKeyPair();
			return {
				ok: true,
				envelope: wrapExtensionUnlock(
					accountKey.handle,
					other.handle,
					unb64(String(m.publicKey)),
					ACCOUNT.server,
					ACCOUNT.userId,
					unb64(String(m.nonce))
				),
			};
		},
		(m: Message) => ({
			ok: true,
			envelope: wrapExtensionUnlock(
				accountKey.handle,
				newKeyPair().handle,
				unb64(String(m.publicKey)),
				ACCOUNT.server,
				'u2',
				unb64(String(m.nonce))
			),
		}),
	]) {
		host = forged;
		await expect(keyFromDesktop(ACCOUNT)).rejects.toThrow('DECRYPT_FAILED');
	}
});

test('without the app, the permission or a pairing: no button, and unlocking says unavailable', async () => {
	expect(await available(ACCOUNT)).toBe(false);
	desktopApp();
	await pair(ACCOUNT, 'Firefox', () => {});
	expect(await available(ACCOUNT)).toBe(true);
	expect(await available({ ...ACCOUNT, userId: 'u2' })).toBe(false);
	// The app is connected to another account (or server).
	const app = host;
	for (const other of [
		{ userId: 'u2' },
		{ server: 'https://other.example' },
	]) {
		host = (m) =>
			m.op === 'hello' ? { ...(app(m) as object), ...other } : app(m);
		expect(await available(ACCOUNT)).toBe(false);
	}
	host = app;
	// The host is missing or the app not running: the port closes.
	host = () => null;
	expect(await available(ACCOUNT)).toBe(false);
	await expect(keyFromDesktop(ACCOUNT)).rejects.toThrow(
		'DESKTOP_UNAVAILABLE'
	);
	const opened = ports.length;
	permitted = false;
	expect(await available(ACCOUNT)).toBe(false);
	expect(ports.length).toBe(opened);
	// Unpaired here.
	permitted = true;
	desktopApp();
	await unpair(ACCOUNT);
	expect(await paired(ACCOUNT)).toBeNull();
	expect(await available(ACCOUNT)).toBe(false);
	await expect(keyFromDesktop(ACCOUNT)).rejects.toThrow('DESKTOP_NOT_FOUND');
});

test('the lock watch locks when the app locks, not when the port drops, and stops', async () => {
	let answer: (() => object | null) | undefined;
	host = () => answer?.() ?? null;
	const lock = vi.fn();
	answer = () => ({ ok: true, locked: true });
	await watchLock(ACCOUNT, lock);
	await vi.waitFor(() => expect(lock).toHaveBeenCalledTimes(1));
	expect(ports[0].posted[0]).toMatchObject({
		op: 'extension.lock',
		...ACCOUNT,
	});

	answer = () => null;
	await watchLock(ACCOUNT, lock);
	await new Promise((done) => setTimeout(done, 10));
	expect(lock).toHaveBeenCalledTimes(1);

	const stop = await watchLock(ACCOUNT, lock);
	stop();
	expect(ports.at(-1)!.disconnect).toHaveBeenCalled();
});

test('pairing runs to its end in the background while the popup closes and opens again', async () => {
	const { shown } = desktopApp();
	await connection.setValue({ ...ACCOUNT, token: 't', sessionId: 's1' });
	// The popup follows the state until the app's dialog takes the focus.
	const seen: (PairState | null)[] = [];
	const unwatch = pairingState.watch((state) => seen.push(state));
	const app = host;
	host = (m) => {
		if (m.op === 'extension.reveal') unwatch();
		return app(m);
	};
	await pairWithDesktop();
	expect(seen).toEqual([{ phase: 'running', since: expect.any(Number) }]);
	expect(await paired(ACCOUNT)).not.toBeNull();
	// The popup opened again sees the result.
	expect(await pairingState.getValue()).toEqual({ phase: 'paired' });
	expect(shown).toHaveLength(1);
	// Refused in the app: the popup finds the reason.
	desktopApp(false);
	await pairWithDesktop();
	expect(await pairingState.getValue()).toEqual({
		phase: 'failed',
		error: 'DESKTOP_DENIED',
	});
});

test('a pairing slot the app holds for another one is busy, not a refusal; a second start here leaves the first code alone', async () => {
	await connection.setValue({ ...ACCOUNT, token: 't', sessionId: 's1' });
	host = (m) =>
		m.op === 'extension.pair'
			? { ok: false, error: 'denied', reason: 'busy' }
			: { ok: false, error: 'unsupported' };
	await expect(pair(ACCOUNT, 'Chrome', () => {})).rejects.toThrow(
		'DESKTOP_BUSY'
	);
	await pairWithDesktop();
	expect(await pairingState.getValue()).toEqual({
		phase: 'failed',
		error: 'DESKTOP_BUSY',
	});

	// Two starts at once: the second neither starts nor touches the state.
	const { shown } = desktopApp();
	const seen: (PairState | null)[] = [];
	const unwatch = pairingState.watch((state) => seen.push(state));
	const opened = ports.length;
	const first = pairWithDesktop();
	expect(pairingWithDesktop()).toBe(true);
	await pairWithDesktop();
	await first;
	unwatch();
	expect(pairingWithDesktop()).toBe(false);
	expect(ports.length).toBe(opened + 1);
	expect(shown).toHaveLength(1);
	expect(seen.map((s) => s?.phase)).toEqual(['running', 'code', 'paired']);
});

test('unlocking runs to its end in the background: the vault opens with the key and every context unlocks', async () => {
	const { accountKey } = desktopApp();
	await connection.setValue({ ...ACCOUNT, token: 't', sessionId: 's1' });
	await pair(ACCOUNT, 'Chrome', () => {});
	let opened: Uint8Array | undefined;
	vault.unlockWithKey.mockImplementationOnce(async (key) => {
		opened = await publicOf(key);
	});
	await unlockWithDesktop();
	expect(opened).toEqual(accountKey.publicKey);
	expect(await isUnlocked()).toBe(true);
	expect(await viaDesktop.getValue()).toBe(true);

	// Refused in the app: nothing unlocks.
	await fakeBrowser.storage.session.clear();
	host = () => ({ ok: false, error: 'denied' });
	await expect(unlockWithDesktop()).rejects.toThrow('DESKTOP_DENIED');
	expect(await isUnlocked()).toBe(false);
	expect(await viaDesktop.getValue()).toBe(false);
});
