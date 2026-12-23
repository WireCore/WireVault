import { createHash } from 'node:crypto';
import { TWOFACTOR_DIRECTORY } from 'globals';

// The public list of websites with TOTP support, https://2fa.directory
// (CC0). v3 format: `[[name, { domain, "additional-domains"?, tfa: [...] }], …]`.
// The one outbound host; no user input reaches the URL.
const URL_TOTP = 'https://api.2fa.directory/v3/totp.json';
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 5 * 1024 * 1024;

export type Directory = { domains: string[]; etag: string };

const build = (domains: string[]): Directory => ({
	domains,
	etag: `"${createHash('sha1').update(domains.join('\n')).digest('hex')}"`,
});

// shortcut: in-memory per process, so each replica loads once a day.
let current = build([]);
let failedBefore = false;

export const directory = () => current;

/// The domains out of a v3 totp.json body; throws on anything else.
export function parseDirectory(text: string): string[] {
	const list: unknown = JSON.parse(text);
	if (!Array.isArray(list)) throw new Error('not an array');
	const domains = new Set<string>();
	for (const entry of list) {
		const body: unknown = Array.isArray(entry) ? entry[1] : undefined;
		if (typeof body !== 'object' || body === null) continue;
		const { domain, 'additional-domains': more } = body as {
			domain?: unknown;
			'additional-domains'?: unknown;
		};
		for (const d of [
			domain,
			...(Array.isArray(more) ? (more as unknown[]) : []),
		])
			if (typeof d === 'string' && d.trim())
				domains.add(d.trim().toLowerCase());
	}
	if (!domains.size) throw new Error('no domains');
	return [...domains].sort();
}

async function readCapped(response: Response) {
	const declared = Number(response.headers.get('content-length'));
	if (declared > MAX_BYTES) throw new Error('too large');
	const reader = response.body?.getReader() as
		ReadableStreamDefaultReader<Uint8Array> | undefined;
	if (!reader) throw new Error('no body');
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.length;
		if (size > MAX_BYTES) {
			void reader.cancel();
			throw new Error('too large');
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString('utf8');
}

/// Loads the list once; the last good copy stays on any failure. Errors are
/// logged once (until the next success), never thrown.
export function refreshDirectory(
	log?: (error: unknown) => void
): Promise<boolean> {
	// One fetch at a time; a second caller gets the running one's result.
	inFlight ??= load(log).finally(() => (inFlight = null));
	return inFlight;
}
let inFlight: Promise<boolean> | null = null;

async function load(log?: (error: unknown) => void): Promise<boolean> {
	if (TWOFACTOR_DIRECTORY === 'off') return true;
	try {
		const response = await fetch(URL_TOTP, {
			headers: { 'User-Agent': 'WireVault' },
			// The one host: a redirect is an error, not a second destination.
			redirect: 'error',
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		current = build(parseDirectory(await readCapped(response)));
		failedBefore = false;
		return true;
	} catch (error) {
		if (!failedBefore) log?.(error);
		failedBefore = true;
		return false;
	}
}

/// Loads now, then once a day; after a failure again after 5 min, 15 min,
/// then every hour until it works. One timer, never overlapping.
export function scheduleDirectory(log?: (error: unknown) => void) {
	let failures = 0;
	const next = async () => {
		const ok = await refreshDirectory(log);
		failures = ok ? 0 : failures + 1;
		const wait = ok ? DAY_MS : RETRY_MS[Math.min(failures - 1, 2)];
		setTimeout(() => void next(), wait).unref();
	};
	void next();
}
const DAY_MS = 86_400_000;
const RETRY_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000];
