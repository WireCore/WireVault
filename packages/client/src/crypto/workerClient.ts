type Reply = { id: number; result?: unknown; error?: string; row?: number };
type Pending = { resolve: (value: never) => void; reject: (e: Error) => void };

/// Request/answer over a worker. A worker that fails (script does not load,
/// throws at top level, sends an unreadable message) rejects every pending
/// call and every later one, so nothing waits forever.
export function createWorkerClient(worker: Worker) {
	const pending = new Map<number, Pending>();
	let failure: Error | undefined;
	let nextId = 0;

	const fail = (message: string) => {
		failure = new Error(message);
		for (const { reject } of pending.values()) reject(failure);
		pending.clear();
	};

	worker.addEventListener('message', (event: MessageEvent<Reply>) => {
		const entry = pending.get(event.data.id);
		if (!entry) return;
		pending.delete(event.data.id);
		if (event.data.error)
			entry.reject(
				Object.assign(
					new Error(event.data.error),
					typeof event.data.row === 'number'
						? { row: event.data.row }
						: {}
				)
			);
		else entry.resolve(event.data.result as never);
	});
	worker.addEventListener('error', (event: ErrorEvent) =>
		fail(event.message || 'worker failed')
	);
	worker.addEventListener('messageerror', () =>
		fail('worker sent an unreadable message')
	);

	return function call<T>(request: object): Promise<T> {
		if (failure) return Promise.reject(failure);
		const id = nextId++;
		return new Promise<T>((resolve, reject) => {
			pending.set(id, { resolve, reject });
			worker.postMessage({ id, ...request });
		});
	};
}
