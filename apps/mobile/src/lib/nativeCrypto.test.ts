import { expect, test, vi } from 'vitest';
import { dispatch, dispatchStream } from '../../modules/core/src';
import { createNativeBackend, decode, encode } from './nativeCrypto';

// The wire codec; nativeParity.test.ts checks the requests themselves.
vi.mock('../../modules/core/src', () => ({
	dispatch: vi.fn(),
	dispatchStream: vi.fn(),
}));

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
