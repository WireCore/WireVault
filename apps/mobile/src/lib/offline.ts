import { kvItem } from '@wirevault/client';
import {
	GATEWAY,
	createOfflineCache,
	unreachable,
	type Kept,
	type KeptStore,
} from '@wirevault/client/lib/offlineCache';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { AppState } from 'react-native';
import { reactive, watch } from 'vue';
import { appStateSource } from './appState';
import { compat } from './compat';
import { accountOf, type Account } from './connection';
import { loadVault } from './vaultData';

/// The offline copy (`createOfflineCache`) in the app's database, one per
/// account, as the desktop app's (apps/desktop/src/offline.ts): offline the
/// vault unlocks and reads from it, and edits wait in the queue (M-Offline).
/// Disconnecting or another account wipes it with the rest (`wipeLocal`).

const copyOf = (account: Account) =>
	kvItem<Kept>(`cache ${account.server} ${account.userId}`);

// Not connected: nothing is kept.
const NONE: KeptStore = {
	getValue: async () => null,
	setValue: async () => {},
	removeValue: async () => {},
};

// When the server last answered the sync ("Stand 09:12 Uhr"); goes with the
// account's local data.
const SYNCED = 'wirevault.syncedAt';

/// The server did not answer the last request: reads come from the copy,
/// writes wait in the queue. The next answer ends it and sends the queue.
export const offline = reactive({
	on: false,
	syncedAt: 0,
});

const SYNC = '/api/v1/sync';
// Writes that change what the sync returns.
const WRITES = /^\/api\/v1\/(items|vaults|folders)\b/;
const REFRESH_MS = 500;
let refresh: ReturnType<typeof setTimeout> | undefined;

const pathOf = (input: RequestInfo | URL) =>
	new URL(input instanceof Request ? input.url : input).pathname;

// A server that has not begun to answer by then counts as not reachable.
const TIMEOUT_MS = 30_000;

/// The network. Expo's `fetch` (the global one) fails with its own error
/// where the browser's throws a `TypeError`; the client and the copy treat
/// only that as offline (as the desktop app's `typeErrors`). No answer
/// within `TIMEOUT_MS` is offline too ("Der Server ist gerade nicht
/// erreichbar."), but only for a request without a body or with a text
/// (JSON) one: an upload (a Blob, a stream, form data, bytes) may take
/// longer on a slow line. The caller's own abort stays an abort and still
/// stops the answer's body after the headers.
const send: typeof fetch = async (input, init) => {
	const own = init?.signal;
	const timer = new AbortController();
	const follow = () => timer.abort(own?.reason);
	if (own?.aborted) follow();
	own?.addEventListener('abort', follow);
	const timed = init?.body == null || typeof init.body === 'string';
	const stop = timed
		? setTimeout(() => timer.abort(), TIMEOUT_MS)
		: undefined;
	try {
		return await fetch(input, { ...init, signal: timer.signal });
	} catch (error) {
		own?.removeEventListener('abort', follow);
		if (own?.aborted) throw error;
		if (timer.signal.aborted)
			throw new TypeError('no answer within 30 s', { cause: error });
		if ((error as Error).name === 'AbortError') throw error;
		throw new TypeError((error as Error).message, { cause: error });
	} finally {
		clearTimeout(stop);
	}
};

const reach: typeof fetch = async (input, init) => {
	try {
		const response = await send(input, init);
		offline.on = GATEWAY.includes(response.status);
		if (
			response.ok &&
			(init?.method ?? 'GET') === 'GET' &&
			pathOf(input) === SYNC
		) {
			offline.syncedAt = Date.now();
			localStorage.setItem(SYNCED, String(offline.syncedAt));
		}
		return response;
	} catch (error) {
		if (unreachable(error)) offline.on = true;
		throw error;
	}
};

/// `fetch` for every API call (`createClient({ fetch })`). The account is
/// bound when the call starts: an answer after another account connected
/// must not land in that one's copy.
export const offlineFetch: typeof fetch = async (input, init) => {
	const account = accountOf();
	const { cachedFetch } = createOfflineCache(
		account ? copyOf(account) : NONE,
		{ send: reach }
	);
	const response = await cachedFetch(input, init);
	// After a write the copy's sync is fetched again (once for a burst), so
	// offline the vault shows the change.
	if (
		(init?.method ?? 'GET') !== 'GET' &&
		response.ok &&
		WRITES.test(pathOf(input))
	) {
		clearTimeout(refresh);
		const url = new URL(
			SYNC,
			String(input instanceof Request ? input.url : input)
		);
		refresh = setTimeout(
			() =>
				void cachedFetch(url, {
					headers: init?.headers,
					cache: 'no-store',
				}).catch(() => {}),
			REFRESH_MS
		);
	}
	return response;
};

// While offline and in front, the server is asked again this often.
const RETRY_MS = 30_000;

const open = () => useVaultStore().status === 'unlocked';

/// At start: back online, what waits goes out (as the desktop app); while
/// offline the vault loads again every 30 s and on the way back to the
/// front, which notices the server. Never while the app only reads
/// (M-Update): the queue waits for the update.
export function startOffline() {
	offline.syncedAt = Number(localStorage.getItem(SYNCED)) || 0;
	watch(
		() => offline.on,
		(now, before) => {
			if (before && !now && open() && !compat.readOnly)
				void useItemsStore().flushPending();
		}
	);
	const retry = () => {
		if (offline.on && open()) void loadVault();
	};
	setInterval(() => {
		if (AppState.currentState === 'active') retry();
	}, RETRY_MS);
	appStateSource.onState((state) => {
		if (state === 'active') retry();
	});
}
