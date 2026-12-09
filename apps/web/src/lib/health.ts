import type { ItemJs } from '@wirevault/core-wasm';
import { cryptoApi } from '../crypto/cryptoApi';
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
