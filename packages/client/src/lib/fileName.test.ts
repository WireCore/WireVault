import { describe, expect, it } from 'vitest';
import { safeFileName } from './fileName';

const bytes = (s: string) => new TextEncoder().encode(s).length;

describe('safeFileName', () => {
	it('drops bidi and zero-width characters', () => {
		expect(safeFileName('rechnung\u202Efdp.exe')).toBe('rechnungfdp.exe');
		expect(safeFileName('a\u200Bb\uFEFFc\u2066d\u061C.txt')).toBe(
			'abcd.txt'
		);
	});

	it('replaces C0 and C1 controls', () => {
		expect(safeFileName('x\u0000y\nz\u009b.txt')).toBe('x_y_z_.txt');
	});

	it('keeps only the last path part', () => {
		expect(safeFileName('a/b\\c')).toBe('c');
		expect(safeFileName('../../etc/passwd')).toBe('passwd');
	});

	it('falls back for empty, dot and dot-dot names', () => {
		for (const raw of ['', '  ', '.', '..', 'dir/', '\u202E', 'a/..'])
			expect(safeFileName(raw)).toBe('file');
		expect(safeFileName('..', 'download')).toBe('download');
	});

	it('cuts long multibyte names by bytes and keeps the extension', () => {
		const cut = safeFileName('é'.repeat(400) + '.pdf');
		expect(bytes(cut)).toBeLessThanOrEqual(255);
		expect(cut.endsWith('é.pdf')).toBe(true);
		const emoji = safeFileName('😀'.repeat(100));
		expect(bytes(emoji)).toBe(252);
		expect([...emoji].every((c) => c === '😀')).toBe(true);
	});
});
