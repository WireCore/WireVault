import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ItemJs } from '@wirevault/core-wasm';

const crypto = vi.hoisted(() => ({
	breachQuery: vi.fn(),
	breachCount: vi.fn(),
}));
const http = vi.hoisted(() => ({ apiFetch: vi.fn() }));
const strength = vi.hoisted(() => ({ score: vi.fn() }));
const listed = vi.hoisted(() => ({
	items: new Map<string, unknown>(),
	vaults: [] as unknown[],
	history: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/http', () => http);
vi.mock('../lib/passwordStrength', () => strength);
vi.mock('./items', () => ({
	useItemsStore: () => ({
		get items() {
			return listed.items;
		},
		get vaults() {
			return listed.vaults;
		},
		history: listed.history,
	}),
}));

import { ApiError } from '../lib/errors';
import { watch } from 'vue';
import { setStaleDays } from '../lib/health';
import { useHealthStore } from './health';
import { useSessionStore } from './session';

const login = (title: string, password: string): ItemJs => ({
	type: 'login',
	templateVersion: 1,
	title,
	sections: [
		{
			id: 's',
			label: null,
			fields: [
				{
					id: 'password',
					type: 'concealed',
					role: 'password',
					label: null,
					value: password,
				},
			],
		},
	],
});
const add = (id: string, item: ItemJs, deletedAt: string | null = null) =>
	listed.items.set(id, { id, item, deletedAt });

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u', email: 'me@example.com' };
	listed.items = new Map();
	listed.vaults = [];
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
	strength.score.mockImplementation(async (p: string) =>
		p.startsWith('strong') ? 4 : 1
	);
	http.apiFetch.mockResolvedValue('');
});

test('run reports leaked, weak and reused items and never sends more than the prefix', async () => {
	add('a', login('A', 'strongAAAA-leaked'));
	add('b', login('B', 'weakweak1'));
	add('c', login('C', 'weakweak1'));
	add('d', login('D', 'short'));
	add('gone', login('G', 'weakweak1'), '2026-01-01');
	http.apiFetch.mockImplementation(async (path: string) =>
		path.endsWith('/stron') ? 'gAAAA-leaked:42' : ''
	);
	const health = useHealthStore();
	await health.run();
	expect(health.results!.leaked).toEqual([
		{ itemId: 'a', fieldId: 'password', count: 42 },
	]);
	expect(health.results!.weak.sort()).toEqual(['b', 'c', 'd']);
	expect(health.results!.reused).toEqual([['b', 'c']]);
	// The 2FA list comes whole, once; every other request is one prefix.
	const paths = http.apiFetch.mock.calls.map(([path]) => path as string);
	expect(
		paths.filter((p) => p === '/api/v1/twofactor-directory')
	).toHaveLength(1);
	for (const path of paths.filter((p) => !p.includes('twofactor')))
		expect(path).toMatch(/^\/api\/v1\/breach\/range\/.{5}$/);
	expect(health.progress.done).toBe(health.progress.total);
	// The e-mail and title reach zxcvbn as user inputs.
	expect(strength.score).toHaveBeenCalledWith('weakweak1', [
		'B',
		'me@example.com',
	]);
});

test('B-OFF marks the report as disabled and still computes weak and reused', async () => {
	add('b', login('B', 'weakweak1'));
	add('c', login('C', 'weakweak1'));
	http.apiFetch.mockRejectedValue(new ApiError('B-OFF', 503));
	const health = useHealthStore();
	await health.run();
	expect(health.disabled).toBe(true);
	expect(health.results!.leaked).toEqual([]);
	expect(health.results!.weak.sort()).toEqual(['b', 'c']);
	expect(health.results!.reused).toEqual([['b', 'c']]);
});

test('lock during a run discards results and leaves the store empty', async () => {
	add('a', login('A', 'strongAAAA'));
	let release!: (body: string) => void;
	http.apiFetch.mockReturnValue(new Promise<string>((r) => (release = r)));
	const health = useHealthStore();
	const running = health.run();
	await vi.waitFor(() => expect(http.apiFetch).toHaveBeenCalled());
	health.clear();
	release('');
	await running;
	expect(health.results).toBeNull();
	expect(health.disabled).toBe(false);
	expect(health.progress).toEqual({ done: 0, total: 0 });
});

test('checkSaved notes a leaked changed field, skips unchanged ones and is dropped by clear', async () => {
	http.apiFetch.mockResolvedValue('gAAAA-leaked:7');
	const health = useHealthStore();
	await health.checkSaved(
		'a',
		login('A', 'strongAAAA-leaked'),
		login('A', 'old')
	);
	expect(health.notices.get('a')?.get('password')).toBe(7);
	await health.checkSaved('b', login('B', 'same'), login('B', 'same'));
	expect(health.notices.has('b')).toBe(false);
	health.clear();
	expect(health.notices.size).toBe(0);
});

test('lock during the weak loop sends no range request afterwards', async () => {
	add('a', login('A', 'strongAAAA'));
	add('b', login('B', 'strongBBBB'));
	const health = useHealthStore();
	strength.score.mockImplementationOnce(async () => {
		health.clear(); // locked while zxcvbn runs
		return 4;
	});
	await health.run();
	expect(http.apiFetch).not.toHaveBeenCalled();
	expect(health.results).toBeNull();
});

test('lock during the leak check stops further range requests', async () => {
	add('a', login('A', 'strongAAAA'));
	add('b', login('B', 'zzzzzBBBB'));
	const health = useHealthStore();
	http.apiFetch.mockImplementation(async () => {
		health.clear();
		return '';
	});
	await health.run();
	expect(http.apiFetch).toHaveBeenCalledTimes(1);
});

test('lock during the rate-limit backoff ends the wait at once', async () => {
	vi.useFakeTimers();
	onTestFinished(() => void vi.useRealTimers());
	add('a', login('A', 'strongAAAA'));
	http.apiFetch.mockRejectedValue(new ApiError('RL', 429));
	const health = useHealthStore();
	let finished = false;
	const running = health.run().then(() => (finished = true));
	await vi.advanceTimersByTimeAsync(1000); // inside the 2 s backoff
	expect(
		http.apiFetch.mock.calls.filter(([p]) =>
			(p as string).includes('/breach/')
		)
	).toHaveLength(1);
	health.clear();
	await vi.advanceTimersByTimeAsync(0);
	expect(finished).toBe(true);
	expect(vi.getTimerCount()).toBe(0);
	await running;
	expect(http.apiFetch).toHaveBeenCalledTimes(2); // the 2FA list and the prefix
	expect(health.results).toBeNull();
});

test('a network error on one prefix leaves it unchecked and keeps the report', async () => {
	add('a', login('A', 'weakweak1'));
	add('b', login('B', 'weakweak1'));
	add('c', login('C', 'strongCCCC'));
	http.apiFetch.mockImplementation(async (url: string) => {
		if (url.endsWith('weakw')) throw new TypeError('network down');
		return '';
	});
	const health = useHealthStore();
	await health.run();
	expect(health.results!.unchecked).toBe(2);
	expect(health.results!.weak.sort()).toEqual(['a', 'b']);
	expect(health.results!.reused).toEqual([['a', 'b']]);
});

test('exposed lists live password items edited before their vault was exposed, grouped by vault, one entry each', () => {
	const at = (vaultId: string, editedAt: string | undefined) => ({
		vaultId,
		editedAt,
	});
	const put = (
		id: string,
		item: ItemJs,
		extra: object,
		deletedAt: string | null = null
	) => listed.items.set(id, { id, item, deletedAt, ...extra });
	const note: ItemJs = { ...login('n', 'x'), sections: [] };
	listed.vaults = [
		{ id: 'v1', name: 'Ops', exposedAt: '2026-02-01T00:00:00Z' },
		{ id: 'v2', name: 'Clean', exposedAt: null },
		{ id: 'v3', name: 'Late', exposedAt: '2026-02-01T00:00:00Z' },
	];
	put('old', login('old', 'pw'), at('v1', '2026-01-01T00:00:00Z'));
	put('new', login('new', 'pw'), at('v1', '2026-03-01T00:00:00Z'));
	put('nopw', note, at('v1', '2026-01-01T00:00:00Z'));
	put('gone', login('g', 'pw'), at('v1', '2026-01-01T00:00:00Z'), 'x');
	put('safe', login('s', 'pw'), at('v2', '2026-01-01T00:00:00Z'));
	put('unknown', login('u', 'pw'), at('v3', undefined));
	put('old3', login('o3', 'pw'), at('v3', '2026-01-02T00:00:00Z'));
	expect(useHealthStore().exposed()).toEqual([
		{ vaultId: 'v1', itemIds: ['old'] },
		{ vaultId: 'v3', itemIds: ['old3'] },
	]);
});

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const stalePair = (id: string, editedAt: string, vaultId = 'v1') => {
	listed.items.set(id, {
		id,
		vaultId,
		item: login(id, 'strong-new'),
		deletedAt: null,
		editedAt,
	});
};
const oldPassword = () => [
	{ createdAt: at(5), item: login('A', 'strong-new') },
	{ createdAt: at(300), item: login('A', 'strong-old') },
];

test('stale counts from the last password change in the history, not from the last save', async () => {
	stalePair('a', at(5));
	listed.history.mockResolvedValue(oldPassword());
	setStaleDays('v1', 180);
	onTestFinished(() => setStaleDays('v1', 0));
	const health = useHealthStore();
	expect(health.stale()).toEqual([]);
	await health.run();
	expect(health.stale()).toEqual(['a']);
	// A later save (a new password) drops the age at once, without a run.
	stalePair('a', at(0));
	expect(health.stale()).toEqual([]);
	health.clear();
	stalePair('a', at(5));
	expect(health.stale()).toEqual([]);
});

test('a second run asks for the history only of items saved since', async () => {
	stalePair('a', at(5));
	listed.history.mockResolvedValue(oldPassword());
	setStaleDays('v1', 180);
	onTestFinished(() => setStaleDays('v1', 0));
	const health = useHealthStore();
	await health.run();
	await health.run();
	expect(listed.history).toHaveBeenCalledOnce();
	stalePair('a', at(1));
	await health.run();
	expect(listed.history).toHaveBeenCalledTimes(2);
});

test('no history request for an item stale by editedAt or in a vault without a period', async () => {
	stalePair('old', at(400));
	stalePair('off', at(5), 'v2');
	setStaleDays('v1', 180);
	onTestFinished(() => setStaleDays('v1', 0));
	const health = useHealthStore();
	await health.run();
	expect(listed.history).not.toHaveBeenCalled();
	expect(health.stale()).toEqual(['old']);
});

test('a failing history keeps editedAt, a rate limit ends the requests, progress counts them', async () => {
	for (const id of ['a', 'b', 'c']) stalePair(id, at(5));
	listed.history
		.mockRejectedValueOnce(new Error('boom'))
		.mockRejectedValueOnce(new ApiError('RL', 429));
	setStaleDays('v1', 180);
	onTestFinished(() => setStaleDays('v1', 0));
	const health = useHealthStore();
	const seen: number[] = [];
	const stop = watch(
		() => health.progress.total,
		(total) => seen.push(total),
		{ flush: 'sync' }
	);
	await health.run();
	stop();
	// a failed, b hit the limit, c was never asked.
	expect(listed.history).toHaveBeenCalledTimes(2);
	expect(health.stale()).toEqual([]);
	expect(seen).toContain(3);
});
