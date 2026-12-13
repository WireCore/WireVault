import { ref } from 'vue';
import { idbItem } from '@wirevault/client/lib/idb';
import {
	GATEWAY,
	createOfflineCache,
	unreachable,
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

/// The server did not answer the last request: reads come from the copy,
/// writes wait in the queue, and the app shows "Offline". The next answer
/// ends it (and sends the queue).
export const offline = ref(false);

// Writes that change what the sync returns.
const WRITES = /^\/api\/v1\/(items|vaults|folders)\b/;
let refresh: ReturnType<typeof setTimeout> | undefined;

/// `fetch` for every API call: through the account's copy to `send`.
export function offlineFetch(send: typeof fetch): typeof fetch {
	onDisconnect('Offline-Kopie', (account) => {
		offline.value = false;
		return copyOf(account).removeValue();
	});
	const reach: typeof fetch = async (input, init) => {
		try {
			const response = await send(input, init);
			offline.value = GATEWAY.includes(response.status);
			return response;
		} catch (error) {
			if (unreachable(error)) offline.value = true;
			throw error;
		}
	};
	// The account is bound when the call starts: an answer arriving after
	// another account connected must not land in or clear that one's copy.
	return async (input, init) => {
		const { cachedFetch } = createOfflineCache(current() ?? NONE, {
			send: reach,
		});
		const response = await cachedFetch(input, init);
		const url = new URL(input instanceof Request ? input.url : input);
		// After a write the copy's sync is fetched again (once for a burst),
		// so offline the vault shows the change.
		if (
			(init?.method ?? 'GET') !== 'GET' &&
			response.ok &&
			WRITES.test(url.pathname)
		) {
			clearTimeout(refresh);
			refresh = setTimeout(
				() =>
					void cachedFetch(new URL(SYNC, url), {
						headers: init?.headers,
						cache: 'no-store',
					}).catch(() => {}),
				REFRESH_MS
			);
		}
		return response;
	};
}

const SYNC = '/api/v1/sync';
const REFRESH_MS = 500;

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
