import { createHash, hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

// Automation service tokens and the account key's org wrap (vectors
// written by scripts/vectors/service-token.mjs).
const {
	initSync,
	newKeyPair,
	newServiceToken,
	openServiceToken,
	publicKeyOf,
	unwrapServiceAccountKey,
	wrapServiceAccountKey,
	wrapServiceMembershipKey,
} = wasm;
const { unsafeExportKey, unsafeKeyHandle } = wasm;

const vectors = JSON.parse(
	readFileSync(
		new URL(
			'../../../crates/core/tests/vectors/service-token.json',
			import.meta.url
		),
		'utf8'
	)
) as { tokens: Record<string, string>[] };
const unhex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

test('a vector token opens its sealed account key', () => {
	for (const v of vectors.tokens) {
		const handle = openServiceToken(v.token, v.envelope);
		expect(unsafeExportKey(handle)).toEqual(unhex(v.key_hex));
		expect(publicKeyOf(handle)).toEqual(unhex(v.public_key_hex));
	}
	expect(() =>
		openServiceToken(vectors.tokens[0].token, vectors.tokens[1].envelope)
	).toThrow('DECRYPT_FAILED');
	expect(() =>
		openServiceToken('wvs_nope', vectors.tokens[0].envelope)
	).toThrow('INVALID_INPUT');
});

test('a new token: the format, the auth key hash from an independent HKDF, and the sealed key', () => {
	const account = unsafeKeyHandle(unhex('11'.repeat(32)));
	const made = newServiceToken(account, ID);
	expect(made.token).toMatch(new RegExp(`^wvs_${ID}_[A-Za-z0-9_-]{43}$`));
	const secret = Buffer.from(made.token.slice(41), 'base64url');
	const authKey = Buffer.from(
		hkdfSync(
			'sha256',
			secret,
			Buffer.alloc(0),
			'wirevault/service-token/auth/v1',
			32
		)
	);
	expect(made.authKeyHash).toEqual(
		new Uint8Array(createHash('sha256').update(authKey).digest())
	);
	expect(made.wrappedKey).toMatch(/^wv1\.xc20p\./);
	const opened = openServiceToken(made.token, made.wrappedKey);
	expect(unsafeExportKey(opened)).toEqual(unhex('11'.repeat(32)));
	expect(Object.keys(made).sort()).toEqual([
		'authKeyHash',
		'token',
		'wrappedKey',
	]);
	expect(() => newServiceToken(account, 'not-a-uuid')).toThrow(
		'INVALID_INPUT'
	);
});

test('the org wrap opens with the org key for its org and key id only', () => {
	const account = newKeyPair();
	const org = newKeyPair();
	const envelope = wrapServiceAccountKey(
		account.handle,
		org.publicKey,
		'o1',
		2
	);
	const opened = unwrapServiceAccountKey(org.handle, envelope, 'o1', 2);
	expect(publicKeyOf(opened)).toEqual(account.publicKey);
	expect(() =>
		unwrapServiceAccountKey(org.handle, envelope, 'o1', 1)
	).toThrow('DECRYPT_FAILED');
	const wrapped = wrapServiceMembershipKey(
		newKeyPair().handle,
		account.publicKey,
		'o1',
		1
	);
	expect(wrapped).toMatch(/^wv1\.x25519-xc20p\./);
});
