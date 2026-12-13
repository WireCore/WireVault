import { createClient, type ClientConfig } from '@wirevault/client';
import { authClient } from './authClient';
import { lockVault } from './host';
import { i18n } from './i18n';
import { pendingQueue } from './pending';
import { expire } from './session';

/// Server and token come from connecting (`session.ts`, which sets the
/// transport). Any 401: the session ended, so the vault locks and the app
/// goes back to connecting.
export function startClient(
	host: Pick<
		ClientConfig,
		'fetch' | 'createCryptoBackend' | 'createImportWorker'
	>
) {
	createClient({
		baseUrl: '',
		auth: { kind: 'bearer', token: () => null },
		onUnauthenticated: () => {
			expire();
			void lockVault();
		},
		authClient,
		translate: (key) => i18n.global.t(key),
		offlineUnlock: true,
		offlineEdits: true,
		// One timer: Rust decides when to lock (`autoLock.ts`).
		autoLock: false,
		pendingStore: pendingQueue(),
		...host,
	});
}
