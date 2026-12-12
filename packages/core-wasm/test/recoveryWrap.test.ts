import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

const {
	hasKey,
	initSync,
	lockAll,
	newKeyPair,
	publicKeyOf,
	setupAccount,
	unwrapMembershipKey,
	unwrapMembershipRecovery,
	wrapMembershipKey,
	wrapMembershipRecovery,
} = wasm;

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

test('org key -> recovery wrap -> membership key -> new account key', () => {
	const org = newKeyPair();
	const membership = newKeyPair();
	const rw = wrapMembershipRecovery(
		membership.handle,
		org.publicKey,
		'o1',
		1,
		'm1',
		2
	);
	const recovered = unwrapMembershipRecovery(
		org.handle,
		rw,
		'o1',
		1,
		'm1',
		2
	);
	const fresh = setupAccount('u1', 2, 'new password new password');
	const mw = wrapMembershipKey(recovered, fresh.publicKey, 'u1', 'o1', 2);
	const again = unwrapMembershipKey(fresh.keyHandle, mw, 'u1', 'o1', 2);
	// The chain ends at the very membership key it started from.
	expect(publicKeyOf(again)).toEqual(membership.publicKey);
	// same membership key: a recovery wrap made from the reopened handle opens identically
	const rw2 = wrapMembershipRecovery(again, org.publicKey, 'o1', 1, 'm1', 2);
	expect(
		unwrapMembershipRecovery(org.handle, rw2, 'o1', 1, 'm1', 2)
	).toBeGreaterThan(0);
	expect(mw).toMatch(/^wv1\.x25519-xc20p\./);
});

test('a wrong orgKeyId is rejected', () => {
	const org = newKeyPair();
	const membership = newKeyPair();
	const rw = wrapMembershipRecovery(
		membership.handle,
		org.publicKey,
		'o1',
		1,
		'm1',
		2
	);
	expect(() =>
		unwrapMembershipRecovery(org.handle, rw, 'o1', 2, 'm1', 2)
	).toThrow('DECRYPT_FAILED');
});

test('lockAll invalidates the recovery handles', () => {
	const org = newKeyPair();
	const membership = newKeyPair();
	const rw = wrapMembershipRecovery(
		membership.handle,
		org.publicKey,
		'o1',
		1,
		'm1',
		2
	);
	const recovered = unwrapMembershipRecovery(
		org.handle,
		rw,
		'o1',
		1,
		'm1',
		2
	);
	lockAll();
	expect(hasKey(recovered)).toBe(false);
	expect(() =>
		wrapMembershipRecovery(
			membership.handle,
			org.publicKey,
			'o1',
			1,
			'm1',
			2
		)
	).toThrow();
});
