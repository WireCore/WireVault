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
import { perf } from './perf';
import { loadVault } from './vaultData';

/// The offline copy (`createOfflineCache`) in the app's database, one per
/// account, as the desktop app's (apps/desktop/src/offline.ts): offline the
/// vault unlocks and reads from it, and edits wait in the queue (M-Offline).
/// Disconnecting or another account wipes it with the rest (`wipeLocal`).

const copyOf = (account: Account): KeptStore => {
	const copy = kvItem<Kept>(`cache ${account.server} ${account.userId}`);
	if (!perf.on) return copy;
	return {
		...copy,
		setValue: (value) =>
			perf.span('copy-write', () => copy.setValue(value)),
	};
};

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

// What reads an answer's body as a whole.
const READS = ['arrayBuffer', 'blob', 'bytes', 'formData', 'json', 'text'];

/// Calls `done` once the answer is over: its body read to the end (by one of
/// `READS` or through `body`), failed or cancelled, at once without a body.
/// An answer nobody reads keeps it until it is collected.
function whenRead(response: Response, done: () => void): Response {
	const source = (): ReadableStream<Uint8Array> | null =>
		Reflect.get(
			Object.getPrototypeOf(response) as object,
			'body',
			response
		) as ReadableStream<Uint8Array> | null;
	if (!source()) {
		done();
		return response;
	}
	for (const name of READS) {
		const read = Reflect.get(response, name) as unknown;
		if (typeof read === 'function')
			Object.defineProperty(response, name, {
				configurable: true,
				value: () =>
					(read as () => Promise<unknown>)
						.call(response)
						.finally(done),
			});
	}
	// The stream behind `body` is taken on first use, not before: expo's
	// `clone()` replaces it, and its `text()` takes a reader of `body`.
	const follow = (from: ReadableStream<Uint8Array>) => {
		let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
		return new ReadableStream<Uint8Array>(
			{
				async pull(controller) {
					reader ??= from.getReader();
					try {
						const { done: end, value } = await reader.read();
						if (!end) return controller.enqueue(value);
						controller.close();
					} catch (error) {
						controller.error(error);
					}
					done();
				},
				async cancel(reason) {
					done();
					await (reader ?? from).cancel(reason);
				},
			},
			{ highWaterMark: 0 }
		);
	};
	let body: ReadableStream<Uint8Array> | undefined;
	Object.defineProperty(response, 'body', {
		configurable: true,
		get: () => (body ??= follow(source()!)),
	});
	return response;
}

// A Request's own body: `body` in the standard, `_bodyInit` in React
// Native's whatwg-fetch (where expo/fetch reads it too).
const requestBody = (input: RequestInfo | URL) =>
	input instanceof Request &&
	Boolean(input.body ?? (input as { _bodyInit?: unknown })._bodyInit);

/// The network. Expo's `fetch` (the global one) fails with its own error
/// where the browser's throws a `TypeError`; the client and the copy treat
/// only that as offline (as the desktop app's `typeErrors`). No answer
/// within `TIMEOUT_MS` is offline too ("Der Server ist gerade nicht
/// erreichbar."), but only for a request without a body or with a text
/// (JSON) one: an upload (a Blob, a stream, form data, bytes, or any body
/// a `Request` brings) may take longer on a slow line. The caller's own
/// abort stays an abort and still stops the answer's body after the
/// headers, until the body is read.
const send: typeof fetch = async (input, init) => {
	const own =
		init?.signal ?? (input instanceof Request ? input.signal : undefined);
	const timer = new AbortController();
	const follow = () => timer.abort(own?.reason);
	const unfollow = () => own?.removeEventListener('abort', follow);
	if (own?.aborted) follow();
	own?.addEventListener('abort', follow);
	const timed =
		init?.body != null
			? typeof init.body === 'string'
			: !requestBody(input);
	const stop = timed
		? setTimeout(() => timer.abort(), TIMEOUT_MS)
		: undefined;
	let response: Response;
	try {
		response = await fetch(input, { ...init, signal: timer.signal });
	} catch (error) {
		unfollow();
		if (own?.aborted) throw error;
		if (timer.signal.aborted)
			throw new TypeError('no answer within 30 s', { cause: error });
		if ((error as Error).name === 'AbortError') throw error;
		throw new TypeError((error as Error).message, { cause: error });
	} finally {
		clearTimeout(stop);
	}
	// Outside the mapping above: a failure here is no network error.
	return own ? whenRead(response, unfollow) : response;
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
	// The sync's whole way through the copy; for an answer, the copy has read
	// its body (`clone().text()`) before it returns.
	const response = await (perf.on &&
	(init?.method ?? 'GET') === 'GET' &&
	pathOf(input) === SYNC
		? perf.span('sync', () => cachedFetch(input, init))
		: cachedFetch(input, init));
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
