import { randomUUID } from 'node:crypto';
import {
	pipeline,
	Transform,
	type Readable,
	type TransformCallback,
} from 'node:stream';
import {
	DeleteObjectCommand,
	GetObjectCommand,
	HeadBucketCommand,
	HeadObjectCommand,
	ListObjectsV2Command,
	type S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { ConfigError } from 'lib/config';
import {
	assertBlobId,
	BlobNotFoundError,
	BlobTooLargeError,
	isBlobId,
	type BlobStore,
} from './index';

/// Counts the bytes passing through and fails the stream past `max`.
class ByteLimit extends Transform {
	// Not `size`: lib-storage reads `Body.size` as the length.
	bytes = 0;
	constructor(private readonly max: number) {
		super();
	}
	override _transform(
		chunk: Buffer,
		_encoding: BufferEncoding,
		done: TransformCallback
	) {
		this.bytes += chunk.length;
		if (this.bytes > this.max) done(new BlobTooLargeError());
		else done(null, chunk);
	}
}

const notFound = (error: unknown): never => {
	const { name } = error as { name?: string };
	throw name === 'NoSuchKey' || name === 'NotFound'
		? new BlobNotFoundError()
		: error;
};

/// The start check of the s3 driver: `HeadBucket` with a 5 s timeout. An
/// answer with a 4xx status (no such bucket, wrong key, no access) is a
/// `ConfigError`; no answer or a 5xx only warns, so that a briefly
/// unreachable S3 does not stop the server from starting.
export async function checkBucket(
	client: S3Client,
	bucket: string,
	endpoint: string
): Promise<void> {
	try {
		await client.send(new HeadBucketCommand({ Bucket: bucket }), {
			abortSignal: AbortSignal.timeout(5000),
		});
	} catch (error) {
		const { name, $metadata } = error as {
			name?: string;
			$metadata?: { httpStatusCode?: number };
		};
		const status = $metadata?.httpStatusCode ?? 0;
		if (status >= 400 && status < 500) {
			throw new ConfigError(
				`S3_BUCKET ${bucket} at ${endpoint} cannot be used: ${name} (${status})`
			);
		}
		process.stderr.write(
			`warning: S3_BUCKET ${bucket} at ${endpoint} did not answer: ${name}\n`
		);
	}
}

/// Blobs as objects in `bucket`, the object key is the id. Uploads stream
/// through `@aws-sdk/lib-storage` (multipart for unknown lengths); an
/// overflow fails the body, which aborts the multipart upload, and any object
/// under the new key is deleted.
export function s3Store(client: S3Client, bucket: string): BlobStore {
	const key = (id: string) => {
		assertBlobId(id);
		return id;
	};

	return {
		async put(stream: Readable, maxBytes: number) {
			const id = randomUUID();
			const limit = new ByteLimit(maxBytes);
			// `pipeline` passes an error of either side on to the other.
			const body = pipeline(stream, limit, () => {});
			// One 5 MiB part in flight per upload: little RAM.
			const upload = new Upload({
				client,
				params: { Bucket: bucket, Key: key(id), Body: body },
				queueSize: 1,
			});
			try {
				await upload.done();
			} catch (error) {
				await client
					.send(new DeleteObjectCommand({ Bucket: bucket, Key: id }))
					.catch(() => {});
				throw limit.bytes > maxBytes ? new BlobTooLargeError() : error;
			}
			return { id, size: limit.bytes };
		},

		async get(id: string) {
			const { Body } = await client
				.send(new GetObjectCommand({ Bucket: bucket, Key: key(id) }))
				.catch(notFound);
			return Body as Readable;
		},

		async delete(id: string) {
			await client.send(
				new DeleteObjectCommand({ Bucket: bucket, Key: key(id) })
			);
		},

		async size(id: string) {
			const { ContentLength } = await client
				.send(new HeadObjectCommand({ Bucket: bucket, Key: key(id) }))
				.catch(notFound);
			return ContentLength ?? 0;
		},

		// Only keys shaped like blob ids: the bucket may hold other things.
		async *list(before: Date) {
			let token: string | undefined;
			do {
				const page = await client.send(
					new ListObjectsV2Command({
						Bucket: bucket,
						ContinuationToken: token,
					})
				);
				for (const { Key, LastModified } of page.Contents ?? []) {
					if (
						Key &&
						isBlobId(Key) &&
						LastModified &&
						LastModified < before
					) {
						yield Key;
					}
				}
				token = page.NextContinuationToken;
			} while (token);
		},
	};
}
