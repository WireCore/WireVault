import { setCryptoBackend, type CryptoBackend } from './crypto/cryptoApi';
import { setTranslate } from './i18n';
import { setAuthClient, type AuthClient } from './lib/authClient';
import {
	setAppStateSource,
	setPageAutoLock,
	type AppStateSource,
} from './lib/autoLock';
import {
	setFetch,
	setTransport,
	setTwoFactorRequiredHandler,
	setUnauthenticatedHandler,
	type ClientAuth,
} from './lib/http';
import { setOfflineUnlock } from './lib/offlineCache';
import { setKeyValueStore, type KeyValueStore } from './lib/storage';
import { setPendingStore, type PendingStore } from './lib/pendingQueue';

export type {
	AppStateSource,
	AuthClient,
	ClientAuth,
	CryptoBackend,
	KeyValueStore,
	PendingStore,
};
export { keyValueKeys, kvItem } from './lib/storage';
export { noAuth } from './lib/noAuth';

/// What the host app (web app, extension) gives the client at startup.
export type ClientConfig = {
	// The server's origin without a trailing slash; '' for the same origin.
	baseUrl: string;
	auth: ClientAuth;
	// Any 401: the host resets the session and signs in again.
	onUnauthenticated: () => void;
	// Any 403 A-2FA: the host leads the user to the 2FA setup.
	onTwoFactorRequired?: () => void;
	authClient: AuthClient;
	// The host's translation of the texts the stores write themselves.
	translate: (key: string) => string;
	// Starts the crypto backend, on the first crypto call.
	createCryptoBackend: () => CryptoBackend;
	// Starts a disposable worker for the import and export files.
	createImportWorker?: () => Worker;
	// Takes every API call instead of the global `fetch` (the offline copy,
	// `lib/offlineCache.ts`).
	fetch?: typeof fetch;
	// The desktop app: unlocking works with the offline copy's keys while the
	// server is unreachable.
	offlineUnlock?: boolean;
	// The desktop app: item writes made while the server is unreachable wait
	// in `pendingStore` (the connected account's queue) and go out later
	// (`lib/pendingQueue.ts`).
	offlineEdits?: boolean;
	pendingStore?: () => PendingStore;
	// Unlocking starts the page's idle timer (default). The desktop app
	// turns it off: Rust locks there.
	autoLock?: boolean;
	// The mobile app: where `kvItem` keeps values (default: IndexedDB).
	keyValueStore?: KeyValueStore;
	// The mobile app: idle timer input without a DOM (`lib/autoLock.ts`).
	appState?: AppStateSource;
};

/// Configures the client once, before the stores are used.
export function createClient(config: ClientConfig) {
	setTransport(config.baseUrl, config.auth);
	setFetch(config.fetch);
	setOfflineUnlock(!!config.offlineUnlock);
	setPendingStore((config.offlineEdits && config.pendingStore) || null);
	setPageAutoLock(config.autoLock ?? true);
	setKeyValueStore(config.keyValueStore ?? null);
	setAppStateSource(config.appState ?? null);
	setUnauthenticatedHandler(config.onUnauthenticated);
	if (config.onTwoFactorRequired)
		setTwoFactorRequiredHandler(config.onTwoFactorRequired);
	setAuthClient(config.authClient);
	setTranslate(config.translate);
	setCryptoBackend(config.createCryptoBackend, config.createImportWorker);
}
