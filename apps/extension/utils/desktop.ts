import { storage } from 'wxt/utils/storage';
import { idbItem } from './idb';
import type { Connection } from './session';
import { core } from './vault';

/// Unlocking with the WireVault desktop app over native messaging (host
/// `com.wirecore.wirevault`, the app's own binary in a relay mode). The
/// permission `nativeMessaging` is optional and asked for when the user
/// pairs. Without the app, the permission or a pairing the popup shows the
/// password form only, as before.
///
/// Pairing and unlocking run in the background (`utils/vault.ts`, routes in
/// `entrypoints/background.ts`): the app's dialog takes the focus, which
/// closes the popup and would end a port opened there.
///
/// - Pairing (once per account): the extension's X25519 key pair, its
///   public key and the app's in `storage.local`, its private key in the
///   extension's IndexedDB (no content script opens it; `storage.local`
///   they can read). Both sides show the same six digits, the user confirms
///   in the app.
/// - Unlocking: a fresh nonce per request; the app answers with the account
///   key wrapped to this extension by its pairing key, bound to the server,
///   the account and that nonce. It opens only from the paired app and only
///   for this request: an answer replayed later does not.
/// - While unlocked through the app, the background keeps a port open and
///   locks when the app locks (`extension.lock`). If the port drops (the app
///   quits), the extension stays unlocked under its own auto-lock.

export const HOST = 'com.wirecore.wirevault';
const PERMISSION: Browser.permissions.Permissions = {
	permissions: ['nativeMessaging'],
};

type Account = Pick<Connection, 'server' | 'userId'>;
/// Both public keys, base64url.
export type Paired = { publicKey: string; desktopKey: string };
type Answer = { id: number; ok: boolean; error?: string } & Record<
	string,
	unknown
>;

const name = (account: Account) => `${account.server}|${account.userId}`;
const pairedItem = (account: Account) =>
	storage.defineItem<Paired | null>(`local:desktop:${name(account)}`, {
		fallback: null,
	});
const privateItem = (account: Account) =>
	idbItem<Uint8Array>(`desktop-key:${name(account)}`);

/// The pairing the background runs, for the popup to show (it may close
/// and open again meanwhile). `since`: when it began (ms).
export type PairState =
	| { phase: 'running'; since: number }
	| { phase: 'code'; code: string; since: number }
	| { phase: 'paired' }
	| { phase: 'failed'; error: string };
export const pairingState = storage.defineItem<PairState | null>(
	'session:desktopPairing',
	{ fallback: null }
);

/// What the app's dialog names this browser by.
export const browserLabel = () =>
	import.meta.env.FIREFOX
		? 'Firefox'
		: navigator.userAgent.includes('Edg/')
			? 'Edge'
			: 'Chrome';

/// Unlocked through the app: the background watches its lock.
export const viaDesktop = storage.defineItem<boolean>('session:viaDesktop', {
	fallback: false,
});

const toB64 = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');
const fromB64 = (text: string) =>
	Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
		c.charCodeAt(0)
	);
const random = () => crypto.getRandomValues(new Uint8Array(32));

export const paired = (account: Account) => pairedItem(account).getValue();

/// Asked from the click (Firefox wants the user action), before anything
/// else is awaited.
export const askPermission = () => browser.permissions.request(PERMISSION);

/// Requests on one port to the host, answered by id. A port that closes (no
/// host installed, the app not running or not working with the extension)
/// fails what waits with `DESKTOP_UNAVAILABLE`.
async function open() {
	if (!(await browser.permissions.contains(PERMISSION).catch(() => false)))
		throw new Error('DESKTOP_UNAVAILABLE');
	const port = browser.runtime.connectNative(HOST);
	const waiting = new Map<number, (answer: Answer | null) => void>();
	let closed = false;
	let next = 0;
	port.onMessage.addListener((message: Answer) => {
		waiting.get(message?.id)?.(message);
		waiting.delete(message?.id);
	});
	port.onDisconnect.addListener(() => {
		closed = true;
		for (const done of waiting.values()) done(null);
		waiting.clear();
	});
	return {
		port,
		async request(op: string, fields: Record<string, string> = {}) {
			if (closed) throw new Error('DESKTOP_UNAVAILABLE');
			const id = ++next;
			const answer = new Promise<Answer | null>((done) =>
				waiting.set(id, done)
			);
			port.postMessage({ v: 1, id, op, ...fields });
			const got = await answer;
			if (!got) throw new Error('DESKTOP_UNAVAILABLE');
			// locked, denied, not_found, unsupported, bad_request; a denied
			// pairing with the reason `busy` (another one open, or five
			// within a minute) is no refusal.
			if (!got.ok)
				throw new Error(
					got.error === 'denied' && got.reason === 'busy'
						? 'DESKTOP_BUSY'
						: `DESKTOP_${String(got.error).toUpperCase()}`
				);
			return got;
		},
	};
}

/// Whether the popup offers "Mit Desktop-App entsperren": paired, and the
/// app answers for this very account. Never an error.
export async function available(account: Account) {
	try {
		if (!(await paired(account))) return false;
		const host = await open();
		try {
			const hello = await host.request('hello', { client: 'extension' });
			return (
				hello.server === account.server &&
				hello.userId === account.userId
			);
		} finally {
			host.port.disconnect();
		}
	} catch {
		return false;
	}
}

/// Pairs with the app: `show` gets the code to compare while the app asks
/// the user. The app commits to its nonce first and reveals it only after
/// ours (`DESKTOP_FORGED` if it does not match). Resolves once confirmed
/// there; `DESKTOP_DENIED` if refused. Runs in the background: the app's
/// dialog takes the focus and closes the popup.
export async function pair(
	account: Account,
	label: string,
	show: (code: string) => unknown
) {
	const keys = await core<{ handle: number; publicKey: Uint8Array }>(
		'newKeyPair'
	);
	const secret = await core<Uint8Array>('exportKey', keys.handle);
	try {
		await core('releaseKey', keys.handle);
		const nonce = random();
		const host = await open();
		try {
			const offer = await host.request('extension.pair', {
				publicKey: toB64(keys.publicKey),
				label,
				server: account.server,
				userId: account.userId,
			});
			const desktopKey = String(offer.publicKey);
			const revealed = await host.request('extension.reveal', {
				nonce: toB64(nonce),
			});
			const theirs = fromB64(String(revealed.nonce));
			const digest = new Uint8Array(
				await crypto.subtle.digest('SHA-256', theirs)
			);
			const committed = fromB64(String(offer.commitment));
			if (committed.join() !== digest.join())
				throw new Error('DESKTOP_FORGED');
			await show(
				await core<string>(
					'pairingCode',
					keys.publicKey,
					fromB64(desktopKey),
					new Uint8Array([...nonce, ...theirs])
				)
			);
			await host.request('extension.paired');
			await privateItem(account).setValue(secret);
			await pairedItem(account).setValue({
				publicKey: toB64(keys.publicKey),
				desktopKey,
			});
		} finally {
			host.port.disconnect();
		}
	} finally {
		secret.fill(0);
	}
}

/// Forgets the pairing here (the app keeps its entry until it is removed
/// there).
export async function unpair(account: Account) {
	await pairedItem(account).removeValue();
	await privateItem(account).removeValue();
}

/// The account key from the app, for this account and this request only.
export async function keyFromDesktop(account: Account): Promise<Uint8Array> {
	const pairing = await paired(account);
	const secret = await privateItem(account).getValue();
	try {
		if (!pairing || !secret) throw new Error('DESKTOP_NOT_FOUND');
		const nonce = random();
		const host = await open();
		let envelope: string;
		try {
			const answer = await host.request('extension.unlock', {
				publicKey: pairing.publicKey,
				nonce: toB64(nonce),
				server: account.server,
				userId: account.userId,
			});
			envelope = String(answer.envelope);
		} finally {
			host.port.disconnect();
		}
		const own = await core<number>('importKey', secret);
		let opened: number;
		try {
			// DECRYPT_FAILED: not from the paired app, or not for this request.
			opened = await core<number>(
				'unwrapExtensionUnlock',
				own,
				envelope,
				fromB64(pairing.desktopKey),
				account.server,
				account.userId,
				nonce
			);
		} finally {
			await core('releaseKey', own);
		}
		try {
			return await core<Uint8Array>('exportKey', opened);
		} finally {
			await core('releaseKey', opened);
		}
	} finally {
		secret?.fill(0);
	}
}

/// Background: calls `lock` when the app locks or this account is no longer
/// the app's; the returned function stops watching.
export async function watchLock(account: Account, lock: () => void) {
	try {
		const host = await open();
		host.request('extension.lock', {
			server: account.server,
			userId: account.userId,
		})
			.then((answer) => answer.locked === true && lock())
			// The port dropped: stay unlocked (own auto-lock).
			.catch(() => {});
		return () => host.port.disconnect();
	} catch {
		return () => {};
	}
}
