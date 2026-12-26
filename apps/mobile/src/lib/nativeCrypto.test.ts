import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { dispatch, dispatchStream } from '../../modules/core/src';
import { BATCH_MAX, createNativeBackend, decode, encode } from './nativeCrypto';

// The wire codec; nativeParity.test.ts checks the requests themselves.
vi.mock('../../modules/core/src', () => ({
	dispatch: vi.fn(),
	dispatchStream: vi.fn(),
}));

beforeEach(() => vi.resetAllMocks());
// Also after a test that timed out.
afterEach(() => vi.useRealTimers());

// What reached the module, as JSON.
const sent = () =>
	vi.mocked(dispatch).mock.calls.map(([json]) => JSON.parse(json) as object);

test('bytes travel as base64, also larger than one spread', () => {
	const big = Uint8Array.from({ length: 100_000 }, (_, i) => i % 251);
	const wire = encode({ key: big, list: [new Uint8Array([1, 2])] });
	expect(wire).toEqual({
		key: { $b64: Buffer.from(big).toString('base64') },
		list: [{ $b64: 'AQI=' }],
	});
	expect(decode(JSON.parse(JSON.stringify(wire)))).toEqual({
		key: big,
		list: [new Uint8Array([1, 2])],
	});
});

test('a lone surrogate goes as U+FFFD, like wasm-bindgen converts it', () => {
	expect(encode(['a\uD800b', { ['k\uDC00']: 'x\uD83D' }])).toEqual([
		'a\uFFFDb',
		{ ['k\uFFFD']: 'x\uFFFD' },
	]);
});

test('only a `bytes` answer turns into byte arrays; user JSON stays as it is', async () => {
	const call = createNativeBackend();
	vi.mocked(dispatch)
		.mockResolvedValueOnce('{"result":{"later":{"$b64":"AAAA"}}}')
		.mockResolvedValueOnce('{"bytes":{"$b64":"AAAA"}}')
		.mockResolvedValueOnce('{}')
		.mockResolvedValueOnce('{"error":"DECRYPT_FAILED"}');
	expect(await call({ type: 'openItem', args: [] })).toEqual({
		later: { $b64: 'AAAA' },
	});
	expect(await call({ type: 'exportKey', args: [] })).toEqual(
		new Uint8Array(3)
	);
	expect(await call({ type: 'lockAll', args: [] })).toBeUndefined();
	await expect(call({ type: 'openItem', args: [] })).rejects.toThrow(
		'DECRYPT_FAILED'
	);
});

test('a block goes to dispatchStream as its own bytes, not its whole buffer', async () => {
	const call = createNativeBackend();
	const block = Uint8Array.from({ length: 32 }, (_, i) => i).subarray(8, 12);
	vi.mocked(dispatchStream)
		.mockResolvedValueOnce({ data: new Uint8Array([9]).buffer })
		.mockResolvedValueOnce({
			data: new ArrayBuffer(0),
			error: 'UNKNOWN_STREAM',
		});
	expect(
		await call({ type: 'fileWriterPush', args: [3, block, true] })
	).toEqual(new Uint8Array([9]));
	const [type, id, data, last] = vi.mocked(dispatchStream).mock.calls[0];
	expect([type, id, new Uint8Array(data), last]).toEqual([
		'fileWriterPush',
		3,
		new Uint8Array([8, 9, 10, 11]),
		true,
	]);
	await expect(
		call({ type: 'fileReaderPush', args: [3, block] })
	).rejects.toThrow('UNKNOWN_STREAM');
	expect(vi.mocked(dispatchStream).mock.calls[1][3]).toBe(false);
});

test('requests of one turn go as one batch', async () => {
	const call = createNativeBackend();
	vi.mocked(dispatch).mockResolvedValueOnce(
		'{"result":[{"result":5},{"bytes":{"$b64":"AAAA"}},{}]}'
	);
	const answers = Promise.all([
		call({ type: 'newSymmetricKey', args: [] }),
		call({ type: 'sha256', args: [new Uint8Array([1, 2])] }),
		call({ type: 'releaseKey', args: [5] }),
	]);
	expect(await answers).toEqual([5, new Uint8Array(3), undefined]);
	expect(sent()).toEqual([
		{
			type: 'batch',
			args: [
				[
					{ type: 'newSymmetricKey', args: [] },
					{ type: 'sha256', args: [{ $b64: 'AQI=' }] },
					{ type: 'releaseKey', args: [5] },
				],
			],
		},
	]);
});

test('a lone request goes as it is', async () => {
	const call = createNativeBackend();
	vi.mocked(dispatch).mockResolvedValueOnce('{"result":7}');
	expect(await call({ type: 'newSymmetricKey', args: [] })).toBe(7);
	expect(sent()).toEqual([{ type: 'newSymmetricKey', args: [] }]);
});

test('one error rejects only its request', async () => {
	const call = createNativeBackend();
	vi.mocked(dispatch).mockResolvedValueOnce(
		'{"result":[{"result":1},{"error":"DECRYPT_FAILED"},{"result":3}]}'
	);
	const [a, b, c] = await Promise.allSettled(
		[1, 2, 3].map((i) => call({ type: 'openItem', args: [i] }))
	);
	expect(a).toEqual({ status: 'fulfilled', value: 1 });
	expect(b).toEqual({
		status: 'rejected',
		reason: new Error('DECRYPT_FAILED'),
	});
	expect(c).toEqual({ status: 'fulfilled', value: 3 });
});

test('a failed batch rejects all of it', async () => {
	const call = createNativeBackend();
	vi.mocked(dispatch).mockResolvedValueOnce('{"error":"INTERNAL"}');
	const all = await Promise.allSettled(
		[1, 2].map((i) => call({ type: 'openItem', args: [i] }))
	);
	expect(all).toEqual([
		{ status: 'rejected', reason: new Error('INTERNAL') },
		{ status: 'rejected', reason: new Error('INTERNAL') },
	]);
});

test('more than BATCH_MAX go in several batches, in order', async () => {
	const call = createNativeBackend();
	type Batch = { args: [{ args: [number] }[]] };
	vi.mocked(dispatch).mockImplementation(async (json) => {
		const list = (JSON.parse(json) as Batch).args[0];
		return JSON.stringify({
			result: list.map((r) => ({ result: r.args[0] })),
		});
	});
	const n = BATCH_MAX * 2 + 201;
	const answers = await Promise.all(
		Array.from({ length: n }, (_, i) => call({ type: 'echo', args: [i] }))
	);
	expect(answers).toEqual(Array.from({ length: n }, (_, i) => i));
	const batches = (sent() as Batch[]).map((b) => b.args[0]);
	expect(batches.map((b) => b.length)).toEqual([500, 500, 201]);
	expect(batches.flat().map((r) => r.args[0])).toEqual(answers);
});

test('a stream push waits for what was asked before it', async () => {
	const call = createNativeBackend();
	vi.mocked(dispatch).mockResolvedValueOnce('{"result":{}}');
	vi.mocked(dispatchStream).mockResolvedValueOnce({
		data: new Uint8Array([9]).buffer,
	});
	const opened = call({ type: 'openItem', args: [] });
	const pushed = call({
		type: 'fileWriterPush',
		args: [3, new Uint8Array([1]), true],
	});
	expect(await Promise.all([opened, pushed])).toEqual([
		{},
		new Uint8Array([9]),
	]);
	expect(sent()).toEqual([{ type: 'openItem', args: [] }]);
	expect(vi.mocked(dispatch).mock.invocationCallOrder[0]).toBeLessThan(
		vi.mocked(dispatchStream).mock.invocationCallOrder[0]
	);
});

test('awaited calls one after another need no timer', async () => {
	vi.useFakeTimers();
	const call = createNativeBackend();
	vi.mocked(dispatch).mockResolvedValue('{"result":1}');
	for (let i = 0; i < 20; i++)
		expect(await call({ type: 'newSymmetricKey', args: [] })).toBe(1);
	expect(vi.mocked(dispatch)).toHaveBeenCalledTimes(20);
});

test('a batch answer with an answer missing rejects all of it', async () => {
	const call = createNativeBackend();
	vi.mocked(dispatch).mockResolvedValueOnce('{"result":[{"result":1}]}');
	const all = await Promise.allSettled(
		[1, 2].map((i) => call({ type: 'openItem', args: [i] }))
	);
	expect(all).toEqual([
		{ status: 'rejected', reason: new Error('INTERNAL') },
		{ status: 'rejected', reason: new Error('INTERNAL') },
	]);
});

test('a request after a stream push goes after the block', async () => {
	const call = createNativeBackend();
	vi.mocked(dispatchStream).mockResolvedValueOnce({
		data: new Uint8Array([9]).buffer,
	});
	vi.mocked(dispatch).mockResolvedValueOnce('{"result":{}}');
	const pushed = call({
		type: 'fileWriterPush',
		args: [3, new Uint8Array([1]), true],
	});
	const opened = call({ type: 'openItem', args: [] });
	await Promise.all([pushed, opened]);
	expect(vi.mocked(dispatchStream).mock.invocationCallOrder[0]).toBeLessThan(
		vi.mocked(dispatch).mock.invocationCallOrder[0]
	);
});
