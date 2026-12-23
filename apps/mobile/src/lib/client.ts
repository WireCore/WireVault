import { createClient, kvItem, type AuthClient } from '@wirevault/client';
import { apiFetch } from '@wirevault/client/lib/http';
import type { PendingEntry } from '@wirevault/client/lib/pendingQueue';
import {
	useSessionStore,
	type Instance,
} from '@wirevault/client/stores/session';
import { watch } from 'vue';
import { dictionaries, t, type TextKey } from '../i18n';
import { appStateSource } from './appState';
import { startBiometric } from './biometric';
import { checkCompat } from './compat';
import { accountOf, connection, expire, restore } from './connection';
import { lockVault, startLocking } from './locking';
import { createNativeBackend } from './nativeCrypto';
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
export const pendingQueue = () => {
	const account = accountOf();
	return kvItem<PendingEntry[]>(
		account ? `pending ${account.server} ${account.userId}` : 'pending none'
	);
};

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
			offlineEdits: true,
			pendingStore: pendingQueue,
		});
		startLocking();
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
