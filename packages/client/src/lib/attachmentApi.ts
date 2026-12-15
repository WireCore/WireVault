import type { BlockKind } from '@wirevault/core-wasm';
import type { FileStreamApi } from '../crypto/cryptoApi';
import { apiFetch, apiStream } from './http';

/// Attachments of an item (docs/CLIENT.md, Attachments): the file is a block
/// stream (kind `attachment`, object id the attachment id) under its own
/// file key; name, size, type and file key are sealed under the item key.

/// Plaintext bytes per block, and what sealing adds to each block (nonce
/// and tag): the core's `fileBlockSize()` and `sealedFileBlockSize()`.
export const BLOCK = 1024 * 1024;
const OVERHEAD = 40;
export const SEALED_BLOCK = BLOCK + OVERHEAD;

/// Bytes of the sealed stream of `size` plaintext bytes (an empty file is
/// one empty block): the upload's `Content-Length`.
export const sealedSize = (size: number) =>
	size + Math.max(1, Math.ceil(size / BLOCK)) * OVERHEAD;

export type AttachmentDto = {
	id: string;
	size: number;
	meta: string;
	itemKeyVersion: number;
	createdAt: string;
};

const enc = encodeURIComponent;
const path = (itemId: string, id: string) =>
	`/api/v1/items/${enc(itemId)}/attachments/${enc(id)}`;

/// One request with the sealed file as body; `200` for the same upload
/// again (a retry after a lost answer), `201` otherwise.
export async function putAttachment(
	itemId: string,
	id: string,
	body: Blob,
	meta: string,
	itemKeyVersion: number
) {
	const response = await apiStream(path(itemId, id), {
		method: 'PUT',
		headers: {
			'content-type': 'application/octet-stream',
			'x-wirevault-attachment-meta': meta,
			'x-wirevault-item-key-version': String(itemKeyVersion),
		},
		body,
	});
	return (await response.json()) as AttachmentDto;
}

/// The sealed file as the server stores it, unread.
export const getAttachment = (
	itemId: string,
	id: string,
	signal?: AbortSignal
) => apiStream(path(itemId, id), { signal });

export const deleteAttachment = (itemId: string, id: string) =>
	apiFetch<void>(path(itemId, id), { method: 'DELETE' });

/// The plaintext limit per attachment file of this server, if it says.
export const attachmentLimit = async () =>
	(await apiFetch<{ attachmentMaxFileBytes?: number }>('/api/v1/instance'))
		.attachmentMaxFileBytes;

/// Cuts `source` into blocks of `BLOCK` bytes for the writer. A full block
/// goes out only once the next byte is there, so `last` is right for a
/// source of unknown size too (a stream, stdin): one block of read-ahead.
/// An empty source is one empty last block.
export async function forEachBlock(
	source: ReadableStream<Uint8Array>,
	push: (block: Uint8Array, last: boolean) => Promise<void>
) {
	const reader = source.getReader();
	let block = new Uint8Array(BLOCK);
	let filled = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		for (let at = 0; at < value.length;) {
			if (filled === BLOCK) {
				await push(block, false);
				block = new Uint8Array(BLOCK);
				filled = 0;
			}
			const take = Math.min(BLOCK - filled, value.length - at);
			block.set(value.subarray(at, at + take), filled);
			filled += take;
			at += take;
		}
	}
	await push(block.subarray(0, filled), true);
}

/// Seals `source` (`size` bytes) as the block stream of `objectId` under
/// `key`. `progress` gets the share done (0 to 1). A source that turns out
/// longer or shorter than `size` fails (`FILE_CHANGED`). `kind` `send` for
/// Sends and submissions.
export async function sealStream(
	streams: FileStreamApi,
	key: number,
	objectId: string,
	source: ReadableStream<Uint8Array>,
	size: number,
	progress?: (done: number) => void,
	kind: BlockKind = 'attachment'
): Promise<Blob> {
	const id = await streams.fileWriterOpen(key, kind, objectId);
	const parts: Uint8Array<ArrayBuffer>[] = [];
	let read = 0;
	try {
		await forEachBlock(source, async (block, last) => {
			read += block.length;
			if (read > size) throw new Error('FILE_CHANGED');
			parts.push(
				(await streams.fileWriterPush(
					id,
					block,
					last
				)) as Uint8Array<ArrayBuffer>
			);
			progress?.(size ? read / size : 1);
		});
		if (read !== size) throw new Error('FILE_CHANGED');
	} catch (error) {
		void streams.fileStreamFree(id).catch(() => {});
		throw error;
	}
	await streams.fileStreamFinish(id);
	return new Blob(parts, { type: 'application/octet-stream' });
}

/// Opens the block stream `source` of `objectId` under `key`. The plaintext
/// comes back only after the reader saw the last block (`finish`): a stream
/// cut anywhere, also at a block boundary, fails (`DECRYPT_FAILED`) and
/// nothing is returned. `progress` gets the sealed bytes read.
export async function openStream(
	streams: FileStreamApi,
	key: number,
	objectId: string,
	source: ReadableStream<Uint8Array>,
	progress?: (bytes: number) => void,
	kind: BlockKind = 'attachment'
): Promise<Uint8Array<ArrayBuffer>[]> {
	const id = await streams.fileReaderOpen(key, kind, objectId);
	const parts: Uint8Array<ArrayBuffer>[] = [];
	const open = async (sealed: Uint8Array) =>
		parts.push(
			(await streams.fileReaderPush(
				id,
				sealed
			)) as Uint8Array<ArrayBuffer>
		);
	try {
		const reader = source.getReader();
		let block = new Uint8Array(SEALED_BLOCK);
		let filled = 0;
		let read = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			read += value.length;
			for (let at = 0; at < value.length;) {
				const take = Math.min(SEALED_BLOCK - filled, value.length - at);
				block.set(value.subarray(at, at + take), filled);
				filled += take;
				at += take;
				if (filled === SEALED_BLOCK) {
					await open(block);
					block = new Uint8Array(SEALED_BLOCK);
					filled = 0;
				}
			}
			progress?.(read);
		}
		if (filled) await open(block.subarray(0, filled));
	} catch (error) {
		void streams.fileStreamFree(id).catch(() => {});
		parts.length = 0;
		throw error;
	}
	await streams.fileStreamFinish(id);
	return parts;
}
