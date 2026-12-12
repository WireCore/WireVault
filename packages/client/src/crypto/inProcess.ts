import init from '@wirevault/core-wasm';
import { answerer, type Handler } from './crypto.worker';
import type { CryptoBackend } from './cryptoApi';

/// The crypto backend of a host that cannot start a worker (the extension's
/// MV3 service worker): the worker's requests, answered in this thread.
/// `wasm`: the URL (or bytes) of `core_bg.wasm`; `extra`: the host's own
/// requests.
export function createInProcessBackend(
	wasm: string | URL | BufferSource,
	extra: Record<string, Handler> = {}
): CryptoBackend {
	const ready = init({ module_or_path: wasm });
	const answer = answerer(extra);
	return async <T>(request: object) => {
		await ready;
		const { type, args } = request as { type: string; args: unknown[] };
		return answer(type, args) as T;
	};
}
