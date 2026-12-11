import { expect, test } from 'vitest';
import { createWorkerClient } from './workerClient';

class FakeWorker extends EventTarget {
	posted: unknown[] = [];
	postMessage(message: unknown) {
		this.posted.push(message);
	}
}

function setup() {
	const worker = new FakeWorker();
	return { worker, call: createWorkerClient(worker as unknown as Worker) };
}

test('resolves with the result of the matching id', async () => {
	const { worker, call } = setup();
	const promise = call<number>({ type: 'x' });
	worker.dispatchEvent(
		Object.assign(new Event('message'), { data: { id: 0, result: 7 } })
	);
	await expect(promise).resolves.toBe(7);
});

test('a worker error rejects pending and later calls', async () => {
	const { worker, call } = setup();
	const pending = call({ type: 'x' });
	worker.dispatchEvent(
		Object.assign(new Event('error'), { message: 'boom' })
	);
	await expect(pending).rejects.toThrow('boom');
	await expect(call({ type: 'y' })).rejects.toThrow('boom');
});

test('a messageerror rejects pending calls', async () => {
	const { worker, call } = setup();
	const pending = call({ type: 'x' });
	worker.dispatchEvent(new Event('messageerror'));
	await expect(pending).rejects.toThrow('unreadable');
});

test('an error reply keeps a numeric row', async () => {
	const { worker, call } = setup();
	const promise = call({ type: 'x' });
	worker.dispatchEvent(
		Object.assign(new Event('message'), {
			data: { id: 0, error: 'IMPORT_FORMAT', row: 4 },
		})
	);
	await expect(promise).rejects.toMatchObject({
		message: 'IMPORT_FORMAT',
		row: 4,
	});
});
