import type { Readable } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import {
	S3_ACCESS_KEY_ID,
	S3_BUCKET,
	S3_ENDPOINT,
	S3_FORCE_PATH_STYLE,
	S3_REGION,
	S3_SECRET_ACCESS_KEY,
	STORAGE_DRIVER,
	STORAGE_PATH,
} from 'globals';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

/// The file store for Send files and attachments. It holds ciphertext only,
/// under ids it makes itself (UUIDv4); a path or key is never derived from
/// anything else.
///
/// Contract for upload routes (T3, T5): the size is checked before the body
/// is read. A route requires `Content-Length` and calls
/// `assertUploadLength(request, limit)` first, which answers `413 SN-SIZE`
/// (or `411 V-IP` without a length) while the body is still unread; then it
/// passes the returned declared length as `maxBytes` to `put`. The limit
/// inside `put` is only the backstop against a client that sends more than it
/// declared: it destroys the source stream, which for a request resets the
/// connection, so such a client sees no response at all.
export interface BlobStore {
	/// Stores `stream` under a new id. More than `maxBytes` destroys `stream`,
	/// leaves nothing behind and throws `BlobTooLargeError` (see above: over
	/// HTTP the client gets a reset, not the 413).
	put(
		stream: Readable,
		maxBytes: number
	): Promise<{ id: string; size: number }>;
	/// `BlobNotFoundError` if there is no such blob.
	get(id: string): Promise<Readable>;
	/// Idempotent: a missing blob is no error.
	delete(id: string): Promise<void>;
	/// `BlobNotFoundError` if there is no such blob.
	size(id: string): Promise<number>;
	/// The ids of the blobs last written before `before`, for the orphan
	/// sweep. The fs store also removes the temp files of writes older than
	/// `before` (left by a crash); S3 leaves aborted uploads to the bucket's
	/// lifecycle rule.
	list(before: Date): AsyncIterable<string>;
}

/// The stream passed `maxBytes`. An `HttpError(413, SN-SIZE)` so that a
/// non-HTTP caller or a body that was fully read still maps to the right
/// answer; for a live request the source is already destroyed (see
/// `BlobStore`).
export class BlobTooLargeError extends HttpError {
	constructor() {
		super(413, ErrorCodes.SEND_SIZE);
	}
}

/// No blob with this id. Routes decide what that means for them.
export class BlobNotFoundError extends Error {
	constructor() {
		super('blob not found');
	}
}

const UUID_V4 =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const isBlobId = (id: string) => UUID_V4.test(id);

/// Throws unless `id` is a lowercase UUIDv4: the only thing a path or object
/// key is ever made of. A bad id is a bug in the caller, hence no HTTP error.
export function assertBlobId(id: string): void {
	if (!isBlobId(id)) throw new TypeError('invalid blob id');
}

/// The upload check of the `BlobStore` contract, before the body is read:
/// `411 V-IP` without a valid `Content-Length` (so also for chunked
/// uploads), `413 SN-SIZE` above `maxBytes`. Returns the declared length, the
/// `maxBytes` to pass to `put`.
export function assertUploadLength(
	request: FastifyRequest,
	maxBytes: number
): number {
	const header = request.headers['content-length'];
	if (header === undefined || !/^\d{1,15}$/.test(header)) {
		throw new HttpError(
			411,
			ErrorCodes.INVALID_PAYLOAD,
			'Content-Length is required'
		);
	}
	const length = Number(header);
	if (length > maxBytes) throw new HttpError(413, ErrorCodes.SEND_SIZE);
	return length;
}

let store: BlobStore | undefined;

/// Creates the store from the configuration: once at start (`server.ts`) and
/// in the test app. It fails fast with a `ConfigError`: fs if `STORAGE_PATH`
/// is not writable, s3 if the bucket answers with an error (see
/// `checkBucket`). The S3 SDK is loaded only for the s3 driver.
export async function initBlobStore(): Promise<BlobStore> {
	if (STORAGE_DRIVER === 's3') {
		const { S3Client } = await import('@aws-sdk/client-s3');
		const { checkBucket, s3Store } = await import('./s3');
		const client = new S3Client({
			endpoint: S3_ENDPOINT,
			region: S3_REGION,
			forcePathStyle: S3_FORCE_PATH_STYLE,
			credentials:
				S3_ACCESS_KEY_ID && S3_SECRET_ACCESS_KEY
					? {
							accessKeyId: S3_ACCESS_KEY_ID,
							secretAccessKey: S3_SECRET_ACCESS_KEY,
						}
					: undefined,
		});
		await checkBucket(client, S3_BUCKET!, S3_ENDPOINT ?? 'AWS');
		store = s3Store(client, S3_BUCKET!);
	} else {
		const { fsStore } = await import('./fs');
		store = await fsStore(STORAGE_PATH);
	}
	return store;
}

/// The configured store; `initBlobStore` must have run.
export function getBlobStore(): BlobStore {
	if (!store) throw new Error('blob store not initialised');
	return store;
}
