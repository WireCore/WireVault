import { chmodSync, mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { beforeEach, expect, test } from 'vitest';
import { fsStore } from '../../src/lib/storage/fs';
import { ConfigError } from '../../src/lib/config';
import { BlobTooLargeError, type BlobStore } from '../../src/lib/storage';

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
