import type { ItemJs } from '@wirevault/core-wasm';
import { cryptoApi } from '../crypto/cryptoApi';
import { domainOf } from './duplicates';
import { errorCode } from './errors';
import { apiFetch } from './http';

export type Entry = { id: string; item: ItemJs };
export type CheckedField = {
	fieldId: string;
	value: string;
	role: string | null;
};
export type LeakResult = number | 'unchecked';

// PINs and CVVs are always "leaked": left out of the check.
const CARD_SKIPPED = new Set(['number', 'cvv', 'pin']);
const BACKOFF_MS = [2000, 4000, 8000];

/// The fields that are leak-checked: every non-empty `concealed` field except
/// the card template's number, cvv and pin.
export function checkedFields(entry: Entry): CheckedField[] {
	return entry.item.sections.flatMap((s) =>
		s.fields.flatMap((f) =>
			f.type === 'concealed' &&
			typeof f.value === 'string' &&
			f.value &&
			!(entry.item.type === 'card' && CARD_SKIPPED.has(f.id))
				? [{ fieldId: f.id, value: f.value, role: f.role ?? null }]
				: []
		)
	);
}

/// Password values that occur in at least two items: value → item ids. Only
/// compared in memory; callers must not keep the map (its keys are the values).
export function findReused(entries: Entry[]) {
	const byValue = new Map<string, Set<string>>();
	for (const e of entries)
		for (const f of checkedFields(e))
			if (f.role === 'password') {
				const ids = byValue.get(f.value) ?? new Set<string>();
				byValue.set(f.value, ids.add(e.id));
			}
	const reused = new Map<string, string[]>();
	for (const [value, ids] of byValue)
		if (ids.size > 1) reused.set(value, [...ids]);
	return reused;
}

/// The HIBP range body for a 5-character prefix, through the server proxy.
export const fetchRange = (prefix: string) =>
	apiFetch<string>(`/api/v1/breach/range/${prefix}`, { raw: true });

// Ends early when `signal` aborts.
const sleep = (ms: number, signal?: AbortSignal) =>
	new Promise<void>((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal?.removeEventListener('abort', done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal?.addEventListener('abort', done);
	});

// One request per prefix; 429 RL is retried after 2 s, 4 s and 8 s.
async function rangeWithBackoff(
	fetch: (prefix: string) => Promise<string>,
	prefix: string,
	isCurrent: () => boolean,
	signal?: AbortSignal
) {
	for (const wait of BACKOFF_MS) {
		try {
			return await fetch(prefix);
		} catch (error) {
			// A lock must not wait out the backoff nor send another request.
			if (errorCode(error) !== 'RL' || !isCurrent()) throw error;
			await sleep(wait, signal);
			if (!isCurrent()) throw error;
		}
	}
	return await fetch(prefix);
}

/// Breach count per value. Values sharing a prefix share one request, at most
/// `concurrency` run at once. A prefix that stays rate-limited or fails
/// upstream or on the network gives 'unchecked'; only `B-OFF` is thrown. Once
/// `isCurrent` turns false (the vault was locked) it stops at once and returns
/// what it has; `signal` (aborted on lock) also ends a running backoff wait.
export async function leakCheck(
	values: string[],
	opts: {
		concurrency?: number;
		fetchRange?: (prefix: string) => Promise<string>;
		onProgress?: (done: number, total: number) => void;
		isCurrent?: () => boolean;
		signal?: AbortSignal;
	} = {}
) {
	const fetch = opts.fetchRange ?? fetchRange;
	const isCurrent = opts.isCurrent ?? (() => true);
	const byPrefix = new Map<string, { value: string; suffix: string }[]>();
	for (const value of new Set(values)) {
		if (!isCurrent()) return new Map<string, LeakResult>();
		const { prefix, suffix } = await cryptoApi.breachQuery(value);
		byPrefix.set(prefix, [
			...(byPrefix.get(prefix) ?? []),
			{ value, suffix },
		]);
	}
	const result = new Map<string, LeakResult>();
	const queue = [...byPrefix];
	const total = queue.length;
	let done = 0;
	let failed = false;
	const worker = async () => {
		for (
			let next = queue.shift();
			next && !failed && isCurrent();
			next = queue.shift()
		) {
			const [prefix, group] = next;
			try {
				const body = await rangeWithBackoff(
					fetch,
					prefix,
					isCurrent,
					opts.signal
				);
				for (const { value, suffix } of group)
					result.set(
						value,
						await cryptoApi.breachCount(body, suffix)
					);
			} catch (error) {
				if (!isCurrent()) return;
				if (errorCode(error) === 'B-OFF') {
					failed = true;
					throw error;
				}
				for (const { value } of group) result.set(value, 'unchecked');
			}
			opts.onProgress?.(++done, total);
		}
	};
	await Promise.all(
		Array.from({ length: opts.concurrency ?? 4 }, () => worker())
	);
	return result;
}

const DAY_MS = 86_400_000;
/// "Läuft bald ab": this many days before the date.
export const EXPIRY_WARN_DAYS = 30;

export type Expiring = {
	itemId: string;
	fieldId: string;
	// Unix milliseconds of the first moment it no longer holds.
	at: number;
	expired: boolean;
};

/// Items with a date that has passed or comes within `days` days: a card's
/// `monthYear` (valid through the end of that month), a `validUntil` date
/// (through that day, UTC) and the certificate on an `sshKey` field. Soonest
/// first. A certificate that does not read (wrong key, host certificate,
/// malformed) or has no end is left out.
export async function findExpiring(
	entries: Entry[],
	now: number,
	days = EXPIRY_WARN_DAYS
): Promise<Expiring[]> {
	const found: Expiring[] = [];
	const add = (itemId: string, fieldId: string, at: number) => {
		if (Number.isFinite(at) && at <= now + days * DAY_MS)
			found.push({ itemId, fieldId, at, expired: at <= now });
	};
	for (const e of entries)
		for (const f of e.item.sections.flatMap((s) => s.fields)) {
			const v = f.value;
			if (f.type === 'monthYear' && typeof v === 'string') {
				const m = /^(\d{4})-(\d{2})$/.exec(v);
				if (m) add(e.id, f.id, Date.UTC(+m[1], +m[2], 1));
			} else if (
				f.type === 'date' &&
				f.id === 'validUntil' &&
				typeof v === 'string' &&
				/^\d{4}-\d{2}-\d{2}$/.test(v)
			)
				add(e.id, f.id, Date.parse(v) + DAY_MS);
			else if (f.type === 'sshKey' && v && typeof v === 'object') {
				const { certificate, publicKey } = v as Record<string, unknown>;
				if (
					typeof certificate !== 'string' ||
					typeof publicKey !== 'string' ||
					!certificate
				)
					continue;
				try {
					const c = await cryptoApi.sshCertificate(
						certificate,
						publicKey,
						Math.floor(now / 1000)
					);
					if (
						c.validBefore !== null &&
						c.status !== 'otherKey' &&
						c.status !== 'hostCertificate'
					)
						add(e.id, f.id, c.validBefore * 1000);
				} catch {
					// Not a certificate: nothing to remind of.
				}
			}
		}
	return found.sort((a, b) => a.at - b.at);
}

/// When the password fields of `entry` last changed, from its history
/// (newest first; a version's `createdAt` is when the next one replaced it,
/// so version i was saved at `history[i].createdAt`).
/// shortcut: when no older version differs, the age of the oldest kept save
/// is used (the history is pruned), so the item may look younger than it is;
/// versions that did not decrypt are missing from `history`, which can make
/// it look older. Upgrade when the history carries the first save time.
export function passwordChangedAt(
	entry: Entry & { editedAt?: string },
	history: { createdAt: string; item: ItemJs }[]
): number | undefined {
	if (!entry.editedAt) return undefined;
	const own = passwords(entry);
	const differs = history.findIndex(
		(h) => passwords({ id: entry.id, item: h.item }) !== own
	);
	return Date.parse(
		history.at(differs >= 0 ? differs : -1)?.createdAt ?? entry.editedAt
	);
}

const passwords = (e: Entry) =>
	JSON.stringify(
		checkedFields(e)
			.filter((f) => f.role === 'password')
			.map((f) => [f.fieldId, f.value])
	);

/// Items with a password field whose password last changed more than the
/// vault's period ago (`days` by vault id; 0 or missing: off). That is
/// `changedAt` (see `passwordChangedAt`) where the caller has it, else
/// `editedAt`, the last save of any field.
export function findStale(
	entries: (Entry & { vaultId: string; editedAt?: string })[],
	now: number,
	days: (vaultId: string) => number,
	changedAt: ReadonlyMap<string, number> = new Map()
): string[] {
	return entries
		.filter((e) => {
			const period = days(e.vaultId);
			const since =
				changedAt.get(e.id) ??
				(e.editedAt ? Date.parse(e.editedAt) : undefined);
			return (
				period > 0 &&
				since !== undefined &&
				now - since > period * DAY_MS &&
				checkedFields(e).some((f) => f.role === 'password')
			);
		})
		.map((e) => e.id);
}

/// Login items on a site of `directory` (domains with TOTP support) that
/// keep no TOTP secret. Matched by registrable domain, never per request.
export function findTwoFactorHints(
	entries: Entry[],
	directory: ReadonlySet<string>
): string[] {
	return entries
		.filter((e) => {
			if (e.item.type !== 'login') return false;
			const fields = e.item.sections.flatMap((s) => s.fields);
			return (
				!fields.some(
					(f) =>
						f.type === 'totp' &&
						typeof f.value === 'string' &&
						f.value
				) &&
				fields.some((f) => {
					const d = domainOf(f);
					return d !== null && directory.has(d);
				})
			);
		})
		.map((e) => e.id);
}

const STALE_KEY = (vaultId: string) => `wirevault:staleDays:${vaultId}`;
const STALE_MAX = 3650;

/// The "lange nicht geändert" period of a vault in days, 0 = off (default).
/// Per device: it is a view setting, not vault data (nothing goes to the
/// server). shortcut: not synced between devices; seal it as user data when
/// that is wanted.
export function staleDays(vaultId: string) {
	const n = Number(localStorage.getItem(STALE_KEY(vaultId)));
	return Number.isInteger(n) && n > 0 && n <= STALE_MAX ? n : 0;
}
export function setStaleDays(vaultId: string, days: number) {
	if (Number.isInteger(days) && days > 0 && days <= STALE_MAX)
		localStorage.setItem(STALE_KEY(vaultId), String(days));
	else localStorage.removeItem(STALE_KEY(vaultId));
}

/// The whole 2FA list from the server (one request, never per website).
/// Empty on any failure or when the server has none.
export async function fetchTwoFactorDirectory(): Promise<Set<string>> {
	try {
		const { domains } = await apiFetch<{ domains: string[] }>(
			'/api/v1/twofactor-directory'
		);
		return new Set(domains);
	} catch {
		return new Set();
	}
}
