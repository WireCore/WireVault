import type { FileStreamApi } from '../crypto/cryptoApi';
import { getAttachment, openStream } from './attachmentApi';
import { safeFileName } from './fileName';
import { unreachable } from './offlineCache';

/// Fetches the sealed file of attachment `attachmentId` and opens it with
/// its opened metadata `meta` (the caller frees `meta.fileKeyHandle`).
/// `send` runs the request (the caller's proof); `sealedBytes` is the
/// stored size, for `progress` (0 to 1). An unreachable server is
/// ATTACHMENT_OFFLINE; a file of another size than the sealed one,
/// DECRYPT_FAILED. Shared by the own items and emergency access.
export async function downloadOpened(
	streams: FileStreamApi,
	meta: { fileKeyHandle: number; name: string; mime: string; size: number },
	itemId: string,
	attachmentId: string,
	sealedBytes: number,
	send: (request: () => Promise<Response>) => Promise<Response>,
	progress?: (share: number) => void
): Promise<{ name: string; mime: string; data: Blob }> {
	const response = await send(() =>
		getAttachment(itemId, attachmentId)
	).catch((error: unknown) => {
		throw unreachable(error) ? new Error('ATTACHMENT_OFFLINE') : error;
	});
	if (!response.body) throw new Error('DECRYPT_FAILED');
	const parts = await openStream(
		streams,
		meta.fileKeyHandle,
		attachmentId,
		response.body,
		(bytes) => progress?.(bytes / sealedBytes)
	).catch((error: unknown) => {
		throw error instanceof TypeError
			? new Error('ATTACHMENT_OFFLINE')
			: error;
	});
	const data = new Blob(parts, { type: meta.mime });
	if (data.size !== meta.size) throw new Error('DECRYPT_FAILED');
	return { name: safeFileName(meta.name), mime: meta.mime, data };
}
