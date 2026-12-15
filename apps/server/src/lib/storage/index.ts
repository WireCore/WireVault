import type { Readable } from 'node:stream';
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
export interface BlobStore {
	/// Stores `stream` under a new id. More than `maxBytes` aborts the write,
	/// leaves nothing behind and throws `BlobTooLargeError`.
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
}

/// The upload was larger than allowed: `413 SN-SIZE` without further mapping.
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

/// Throws unless `id` is a lowercase UUIDv4: the only thing a path or object
/// key is ever made of. A bad id is a bug in the caller, hence no HTTP error.
export function assertBlobId(id: string): void {
	if (!UUID_V4.test(id)) throw new TypeError('invalid blob id');
}

let store: BlobStore | undefined;

/// Creates the store from the configuration: once at start (`server.ts`) and
/// in the test app. The fs driver checks here that `STORAGE_PATH` is
/// writable and throws a `ConfigError` if not. The S3 SDK is loaded only for
/// the s3 driver.
export async function initBlobStore(): Promise<BlobStore> {
	if (STORAGE_DRIVER === 's3') {
		const { S3Client } = await import('@aws-sdk/client-s3');
		const { s3Store } = await import('./s3');
		store = s3Store(
			new S3Client({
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
			}),
			S3_BUCKET!
		);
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
