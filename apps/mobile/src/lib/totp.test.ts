import { expect, it } from 'vitest';
import { formatCode, totpRemaining, totpWindow } from './totp';

it('counts down to the next code and changes the window then', () => {
	// 1_700_000_000 = 56_666_666 * 30 + 20: 10 s left.
	expect(totpRemaining(1_700_000_000, 30)).toBe(10);
	expect(totpRemaining(1_700_000_000.9, 30)).toBe(10);
	expect(totpRemaining(1_700_000_009, 30)).toBe(1);
	expect(totpRemaining(1_700_000_010, 30)).toBe(30);
	expect(totpWindow(1_700_000_009, 30)).toBe(56_666_666);
	expect(totpWindow(1_700_000_010, 30)).toBe(56_666_667);
	// Another period (otpauth `period=60`).
	expect(totpRemaining(59, 60)).toBe(1);
	expect(totpWindow(60, 60)).toBe(1);
});

it('groups the digits as the boards show them', () => {
	expect(formatCode('482913')).toBe('482 913');
	expect(formatCode('12345678')).toBe('1234 5678');
	expect(formatCode('1234567')).toBe('1234 567');
	expect(formatCode('')).toBe('');
});
