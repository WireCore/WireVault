import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { getAttachment, openStream } from '@wirevault/client/lib/attachmentApi';
import { unreachable } from '@wirevault/client/lib/offlineCache';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

/// "Anhang laden" (M-Eintrag): the attachment comes block by block from the
/// server and opens in the Rust core (as the client's `downloadAttachment`,
/// whose Blob React Native cannot build from bytes). Only a stream the core
/// verified to its end is written, into the app's own cache, handed to the
/// share sheet, and deleted again; nothing plain goes to shared storage.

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
	let parts: Uint8Array[];
	try {
		const response = await useVaultStore()
			.withProof(() => getAttachment(itemId, attachmentId))
			.catch((error: unknown) => {
				throw unreachable(error)
					? new Error('ATTACHMENT_OFFLINE')
					: error;
			});
		if (!response.body) throw new Error('DECRYPT_FAILED');
		parts = await openStream(
			cryptoApi,
			meta.fileKeyHandle,
			attachmentId,
			response.body,
			(bytes) => progress?.(bytes / found.sealed.size)
		).catch((error: unknown) => {
			throw error instanceof TypeError
				? new Error('ATTACHMENT_OFFLINE')
				: error;
		});
	} finally {
		void Promise.resolve(cryptoApi.releaseKey(meta.fileKeyHandle)).catch(
			() => {}
		);
	}
	const size = parts.reduce((sum, p) => sum + p.length, 0);
	if (size !== meta.size) throw new Error('DECRYPT_FAILED');
	clearShared();
	const file = new File(folder(), safeName(meta.name));
	try {
		file.create({ intermediates: true, overwrite: true });
		const handle = file.open(FileMode.WriteOnly);
		try {
			// Part by part, each dropped once written: never one copy of the
			// whole file next to the parts.
			for (let i = 0; i < parts.length; i++) {
				await handle.writeBytes(parts[i]);
				parts[i] = new Uint8Array(0);
			}
		} finally {
			handle.close();
		}
		await Sharing.shareAsync(file.uri, {
			mimeType: meta.mime || 'application/octet-stream',
		});
	} finally {
		clearShared();
	}
}
