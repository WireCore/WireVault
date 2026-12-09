import { expect, test } from 'vitest';
import {
	VERIFY_MAX,
	VERIFY_WINDOW_MS,
	takeVerifyAttempt,
} from '../../src/lib/verifyLimit';

test('five verify attempts per minute and account, the sixth is refused', () => {
	const t0 = 1_000_000;
	for (let i = 0; i < VERIFY_MAX; i++) {
		expect(takeVerifyAttempt('u1', t0 + i)).toBe(true);
	}
	expect(takeVerifyAttempt('u1', t0 + 10)).toBe(false);
	// Another account is not affected.
	expect(takeVerifyAttempt('u2', t0 + 10)).toBe(true);
	// The window passes.
	expect(takeVerifyAttempt('u1', t0 + VERIFY_WINDOW_MS + 1)).toBe(true);
});
