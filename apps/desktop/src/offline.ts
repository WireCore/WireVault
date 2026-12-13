import { ref } from 'vue';
import { idbItem } from '@wirevault/client/lib/idb';
import {
	createOfflineCache,
	type Kept,
	type KeptStore,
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
	const onOffline = (value: boolean) => (offline.value = value);
	// The account is bound when the call starts: an answer arriving after
	// another account connected must not land in or clear that one's copy.
	return (input, init) =>
		createOfflineCache(current() ?? NONE, { send, onOffline }).cachedFetch(
			input,
			init
		);
}

// Not connected: nothing is kept.
const NONE: KeptStore = {
	getValue: async () => null,
	setValue: async () => {},
	removeValue: async () => {},
};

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
