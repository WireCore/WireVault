import { afterEach, describe, expect, it, vi } from 'vitest';

// `perf.on` is read once at load (Expo inlines the variable into the
// bundle), so each case loads the module anew.
async function load(value: string | undefined) {
	vi.resetModules();
	vi.stubEnv('EXPO_PUBLIC_WV_PERF', value);
	return (await import('./perf')).perf;
}

const lines = () => {
	const log = vi.spyOn(console, 'log').mockImplementation(() => {});
	return () => log.mock.calls.map(([line]) => String(line));
};

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('perf', () => {
	it.each([undefined, 'true'])(
		'does nothing but run the span when the variable is %s',
		async (value) => {
			const perf = await load(value);
			const logged = lines();
			expect(perf.on).toBe(false);
			perf.mark('unlock-tap');
			perf.call('openItem', 2);
			perf.bridge(3);
			expect(await perf.span('load', async () => 42)).toBe(42);
			perf.report();
			expect(logged()).toEqual([]);
		}
	);

	it('reports marks, spans, calls and the bridge in one line', async () => {
		vi.useFakeTimers({ now: 1000, toFake: ['Date', 'performance'] });
		const perf = await load('1');
		const logged = lines();
		expect(perf.on).toBe(true);
		perf.call('openItem', 2);
		perf.call('openItem', 2);
		perf.call('openItemKey', 1);
		perf.bridge(3);
		perf.bridge(4);
		perf.mark('unlock-tap');
		vi.advanceTimersByTime(250);
		expect(
			await perf.span('load', async () => {
				vi.advanceTimersByTime(100);
				return 'done';
			})
		).toBe('done');
		perf.mark('list');
		perf.report();
		expect(logged()).toHaveLength(1);
		const [line] = logged();
		expect(line.startsWith('WV-PERF ')).toBe(true);
		expect(JSON.parse(line.slice('WV-PERF '.length))).toEqual({
			marks: { 'unlock-tap': 0, list: 350 },
			spans: { load: 100 },
			calls: {
				openItem: { n: 2, ms: 4 },
				openItemKey: { n: 1, ms: 1 },
			},
			bridge: { n: 2, ms: 7 },
		});
	});

	it('adds up a span that runs more than once, also when it fails', async () => {
		vi.useFakeTimers({ now: 0, toFake: ['Date', 'performance'] });
		const perf = await load('1');
		const logged = lines();
		await perf.span('copy-write', async () => vi.advanceTimersByTime(5));
		await expect(
			perf.span('copy-write', async () => {
				vi.advanceTimersByTime(7);
				throw new Error('full');
			})
		).rejects.toThrow('full');
		perf.report();
		expect(
			(JSON.parse(logged()[0].slice(8)) as { spans: unknown }).spans
		).toEqual({
			'copy-write': 12,
		});
	});

	it('starts empty after a report', async () => {
		vi.useFakeTimers({ now: 0, toFake: ['Date', 'performance'] });
		const perf = await load('1');
		const logged = lines();
		perf.mark('unlock-tap');
		perf.call('openItem', 2);
		perf.bridge(2);
		await perf.span('sync', async () => vi.advanceTimersByTime(9));
		perf.report();
		vi.advanceTimersByTime(1000);
		perf.mark('list');
		perf.report();
		expect(JSON.parse(logged()[1].slice(8))).toEqual({
			marks: { list: 0 },
			spans: {},
			calls: {},
			bridge: { n: 0, ms: 0 },
		});
	});
});
