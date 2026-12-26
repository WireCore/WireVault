/* eslint-disable security/detect-object-injection -- the names are the code's own, never input */
/// Timings for the large-vault measurement (apps/mobile/e2e/perf): only a
/// build with `EXPO_PUBLIC_WV_PERF=1` (inlined by Expo at bundle time)
/// collects them, and `report` writes them as one `WV-PERF {…}` line to the
/// device log (logcat `ReactNativeJS`); nothing leaves the device. Without
/// it every function does nothing, except that `span` still runs.

const on = process.env.EXPO_PUBLIC_WV_PERF === '1';

let start: number | undefined;
let marks: Record<string, number> = {};
// A span that runs more than once (each write of the copy) adds up.
let spans: Record<string, number> = {};
let calls: Record<string, { n: number; ms: number }> = {};
let crossings = { n: 0, ms: 0 };

const now = () => performance.now();

export const perf = {
	on,
	/// Milliseconds since the first mark after the last report.
	mark(name: string) {
		if (!on) return;
		start ??= now();
		marks[name] = now() - start;
	},
	async span<T>(name: string, run: () => Promise<T>): Promise<T> {
		if (!on) return run();
		const began = now();
		try {
			return await run();
		} finally {
			spans[name] = (spans[name] ?? 0) + now() - began;
		}
	},
	/// One request to the core, by its type.
	call(type: string, ms: number) {
		if (!on) return;
		const count = (calls[type] ??= { n: 0, ms: 0 });
		count.n++;
		count.ms += ms;
	},
	/// One crossing of the native bridge (`dispatch`).
	bridge(ms: number) {
		if (!on) return;
		crossings.n++;
		crossings.ms += ms;
	},
	report() {
		if (!on) return;
		const rounded = (o: Record<string, number>) =>
			Object.fromEntries(
				Object.entries(o).map(([k, ms]) => [k, Math.round(ms)])
			);
		// eslint-disable-next-line no-console -- timings and counts only, never a value
		console.log(
			`WV-PERF ${JSON.stringify({
				marks: rounded(marks),
				spans: rounded(spans),
				calls: Object.fromEntries(
					Object.entries(calls).map(([k, c]) => [
						k,
						{ n: c.n, ms: Math.round(c.ms) },
					])
				),
				bridge: { n: crossings.n, ms: Math.round(crossings.ms) },
			})}`
		);
		start = undefined;
		marks = {};
		spans = {};
		calls = {};
		crossings = { n: 0, ms: 0 };
	},
};
