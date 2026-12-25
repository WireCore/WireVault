import { describe, expect, it } from 'vitest';
import { safeFileName, safeMime } from './fileName';

const bytes = (s: string) => new TextEncoder().encode(s).length;

describe('safeFileName', () => {
	it('drops bidi and zero-width characters', () => {
		expect(safeFileName('rechnung\u202Efdp.exe')).toBe('rechnungfdp.exe');
		expect(safeFileName('a\u200Bb\uFEFFc\u2066d\u061C.txt')).toBe(
			'abcd.txt'
		);
	});

	it('drops the other invisible categories (Cf, Zl, Zp)', () => {
		expect(
			safeFileName('a\u00adb\u2028c\u2029d\u180ee\u{e0041}f.txt')
		).toBe('abcdef.txt');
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

describe('safeMime', () => {
	it('keeps images and plain text, drops the rest', () => {
		expect(safeMime('image/png')).toBe('image/png');
		expect(safeMime('text/plain')).toBe('text/plain');
		for (const m of [
			'image/svg+xml',
			'text/html',
			'application/pdf',
			'',
			undefined,
		])
			expect(safeMime(m)).toBe('application/octet-stream');
	});
});
