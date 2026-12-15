import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { buffer } from 'node:stream/consumers';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { beforeEach, expect, test, vi } from 'vitest';
import { fsStore } from '../../src/lib/storage/fs';
import { ConfigError } from '../../src/lib/config';
import {
	BlobNotFoundError,
	BlobTooLargeError,
	type BlobStore,
} from '../../src/lib/storage';

let root: string;
let store: BlobStore;

beforeEach(async () => {
	root = join(mkdtempSync(join(tmpdir(), 'wv-fs-')), 'files');
	store = await fsStore(root);
});

// Every file below `root`, relative.
const files = (dir = root, prefix = ''): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory()
			? files(join(dir, entry.name), `${prefix}${entry.name}/`)
			: [`${prefix}${entry.name}`]
	);

test('a blob lands at ab/cd/<uuid>, file 0600, directories 0700', async () => {
	const { id, size } = await store.put(
		Readable.from([Buffer.from('abc')]),
		10
	);
	expect(size).toBe(3);
	expect(files()).toEqual([`${id.slice(0, 2)}/${id.slice(2, 4)}/${id}`]);
	const mode = (path: string) => statSync(path).mode & 0o777;
	expect(mode(root)).toBe(0o700);
	expect(mode(join(root, id.slice(0, 2)))).toBe(0o700);
	expect(mode(join(root, id.slice(0, 2), id.slice(2, 4)))).toBe(0o700);
	expect(mode(join(root, id.slice(0, 2), id.slice(2, 4), id))).toBe(0o600);
});

test('an overflow and a failing source leave no file, not even the temp file', async () => {
	await expect(
		store.put(Readable.from([Buffer.alloc(6), Buffer.alloc(6)]), 10)
	).rejects.toBeInstanceOf(BlobTooLargeError);
	const failing = new Readable({
		read() {
			this.push(Buffer.alloc(4));
			this.destroy(new Error('connection reset'));
		},
	});
	await expect(store.put(failing, 10)).rejects.toThrow('connection reset');
	expect(files()).toEqual([]);
});

test('exactly maxBytes is allowed', async () => {
	const { size } = await store.put(Readable.from([Buffer.alloc(10)]), 10);
	expect(size).toBe(10);
});

test('ids that are not a lowercase UUIDv4 never reach the file system', async () => {
	for (const id of [
		'../../etc/passwd',
		'00000000-0000-0000-0000-000000000000',
		'A1B2C3D4-0000-4000-8000-000000000000',
		'a1b2c3d4-0000-4000-8000-000000000000/../x',
	]) {
		await expect(store.get(id)).rejects.toBeInstanceOf(TypeError);
		await expect(store.size(id)).rejects.toBeInstanceOf(TypeError);
		await expect(store.delete(id)).rejects.toBeInstanceOf(TypeError);
	}
});

test('an unwritable STORAGE_PATH is a config error naming the path', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-ro-'));
	chmodSync(dir, 0o500);
	const path = join(dir, 'files');
	await expect(fsStore(path)).rejects.toThrow(
		new ConfigError(`STORAGE_PATH ${path} is not writable`)
	);
	chmodSync(dir, 0o700);
});

test('short writes are continued until every byte is on disk', async () => {
	// FileHandle.prototype.write, limited to 2 bytes per call.
	const probe = await open(join(root, 'probe'), 'w');
	const proto = Object.getPrototypeOf(probe) as {
		write: (...args: unknown[]) => Promise<{ bytesWritten: number }>;
	};
	await probe.close();
	const original = proto.write;
	const spy = vi.spyOn(proto, 'write').mockImplementation(function (
		this: unknown,
		chunk: unknown,
		offset: unknown
	) {
		const data = chunk as Buffer;
		const from = (offset as number | undefined) ?? 0;
		return original.call(this, data, from, Math.min(2, data.length - from));
	});
	try {
		const { id, size } = await store.put(
			Readable.from([Buffer.from('abcdefg')]),
			10
		);
		expect(size).toBe(7);
		expect((await buffer(await store.get(id))).toString()).toBe('abcdefg');
		expect(spy.mock.calls.length).toBeGreaterThanOrEqual(4);
	} finally {
		spy.mockRestore();
	}
});

test('a stream of strings is refused, not counted in UTF-16 units', async () => {
	await expect(store.put(Readable.from(['äöü']), 10)).rejects.toThrow(
		'blob stream must yield bytes'
	);
	expect(files()).toEqual([]);
});

test('a symlink in place of a blob is never followed', async () => {
	const id = 'a1b2c3d4-0000-4000-8000-000000000000';
	const target = join(root, 'secret');
	writeFileSync(target, 'not a blob');
	mkdirSync(join(root, 'a1', 'b2'), { recursive: true });
	symlinkSync(target, join(root, 'a1', 'b2', id));
	await expect(store.get(id)).rejects.toBeInstanceOf(BlobNotFoundError);
	await expect(store.size(id)).rejects.toBeInstanceOf(BlobNotFoundError);
	await store.delete(id);
	expect(statSync(target).size).toBe(10);
	expect(files()).toEqual(['secret']);
});
