import { createClient, noAuth, type CryptoBackend } from '@wirevault/client';
import type { MatchMode } from '@wirevault/core-wasm';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { getMyKeys } from '@wirevault/client/lib/keysApi';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { touch } from './autoLock';
import {
	browserLabel,
	keyFromDesktop,
	pair,
	pairingState,
	viaDesktop,
} from './desktop';
import { i18n } from './i18n';
import { cachedFetch } from './offline';
import { connection, use, type Connection } from './session';
import { clearKey, loadKey, saveKey, watchKey } from './unlocked';

/// The vault in one context of the extension. The popup and the background
/// each run the client's stores on their own crypto backend (the popup's
/// worker, the background in-process) and open the vault from the unlocked
/// state in `storage.session`.

let backend: CryptoBackend | undefined;
let startBackend: () => CryptoBackend;
const call = <T>(type: string, ...args: unknown[]) =>
	(backend ??= startBackend())<T>({ type, args });
/// A request to this context's crypto backend (utils/desktop.ts).
export const core = call;

/// Sets up the client of this context; `use` (utils/session.ts) points it
/// at the connected server before each start.
export function startClient(createBackend: () => CryptoBackend) {
	startBackend = createBackend;
	createClient({
		baseUrl: '',
		auth: { kind: 'bearer', token: () => null },
		// The session ended: nothing more opens with it.
		onUnauthenticated: () => void clearKey(),
		// /api/v1 only: /api/auth refuses bearer tokens (PV-SVC).
		authClient: noAuth,
		translate: (key) => i18n.global.t(key),
		// The extension locks by itself (alarms, idle), not the page.
		autoLock: false,
		createCryptoBackend: () => (backend ??= startBackend()),
		fetch: cachedFetch,
	});
	// A lock in any context (popup, alarm, idle, disconnect) locks here too.
	watchKey((unlocked) => {
		if (!unlocked) void useVaultStore().lock();
	});
}

// The account the session belongs to; the stores read the user id.
function signedIn(current: Connection) {
	use(current);
	useSessionStore().user = { id: current.userId, email: '' };
}

let opening: Promise<boolean> | undefined;

/// Opens the vault here from the unlocked state, if there is one (after the
/// popup opened again or the browser restarted the service worker); true
/// if it is open.
export function restore(): Promise<boolean> {
	if (useVaultStore().status === 'unlocked') return Promise.resolve(true);
	return (opening ??= openUnlocked().finally(() => (opening = undefined)));
}

async function openUnlocked() {
	const [current, key] = await Promise.all([
		connection.getValue(),
		loadKey(),
	]);
	if (!current || !key) return false;
	signedIn(current);
	const keys = await getMyKeys();
	if (!keys) throw new Error('K-NF');
	// The backend holds its own copy (WASM memory, or the worker's clone).
	const handle = await call<number>('importKey', key).finally(() =>
		key.fill(0)
	);
	try {
		// KEY_MISMATCH: the account key changed meanwhile (recovery,
		// rotation): unlock again.
		await useVaultStore().adopt(handle, keys);
	} catch (error) {
		await clearKey();
		throw error;
	}
	// Locked while opening.
	if (!(await loadKey())) {
		await useVaultStore().lock();
		return false;
	}
	return true;
}

/// Popup: opens the vault with the master password (Argon2id in the popup's
/// worker) and hands the account key to the other contexts through
/// `storage.session`. DECRYPT_FAILED: a wrong password.
export async function unlock(masterPassword: string) {
	const current = await connection.getValue();
	if (!current) throw new Error('A-NA');
	signedIn(current);
	const keys = await getMyKeys();
	const wrap = keys?.wraps.find((w) => w.type === 'password');
	if (!keys || !wrap) throw new Error('K-NF');
	const handle = await cryptoApi.unlockAccount(
		current.userId,
		keys.keyId,
		'password',
		masterPassword,
		wrap,
		keys.publicKey
	);
	try {
		const key = await call<Uint8Array>('exportKey', handle);
		await saveKey(key);
		key.fill(0);
		await useVaultStore().adopt(handle, keys);
	} catch (error) {
		void Promise.resolve(cryptoApi.releaseKey(handle)).catch(() => {});
		await clearKey();
		throw error;
	}
	await touch();
}

let pairing = false;

/// Whether a pairing runs in this background: a second start is refused
/// (DESKTOP_BUSY) and leaves the running one's code as it is.
export const pairingWithDesktop = () => pairing;

/// Background (asked by the popup): pairs with the desktop app to the end,
/// also when the popup closed meanwhile; the popup follows `pairingState`.
/// One at a time: a call while one runs does nothing.
export async function pairWithDesktop() {
	if (pairing) return;
	pairing = true;
	try {
		await pairNow();
	} finally {
		pairing = false;
	}
}

async function pairNow() {
	const since = Date.now();
	await pairingState.setValue({ phase: 'running', since });
	try {
		const current = await connection.getValue();
		if (!current) throw new Error('DESKTOP_UNAVAILABLE');
		await pair(current, browserLabel(), (code) =>
			pairingState.setValue({ phase: 'code', code, since })
		);
		await pairingState.setValue({ phase: 'paired' });
	} catch (error) {
		await pairingState.setValue({
			phase: 'failed',
			error: (error as Error).message,
		});
	}
}

/// Background (asked by the popup): opens the vault with the account key
/// the desktop app hands over (utils/desktop.ts), proves it for this
/// session like `unlock`, and hands it to the other contexts, also when the
/// popup closed meanwhile. DESKTOP_*: the app refused or is not there.
export async function unlockWithDesktop() {
	const current = await connection.getValue();
	if (!current) throw new Error('A-NA');
	signedIn(current);
	const key = await keyFromDesktop(current);
	try {
		await useVaultStore().unlockWithKey(key);
		// Before the key: the background starts watching the app's lock.
		await viaDesktop.setValue(true);
		await saveKey(key);
	} catch (error) {
		await viaDesktop.removeValue();
		await clearKey();
		throw error;
	} finally {
		key.fill(0);
	}
	await touch();
}

/// Whether an item's URL field `value` fits the page (core matching with
/// the Public Suffix List).
export const urlMatches = (value: string, mode: MatchMode, page: string) =>
	call<boolean>('urlMatches', value, mode, page);

/// Whether an https entry (or one without a scheme) is offered on an http
/// page: filling it then asks first.
export const isHttpDowngrade = (value: string, page: string) =>
	call<boolean>('isHttpDowngrade', value, page);

/// Locks every context of the extension.
export const lock = clearKey;

let loading: Promise<void> | undefined;

/// Background: opens the vault if it is unlocked, with its items loaded once
/// (the sync alarm keeps them current). False while locked.
export async function opened() {
	if (!(await restore())) return false;
	const items = useItemsStore();
	if (!items.vaults.length)
		await (loading ??= items.load().finally(() => (loading = undefined)));
	return true;
}

/// Opens the vault if it is unlocked and syncs: key creation, key requests
/// and rotations follow the sync, as in the web app. False while locked.
export async function sync() {
	if (!(await restore())) return false;
	await useItemsStore().load();
	return true;
}
