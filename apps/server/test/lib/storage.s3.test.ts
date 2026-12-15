import { Readable } from 'node:stream';
import {
	DeleteObjectCommand,
	GetObjectCommand,
	HeadObjectCommand,
	PutObjectCommand,
	S3Client,
} from '@aws-sdk/client-s3';
import { beforeEach, expect, test, vi } from 'vitest';
import { checkBucket, s3Store } from '../../src/lib/storage/s3';
import { ConfigError } from '../../src/lib/config';
import {
	BlobNotFoundError,
	BlobTooLargeError,
	type BlobStore,
} from '../../src/lib/storage';

// A real client whose `send` never leaves the process.
const client = new S3Client({
	region: 'us-east-1',
	endpoint: 'http://s3.invalid',
	forcePathStyle: true,
	credentials: { accessKeyId: 'k', secretAccessKey: 's' },
});
const send = vi.spyOn(client, 'send');
let store: BlobStore;

const ID = 'a1b2c3d4-0000-4000-8000-000000000000';
const sent = () => send.mock.calls.map(([command]) => command);

beforeEach(() => {
	send.mockReset();
	store = s3Store(client, 'bucket');
});

test('put streams under a new UUID key and returns the size', async () => {
	let body: Buffer | undefined;
	send.mockImplementation((async (command: object) => {
		if (command instanceof PutObjectCommand)
			body = Buffer.from(command.input.Body as Uint8Array);
		return {};
	}) as never);
	const { id, size } = await store.put(
		Readable.from([Buffer.from('hey')]),
		3
	);
	expect(size).toBe(3);
	expect(id).toMatch(/^[0-9a-f-]{36}$/);
	const [put] = sent();
	expect(put).toBeInstanceOf(PutObjectCommand);
	expect(put.input).toMatchObject({ Bucket: 'bucket', Key: id });
	expect(body?.toString()).toBe('hey');
});

test('an overflow uploads nothing and deletes the key', async () => {
	send.mockResolvedValue({} as never);
	await expect(
		store.put(Readable.from([Buffer.alloc(3), Buffer.alloc(3)]), 5)
	).rejects.toBeInstanceOf(BlobTooLargeError);
	const commands = sent();
	expect(commands.some((c) => c instanceof PutObjectCommand)).toBe(false);
	expect(commands.at(-1)).toBeInstanceOf(DeleteObjectCommand);
	expect(commands.at(-1)!.input).toMatchObject({ Bucket: 'bucket' });
});

test('a failed upload deletes the key and passes the error on', async () => {
	send.mockImplementation((async (command: object) => {
		if (command instanceof PutObjectCommand) throw new Error('S3 down');
		return {};
	}) as never);
	await expect(
		store.put(Readable.from([Buffer.from('x')]), 5)
	).rejects.toThrow('S3 down');
	expect(sent().at(-1)).toBeInstanceOf(DeleteObjectCommand);
});

test('get, size and delete use the id as the key; missing is BlobNotFoundError', async () => {
	send.mockResolvedValueOnce({ Body: Readable.from(['x']) } as never);
	await store.get(ID);
	expect(sent()[0]).toBeInstanceOf(GetObjectCommand);
	expect(sent()[0].input).toEqual({ Bucket: 'bucket', Key: ID });

	send.mockResolvedValueOnce({ ContentLength: 7 } as never);
	expect(await store.size(ID)).toBe(7);
	expect(sent()[1]).toBeInstanceOf(HeadObjectCommand);

	send.mockResolvedValueOnce({} as never);
	await store.delete(ID);
	expect(sent()[2]).toBeInstanceOf(DeleteObjectCommand);

	send.mockRejectedValueOnce(
		Object.assign(new Error('x'), { name: 'NoSuchKey' })
	);
	await expect(store.get(ID)).rejects.toBeInstanceOf(BlobNotFoundError);
	send.mockRejectedValueOnce(
		Object.assign(new Error('x'), { name: 'NotFound' })
	);
	await expect(store.size(ID)).rejects.toBeInstanceOf(BlobNotFoundError);
	send.mockRejectedValueOnce(
		Object.assign(new Error('x'), { name: 'AccessDenied' })
	);
	await expect(store.get(ID)).rejects.toThrow('x');
});

test('a bad id never reaches S3', async () => {
	for (const id of ['../x', ID.toUpperCase(), `${ID}/x`]) {
		await expect(store.get(id)).rejects.toBeInstanceOf(TypeError);
		await expect(store.size(id)).rejects.toBeInstanceOf(TypeError);
		await expect(store.delete(id)).rejects.toBeInstanceOf(TypeError);
	}
	expect(send).not.toHaveBeenCalled();
});

const httpError = (name: string, status: number) =>
	Object.assign(new Error(name), {
		name,
		$metadata: { httpStatusCode: status },
	});

test('checkBucket: a 4xx answer is a config error, no answer only warns', async () => {
	send.mockResolvedValueOnce({} as never);
	await checkBucket(client, 'bucket', 'http://s3');
	expect(sent()[0].input).toEqual({ Bucket: 'bucket' });

	for (const [name, status] of [
		['NotFound', 404],
		['Forbidden', 403],
		['BadRequest', 400],
	] as const) {
		send.mockRejectedValueOnce(httpError(name, status));
		await expect(
			checkBucket(client, 'bucket', 'http://s3')
		).rejects.toThrow(
			new ConfigError(
				`S3_BUCKET bucket at http://s3 cannot be used: ${name} (${status})`
			)
		);
	}

	const warn = vi
		.spyOn(process.stderr, 'write')
		.mockImplementation(() => true);
	send.mockRejectedValueOnce(
		Object.assign(new Error('timeout'), { name: 'TimeoutError' })
	);
	await checkBucket(client, 'bucket', 'http://s3');
	send.mockRejectedValueOnce(httpError('InternalError', 503));
	await checkBucket(client, 'bucket', 'http://s3');
	const lines = warn.mock.calls.map(([line]) => String(line));
	warn.mockRestore();
	expect(lines).toEqual([
		'warning: S3_BUCKET bucket at http://s3 did not answer: TimeoutError\n',
		'warning: S3_BUCKET bucket at http://s3 did not answer: InternalError\n',
	]);
});
