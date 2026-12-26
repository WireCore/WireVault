import { ApiError } from './errors';

/// The offline copy of the extension and the desktop app (BAUPLAN 8.8): the
/// server's answers to the sync and the own keys, kept exactly as sent in
/// the host's IndexedDB. Item contents, names, folders and keys are sealed
/// in them; what is plain there is plain on the server too (ids, times, org
/// names). Offline, they are read back, so the vault opens and reads without
/// the server.

const KEPT = ['/api/v1/sync', '/api/v1/keys/me'];
// Reads within this time get the copy (the extension's popup syncs on every
// opening); a write ends it.
const FRESH_MS = 30_000;

let unlockOffline = false;

/// The desktop app (`createClient({ offlineUnlock })`): with the server
/// unreachable, unlocking opens the account key with the copy's keys.
export const setOfflineUnlock = (allow: boolean) =>
	void (unlockOffline = allow);
export const offlineUnlock = () => unlockOffline;

export type Kept = Record<string, { at: number; body: string }>;

/// Where the host keeps the copy (`idbItem`).
export type KeptStore = {
	getValue(): Promise<Kept | null>;
	setValue(value: Kept): Promise<void>;
	removeValue(): Promise<void>;
};

const answer = (body: string) =>
	new Response(body, { headers: { 'content-type': 'application/json' } });

// A gateway's answer for a server that is not there counts as offline.
export const GATEWAY = [502, 503, 504];

/// A call that failed because the server was not reachable: no answer
/// (`TypeError`), or a gateway's answer for it.
export const unreachable = (error: unknown): boolean =>
	error instanceof TypeError ||
	(error instanceof ApiError && GATEWAY.includes(error.status)) ||
	// A wrapped failure (REVOKE_SYNC_FAILED) is as reachable as its cause.
	(error instanceof Error && !!error.cause && unreachable(error.cause));

/// `send`: the host's network `fetch` (the global one by default).
/// `onOffline`: told whenever a read of the copy's paths finds the server
/// unreachable (true) or reachable (false).
export function createOfflineCache(
	cache: KeptStore,
	{
		send = (input, init) => fetch(input, init),
		onOffline,
	}: {
		send?: typeof fetch;
		onOffline?: (offline: boolean) => void;
	} = {}
) {
	let offline = false;
	// Counts the ends of a session (a 401, `drop`): a call that began before
	// one writes nothing into the copy (it would bring back what was dropped).
	let ended = 0;
	async function drop() {
		ended++;
		await cache.removeValue();
	}
	// The copy's writes run one after another, after the answers they belong
	// to: a big copy (10 000 items) takes seconds to store and nobody waits
	// for it. A step checks `ended` when it runs; it never rejects.
	let writing = Promise.resolve();
	const queue = (
		began: number,
		change: (kept: Kept | null) => Promise<Kept | null> | Kept | null
	) =>
		(writing = writing.then(async () => {
			try {
				if (began !== ended) return;
				const value = await change(await cache.getValue());
				if (value) await cache.setValue(value);
				// A session that ended while this write ran: undo it.
				if (began !== ended) await cache.removeValue();
			} catch {
				// The copy is only a help; a later write tries again.
			}
		}));
	const mark = (value: boolean) => {
		offline = value;
		onOffline?.(value);
	};

	/// `fetch` for every API call of the client (`createClient({ fetch })`).
	/// `cache: 'no-store'` asks the server even while the copy is fresh.
	async function cachedFetch(
		input: RequestInfo | URL,
		init?: RequestInit
	): Promise<Response> {
		const began = ended;
		const response = await viaCopy(input, init, began);
		// The session ended: its copy (with the password wrap) goes too.
		if (response.status === 401) await drop();
		return response;
	}

	async function viaCopy(
		input: RequestInfo | URL,
		init: RequestInit | undefined,
		began: number
	): Promise<Response> {
		const path = new URL(input instanceof Request ? input.url : input)
			.pathname;
		if ((init?.method ?? 'GET') !== 'GET') {
			// A write: the next read must show it, so the copy is not fresh.
			await queue(
				began,
				(kept) =>
					kept &&
					Object.fromEntries(
						Object.entries(kept).map(([k, v]) => [
							k,
							{ ...v, at: 0 },
						])
					)
			);
			return send(input, init);
		}
		if (!KEPT.includes(path)) return send(input, init);
		const copy = new Map(
			Object.entries((await cache.getValue()) ?? {})
		).get(path);
		if (
			copy &&
			init?.cache !== 'no-store' &&
			Date.now() - copy.at < FRESH_MS
		)
			return answer(copy.body);
		let response: Response;
		try {
			response = await send(input, init);
		} catch (error) {
			if (!copy) throw error;
			mark(true);
			return answer(copy.body);
		}
		if (copy && GATEWAY.includes(response.status)) {
			mark(true);
			return answer(copy.body);
		}
		mark(false);
		if (response.ok) {
			const at = Date.now();
			const sent = response.clone();
			void queue(began, async (kept) => ({
				...kept,
				[path]: { at, body: await sent.text() },
			}));
		}
		return response;
	}

	return {
		cachedFetch,
		/// Whether the last read came from the copy because the server was
		/// not reachable.
		isOffline: () => offline,
		/// Removes the copy for good (a disconnect): calls still on their way
		/// do not write it back.
		drop,
		/// Resolves when every write started so far is done.
		settled: async () => {
			let last;
			do await (last = writing);
			while (last !== writing);
		},
	};
}
