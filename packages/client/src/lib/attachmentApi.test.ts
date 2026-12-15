import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileBlockSize, sealedFileBlockSize } from '@wirevault/core-wasm';
import { beforeAll, expect, test } from 'vitest';
import { createCryptoApi } from '../crypto/cryptoApi';
import { createInProcessBackend } from '../crypto/inProcess';
import {
	BLOCK,
	SEALED_BLOCK,
	forEachBlock,
	openStream,
	sealStream,
	sealedSize,
} from './attachmentApi';

const wasm = readFileSync(
	resolve(import.meta.dirname, '../../../core-wasm/pkg/core_bg.wasm')
);
const api = createCryptoApi(createInProcessBackend(wasm));
const ID = '01890a5d-ac96-774b-bcce-b302099a8057';

beforeAll(() => api.newSymmetricKey());

// A stream of `data` in pieces of `chunk` bytes (a network answer).
const streamOf = (data: Uint8Array, chunk = 65_536) =>
	new ReadableStream<Uint8Array>({
		start(controller) {
			for (let at = 0; at < data.length; at += chunk)
				controller.enqueue(data.slice(at, at + chunk));
			controller.close();
		},
	});
const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251);
const joined = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const concat = (parts: Uint8Array[]) => {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
};

test('the block sizes are the core’s', () => {
	expect(BLOCK).toBe(fileBlockSize());
	expect(SEALED_BLOCK).toBe(sealedFileBlockSize());
});

test('a file seals and opens again whole, at every size around the blocks', async () => {
	const key = await api.newSymmetricKey();
	for (const size of [0, 1, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK + 5]) {
		const plain = bytes(size);
		const seen: number[] = [];
		const sealed = await sealStream(
			api,
			key,
			ID,
			streamOf(plain, 300_007),
			size,
			(share) => seen.push(share)
		);
		// The upload's Content-Length is known before sealing.
		expect(sealed.size).toBe(sealedSize(size));
		expect(seen.at(-1)).toBe(1);
		const parts = await openStream(
			api,
			key,
			ID,
			streamOf(await joined(sealed), 99_991)
		);
		expect(concat(parts)).toEqual(plain);
	}
});

test('a stream cut at a block boundary or inside a block, or of another id, gives nothing', async () => {
	const key = await api.newSymmetricKey();
	const sealed = await joined(
		await sealStream(
			api,
			key,
			ID,
			streamOf(bytes(2 * BLOCK + 5)),
			2 * BLOCK + 5
		)
	);
	for (const cut of [SEALED_BLOCK, 2 * SEALED_BLOCK, SEALED_BLOCK + 100, 0])
		await expect(
			openStream(api, key, ID, streamOf(sealed.slice(0, cut)))
		).rejects.toThrow('DECRYPT_FAILED');
	await expect(
		openStream(
			api,
			key,
			'01890a5d-ac96-774b-bcce-b302099a8058',
			streamOf(sealed)
		)
	).rejects.toThrow('DECRYPT_FAILED');
});

test('a source longer or shorter than announced fails', async () => {
	const key = await api.newSymmetricKey();
	await expect(
		sealStream(api, key, ID, streamOf(bytes(10)), 9)
	).rejects.toThrow('FILE_CHANGED');
	await expect(
		sealStream(api, key, ID, streamOf(bytes(10)), 11)
	).rejects.toThrow('FILE_CHANGED');
});

test('blocks of a source of unknown size: full ones until the end, the last one marked', async () => {
	const seen: [number, boolean][] = [];
	const push = async (block: Uint8Array, last: boolean) =>
		void seen.push([block.length, last]);
	await forEachBlock(streamOf(bytes(2 * BLOCK), 7), push);
	expect(seen).toEqual([
		[BLOCK, false],
		[BLOCK, true],
	]);
	seen.length = 0;
	await forEachBlock(streamOf(new Uint8Array(0)), push);
	expect(seen).toEqual([[0, true]]);
});

test('lockAll frees the live block streams with their key copies', async () => {
	const key = await api.newSymmetricKey();
	const writer = await api.fileWriterOpen(key, 'attachment', ID);
	const reader = await api.fileReaderOpen(key, 'attachment', ID);
	await api.lockAll();
	// Gone, not only refused: the streams themselves were freed.
	await expect(api.fileWriterPush(writer, bytes(1), true)).rejects.toThrow(
		'UNKNOWN_STREAM'
	);
	await expect(api.fileReaderPush(reader, bytes(41))).rejects.toThrow(
		'UNKNOWN_STREAM'
	);
	await expect(api.fileStreamFinish(writer)).rejects.toThrow(
		'UNKNOWN_STREAM'
	);
});
