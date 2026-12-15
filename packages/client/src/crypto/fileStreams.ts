import {
	FileBlockReader,
	FileBlockWriter,
	type BlockKind,
} from '@wirevault/core-wasm';

// The live block streams of this worker by id. Each holds a copy of its
// key: `freeStreams` (on `lockAll`) frees them all, so no copy outlives the
// lock.
const streams = new Map<number, FileBlockReader | FileBlockWriter>();
let next = 1;

function stream<T extends FileBlockReader | FileBlockWriter>(
	id: number,
	kind: new (...args: never[]) => T
): T {
	const found = streams.get(id);
	if (!(found instanceof kind)) throw new Error('UNKNOWN_STREAM');
	return found;
}

function open(created: FileBlockReader | FileBlockWriter) {
	const id = next++;
	streams.set(id, created);
	return id;
}

export function freeStreams() {
	for (const s of streams.values()) s.free();
	streams.clear();
}

/// The worker requests of the block reader and writer: a stream lives
/// behind an id from `open` until `fileStreamFinish` or `fileStreamFree`.
export const fileStreamHandlers = {
	fileWriterOpen: (key: number, kind: BlockKind, objectId: string) =>
		open(new FileBlockWriter(key, kind, objectId)),
	fileWriterPush: (id: number, plaintext: Uint8Array, last: boolean) =>
		stream(id, FileBlockWriter).push(plaintext, last),
	fileReaderOpen: (key: number, kind: BlockKind, objectId: string) =>
		open(new FileBlockReader(key, kind, objectId)),
	fileReaderPush: (id: number, sealed: Uint8Array) =>
		stream(id, FileBlockReader).push(sealed),
	// Checks the end (the writer wrote, the reader opened the last block) and
	// frees the stream either way.
	fileStreamFinish: (id: number) => {
		const found = streams.get(id);
		if (!found) throw new Error('UNKNOWN_STREAM');
		streams.delete(id);
		try {
			found.finish();
		} finally {
			found.free();
		}
	},
	fileStreamFree: (id: number) => {
		streams.get(id)?.free();
		streams.delete(id);
	},
};
