// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { isZip, readZip, writeZip } from './zip';

// Node's Blob has `stream()`; the setup's i18n needs a browser.
vi.mock('../i18n', () => ({ i18n: { global: { t: (k: string) => k } } }));
vi.mock('./authClient', () => ({ authClient: {} }));

const text = async (blob: Blob | undefined) => blob && (await blob.text());

test('a written ZIP reads back entry by entry, names in UTF-8, an empty entry too', async () => {
	const zip = await writeZip([
		{ name: 'export.wvx.json', data: new Blob(['{"a":1}']) },
		{ name: 'attachments/ä€', data: new Blob([new Uint8Array(70_000)]) },
		{ name: 'empty', data: new Blob([]) },
	]);
	expect(await isZip(zip)).toBe(true);
	const entries = await readZip(zip);
	expect([...entries.keys()]).toEqual([
		'export.wvx.json',
		'attachments/ä€',
		'empty',
	]);
	expect(await text(entries.get('export.wvx.json'))).toBe('{"a":1}');
	expect(entries.get('attachments/ä€')!.size).toBe(70_000);
	expect(entries.get('empty')!.size).toBe(0);
});

test('the CRC is the standard one (unzip can check the file)', async () => {
	const zip = new Uint8Array(
		await (
			await writeZip([{ name: 'a', data: new Blob(['hello']) }])
		).arrayBuffer()
	);
	// CRC-32 of "hello" at offset 14 of the local header.
	expect(new DataView(zip.buffer).getUint32(14, true)).toBe(0x3610a686);
});

test('anything but our stored entries is refused: compressed, cut, not a ZIP, a name twice', async () => {
	const bytes = new Uint8Array(
		await (
			await writeZip([{ name: 'a', data: new Blob(['hello']) }])
		).arrayBuffer()
	);
	const changed = (at: number, value: number) => {
		const copy = bytes.slice();
		copy.set([value], at);
		return new Blob([copy]);
	};
	// The central entry starts after the local header (30 + 1 + 5 bytes);
	// method at +10 (8: deflate).
	await expect(readZip(changed(36 + 10, 8))).rejects.toThrow('IMPORT_FORMAT');
	// Encrypted flag.
	await expect(readZip(changed(36 + 8, 1))).rejects.toThrow('IMPORT_FORMAT');
	await expect(
		readZip(new Blob([bytes.slice(0, bytes.length - 5)]))
	).rejects.toThrow('IMPORT_FORMAT');
	await expect(
		readZip(new Blob(['not a zip at all, sorry']))
	).rejects.toThrow('IMPORT_FORMAT');
	expect(await isZip(new Blob(['{"format":"wirevault-export"}']))).toBe(
		false
	);
	const twice = await writeZip([
		{ name: 'a', data: new Blob(['1']) },
		{ name: 'a', data: new Blob(['2']) },
	]);
	await expect(readZip(twice)).rejects.toThrow('IMPORT_FORMAT');
});
