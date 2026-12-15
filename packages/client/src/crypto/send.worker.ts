import init, {
	newSymmetricKey,
	openSendMeta,
	releaseKey,
	sealSendMeta,
	sendKey,
	sendPasswordKey,
	sendProof,
	wrapSubmissionKey,
} from '@wirevault/core-wasm';
import { fileStreamHandlers } from './fileStreams';

// The worker of the public Send and request pages: only what opening a
// Send and sealing a submission need, no account or vault key.
const handlers = {
	newSymmetricKey,
	releaseKey,
	sendPasswordKey,
	sendProof,
	sendKey,
	sealSendMeta,
	openSendMeta,
	wrapSubmissionKey,
	...fileStreamHandlers,
} as Record<string, (...args: never[]) => unknown>;

/// Runs this worker's message loop; `wasmUrl` as in `startCryptoWorker`.
export function startSendWorker(wasmUrl: string) {
	const ready = init(wasmUrl);

	self.onmessage = async (
		event: MessageEvent<{ id: number; type: string; args: unknown[] }>
	) => {
		const message = event.data;
		const reply = (answer: object) =>
			(self as unknown as Worker).postMessage({
				id: message.id,
				...answer,
			});
		try {
			await ready;
			const handler = Object.hasOwn(handlers, message.type)
				? handlers[message.type]
				: undefined;
			if (!handler) throw new Error('unknown request ' + message.type);
			reply({ result: handler(...(message.args as never[])) });
		} catch (error) {
			reply({
				error: error instanceof Error ? error.message : String(error),
			});
		}
	};
}
