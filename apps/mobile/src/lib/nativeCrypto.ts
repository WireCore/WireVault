import type { CryptoBackend } from '@wirevault/client';
import { dispatch, dispatchStream } from '../../modules/core/src';
import { perf } from './perf';

// The crypto backend of the app: the requests of the web app's crypto
// worker (`{ type, args }`, packages/client/src/crypto/crypto.worker.ts),
// answered by the Rust core in `crates/core-native` on its own thread.
//
// On the wire (crates/core-native/src/lib.rs): the request is JSON, a
// `Uint8Array` anywhere in `args` becomes `{ "$b64": "<base64>" }`. The
// answer is `{}` (nothing), `{ result }` (JSON as is), `{ bytes }` (JSON in
// which every `{ "$b64" }` is a `Uint8Array` again) or `{ error }` (the
// core's error code). A block of a file stream skips JSON: it goes to
// `dispatchStream` as an `ArrayBuffer`, so a large attachment moves one
// block at a time and never as base64.
//
// The requests of one JS turn cross the bridge together, as
// `{ type: 'batch', args: [[request, ...]] }` answered by
// `{ result: [answer, ...] }` (one answer each, in order): a vault of
// 10 000 items opens in a few dozen crossings instead of 20 000. A lone
// request goes as it is.
//
// No timer collects them: on Android a timer fires on the next frame
// (~16 ms), which every awaited lone call (rotation's loops) would pay.
// Microtasks instead, re-checked until one passes without a new request:
// the continuations of an answered batch reach their next request through
// several `await`s, and all of them should make the next batch. Each
// backend instance has its own queue; dependent calls await each other, so
// the order across instances does not matter.

const STREAM_PUSH = new Set(['fileWriterPush', 'fileReaderPush']);
/// Requests per crossing: keeps one answer string (and the time the core
/// thread is busy with it) bounded.
export const BATCH_MAX = 500;

type Reply = { result?: unknown; bytes?: unknown; error?: string };
type Waiting = {
	request: { type: string; args: unknown };
	resolve: (value: unknown) => void;
	reject: (error: unknown) => void;
};

function settle(w: Waiting, reply: Reply) {
	if (reply.error !== undefined) w.reject(new Error(reply.error));
	else w.resolve('bytes' in reply ? decode(reply.bytes) : reply.result);
}

function toB64(bytes: Uint8Array) {
	let text = '';
	// Chunks: a spread of a whole block would overflow the argument limit.
	for (let i = 0; i < bytes.length; i += 0x8000)
		text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(text);
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/// Arguments for the wire: byte arrays as `{ $b64 }`. A lone UTF-16
/// surrogate (text cut inside an emoji) becomes U+FFFD, as wasm-bindgen
/// converts it for core-wasm; JSON could not carry it to Rust.
export function encode(v: unknown): unknown {
	if (typeof v === 'string') return v.toWellFormed();
	if (v instanceof Uint8Array) return { $b64: toB64(v) };
	if (Array.isArray(v)) return v.map(encode);
	if (isPlain(v))
		return Object.fromEntries(
			Object.entries(v).map(([k, x]) => [k.toWellFormed(), encode(x)])
		);
	return v;
}

/// A `{ bytes }` answer back to byte arrays.
export function decode(v: unknown): unknown {
	if (isPlain(v)) {
		const keys = Object.keys(v);
		if (
			keys.length === 1 &&
			keys[0] === '$b64' &&
			typeof v.$b64 === 'string'
		)
			return Uint8Array.from(atob(v.$b64), (c) => c.charCodeAt(0));
		return Object.fromEntries(
			Object.entries(v).map(([k, x]) => [k, decode(x)])
		);
	}
	return Array.isArray(v) ? v.map(decode) : v;
}

export function createNativeBackend(): CryptoBackend {
	let queue: Waiting[] = [];
	const send = async (chunk: Waiting[]) => {
		const lone = chunk.length === 1;
		try {
			const json = JSON.stringify(
				lone
					? chunk[0].request
					: { type: 'batch', args: [chunk.map((w) => w.request)] }
			);
			const sent = performance.now();
			const reply = JSON.parse(await dispatch(json)) as Reply;
			perf.bridge(performance.now() - sent);
			// A failed batch (`{ error }`) fails each of its requests.
			if (lone || reply.error !== undefined) {
				chunk.forEach((w) => settle(w, reply));
				return;
			}
			const answers = reply.result as Reply[];
			// One answer missing would leave its request waiting forever.
			if (!Array.isArray(answers) || answers.length !== chunk.length)
				throw new Error('INTERNAL');
			answers.forEach((r, i) =>
				// eslint-disable-next-line security/detect-object-injection -- an index, never input
				settle(chunk[i], r)
			);
		} catch (error) {
			chunk.forEach((w) => w.reject(error));
		}
	};
	// `dispatch` is called synchronously in `send`: the core gets the
	// requests in the order they were made.
	let scheduled = false;
	let seen = 0;
	const settled = () => {
		if (queue.length !== seen) {
			seen = queue.length;
			queueMicrotask(settled);
			return;
		}
		scheduled = false;
		flush();
	};
	const flush = () => {
		const all = queue;
		queue = [];
		for (let i = 0; i < all.length; i += BATCH_MAX)
			void send(all.slice(i, i + BATCH_MAX));
	};
	const backend = async <T>(request: object) => {
		const { type, args } = request as { type: string; args: unknown[] };
		if (STREAM_PUSH.has(type)) {
			// What was asked before the block must reach the core first.
			flush();
			const [id, data, last] = args as [number, Uint8Array, boolean?];
			const reply = await dispatchStream(
				type,
				id,
				data.slice().buffer,
				last ?? false
			);
			if (reply.error !== undefined) throw new Error(reply.error);
			return new Uint8Array(reply.data) as T;
		}
		return new Promise<T>((resolve, reject) => {
			if (!scheduled) {
				scheduled = true;
				seen = queue.length;
				queueMicrotask(settled);
			}
			queue.push({
				request: { type, args: encode(args) },
				resolve: resolve as (value: unknown) => void,
				reject,
			});
		});
	};
	if (!perf.on) return backend;
	// The large-vault measurement: each request's whole time, by its type.
	return async <T>(request: object) => {
		const began = performance.now();
		try {
			return await backend<T>(request);
		} finally {
			perf.call(
				(request as { type: string }).type,
				performance.now() - began
			);
		}
	};
}
