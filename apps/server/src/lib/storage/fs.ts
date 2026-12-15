// Every path is STORAGE_PATH plus a validated UUIDv4 (`path`).
/* eslint-disable security/detect-non-literal-fs-filename */
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
	access,
	lstat,
	mkdir,
	open,
	readdir,
	rename,
	rm,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { ConfigError } from 'lib/config';
import {
	assertBlobId,
	BlobNotFoundError,
	BlobTooLargeError,
	isBlobId,
	type BlobStore,
} from './index';

// ELOOP: a symlink where a blob should be (`O_NOFOLLOW`) counts as missing.
const notFound = (error: unknown): never => {
	const { code } = error as { code?: string };
	throw code === 'ENOENT' || code === 'ELOOP'
		? new BlobNotFoundError()
		: error;
};

/// Blobs as files below `root`, fanned out by the first four hex digits
/// (`ab/cd/<uuid>`), files 0600 and directories 0700. A write goes to a temp
/// file in the target directory, is fsynced and then renamed: a blob is
/// either complete or not there. Symlinks are never followed: reads open with
/// `O_NOFOLLOW`, `size` uses `lstat`, `delete` unlinks. Fails with a `ConfigError` if `root` cannot
/// be created or written.
export async function fsStore(root: string): Promise<BlobStore> {
	try {
		await mkdir(root, { recursive: true, mode: 0o700 });
		await access(root, constants.W_OK | constants.X_OK);
	} catch {
		throw new ConfigError(`STORAGE_PATH ${root} is not writable`);
	}

	const path = (id: string) => {
		assertBlobId(id);
		return join(root, id.slice(0, 2), id.slice(2, 4), id);
	};

	return {
		async put(stream: Readable, maxBytes: number) {
			const id = randomUUID();
			const file = path(id);
			const dir = dirname(file);
			await mkdir(dir, { recursive: true, mode: 0o700 });
			// A crash mid-write leaves the `.tmp` file behind: `list` removes it.
			const temp = `${file}.tmp`;
			const handle = await open(temp, 'wx', 0o600);
			let size = 0;
			try {
				for await (const chunk of stream as AsyncIterable<unknown>) {
					// A string chunk would be counted in UTF-16 units.
					if (!(chunk instanceof Uint8Array)) {
						throw new TypeError('blob stream must yield bytes');
					}
					size += chunk.length;
					if (size > maxBytes) throw new BlobTooLargeError();
					// `write` may write less than asked: loop until all is out.
					for (let done = 0; done < chunk.length;) {
						const { bytesWritten } = await handle.write(
							chunk,
							done
						);
						if (bytesWritten === 0) throw new Error('short write');
						done += bytesWritten;
					}
				}
				await handle.sync();
				await handle.close();
				await rename(temp, file);
			} catch (error) {
				await handle.close().catch(() => {});
				await rm(temp, { force: true });
				throw error;
			}
			// The rename itself must survive a crash too.
			const dirHandle = await open(dir, 'r');
			await dirHandle.sync().finally(() => dirHandle.close());
			return { id, size };
		},

		async get(id: string) {
			const handle = await open(
				path(id),
				constants.O_RDONLY | constants.O_NOFOLLOW
			).catch(notFound);
			return handle.createReadStream();
		},

		async delete(id: string) {
			await rm(path(id), { force: true });
		},

		async size(id: string) {
			const stats = await lstat(path(id)).catch(notFound);
			if (!stats.isFile()) throw new BlobNotFoundError();
			return stats.size;
		},

		async *list(before: Date) {
			const hex2 = /^[0-9a-f]{2}$/;
			for (const a of (await readdir(root)).filter((n) => hex2.test(n))) {
				const subs = await readdir(join(root, a));
				for (const b of subs.filter((n) => hex2.test(n))) {
					const dir = join(root, a, b);
					for (const name of await readdir(dir)) {
						const id = name.replace(/\.tmp$/, '');
						if (!isBlobId(id) || !id.startsWith(a + b)) continue;
						const stats = await lstat(join(dir, name)).catch(
							() => null
						);
						if (!stats?.isFile() || stats.mtime >= before) continue;
						if (name === id) yield id;
						else await rm(join(dir, name), { force: true });
					}
				}
			}
		},
	};
}
