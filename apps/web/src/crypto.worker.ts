import init, {
	breachCount,
	breachQuery,
	importSshKey,
} from '@wirevault/core-wasm';
import wasmUrl from '@wirevault/core-wasm/core_bg.wasm?url';
import { selftest } from './selftest';

// Requests carry an `id`; the answer carries it back, with `result` or `error`.
export type WorkerRequest = { id: number } & (
	| { type: 'selftest' }
	| { type: 'ssh'; data: string }
	| { type: 'breachQuery'; password: string }
	| { type: 'breachCount'; body: string; suffix: string }
);

const ready = init(wasmUrl);

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
	const message = event.data;
	const reply = (answer: object) =>
		(self as unknown as Worker).postMessage({ id: message.id, ...answer });
	try {
		await ready;
		switch (message.type) {
			case 'selftest':
				return reply({ result: selftest() });
			case 'ssh':
				return reply({
					result: importSshKey(
						new TextEncoder().encode(message.data)
					),
				});
			case 'breachQuery':
				return reply({ result: breachQuery(message.password) });
			case 'breachCount':
				return reply({
					result: breachCount(message.body, message.suffix),
				});
		}
	} catch (error) {
		reply({
			error: error instanceof Error ? error.message : String(error),
		});
	}
};
