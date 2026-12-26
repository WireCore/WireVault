import { kvItem } from '@wirevault/client';
import { errorCode } from '@wirevault/client/lib/errors';
import { setTransport } from '@wirevault/client/lib/http';
import { unreachable } from '@wirevault/client/lib/offlineCache';
import type { PendingEntry } from '@wirevault/client/lib/pendingQueue';
import {
	exchangeDesktopCode,
	revokeSession,
} from '@wirevault/client/lib/sessionApi';
import type { Instance } from '@wirevault/client/stores/session';
import { getRandomValues } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { reactive } from 'vue';
import { dropDraft } from './editing';
import { createNativeBackend } from './nativeCrypto';
import { DEVICE_SETTINGS, wipeLocal } from './storage';

/// The app's connection to one WireVault server, like the desktop app's
/// (apps/desktop/src/session.ts): the token lives in the system's key store
/// (expo-secure-store) and in memory; the local database keeps only which
/// server and account it was.

export type Account = { server: string; userId: string };
type Saved = Account & { sessionId: string; name?: string; email?: string };

/// An account's queue of offline edits (`createClient({ pendingStore })`).
export const pendingOf = (account: Account) =>
	kvItem<PendingEntry[]>(`pending ${account.server} ${account.userId}`);
// A browser connect in progress: kept in the key store, so a redirect that
// starts the app anew (Android ended it while the browser was open) can
// still finish it.
type Pending = { server: string; state: string; verifier: string; at: number };

/// Why connecting failed; the connect screen says it.
export type ConnectError =
	'address' | 'unreachable' | 'server' | 'timeout' | 'failed' | 'browser';

const SAVED = 'wirevault:connection';
const TOKEN = 'wirevault.token';
const PENDING = 'wirevault.connect';
// Longer than anyone signs in; the server's code itself lives 60 seconds.
const PENDING_MS = 15 * 60_000;

const initial = () => ({
	state: 'disconnected' as 'disconnected' | 'connected' | 'expired',
	// The last server, also while disconnected: the connect screen offers it.
	server: null as string | null,
	userId: null as string | null,
	sessionId: null as string | null,
	name: null as string | null,
	email: null as string | null,
});

export const connection = reactive(initial());
let token: string | null = null;

/// API calls go to `server` with the session's token.
const use = (server: string) =>
	setTransport(server, { kind: 'bearer', token: () => token });

export const accountOf = (): Account | null =>
	connection.server && connection.userId
		? { server: connection.server, userId: connection.userId }
		: null;

function load(): Saved | null {
	try {
		return JSON.parse(
			localStorage.getItem(SAVED) ?? 'null'
		) as Saved | null;
	} catch {
		return null;
	}
}

/// On start: the stored account and its token. Without the token (the key
/// store lost it) the session counts as ended: connecting the same account
/// again keeps its local data.
export async function restore() {
	const saved = load();
	if (!saved) return;
	Object.assign(connection, { ...initial(), ...saved });
	token = await SecureStore.getItemAsync(TOKEN).catch(() => null);
	if (!token) {
		connection.state = 'expired';
		return;
	}
	use(saved.server);
	connection.state = 'connected';
}

const isPrivate = (host: string) =>
	host === 'localhost' ||
	host === '[::1]' ||
	host.endsWith('.local') ||
	/^127\./.test(host) ||
	/^10\./.test(host) ||
	/^192\.168\./.test(host) ||
	/^169\.254\./.test(host) ||
	/^172\.(1[6-9]|2\d|3[01])\./.test(host);

/// The server's origin from what the user typed or scanned: https, or http
/// only to this device or a private network (as the desktop app); null for
/// anything else.
export function serverOrigin(input: string): string | null {
	const text = input.trim();
	let url: URL;
	try {
		url = new URL(text.includes('://') ? text : `https://${text}`);
	} catch {
		return null;
	}
	if (url.username || url.password || !url.hostname) return null;
	if (url.protocol === 'https:') return url.origin;
	if (url.protocol === 'http:' && isPrivate(url.hostname)) return url.origin;
	return null;
}

/// The server's self-description, or `unreachable`: nothing answers, or
/// something that is no WireVault.
export async function describeServer(server: string): Promise<Instance> {
	try {
		const response = await fetch(`${server}/api/v1/instance`);
		const body = (await response.json()) as Partial<Instance>;
		if (response.ok && typeof body.registration === 'string')
			return body as Instance;
	} catch {
		// No answer, or no JSON.
	}
	throw new Error('unreachable');
}

const b64url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');

// SHA-256 in the Rust core: no JS crypto.
const sha256 = (data: Uint8Array) =>
	createNativeBackend()<Uint8Array>({ type: 'sha256', args: [data] });

/// The web app's page that asks for the one-time code, with a new state and
/// PKCE challenge (S256); the verifier waits in the key store.
export async function startConnect(server: string) {
	const verifier = b64url(getRandomValues(new Uint8Array(32)));
	const state = b64url(getRandomValues(new Uint8Array(32)));
	const challenge = b64url(await sha256(new TextEncoder().encode(verifier)));
	const pending: Pending = { server, state, verifier, at: Date.now() };
	await SecureStore.setItemAsync(PENDING, JSON.stringify(pending));
	return `${server}/connect-mobile?${new URLSearchParams({ challenge, state })}`;
}

let finishing: { state: string; done: Promise<void> } | null = null;

/// The redirect `wirevault://connect?code&state`: checks the state, trades
/// the code with the verifier for the app's own session and stores its
/// token. The browser's result and the deep link may both bring it: the
/// second call gets the first one's promise. Rejects with a `ConnectError`.
export function finishConnect(code: string, state: string): Promise<void> {
	if (finishing?.state === state) return finishing.done;
	const done = exchange(code, state);
	finishing = { state, done };
	return done;
}

async function exchange(code: string, state: string) {
	const raw = await SecureStore.getItemAsync(PENDING).catch(() => null);
	const pending = raw ? (JSON.parse(raw) as Pending) : null;
	// A redirect this app did not start (or one used already) is refused.
	if (!pending || pending.state !== state) throw new Error('failed');
	await SecureStore.deleteItemAsync(PENDING).catch(() => {});
	if (Date.now() - pending.at > PENDING_MS) throw new Error('timeout');
	const { server } = pending;
	// The current account's session, back in place if nothing replaces it.
	const previous = { token, server: connection.server };
	const restorePrevious = () => {
		token = previous.token;
		if (previous.server) use(previous.server);
	};
	token = null;
	use(server);
	let created: Awaited<ReturnType<typeof exchangeDesktopCode>>;
	try {
		created = await exchangeDesktopCode(code, pending.verifier);
	} catch (error) {
		restorePrevious();
		if (errorCode(error) === 'DC-CODE')
			throw new Error('timeout', { cause: error });
		throw new Error(unreachable(error) ? 'unreachable' : 'failed', {
			cause: error,
		});
	}
	const saved: Saved = {
		server,
		userId: created.userId,
		sessionId: created.sessionId,
		name: created.name,
		email: created.email,
	};
	const old = load();
	const other =
		old && (old.server !== server || old.userId !== created.userId)
			? old
			: null;
	// Another account while the old one still has changes waiting: nothing
	// goes before the user decides (the M-Trennen sheet, `resolveSwitch`).
	const waiting = other ? ((await pendingOf(other).getValue()) ?? []) : [];
	if (other && waiting.length) {
		held = { saved, token: created.token, old: other, restorePrevious };
		connecting.switching = waiting;
		return;
	}
	await adopt(saved, created.token, other);
}

// A new account's session while the user decides about the old one's
// waiting changes.
let held: {
	saved: Saved;
	token: string;
	old: Saved;
	restorePrevious: () => void;
} | null = null;

async function adopt(saved: Saved, next: string, old: Saved | null) {
	token = next;
	await SecureStore.setItemAsync(TOKEN, next);
	// The record names the new account together with its token, before
	// anything asks: a restart in between never pairs the old account's local
	// data with the new token.
	localStorage.setItem(SAVED, JSON.stringify(saved));
	Object.assign(connection, { ...initial(), ...saved, state: 'connected' });
	// Another account: the old one's local data goes (one account per app).
	if (old) await forget(old);
}

/// The answer on the M-Trennen sheet after another account connected:
/// `discard` drops the old account's waiting changes and takes the new
/// account; otherwise the new session ends at the server and the app stays
/// with the old account (its session still ended: it connects again).
export async function resolveSwitch(discard: boolean) {
	const decision = held;
	held = null;
	connecting.switching = null;
	if (!decision) return;
	if (discard) {
		await adopt(decision.saved, decision.token, decision.old);
		return;
	}
	token = decision.token;
	use(decision.saved.server);
	await withTimeout(revokeSession(decision.saved.sessionId)).catch(() => {});
	decision.restorePrevious();
}

/// A server that does not answer must not hold the app: 10 seconds.
const withTimeout = <T>(work: Promise<T>) =>
	Promise.race([
		work,
		new Promise<never>((_, fail) =>
			setTimeout(() => fail(new Error('timeout')), 10_000)
		),
	]);

/// The connect screen's state of a redirect being finished, whichever way
/// it came (the browser's result, or the deep link after a restart).
export const connecting = reactive({
	busy: false,
	error: null as ConnectError | null,
	// The server address from the QR code (scan.tsx), in memory only.
	scanned: null as string | null,
	// Another account connected while the old one has these changes waiting.
	switching: null as PendingEntry[] | null,
});

/// Finishes the connect a redirect URL (`wirevault://connect?code&state`)
/// brings; a URL without both does nothing.
export async function completeConnect(url: string) {
	const params = new URL(url).searchParams;
	const [code, state] = [params.get('code'), params.get('state')];
	if (!code || !state) return;
	Object.assign(connecting, { busy: true, error: null });
	try {
		await finishConnect(code, state);
	} catch (error) {
		connecting.error = connectError(error);
	} finally {
		connecting.busy = false;
	}
}

/// Any 401: the session ended at the server. The token is useless; the
/// account's local data stays for the next connect of the same account.
export function expire() {
	if (connection.state !== 'connected') return;
	token = null;
	connection.state = 'expired';
	void SecureStore.deleteItemAsync(TOKEN).catch(() => {});
}

// What else belongs to an account (the biometric unlock): registered by
// those modules, run when the account goes.
type Cleanup = (account: Account) => Promise<unknown>;
const cleanups = new Set<Cleanup>();
export const onAccountGone = (cleanup: Cleanup) => void cleanups.add(cleanup);

// Everything local of `account` (also an editor's draft kept after a 401);
// the device's own settings (auto-lock) and the connection record stay.
async function forget(account: Account) {
	dropDraft();
	await Promise.all(
		[...cleanups].map((cleanup) => cleanup(account).catch(() => {}))
	);
	wipeLocal([SAVED, ...DEVICE_SETTINGS]);
}

/// Ends the session at the server and deletes the token and everything
/// local. The caller has asked about waiting changes and locked.
export async function disconnect() {
	const saved = load();
	if (saved && token) {
		// Already ended or unreachable: forget it locally all the same.
		await withTimeout(revokeSession(saved.sessionId)).catch(() => {});
	}
	token = null;
	await SecureStore.deleteItemAsync(TOKEN).catch(() => {});
	await SecureStore.deleteItemAsync(PENDING).catch(() => {});
	if (saved) await forget(saved);
	localStorage.removeItem(SAVED);
	Object.assign(connection, { ...initial(), server: connection.server });
}

const ERRORS = new Set<string>([
	'address',
	'unreachable',
	'server',
	'timeout',
	'browser',
]);

/// Which `ConnectError` a failure is.
export const connectError = (error: unknown): ConnectError => {
	const message = (error as Error | undefined)?.message ?? '';
	return ERRORS.has(message) ? (message as ConnectError) : 'failed';
};

/// Tests only: a fresh start.
export function resetForTests() {
	Object.assign(connection, initial());
	token = null;
	finishing = null;
	held = null;
	cleanups.clear();
	Object.assign(connecting, {
		busy: false,
		error: null,
		scanned: null,
		switching: null,
	});
}
