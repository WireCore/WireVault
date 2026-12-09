import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

const {
	fingerprint,
	hasKey,
	initSync,
	lockAll,
	newKeyPair,
	newSymmetricKey,
	setupAccount,
	unwrapMembershipKey,
	unwrapOrgKey,
	unwrapVaultKey,
	wrapMembershipKey,
	wrapOrgKey,
	wrapVaultKey,
} = wasm;

const vectors = JSON.parse(
	readFileSync(
		new URL('../../../crates/core/tests/vectors/org.json', import.meta.url),
		'utf8'
	)
) as { fingerprint: { public_hex: string; fingerprint: string }[] };

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

test('user -> membership -> org -> vault key round trip with handles', () => {
	const user = setupAccount('u1', 1, 'correct horse battery');
	const membership = newKeyPair();
	const org = newKeyPair();
	expect(membership.publicKey).toHaveLength(32);

	const mw = wrapMembershipKey(
		membership.handle,
		user.publicKey,
		'u1',
		'o1',
		1
	);
	const membership2 = unwrapMembershipKey(user.keyHandle, mw, 'u1', 'o1', 1);

	const ow = wrapOrgKey(org.handle, membership.publicKey, 'o1', 1, 'm1');
	const org2 = unwrapOrgKey(membership2, ow, 'o1', 1, 'm1');

	const vault = newSymmetricKey();
	const vw = wrapVaultKey(vault, org.publicKey, 'v1', 1);
	const vault2 = unwrapVaultKey(org2, vw, 'v1', 1);
	// Same key behind both handles: re-wrapping from the copy opens with the original.
	const vw2 = wrapVaultKey(vault2, org.publicKey, 'v1', 1);
	expect(unwrapVaultKey(org.handle, vw2, 'v1', 1)).toBeGreaterThan(0);
});

test('wrong ids are rejected', () => {
	const user = setupAccount('u1', 1, 'correct horse battery');
	const membership = newKeyPair();
	const mw = wrapMembershipKey(
		membership.handle,
		user.publicKey,
		'u1',
		'o1',
		1
	);
	for (const [u, o, k] of [
		['u2', 'o1', 1],
		['u1', 'o2', 1],
		['u1', 'o1', 2],
	] as const) {
		expect(() => unwrapMembershipKey(user.keyHandle, mw, u, o, k)).toThrow(
			'DECRYPT_FAILED'
		);
	}
	const org = newKeyPair();
	const ow = wrapOrgKey(org.handle, membership.publicKey, 'o1', 1, 'm1');
	expect(() => unwrapOrgKey(membership.handle, ow, 'o1', 1, 'm2')).toThrow(
		'DECRYPT_FAILED'
	);
});

test('fingerprint matches the core vectors', () => {
	for (const v of vectors.fingerprint) {
		expect(
			fingerprint(new Uint8Array(Buffer.from(v.public_hex, 'hex')))
		).toBe(v.fingerprint);
	}
	expect(() => fingerprint(new Uint8Array(3))).toThrow('KEY_LENGTH');
});

test('lockAll invalidates the new handles', () => {
	const user = setupAccount('u1', 1, 'correct horse battery');
	const membership = newKeyPair();
	const mw = wrapMembershipKey(
		membership.handle,
		user.publicKey,
		'u1',
		'o1',
		1
	);
	const unwrapped = unwrapMembershipKey(user.keyHandle, mw, 'u1', 'o1', 1);
	lockAll();
	for (const h of [membership.handle, unwrapped, user.keyHandle]) {
		expect(hasKey(h)).toBe(false);
	}
	expect(() =>
		wrapMembershipKey(membership.handle, user.publicKey, 'u1', 'o1', 1)
	).toThrow('UNKNOWN_KEY_HANDLE');
});
