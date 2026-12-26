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

const STREAM_PUSH = new Set(['fileWriterPush', 'fileReaderPush']);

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
	const backend = async <T>(request: object) => {
		const { type, args } = request as { type: string; args: unknown[] };
		if (STREAM_PUSH.has(type)) {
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
		const json = JSON.stringify({ type, args: encode(args) });
		const sent = performance.now();
		const reply = JSON.parse(await dispatch(json)) as {
			result?: unknown;
			bytes?: unknown;
			error?: string;
		};
		perf.bridge(performance.now() - sent);
		if (reply.error !== undefined) throw new Error(reply.error);
		return ('bytes' in reply ? decode(reply.bytes) : reply.result) as T;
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
