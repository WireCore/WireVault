import { idbItem } from './idb';

/// The extension's offline copy (BAUPLAN 8.8): the server's answers to the
/// sync and the own keys, kept exactly as sent in the extension's IndexedDB
/// (out of the content scripts' reach). Item contents, names, folders and
/// keys are sealed in them; what is plain there is plain on the server too
/// (ids, times, org names). Offline, they are read back, so the vault opens
/// and reads without the server.

const KEPT = ['/api/v1/sync', '/api/v1/keys/me'];
// The popup syncs on opening, at most this often.
const FRESH_MS = 30_000;

type Kept = Record<string, { at: number; body: string }>;

export const cache = idbItem<Kept>('cache');

let offline = false;

/// Whether the last read came from the copy because the server was not
/// reachable.
export const isOffline = () => offline;

const answer = (body: string) =>
	new Response(body, { headers: { 'content-type': 'application/json' } });

// A gateway's answer for a server that is not there counts as offline.
const GATEWAY = [502, 503, 504];

/// `fetch` for every API call of the client (`createClient({ fetch })`).
/// `cache: 'no-store'` asks the server even while the copy is fresh.
export async function cachedFetch(
	input: RequestInfo | URL,
	init?: RequestInit
): Promise<Response> {
	const response = await viaCopy(input, init);
	// The session ended: its copy (with the password wrap) goes too.
	if (response.status === 401) await cache.removeValue();
	return response;
}

async function viaCopy(
	input: RequestInfo | URL,
	init?: RequestInit
): Promise<Response> {
	const path = new URL(input instanceof Request ? input.url : input).pathname;
	if ((init?.method ?? 'GET') !== 'GET') {
		// A write: the next read must show it, so the copy is not fresh.
		const kept = await cache.getValue();
		if (kept)
			await cache.setValue(
				Object.fromEntries(
					Object.entries(kept).map(([k, v]) => [k, { ...v, at: 0 }])
				)
			);
		return fetch(input, init);
	}
	if (!KEPT.includes(path)) return fetch(input, init);
	const copy = new Map(Object.entries((await cache.getValue()) ?? {})).get(
		path
	);
	if (copy && init?.cache !== 'no-store' && Date.now() - copy.at < FRESH_MS)
		return answer(copy.body);
	let response: Response;
	try {
		response = await fetch(input, init);
	} catch (error) {
		if (!copy) throw error;
		offline = true;
		return answer(copy.body);
	}
	if (copy && GATEWAY.includes(response.status)) {
		offline = true;
		return answer(copy.body);
	}
	offline = false;
	if (response.ok)
		await cache.setValue({
			...(await cache.getValue()),
			[path]: { at: Date.now(), body: await response.clone().text() },
		});
	return response;
}
