import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import {
	SEALED_BLOCK,
	getAttachment,
} from '@wirevault/client/lib/attachmentApi';
import { unreachable } from '@wirevault/client/lib/offlineCache';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

/// "Anhang laden" (M-Eintrag): the attachment comes block by block from the
/// server, opens block by block in the Rust core (as the client's
/// `downloadAttachment`, whose Blob React Native cannot build from bytes) and
/// goes block by block into the app's own cache. Only a file the core
/// verified to its end is handed to the share sheet; a failed one is deleted.
/// Nothing plain goes to shared storage.

// The only place a decrypted file lives, and only while it is shared.
const folder = () => new Directory(Paths.cache, 'attachments');

/// Deletes every decrypted file left (a share that never returned, the app
/// ended meanwhile): at start and when the vault locks.
export function clearShared() {
	try {
		const dir = folder();
		if (dir.exists) dir.delete();
	} catch {
		// Nothing there, or the system took it already.
	}
}

/// A name the cache can hold: no path, no control, bidi or zero-width
/// characters (they could fake an extension), no leading dot.
export function safeName(name: string | null | undefined) {
	const clean = (name ?? '')
		.replace(
			// eslint-disable-next-line no-control-regex
			/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff/\\:]/g,
			''
		)
		.replace(/^[.\s]+/, '')
		.trim()
		.slice(0, 120);
	return clean || 'attachment';
}

/// Loads attachment `attachmentId` of item `itemId` and opens the share
/// sheet with it. `progress` gets the share read (0 to 1). Errors as the
/// client's: ATTACHMENT_OFFLINE, DECRYPT_FAILED, ITEM_UNREADABLE.
export async function shareAttachment(
	itemId: string,
	attachmentId: string,
	progress?: (share: number) => void
) {
	const items = useItemsStore();
	const found = items.attachments
		.get(itemId)
		?.find((a) => a.id === attachmentId);
	// The store's item keys; the handle stays the store's.
	const key = items.transferContext().itemKeys.get(itemId);
	if (!found || !key) throw new Error('ITEM_NOT_FOUND');
	if (found.sealed.itemKeyVersion !== key.version)
		throw new Error('ITEM_UNREADABLE');
	const meta = await cryptoApi.openAttachmentMeta(
		key.handle,
		found.sealed.meta,
		itemId,
		attachmentId
	);
	clearShared();
	const file = new File(folder(), safeName(meta.name));
	try {
		file.create({ intermediates: true, overwrite: true });
		const handle = file.open(FileMode.WriteOnly);
		let written = 0;
		try {
			const response = await useVaultStore()
				.withProof(() => getAttachment(itemId, attachmentId))
				.catch((error: unknown) => {
					throw unreachable(error)
						? new Error('ATTACHMENT_OFFLINE')
						: error;
				});
			if (!response.body) throw new Error('DECRYPT_FAILED');
			// Each block goes to the file as the core opens it: the app never
			// holds more than a block. The core's `finish` checks the end.
			await openBlocks(
				meta.fileKeyHandle,
				attachmentId,
				response.body,
				async (plain) => {
					await handle.writeBytes(plain);
					written += plain.length;
				},
				(bytes) => progress?.(bytes / found.sealed.size)
			).catch((error: unknown) => {
				throw error instanceof TypeError
					? new Error('ATTACHMENT_OFFLINE')
					: error;
			});
		} finally {
			handle.close();
			void Promise.resolve(
				cryptoApi.releaseKey(meta.fileKeyHandle)
			).catch(() => {});
		}
		if (written !== meta.size) throw new Error('DECRYPT_FAILED');
		// Only a file the core verified to its end is shared.
		await Sharing.shareAsync(file.uri, {
			mimeType: meta.mime || 'application/octet-stream',
		});
	} finally {
		clearShared();
	}
}

/// Opens the share sheet with a file already opened in memory (one of a
/// request's submissions), from the same folder and deleted the same way.
export async function shareFile(name: string, data: Blob) {
	clearShared();
	const file = new File(folder(), safeName(name));
	try {
		file.create({ intermediates: true, overwrite: true });
		await file.write(new Uint8Array(await data.arrayBuffer()));
		await Sharing.shareAsync(file.uri, {
			mimeType: data.type || 'application/octet-stream',
		});
	} finally {
		clearShared();
	}
}

/// The block stream `source` of attachment `objectId` opened in the core,
/// each plain block handed to `write` in order (the client's `openStream`,
/// without keeping the blocks). A stream cut anywhere fails at the end
/// (`fileStreamFinish`); the caller then deletes what was written.
export async function openBlocks(
	key: number,
	objectId: string,
	source: ReadableStream<Uint8Array>,
	write: (plain: Uint8Array) => Promise<void>,
	progress?: (bytes: number) => void
) {
	const id = await cryptoApi.fileReaderOpen(key, 'attachment', objectId);
	const open = async (sealed: Uint8Array) =>
		write(await cryptoApi.fileReaderPush(id, sealed));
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
		void Promise.resolve(cryptoApi.fileStreamFree(id)).catch(() => {});
		throw error;
	}
	await cryptoApi.fileStreamFinish(id);
}
