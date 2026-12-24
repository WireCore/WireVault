import { expect, test } from 'vitest';
import { guessMime } from './importFiles';

test('the type comes from the extension, case-insensitive', () => {
	expect(guessMime('Scan.PDF')).toBe('application/pdf');
	expect(guessMime('photo.jpeg')).toBe('image/jpeg');
	expect(guessMime('noext')).toBe('application/octet-stream');
	expect(guessMime('x.unknown')).toBe('application/octet-stream');
});
