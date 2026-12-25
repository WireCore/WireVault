import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ItemJs } from '@wirevault/core-wasm';

const crypto = vi.hoisted(() => ({
	breachQuery: vi.fn(),
	breachCount: vi.fn(),
	sshCertificate: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));

import {
	checkedFields,
	findExpiring,
	findReused,
	findStale,
	findTwoFactorHints,
	leakCheck,
	passwordChangedAt,
	setStaleDays,
	staleDays,
} from './health';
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

const NOW = Date.parse('2026-12-23T12:00:00Z');
const DAY = 86_400_000;

test('findExpiring: card month, validUntil, ssh certificate; expired and soon, soonest first', async () => {
	crypto.sshCertificate.mockResolvedValue({
		status: 'valid',
		validBefore: (NOW + 10 * DAY) / 1000,
	});
	const e = (id: string, i: ItemJs) => ({ id, item: i });
	const found = await findExpiring(
		[
			// valid through the end of December: 8 days left
			e('card', item('card', [field('expiry', 'monthYear', '2026-12')])),
			e(
				'cardPast',
				item('card', [field('expiry', 'monthYear', '2026-11')])
			),
			e(
				'cardFar',
				item('card', [field('expiry', 'monthYear', '2027-06')])
			),
			// valid through the day itself
			e(
				'lic',
				item('license', [field('validUntil', 'date', '2026-12-23')])
			),
			e('cert', item('certificate', [field('validUntil', 'date', 'x')])),
			e(
				'ssh',
				item('sshKey', [
					field('key', 'sshKey', {
						publicKey: 'p',
						certificate: 'c',
					}),
				])
			),
			e(
				'sshPlain',
				item('sshKey', [field('key', 'sshKey', { publicKey: 'p' })])
			),
		],
		NOW
	);
	expect(found.map((f) => [f.itemId, f.expired])).toEqual([
		['cardPast', true],
		['lic', false],
		['card', false],
		['ssh', false],
	]);
});

test('findExpiring: certificates that do not read or never end are left out', async () => {
	const ssh = (certificate = 'c') => ({
		id: 'a',
		item: item('sshKey', [
			field('key', 'sshKey', { publicKey: 'p', certificate }),
		]),
	});
	crypto.sshCertificate.mockResolvedValueOnce({
		status: 'valid',
		validBefore: null,
	});
	crypto.sshCertificate.mockResolvedValueOnce({
		status: 'otherKey',
		validBefore: NOW / 1000,
	});
	crypto.sshCertificate.mockRejectedValueOnce(new Error('malformed'));
	expect(await findExpiring([ssh(), ssh(), ssh()], NOW)).toEqual([]);
});

test('findStale: only vaults with a period, only passwords older than it', () => {
	const pw = item('login', [field('password', 'concealed', 'x', 'password')]);
	const entry = (id: string, vaultId: string, days: number | null) => ({
		id,
		vaultId,
		item: pw,
		editedAt:
			days === null
				? undefined
				: new Date(NOW - days * DAY).toISOString(),
	});
	const stale = findStale(
		[
			entry('old', 'v1', 200),
			entry('new', 'v1', 10),
			entry('offVault', 'v2', 900),
			entry('draft', 'v1', null),
			{ ...entry('note', 'v1', 500), item: item('note', []) },
		],
		NOW,
		(v) => (v === 'v1' ? 180 : 0)
	);
	expect(stale).toEqual(['old']);
});

test('findStale takes the password age over editedAt, passwordChangedAt reads it from the history', () => {
	const pw = (value: string) =>
		item('login', [field('password', 'concealed', value, 'password')]);
	const at = (days: number) => new Date(NOW - days * DAY).toISOString();
	// Saved 10 days ago (title only), password set 300 days ago.
	const entry = { id: 'a', vaultId: 'v1', item: pw('p2'), editedAt: at(10) };
	const history = [
		{ createdAt: at(10), item: pw('p2') },
		{ createdAt: at(300), item: pw('p1') },
		{ createdAt: at(400), item: pw('p0') },
	];
	// p2 was set by the save of version 1, at history[1].createdAt.
	const changed = passwordChangedAt(entry, history);
	expect(changed).toBe(NOW - 300 * DAY);
	expect(findStale([entry], NOW, () => 180)).toEqual([]);
	expect(
		findStale([entry], NOW, () => 180, new Map([['a', changed!]]))
	).toEqual(['a']);
	// Never changed within the kept history: the oldest kept save counts.
	expect(
		passwordChangedAt(entry, [{ createdAt: at(50), item: pw('p2') }])
	).toBe(NOW - 50 * DAY);
	expect(passwordChangedAt(entry, [])).toBe(NOW - 10 * DAY);
});

test('findTwoFactorHints: login with a listed site and no totp, matched by registrable domain', () => {
	const login = (id: string, url: string, totp = '') => ({
		id,
		item: item('login', [
			field('url', 'url', url),
			...(totp ? [field('totp', 'totp', totp)] : []),
		]),
	});
	const list = new Set(['github.com', 'example.co.uk']);
	expect(
		findTwoFactorHints(
			[
				login('hit', 'https://gist.github.com/login'),
				login('co', 'example.co.uk/a'),
				login('has', 'https://github.com', 'otpauth://x'),
				login('other', 'https://nope.org'),
				{
					id: 'card',
					item: item('card', [field('u', 'url', 'github.com')]),
				},
			],
			list
		)
	).toEqual(['hit', 'co']);
});

test('staleDays is per vault, off by default, and rejects nonsense', () => {
	expect(staleDays('v')).toBe(0);
	setStaleDays('v', 90);
	expect(staleDays('v')).toBe(90);
	setStaleDays('v', 0);
	expect(staleDays('v')).toBe(0);
	setStaleDays('v', 1.5);
	expect(staleDays('v')).toBe(0);
});
