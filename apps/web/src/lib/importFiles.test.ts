import { expect, test } from 'vitest';
import { attachmentName, guessMime } from './importFiles';

test('attachment names lose paths and control characters and stay short', () => {
	expect(attachmentName('a/b\\c.pdf')).toBe('c.pdf');
	expect(attachmentName('x\u0000y\nz.txt')).toBe('x_y_z.txt');
	expect(attachmentName('  ')).toBe('file');
	expect(attachmentName('dir/')).toBe('file');
	expect([...attachmentName('é'.repeat(400))]).toHaveLength(255);
});

test('the type comes from the extension, case-insensitive', () => {
	expect(guessMime('Scan.PDF')).toBe('application/pdf');
	expect(guessMime('photo.jpeg')).toBe('image/jpeg');
	expect(guessMime('noext')).toBe('application/octet-stream');
	expect(guessMime('x.unknown')).toBe('application/octet-stream');
});
