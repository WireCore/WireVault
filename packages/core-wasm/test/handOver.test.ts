import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

// The extension's hand-over of the account key (popup → background).
const { initSync, publicKeyOf, releaseKey, setupAccount } = wasm;
const { unsafeExportKey, unsafeKeyHandle } = wasm;

const vectors = JSON.parse(
	readFileSync(
		new URL(
			'../../../crates/core/tests/vectors/crypto-v1.json',
			import.meta.url
		),
		'utf8'
	)
) as { proof: Record<string, string> };
const unhex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

test('unsafeExportKey returns the bytes behind a handle, unsafeKeyHandle takes them back', () => {
	const v = vectors.proof;
	const h = unsafeKeyHandle(unhex(v.user_private_hex));
	expect(unsafeExportKey(h)).toEqual(unhex(v.user_private_hex));

	const setup = setupAccount('user-1', 1, 'pw-for-test-1234');
	const bytes = unsafeExportKey(setup.keyHandle);
	expect(bytes).toHaveLength(32);
	releaseKey(setup.keyHandle);
	expect(publicKeyOf(unsafeKeyHandle(bytes))).toEqual(setup.publicKey);
});

test('unsafeExportKey refuses an unknown or released handle', () => {
	const h = unsafeKeyHandle(new Uint8Array(32).fill(7));
	releaseKey(h);
	expect(() => unsafeExportKey(h)).toThrow('UNKNOWN_KEY_HANDLE');
	expect(() => unsafeExportKey(999999)).toThrow('UNKNOWN_KEY_HANDLE');
});
