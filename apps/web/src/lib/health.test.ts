import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ItemJs } from '@wirevault/core-wasm';

const crypto = vi.hoisted(() => ({
	breachQuery: vi.fn(),
	breachCount: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));

import { checkedFields, findReused, leakCheck } from './health';
import { ApiError } from './errors';

const field = (
	id: string,
	type: string,
	value: unknown,
	role: string | null = null
) => ({
	id,
	type,
	role,
	label: null,
	value,
});
const item = (type: string, fields: ReturnType<typeof field>[]): ItemJs => ({
	type,
	templateVersion: 1,
	title: 't',
	sections: [{ id: 's', label: null, fields }],
});

beforeEach(() => {
	// The first 5 characters stand in for the SHA-1 prefix.
	crypto.breachQuery.mockImplementation(async (v: string) => ({
		prefix: v.slice(0, 5),
		suffix: v.slice(5),
	}));
	crypto.breachCount.mockImplementation(
		async (body: string, suffix: string) => {
			const line = body
				.split('\n')
				.find((l) => l.startsWith(`${suffix}:`));
			return line ? Number(line.split(':')[1]) : 0;
		}
	);
});
afterEach(() => {
	vi.useRealTimers();
	vi.resetAllMocks();
});

test('checkedFields: concealed fields leak-checked except card number/cvv/pin; only role=password for weak and reused', () => {
	const login = item('login', [
		field('username', 'text', 'alice'),
		field('password', 'concealed', 'pw1', 'password'),
		field('token', 'concealed', 'tok', null),
		field('empty', 'concealed', ''),
	]);
	expect(checkedFields({ id: 'a', item: login })).toEqual([
		{ fieldId: 'password', value: 'pw1', role: 'password' },
		{ fieldId: 'token', value: 'tok', role: null },
	]);
	const card = item('card', [
		field('number', 'concealed', '4111'),
		field('cvv', 'concealed', '123'),
		field('pin', 'concealed', '0000'),
		field('extra', 'concealed', 'x'),
	]);
	expect(
		checkedFields({ id: 'c', item: card }).map((f) => f.fieldId)
	).toEqual(['extra']);
	// The same ids on a non-card item are checked.
	expect(
		checkedFields({
			id: 'n',
			item: item('login', [field('pin', 'concealed', '1')]),
		})
	).toHaveLength(1);
});

test('findReused groups identical values across items and ignores one-off values', () => {
	const mk = (id: string, ...values: string[]) => ({
		id,
		item: item(
			'login',
			values.map((v, i) => field(`p${i}`, 'concealed', v, 'password'))
		),
	});
	const reused = findReused([
		mk('a', 'same', 'solo'),
		mk('b', 'same'),
		mk('c', 'same', 'other'),
	]);
	expect([...reused.values()]).toEqual([['a', 'b', 'c']]);
	// Two fields of one item with the same value are not reuse.
	expect(findReused([mk('a', 'dup', 'dup')]).size).toBe(0);
});

test('leakCheck asks each prefix once, never more than 4 at a time', async () => {
	let inflight = 0;
	let max = 0;
	const calls: string[] = [];
	const fetchRange = vi.fn(async (prefix: string) => {
		calls.push(prefix);
		inflight++;
		max = Math.max(max, inflight);
		await new Promise((r) => setTimeout(r, 1));
		inflight--;
		return 'SUF:5';
	});
	const values = Array.from({ length: 12 }, (_, i) => [
		`P${String(i).padStart(4, '0')}SUF`,
		`P${String(i).padStart(4, '0')}OTHER`,
	]).flat();
	const out = await leakCheck(values, { concurrency: 4, fetchRange });
	expect(new Set(calls).size).toBe(12);
	expect(calls).toHaveLength(12);
	expect(max).toBeLessThanOrEqual(4);
	expect(out.get('P0000SUF')).toBe(5);
	expect(out.get('P0000OTHER')).toBe(0);
});

test('leakCheck backs off on RL (2s, 4s, 8s) and marks values unchecked after that', async () => {
	vi.useFakeTimers();
	const fetchRange = vi.fn(async () => {
		throw new ApiError('RL', 429);
	});
	const done = leakCheck(['ABCDEfoo'], { concurrency: 4, fetchRange });
	await vi.advanceTimersByTimeAsync(1999);
	expect(fetchRange).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1);
	expect(fetchRange).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(3999);
	expect(fetchRange).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(1);
	expect(fetchRange).toHaveBeenCalledTimes(3);
	await vi.advanceTimersByTimeAsync(8000);
	expect(fetchRange).toHaveBeenCalledTimes(4);
	expect((await done).get('ABCDEfoo')).toBe('unchecked');
});

test('leakCheck recovers when the retry succeeds, marks B-UP unchecked and rethrows B-OFF', async () => {
	vi.useFakeTimers();
	let n = 0;
	const retry = leakCheck(['ABCDEfoo'], {
		concurrency: 4,
		fetchRange: async () => {
			if (n++ === 0) throw new ApiError('RL', 429);
			return 'foo:9';
		},
	});
	await vi.advanceTimersByTimeAsync(2000);
	expect((await retry).get('ABCDEfoo')).toBe(9);
	vi.useRealTimers();
	const up = await leakCheck(['ABCDEfoo'], {
		concurrency: 4,
		fetchRange: async () => {
			throw new ApiError('B-UP', 502);
		},
	});
	expect(up.get('ABCDEfoo')).toBe('unchecked');
	await expect(
		leakCheck(['ABCDEfoo'], {
			concurrency: 4,
			fetchRange: async () => {
				throw new ApiError('B-OFF', 503);
			},
		})
	).rejects.toMatchObject({ code: 'B-OFF' });
});

test('500 items with 300 distinct prefixes → at most 300 range requests', async () => {
	const values = Array.from({ length: 500 }, (_, i) => {
		const p = String(i % 300).padStart(5, '0');
		return `${p}-${i}`;
	});
	const fetchRange = vi.fn(async () => '');
	await leakCheck(values, { concurrency: 4, fetchRange });
	expect(fetchRange).toHaveBeenCalledTimes(300);
});

test('leakCheck stops at once when isCurrent turns false: no sleep, no further range request', async () => {
	vi.useFakeTimers();
	let current = true;
	const fetchRange = vi.fn(async () => {
		throw new ApiError('RL', 429);
	});
	const done = leakCheck(['ABCDEfoo', 'FGHIJbar'], {
		concurrency: 1,
		fetchRange,
		isCurrent: () => current,
	});
	await vi.advanceTimersByTimeAsync(1000);
	expect(fetchRange).toHaveBeenCalledTimes(1);
	current = false; // locked during the 2 s backoff
	await vi.advanceTimersByTimeAsync(60_000);
	await done;
	expect(fetchRange).toHaveBeenCalledTimes(1);
});

test('leakCheck marks a prefix with a network or 5xx error unchecked and keeps going', async () => {
	const out = await leakCheck(['ABCDEfoo', 'FGHIJbar'], {
		concurrency: 1,
		fetchRange: async (p) => {
			if (p === 'ABCDE') throw new ApiError('SERVER', 500);
			if (p === 'FGHIJ') return 'bar:3';
			return '';
		},
	});
	expect(out.get('ABCDEfoo')).toBe('unchecked');
	expect(out.get('FGHIJbar')).toBe(3);
});
