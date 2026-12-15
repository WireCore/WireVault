import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';
import type { BlockKind } from '../pkg/core.js';

// File block streams, Send, Reverse Send and attachment metadata (vectors
// written by scripts/vectors/send.mjs and scripts/vectors/attachment.mjs).
const {
	FileBlockReader,
	FileBlockWriter,
	fileBlockSize,
	initSync,
	newKeyPair,
	newSendLinkKey,
	newSymmetricKey,
	openAttachmentMeta,
	openFileBlocks,
	openSendMeta,
	openSendOwnerMeta,
	openSendRequestKey,
	publicKeyOf,
	resealAttachmentMeta,
	sealAttachmentMeta,
	sealedFileBlockSize,
	sealFileBlocks,
	sealSendMeta,
	sealSendOwnerMeta,
	sealSendRequestKey,
	sendKey,
	sendPasswordKey,
	sendProof,
	unwrapSubmissionKey,
	wrapSubmissionKey,
} = wasm;
const { releaseKey, unsafeExportKey, unsafeKeyHandle } = wasm;

interface Stream {
	key_hex: string;
	kind: BlockKind;
	id: string;
	plaintext_hex: string;
	stream_hex: string;
}
interface SendCase {
	id: string;
	link_key_hex: string;
	password: string | null;
	salt_hex: string;
	params: { m: number; t: number; p: number };
	password_key_hex: string;
	proof_hex: string;
	content_key_hex: string;
	text: Stream;
	meta_plaintext: string;
	meta_envelope: string;
}
interface RequestCase {
	id: string;
	data_key_hex: string;
	request_private_hex: string;
	sealed_private_key: string;
	submission: { key_hex: string; envelope: string };
	submission_meta_plaintext: string;
	submission_meta_envelope: string;
	submission_text: Stream;
}
interface AttachmentCase {
	item_id: string;
	attachment_id: string;
	item_key_hex: string;
	new_item_key_hex: string;
	file_key_hex: string;
	name: string;
	size: number;
	mime: string;
	envelope: string;
	resealed_envelope: string;
	huge_size_envelope: string;
	file: Stream;
}
const read = (name: string): unknown =>
	JSON.parse(
		readFileSync(
			new URL(
				`../../../crates/core/tests/vectors/${name}.json`,
				import.meta.url
			),
			'utf8'
		)
	);
const send = read('send') as {
	streams: Stream[];
	sends: SendCase[];
	requests: RequestCase[];
	owner_metas: {
		id: string;
		data_key_hex: string;
		plaintext: string;
		envelope: string;
	}[];
};
const attachment = read('attachment') as { attachments: AttachmentCase[] };
const unhex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));
const handle = (s: string) => unsafeKeyHandle(unhex(s));

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

// A small stream vector opens to its plaintext.
function checkStream(v: Stream) {
	expect(
		openFileBlocks(handle(v.key_hex), v.kind, v.id, unhex(v.stream_hex))
	).toEqual(unhex(v.plaintext_hex));
}

test('vector streams open; the sizes are 1 MiB blocks', () => {
	for (const v of send.streams) checkStream(v);
	expect(fileBlockSize()).toBe(1 << 20);
	expect(sealedFileBlockSize()).toBe((1 << 20) + 40);
});

// Every block through a fresh reader, then finish: the plaintext.
function readAll(key: number, blocks: Uint8Array[]) {
	const reader = new FileBlockReader(key, 'send', 's1');
	const out = blocks.map((b) => reader.push(b));
	reader.finish();
	return new Uint8Array(Buffer.concat(out));
}

test('a multi-block stream: whole buffer, writer and reader, and tampering', () => {
	const key = newSymmetricKey();
	const size = fileBlockSize();
	const plain = new Uint8Array(2 * size + 5).map((_, i) => i % 251);
	const stream = sealFileBlocks(key, 'send', 's1', plain);
	expect(openFileBlocks(key, 'send', 's1', stream)).toEqual(plain);
	const sealedSize = sealedFileBlockSize();
	const blocks = [0, 1, 2].map((i) =>
		stream.subarray(i * sealedSize, (i + 1) * sealedSize)
	);
	expect(readAll(key, blocks)).toEqual(plain);

	const writer = new FileBlockWriter(key, 'send', 's1');
	const written = [0, 1, 2].map((i) =>
		writer.push(plain.subarray(i * size, (i + 1) * size), i === 2)
	);
	writer.finish();
	expect(() => writer.push(new Uint8Array(1), true)).toThrow('INVALID_INPUT');
	expect(readAll(key, written)).toEqual(plain);
	expect(() =>
		new FileBlockWriter(key, 'send', 's1').push(plain.subarray(0, 3), false)
	).toThrow('INVALID_INPUT');

	// Cut at a block boundary: both blocks open, finish refuses.
	const cut = new FileBlockReader(key, 'send', 's1');
	cut.push(blocks[0]);
	cut.push(blocks[1]);
	expect(() => cut.finish()).toThrow('DECRYPT_FAILED');
	// After the last block nothing more; out of order and duplicates fail.
	for (const bad of [
		[...blocks, blocks[2]],
		[blocks[1], blocks[0], blocks[2]],
		[blocks[0], blocks[0], blocks[1], blocks[2]],
		[blocks[0], blocks[2]],
	]) {
		expect(() => readAll(key, bad)).toThrow('DECRYPT_FAILED');
	}
	const join = (...parts: Uint8Array[]) =>
		new Uint8Array(Buffer.concat(parts));
	for (const bad of [
		join(blocks[1], blocks[0], blocks[2]),
		join(blocks[0], blocks[1]),
	]) {
		expect(() => openFileBlocks(key, 'send', 's1', bad)).toThrow(
			'DECRYPT_FAILED'
		);
	}
	expect(() => openFileBlocks(key, 'attachment', 's1', stream)).toThrow(
		'DECRYPT_FAILED'
	);
	expect(() =>
		openFileBlocks(key, 'other' as BlockKind, 's1', stream)
	).toThrow('INVALID_INPUT');

	// A released key stops a reader that was made with it.
	const temp = newSymmetricKey();
	const reader = new FileBlockReader(temp, 'send', 's1');
	releaseKey(temp);
	expect(() => reader.push(blocks[0])).toThrow('UNKNOWN_KEY_HANDLE');
});

test('send vectors: password key, proof, content key, text and meta', () => {
	for (const v of send.sends) {
		const pw =
			v.password === null
				? undefined
				: sendPasswordKey(
						v.password,
						unhex(v.salt_hex),
						v.params.m,
						v.params.t,
						v.params.p
					);
		if (pw !== undefined) {
			expect(unsafeExportKey(pw)).toEqual(unhex(v.password_key_hex));
			expect(sendProof(unhex(v.link_key_hex), pw)).toEqual(
				unhex(v.proof_hex)
			);
		}
		const key = sendKey(unhex(v.link_key_hex), pw);
		expect(unsafeExportKey(key)).toEqual(unhex(v.content_key_hex));
		checkStream(v.text);
		expect(
			new TextDecoder().decode(openSendMeta(key, v.meta_envelope, v.id))
		).toBe(v.meta_plaintext);
		expect(() => openSendMeta(key, v.meta_envelope, 'other')).toThrow(
			'DECRYPT_FAILED'
		);
	}
});

test('a new send opens with its link key and password key only', () => {
	const link = newSendLinkKey();
	expect(link).toHaveLength(32);
	const pw = sendPasswordKey('pw', new Uint8Array(16), 19456, 2, 1);
	const key = sendKey(link, pw);
	const stream = sealFileBlocks(
		key,
		'send',
		's9',
		new TextEncoder().encode('hi')
	);
	const meta = sealSendMeta(key, 's9', new TextEncoder().encode('{}'));
	expect(openSendMeta(sendKey(link, pw), meta, 's9')).toEqual(
		new TextEncoder().encode('{}')
	);
	expect(() => openFileBlocks(sendKey(link), 'send', 's9', stream)).toThrow(
		'DECRYPT_FAILED'
	);
	// The proof changes with the link key.
	expect(sendProof(link, pw)).not.toEqual(sendProof(newSendLinkKey(), pw));
});

test('reverse send vectors and a new request', () => {
	for (const v of send.requests) {
		const dataKey = handle(v.data_key_hex);
		const request = openSendRequestKey(dataKey, v.sealed_private_key, v.id);
		expect(unsafeExportKey(request)).toEqual(unhex(v.request_private_hex));
		const content = unwrapSubmissionKey(
			request,
			v.submission.envelope,
			v.id
		);
		expect(unsafeExportKey(content)).toEqual(unhex(v.submission.key_hex));
		expect(
			new TextDecoder().decode(
				openSendMeta(content, v.submission_meta_envelope, v.id)
			)
		).toBe(v.submission_meta_plaintext);
		checkStream(v.submission_text);
	}
	const vault = newSymmetricKey();
	const request = newKeyPair();
	const sealed = sealSendRequestKey(vault, request.handle, 'r9');
	const reopened = openSendRequestKey(vault, sealed, 'r9');
	expect(publicKeyOf(reopened)).toEqual(request.publicKey);
	const content = newSymmetricKey();
	const wrapped = wrapSubmissionKey(content, request.publicKey, 'r9');
	expect(wrapped).toMatch(/^wv1\.x25519-xc20p\./);
	expect(
		unsafeExportKey(unwrapSubmissionKey(reopened, wrapped, 'r9'))
	).toEqual(unsafeExportKey(content));
	expect(() => unwrapSubmissionKey(reopened, wrapped, 'r8')).toThrow(
		'DECRYPT_FAILED'
	);
});

test('owner metadata vectors, and a new one bound to its id', () => {
	const utf8 = new TextEncoder();
	for (const v of send.owner_metas) {
		const key = handle(v.data_key_hex);
		expect(
			new TextDecoder().decode(openSendOwnerMeta(key, v.envelope, v.id))
		).toBe(v.plaintext);
		expect(() => openSendMeta(key, v.envelope, v.id)).toThrow(
			'DECRYPT_FAILED'
		);
	}
	const key = newSymmetricKey();
	const sealed = sealSendOwnerMeta(key, 's9', utf8.encode('{"title":"x"}'));
	expect(sealed).toMatch(/^wv1\.xc20p\./);
	expect(new TextDecoder().decode(openSendOwnerMeta(key, sealed, 's9'))).toBe(
		'{"title":"x"}'
	);
	expect(() => openSendOwnerMeta(key, sealed, 's8')).toThrow(
		'DECRYPT_FAILED'
	);
});

test('attachment vectors: metadata, reseal and the file', () => {
	for (const v of attachment.attachments) {
		for (const [key, envelope] of [
			[v.item_key_hex, v.envelope],
			[v.new_item_key_hex, v.resealed_envelope],
		]) {
			const meta = openAttachmentMeta(
				handle(key),
				envelope,
				v.item_id,
				v.attachment_id
			);
			expect(unsafeExportKey(meta.fileKeyHandle)).toEqual(
				unhex(v.file_key_hex)
			);
			expect([meta.name, meta.size, meta.mime]).toEqual([
				v.name,
				v.size,
				v.mime,
			]);
		}
		// Too big for a JS number: refused, and no file key handle is left.
		const before = newSymmetricKey();
		expect(() =>
			openAttachmentMeta(
				handle(v.item_key_hex),
				v.huge_size_envelope,
				v.item_id,
				v.attachment_id
			)
		).toThrow('INVALID_ENVELOPE');
		expect(newSymmetricKey()).toBe(before + 2);
		checkStream(v.file);
	}
});

test('a new attachment: seal, reseal under a new item key, open', () => {
	const [oldKey, newKey, fileKey] = [
		newSymmetricKey(),
		newSymmetricKey(),
		newSymmetricKey(),
	];
	const sealed = sealAttachmentMeta(
		oldKey,
		fileKey,
		'i1',
		'a1',
		'a.txt',
		3,
		'text/plain'
	);
	const moved = resealAttachmentMeta(oldKey, newKey, sealed, 'i1', 'a1');
	const meta = openAttachmentMeta(newKey, moved, 'i1', 'a1');
	expect(unsafeExportKey(meta.fileKeyHandle)).toEqual(
		unsafeExportKey(fileKey)
	);
	expect(meta.size).toBe(3);
	expect(() => openAttachmentMeta(oldKey, moved, 'i1', 'a1')).toThrow(
		'DECRYPT_FAILED'
	);
	expect(() => openAttachmentMeta(newKey, moved, 'i1', 'a2')).toThrow(
		'DECRYPT_FAILED'
	);
	for (const size of [-1, 1.5]) {
		expect(() =>
			sealAttachmentMeta(oldKey, fileKey, 'i1', 'a1', 'a', size, 'x')
		).toThrow('INVALID_INPUT');
	}
});
