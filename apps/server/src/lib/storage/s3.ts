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
	HeadObjectCommand,
	type S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import {
	assertBlobId,
	BlobNotFoundError,
	BlobTooLargeError,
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
	};
}
