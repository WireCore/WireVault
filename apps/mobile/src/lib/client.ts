import { createClient, type AuthClient } from '@wirevault/client';
import { apiFetch } from '@wirevault/client/lib/http';
import {
	useSessionStore,
	type Instance,
} from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { watch } from 'vue';
import { dictionaries, t, type TextKey } from '../i18n';
import { appStateSource } from './appState';
import { clearShared } from './attachments';
import { startBiometric } from './biometric';
import { checkCompat, readOnlyAware } from './compat';
import {
	accountOf,
	connection,
	expire,
	pendingOf,
	restore,
} from './connection';
import { startCredentials } from './credentials';
import { lockVault, startLocking } from './locking';
import { createNativeBackend } from './nativeCrypto';
import { offlineFetch, startOffline } from './offline';
import { startPasskeys } from './passkeys';
import { keyValueStore } from './storage';

/// The app has no cookie client: /api/auth refuses its bearer token
/// (PV-SVC). Every call answers as the server would, without a request (as
/// the desktop app's `authClient.ts`).
const refused = () =>
	Promise.resolve({ data: null, error: { code: 'PV-SVC', status: 403 } });
const anyPath: ProxyHandler<typeof refused> = {
	// Not a thenable: `await authClient` must not call it.
	get: (_, key) => (key === 'then' ? undefined : new Proxy(refused, anyPath)),
};
const authClient = new Proxy(refused, anyPath) as unknown as AuthClient;

/// The connected account's queue of offline edits (one per account).
export const pendingQueue = () =>
	pendingOf(accountOf() ?? { server: 'none', userId: 'none' });

/// Asks the connected server about itself: the "app too old" check
/// (M-Update). Unreachable: nothing changes.
export const checkServer = () =>
	apiFetch<Instance>('/api/v1/instance')
		.then((instance) => {
			checkCompat(instance);
			useSessionStore().instance = instance;
		})
		.catch(() => {});

let started: Promise<void> | undefined;

/// Once, before the first screen: the client with the Rust core, the local
/// database and the app's state, then the stored connection. Any 401: the
/// session ended, the vault locks and the app goes back to connecting.
export function startApp() {
	started ??= (async () => {
		createClient({
			baseUrl: '',
			auth: { kind: 'bearer', token: () => null },
			onUnauthenticated: () => {
				expire();
				void lockVault().catch(() => {});
			},
			authClient,
			translate: (key) =>
				key in dictionaries.de ? t(key as TextKey) : key,
			createCryptoBackend: createNativeBackend,
			keyValueStore,
			appState: appStateSource,
			// The offline copy (M-Offline), as the desktop app: unlocking and
			// reading work without the server, edits wait in the queue.
			fetch: offlineFetch,
			offlineUnlock: true,
			offlineEdits: true,
			pendingStore: readOnlyAware(pendingQueue),
		});
		startLocking();
		startOffline();
		// The passkey provider's questions (Android 14+).
		startPasskeys();
		// The iOS credential provider's hand-over (iOS only).
		startCredentials();
		// No decrypted attachment outlives a share, the app or the lock.
		clearShared();
		watch(
			() => useVaultStore().status,
			(status) => status !== 'unlocked' && clearShared()
		);
		await restore();
		await startBiometric();
		// The stores read the account from the session store; the app's
		// token cannot ask /api/auth, the connect told who it is.
		watch(
			() => [connection.userId, connection.name, connection.email],
			() => {
				useSessionStore().user = connection.userId
					? {
							id: connection.userId,
							email: connection.email ?? '',
							name: connection.name ?? undefined,
						}
					: null;
			},
			{ immediate: true }
		);
		// Before the first screen, so M-Update does not replace the unlock
		// screen while the user types; a slow server does not hold the start.
		if (connection.state === 'connected')
			await Promise.race([
				checkServer(),
				new Promise((done) => setTimeout(done, 3000)),
			]);
	})();
	return started;
}
