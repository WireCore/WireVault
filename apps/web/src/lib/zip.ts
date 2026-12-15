/// The ZIP container of an export with attachments: stored entries only (the
/// content is encrypted, nothing to compress), no ZIP64 (at most 4 GiB and
/// 65 535 entries). Entries are read lazily from the file (`Blob.slice`), so
/// a large container never sits in memory whole. The reader trusts nothing:
/// every entry it returns is still authenticated by the export's own
/// encryption, so CRCs are written but not checked.

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const MAX_U32 = 0xffffffff;
const MAX_ENTRIES = 0xffff;
const encoder = new TextEncoder();

let table: Uint32Array | undefined;
function crcTable() {
	if (table) return table;
	table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++)
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		// eslint-disable-next-line security/detect-object-injection -- a typed array index
		table[n] = c >>> 0;
	}
	return table;
}

async function crc32(data: Blob) {
	const t = crcTable();
	let crc = MAX_U32;
	const reader = data.stream().getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		for (const byte of value) crc = t[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	}
	return (crc ^ MAX_U32) >>> 0;
}

function header(size: number, fields: [number, 2 | 4][]) {
	const view = new DataView(new ArrayBuffer(size));
	let at = 0;
	for (const [value, width] of fields) {
		if (width === 2) view.setUint16(at, value, true);
		else view.setUint32(at, value, true);
		at += width;
	}
	return new Uint8Array(view.buffer);
}

/// A ZIP of `entries` (names UTF-8, stored). `EXPORT_TOO_LARGE` beyond what
/// a ZIP without ZIP64 holds.
export async function writeZip(entries: { name: string; data: Blob }[]) {
	if (entries.length > MAX_ENTRIES) throw new Error('EXPORT_TOO_LARGE');
	const parts: BlobPart[] = [];
	const central: Uint8Array<ArrayBuffer>[] = [];
	let offset = 0;
	for (const { name, data } of entries) {
		const bytes = encoder.encode(name);
		const crc = await crc32(data);
		if (data.size > MAX_U32 || offset > MAX_U32)
			throw new Error('EXPORT_TOO_LARGE');
		// Version 2.0, flag bit 11: the name is UTF-8, method 0 (stored).
		const common: [number, 2 | 4][] = [
			[20, 2],
			[0x0800, 2],
			[0, 2],
			[0, 2],
			[0x21, 2],
			[crc, 4],
			[data.size, 4],
			[data.size, 4],
			[bytes.length, 2],
			[0, 2],
		];
		const local = header(30, [[LOCAL, 4], ...common]);
		parts.push(local, bytes, data);
		central.push(
			header(46, [
				[CENTRAL, 4],
				[20, 2],
				...common,
				[0, 2],
				[0, 2],
				[0, 2],
				[0, 4],
				[offset, 4],
			]),
			bytes
		);
		offset += local.length + bytes.length + data.size;
	}
	const size = central.reduce((n, c) => n + c.length, 0);
	if (offset + size > MAX_U32) throw new Error('EXPORT_TOO_LARGE');
	const end = header(22, [
		[END, 4],
		[0, 2],
		[0, 2],
		[entries.length, 2],
		[entries.length, 2],
		[size, 4],
		[offset, 4],
		[0, 2],
	]);
	return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

const bad = () => new Error('IMPORT_FORMAT');
const bytesOf = async (file: Blob, start: number, end: number) =>
	new DataView(await file.slice(start, end).arrayBuffer());

/// Whether `file` starts like a ZIP.
export const isZip = async (file: Blob) =>
	file.size >= 22 && (await bytesOf(file, 0, 4)).getUint32(0, true) === LOCAL;

/// The stored entries of the ZIP `file` by name, each a slice of it.
/// `IMPORT_FORMAT` for anything else: a compressed or encrypted entry, ZIP64,
/// several disks, an entry outside the file or two of one name.
export async function readZip(file: Blob): Promise<Map<string, Blob>> {
	// The end record is the last 22 bytes plus a comment of up to 64 KiB.
	const tail = Math.max(0, file.size - 22 - 0xffff);
	const view = await bytesOf(file, tail, file.size);
	let at = view.byteLength - 22;
	while (at >= 0 && view.getUint32(at, true) !== END) at--;
	if (at < 0) throw bad();
	const count = view.getUint16(at + 10, true);
	const size = view.getUint32(at + 12, true);
	const start = view.getUint32(at + 16, true);
	if (
		view.getUint16(at + 4, true) !== 0 ||
		view.getUint16(at + 6, true) !== 0 ||
		view.getUint16(at + 8, true) !== count ||
		start + size > tail + at
	)
		throw bad();
	const dir = await bytesOf(file, start, start + size);
	const decoder = new TextDecoder('utf-8', { fatal: true });
	const entries = new Map<string, Blob>();
	let p = 0;
	for (let n = 0; n < count; n++) {
		if (p + 46 > dir.byteLength || dir.getUint32(p, true) !== CENTRAL)
			throw bad();
		const flags = dir.getUint16(p + 8, true);
		const method = dir.getUint16(p + 10, true);
		const compressed = dir.getUint32(p + 20, true);
		const plain = dir.getUint32(p + 24, true);
		const nameLength = dir.getUint16(p + 28, true);
		const skip =
			nameLength +
			dir.getUint16(p + 30, true) +
			dir.getUint16(p + 32, true);
		const local = dir.getUint32(p + 42, true);
		// Stored, not encrypted, no ZIP64 sizes.
		if (
			method !== 0 ||
			flags & 1 ||
			compressed !== plain ||
			compressed === MAX_U32 ||
			p + 46 + skip > dir.byteLength
		)
			throw bad();
		const name = decoder.decode(
			new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLength)
		);
		const head = await bytesOf(file, local, local + 30);
		if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL)
			throw bad();
		const data =
			local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
		if (data + compressed > start || entries.has(name)) throw bad();
		entries.set(name, file.slice(data, data + compressed));
		p += 46 + skip;
	}
	return entries;
}
