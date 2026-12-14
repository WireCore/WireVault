import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';
import type { BlockKind } from '../pkg/core.js';

// File block streams, Send, Reverse Send and attachment metadata (vectors
// written by scripts/vectors/send.mjs and scripts/vectors/attachment.mjs).
const {
	fileBlockSize,
	initSync,
	newKeyPair,
	newSendLinkKey,
	newSymmetricKey,
	openAttachmentMeta,
	openFileBlock,
	openFileBlocks,
	openSendMeta,
	openSendRequestKey,
	publicKeyOf,
	resealAttachmentMeta,
	sealAttachmentMeta,
	sealedFileBlockSize,
	sealFileBlock,
	sealFileBlocks,
	sealSendMeta,
	sealSendRequestKey,
	sendKey,
	sendPasswordKey,
	sendProof,
	unwrapSubmissionKey,
	wrapSubmissionKey,
} = wasm;
const { unsafeExportKey, unsafeKeyHandle } = wasm;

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
	vault_key_hex: string;
	request_private_hex: string;
	sealed_private_key: string;
	submission: { key_hex: string; envelope: string };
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

test('a multi-block stream opens whole and block by block, and rejects tampering', () => {
	const key = newSymmetricKey();
	const plain = new Uint8Array(2 * fileBlockSize() + 5).map(
		(_, i) => i % 251
	);
	const stream = sealFileBlocks(key, 'send', 's1', plain);
	expect(openFileBlocks(key, 'send', 's1', stream)).toEqual(plain);
	const size = sealedFileBlockSize();
	const blocks = [0, 1, 2].map((i) =>
		stream.subarray(i * size, (i + 1) * size)
	);
	const opened = blocks.map((b, i) =>
		openFileBlock(key, 'send', 's1', i, i === 2, b)
	);
	expect(new Uint8Array(Buffer.concat(opened))).toEqual(plain);
	const join = (...parts: Uint8Array[]) =>
		new Uint8Array(Buffer.concat(parts));
	for (const bad of [
		join(blocks[1], blocks[0], blocks[2]),
		join(blocks[0], blocks[2]),
		join(blocks[0], blocks[1]),
		join(blocks[0], blocks[0], blocks[1], blocks[2]),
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
	expect(() =>
		sealFileBlock(key, 'send', 's1', 0, false, plain.subarray(0, 3))
	).toThrow('INVALID_INPUT');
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
			expect(sendProof(pw)).toEqual(unhex(v.proof_hex));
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
});

test('reverse send vectors and a new request', () => {
	for (const v of send.requests) {
		const vault = handle(v.vault_key_hex);
		const request = openSendRequestKey(vault, v.sealed_private_key, v.id);
		expect(unsafeExportKey(request)).toEqual(unhex(v.request_private_hex));
		const content = unwrapSubmissionKey(
			request,
			v.submission.envelope,
			v.id
		);
		expect(unsafeExportKey(content)).toEqual(unhex(v.submission.key_hex));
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
