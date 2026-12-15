import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import {
	HeadBucketCommand,
	ListMultipartUploadsCommand,
	ListObjectsV2Command,
	S3Client,
} from '@aws-sdk/client-s3';
import { describe, expect, test } from 'vitest';
import {
	BlobNotFoundError,
	BlobTooLargeError,
	type BlobStore,
} from '../../src/lib/storage';
import { fsStore } from '../../src/lib/storage/fs';
import { s3Store } from '../../src/lib/storage/s3';

// The S3 server of the compose profile `s3` (Versity Gateway,
// docker-compose.yml); the S3 tests run only when its bucket answers, and
// with S3_TEST_REQUIRED=1 (CI with the profile) a missing bucket fails.
const S3 = {
	endpoint: process.env.S3_TEST_ENDPOINT ?? 'http://s3:9000',
	bucket: process.env.S3_TEST_BUCKET ?? 'wirevault',
};
const client = new S3Client({
	endpoint: S3.endpoint,
	region: 'us-east-1',
	forcePathStyle: true,
	credentials: {
		accessKeyId: process.env.S3_TEST_ACCESS_KEY_ID ?? 'wirevault',
		secretAccessKey:
			process.env.S3_TEST_SECRET_ACCESS_KEY ?? 'wirevault-s3',
	},
	maxAttempts: 1,
});
const s3Up = await client
	.send(new HeadBucketCommand({ Bucket: S3.bucket }), {
		abortSignal: AbortSignal.timeout(3000),
	})
	.then(
		() => true,
		() => false
	);
if (!s3Up) {
	const problem = `no bucket "${S3.bucket}" at ${S3.endpoint}. Start the S3 server with \`docker compose --profile s3 up -d wirevault_s3\` (or set S3_TEST_ENDPOINT).`;
	if (process.env.S3_TEST_REQUIRED === '1') {
		throw new Error(
			`S3 blob store tests required (S3_TEST_REQUIRED=1), but ${problem}`
		);
	}
	process.stderr.write(`S3 blob store tests skipped: ${problem}\n`);
}

type Driver = {
	store: BlobStore;
	// Everything stored, including leftovers such as temp files or open
	// multipart uploads.
	leftovers: () => Promise<number>;
};

const files = (dir: string): number =>
	readdirSync(dir, { withFileTypes: true }).reduce(
		(sum, entry) =>
			sum + (entry.isDirectory() ? files(join(dir, entry.name)) : 1),
		0
	);

const drivers: [string, boolean, () => Promise<Driver>][] = [
	[
		'fs',
		true,
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'wv-blob-'));
			return {
				store: await fsStore(root),
				leftovers: async () => files(root),
			};
		},
	],
	[
		's3',
		s3Up,
		async () => ({
			store: s3Store(client, S3.bucket),
			leftovers: async () => {
				const objects = await client.send(
					new ListObjectsV2Command({ Bucket: S3.bucket })
				);
				const uploads = await client.send(
					new ListMultipartUploadsCommand({ Bucket: S3.bucket })
				);
				return (objects.KeyCount ?? 0) + (uploads.Uploads?.length ?? 0);
			},
		}),
	],
];

const MiB = 1024 * 1024;
const bytes = (size: number, fill: number) => Buffer.alloc(size, fill);
// In 64 KiB chunks, like a request body.
const source = (data: Buffer) =>
	Readable.from(
		Array.from({ length: Math.ceil(data.length / 65536) }, (_, i) =>
			data.subarray(i * 65536, (i + 1) * 65536)
		)
	);

describe.each(drivers)('blob store %s', (_name, enabled, make) => {
	test.skipIf(!enabled)(
		'put, get, size and delete a 6 MiB blob (multipart on S3)',
		async () => {
			const { store } = await make();
			const data = bytes(6 * MiB, 7);
			const { id, size } = await store.put(source(data), 10 * MiB);
			expect(size).toBe(data.length);
			expect(await store.size(id)).toBe(data.length);
			expect((await buffer(await store.get(id))).equals(data)).toBe(true);
			await store.delete(id);
			await store.delete(id); // idempotent
			await expect(store.get(id)).rejects.toBeInstanceOf(
				BlobNotFoundError
			);
			await expect(store.size(id)).rejects.toBeInstanceOf(
				BlobNotFoundError
			);
		}
	);

	test.skipIf(!enabled)(
		'an overflow leaves nothing behind, also after a first part',
		async () => {
			const { store, leftovers } = await make();
			const before = await leftovers();
			for (const size of [2 * MiB, 7 * MiB]) {
				await expect(
					store.put(source(bytes(size, 1)), size - 1)
				).rejects.toBeInstanceOf(BlobTooLargeError);
			}
			expect(await leftovers()).toBe(before);
		}
	);

	test.skipIf(!enabled)('a bad id is rejected', async () => {
		const { store } = await make();
		for (const id of [
			'../../etc/passwd',
			'x',
			`${crypto.randomUUID()}/x`,
		]) {
			await expect(store.get(id)).rejects.toBeInstanceOf(TypeError);
			await expect(store.size(id)).rejects.toBeInstanceOf(TypeError);
			await expect(store.delete(id)).rejects.toBeInstanceOf(TypeError);
		}
	});

	test.skipIf(!enabled)(
		'concurrent puts get their own ids and contents',
		async () => {
			const { store } = await make();
			const results = await Promise.all(
				Array.from({ length: 8 }, (_, i) =>
					store.put(source(bytes(256 * 1024 + i, i)), MiB)
				)
			);
			expect(new Set(results.map((r) => r.id)).size).toBe(8);
			for (const [i, { id, size }] of results.entries()) {
				expect(size).toBe(256 * 1024 + i);
				const data = await buffer(await store.get(id));
				expect(data.equals(bytes(256 * 1024 + i, i))).toBe(true);
				await store.delete(id);
			}
		}
	);

	test.skipIf(!enabled)(
		'list names the blobs written before a time',
		async () => {
			const { store } = await make();
			const { id } = await store.put(source(bytes(10, 1)), MiB);
			const listed = async (before: Date) => {
				const ids: string[] = [];
				for await (const found of store.list(before)) ids.push(found);
				return ids;
			};
			expect(await listed(new Date(Date.now() + 60_000))).toContain(id);
			expect(await listed(new Date(Date.now() - 60_000))).not.toContain(
				id
			);
			await store.delete(id);
			expect(await listed(new Date(Date.now() + 60_000))).not.toContain(
				id
			);
		}
	);
});

test('fs list removes temp files older than the time, not younger ones', async () => {
	const root = mkdtempSync(join(tmpdir(), 'wv-blob-'));
	const store = await fsStore(root);
	const { id } = await store.put(source(bytes(10, 1)), MiB);
	const dir = join(root, id.slice(0, 2), id.slice(2, 4));
	const temp = join(
		dir,
		`${id.slice(0, 4)}aaaa-0000-4000-8000-000000000000.tmp`
	);
	writeFileSync(temp, 'partial');
	const drain = async (before: Date) => {
		for await (const _ of store.list(before)) void _;
	};
	await drain(new Date(Date.now() - 60_000));
	expect(existsSync(temp)).toBe(true);
	await drain(new Date(Date.now() + 60_000));
	expect(existsSync(temp)).toBe(false);
	expect(readdirSync(dir)).toEqual([id]);
});
