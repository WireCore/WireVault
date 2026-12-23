import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
// eslint-disable-next-line no-restricted-syntax -- the test's stand-ins for the mobile extras
import { unsafeExportKey, unsafeKeyHandle } from '@wirevault/core-wasm';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import { dispatch, dispatchStream } from '../../modules/core/src';
import { createNativeBackend, decode, encode } from './nativeCrypto';
import { parityCases, type Flags } from './nativeParity.cases';

// core-native must answer every request as core-wasm does. One transcript
// (`crates/core-native/tests/parity.json`) holds the requests and core-wasm's
// answers; the Rust test `parity.rs` sends the same requests to the native
// dispatcher. Random answers (nonces, new keys) are compared by shape, and
// each side opens what the other side sealed: the Rust test core-wasm's
// recorded values, this test core-native's (`parity-native.json`, written
// by the Rust test). Re-record after a change of the cases:
//   PARITY_RECORD=1 npx vitest run src/lib/nativeParity.test.ts
//   PARITY_RECORD=1 cargo test -p wirevault-core-native --test parity
vi.mock('../../modules/core/src', () => ({
	dispatch: vi.fn(),
	dispatchStream: vi.fn(),
}));

type Wire = { result?: unknown; bytes?: unknown; error?: string };
type Step = { type: string; args: unknown[]; response: Wire } & Flags;

const dir = resolve(
	import.meta.dirname,
	'../../../../crates/core-native/tests'
);
const transcriptPath = resolve(dir, 'parity.json');
const nativePath = resolve(dir, 'parity-native.json');
const recording = process.env.PARITY_RECORD === '1';

const wasm = createInProcessBackend(
	readFileSync(
		resolve(
			import.meta.dirname,
			'../../../../packages/core-wasm/pkg/core_bg.wasm'
		)
	),
	{
		importKey: unsafeKeyHandle,
		exportKey: unsafeExportKey,
		sha256: (data: Uint8Array) =>
			new Uint8Array(createHash('sha256').update(data).digest()),
	}
);

const hasBytes = (v: unknown): boolean =>
	v instanceof Uint8Array ||
	(typeof v === 'object' && v !== null && Object.values(v).some(hasBytes));

// The answer as the native dispatcher sends it.
async function wire(type: string, args: unknown[]): Promise<Wire> {
	try {
		const value = await wasm({ type, args });
		if (value === undefined) return {};
		// JSON drops `undefined` properties, as the dispatcher leaves them out.
		return JSON.parse(
			JSON.stringify(
				hasBytes(value) ? { bytes: encode(value) } : { result: value }
			)
		) as Wire;
	} catch (error) {
		return { error: (error as Error).message };
	}
}

// Envelopes keep their kind and length; other strings only their type.
function shape(v: unknown): unknown {
	if (typeof v === 'string')
		return /^wv1\.[^.]+\./.test(v)
			? `${v.split('.', 2).join('.')}:${v.length}`
			: 'string';
	if (Array.isArray(v)) return v.map(shape);
	if (typeof v === 'object' && v !== null)
		return Object.fromEntries(
			Object.entries(v).map(([k, x]) =>
				k === '$b64'
					? [k, `bytes:${atob(x as string).length}`]
					: [k, shape(x)]
			)
		);
	return v;
}

// Strings of `from` that differ in `to`: what later requests swap.
function pairs(from: unknown, to: unknown, out: Map<string, string>) {
	if (typeof from === 'string' && typeof to === 'string') {
		if (from !== to) out.set(from, to);
	} else if (typeof from === 'object' && from && typeof to === 'object' && to)
		for (const [k, v] of Object.entries(from))
			pairs(v, (to as Record<string, unknown>)[k], out);
}

const swap = (v: unknown, subs: Map<string, string>): unknown =>
	typeof v === 'string'
		? (subs.get(v) ?? v)
		: Array.isArray(v)
			? v.map((x) => swap(x, subs))
			: typeof v === 'object' && v !== null
				? Object.fromEntries(
						Object.entries(v).map(([k, x]) => [k, swap(x, subs)])
					)
				: v;

test.runIf(recording)(
	'records the transcript from core-wasm',
	async () => {
		const steps: Step[] = [];
		await parityCases(async (type, args, flags = {}) => {
			const response = await wire(type, args);
			steps.push({
				type,
				args: encode(args) as unknown[],
				response,
				...flags,
			});
			return 'error' in response
				? response
				: decode(response.bytes ?? response.result);
		});
		writeFileSync(transcriptPath, JSON.stringify(steps, null, '\t') + '\n');
	},
	600_000
);

test.skipIf(recording)(
	'core-native answers the transcript as core-wasm does',
	async () => {
		const text = readFileSync(transcriptPath, 'utf8');
		const steps = JSON.parse(text) as Step[];
		expect(
			existsSync(nativePath),
			'run the Rust test with PARITY_RECORD=1'
		).toBe(true);
		const native = JSON.parse(readFileSync(nativePath, 'utf8')) as {
			transcript: string;
			steps: Partial<Record<string, Wire>>;
		};
		expect(
			native.transcript,
			'parity-native.json is older than parity.json'
		).toBe(createHash('sha256').update(text).digest('hex'));

		const backend = createNativeBackend();
		const subs = new Map<string, string>();
		for (const [i, step] of steps.entries()) {
			const args = swap(step.args, subs) as unknown[];
			const live = await wire(step.type, decode(args) as unknown[]);
			const where = `step ${i} ${step.type}`;
			if (!step.random) {
				expect(live, where).toEqual(step.response);
				// The backend: the request reaches the module as JSON (or as bytes
				// for a block), and the recorded answer comes back as core-wasm's.
				vi.mocked(dispatch).mockImplementationOnce(async (json) => {
					expect(JSON.parse(json), where).toEqual({
						type: step.type,
						args,
					});
					return JSON.stringify(step.response);
				});
				vi.mocked(dispatchStream).mockImplementationOnce(
					async (type, id, data, last) => {
						expect(
							[type, id, new Uint8Array(data), last],
							where
						).toEqual([
							step.type,
							args[0],
							decode(args[1]),
							args[2] ?? false,
						]);
						const r = step.response;
						return {
							data: r.bytes
								? (decode(r.bytes) as Uint8Array).slice().buffer
								: new ArrayBuffer(0),
							error: r.error,
						};
					}
				);
				const answer = backend({
					type: step.type,
					args: decode(args) as unknown[],
				});
				if (step.response.error)
					await expect(answer, where).rejects.toThrow(
						step.response.error
					);
				else
					expect(await answer, where).toEqual(
						decode(step.response.bytes ?? step.response.result)
					);
				vi.mocked(dispatch).mockReset();
				vi.mocked(dispatchStream).mockReset();
				continue;
			}
			expect(shape(live), where).toEqual(shape(step.response));
			const other = step.own ? live : native.steps[String(i)];
			expect(other, `${where}: no native answer recorded`).toBeDefined();
			pairs(step.response, other, subs);
		}
	},
	600_000
);
