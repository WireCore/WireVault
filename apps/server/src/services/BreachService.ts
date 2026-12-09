import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HIBP_CACHE_MAX_BYTES, HIBP_DATA_DIR, HIBP_MODE } from 'globals';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

const TTL_MS = 24 * 60 * 60 * 1000;

// shortcut: in-memory per process, move to a shared cache when running more than one replica
// A Map keeps insertion order, so the first key is the oldest entry.
const cache = new Map<string, { body: string; expires: number }>();
let cachedBytes = 0;

function drop(key: string) {
	cachedBytes -= cache.get(key)?.body.length ?? 0;
	cache.delete(key);
}

// With Add-Padding the body is never empty; a 200 that is empty or not
// `<35 hex>:<count>` lines (captive portal, truncated file) must not reach
// the client, which would read it as "not leaked".
const LINE = /^[0-9A-Fa-f]{35}:\d+$/;
function validate(body: string): string {
	const lines = body.split(/\r?\n/).filter((l) => l !== '');
	if (lines.length === 0 || !lines.every((l) => LINE.test(l))) {
		throw new HttpError(502, ErrorCodes.BREACH_UPSTREAM, 'invalid body');
	}
	return body;
}

/// Returns the HIBP range body for a 5-character hex prefix. The caller has
/// validated the prefix; the offline path is built from nothing else.
export async function range(prefix: string): Promise<string> {
	const key = prefix.toUpperCase();
	if (HIBP_MODE === 'off') {
		throw new HttpError(503, ErrorCodes.BREACH_DISABLED);
	}
	if (HIBP_MODE === 'offline') return offline(key);
	return online(key);
}

// Offline files come from HaveIBeenPwned/PwnedPasswordsDownloader (directory
// mode, the default): one `<PREFIX>.txt` per range, the prefix as 5 upper-case
// hex digits (`i.ToString("X5")`, 00000.txt to FFFFF.txt), each line
// `<35-char SUFFIX>:<COUNT>` like the range API, plus a `sha1.index` file that
// we ignore. Source: Program.cs / README of that repository.
async function offline(key: string): Promise<string> {
	try {
		const file = join(HIBP_DATA_DIR, `${key}.txt`);
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- key is a validated 5-hex prefix
		return validate(await readFile(file, 'utf8'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			throw new HttpError(404, ErrorCodes.BREACH_NOT_FOUND);
		}
		throw error;
	}
}

async function online(key: string): Promise<string> {
	const hit = cache.get(key);
	if (hit && hit.expires > Date.now()) return hit.body;
	drop(key);

	// Any failure is an error, never an empty list: the client would read
	// that as "not leaked".
	let body: string;
	try {
		const response = await fetch(
			`https://api.pwnedpasswords.com/range/${key}`,
			{
				headers: { 'Add-Padding': 'true', 'User-Agent': 'WireVault' },
				signal: AbortSignal.timeout(5000),
			}
		);
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		body = validate(await response.text());
	} catch (error) {
		throw new HttpError(
			502,
			ErrorCodes.BREACH_UPSTREAM,
			(error as Error).message
		);
	}

	// A concurrent miss for the same prefix may have set it already.
	drop(key);
	cache.set(key, { body, expires: Date.now() + TTL_MS });
	cachedBytes += body.length;
	// Oldest first; the entry just added stays even if it alone exceeds the cap.
	while (cachedBytes > HIBP_CACHE_MAX_BYTES && cache.size > 1) {
		drop(cache.keys().next().value as string);
	}
	return body;
}
