import { ref } from 'vue';
import { idbItem } from '@wirevault/client/lib/idb';
import {
	createOfflineCache,
	type Kept,
} from '@wirevault/client/lib/offlineCache';
import { onDisconnect, session, type Account } from './session';

/// The offline copy (`createOfflineCache`) in the WebView's IndexedDB, one
/// per `{ server, userId }`: another account never reads it.

const copyOf = (account: Account) =>
	idbItem<Kept>(`cache ${account.server} ${account.userId}`);

// The connected account's copy; none before connecting.
const current = () =>
	session.server && session.userId
		? copyOf({ server: session.server, userId: session.userId })
		: null;

/// Reads come from the copy: the app shows "Offline".
export const offline = ref(false);

/// `fetch` for every API call: through the account's copy to `send`.
export function offlineFetch(send: typeof fetch): typeof fetch {
	onDisconnect('Offline-Kopie', (account) => {
		offline.value = false;
		return copyOf(account).removeValue();
	});
	return createOfflineCache(
		{
			getValue: async () => (await current()?.getValue()) ?? null,
			setValue: async (value) => current()?.setValue(value),
			removeValue: async () => current()?.removeValue(),
		},
		{ send, onOffline: (value) => (offline.value = value) }
	).cachedFetch;
}

// The capability's refusal (an address outside the connected server).
const SCOPE = 'url not allowed on the configured scope';

/// The HTTP plugin rejects with a plain string where the browser's `fetch`
/// throws a `TypeError`; the client and the copy treat that as offline
/// (docs/spikes/desktop.md).
export const typeErrors =
	(send: typeof fetch): typeof fetch =>
	async (input, init) => {
		try {
			return await send(input, init);
		} catch (error) {
			if (typeof error === 'string' && !error.startsWith(SCOPE))
				throw new TypeError(error, { cause: error });
			throw error;
		}
	};
