import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

// The shared unlock with the desktop app: the pairing code and the
// sender-authenticated wrap of the account key (vectors written by
// scripts/vectors/extension-unlock.mjs).
const {
	initSync,
	newKeyPair,
	pairingCode,
	publicKeyOf,
	unwrapExtensionUnlock,
	wrapExtensionUnlock,
} = wasm;
const { unsafeExportKey, unsafeKeyHandle } = wasm;

type Wrap = Record<string, string>;
const vectors = JSON.parse(
	readFileSync(
		new URL(
			'../../../crates/core/tests/vectors/extension-unlock.json',
			import.meta.url
		),
		'utf8'
	)
) as { wrap: Wrap[]; pairing: Wrap[] };
const unhex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

test('the pairing code matches the vectors, in either key order', () => {
	for (const v of vectors.pairing) {
		const [a, b, nonce] = [v.a_public_hex, v.b_public_hex, v.nonce_hex].map(
			unhex
		);
		expect(pairingCode(a, b, nonce)).toBe(v.code);
		expect(pairingCode(b, a, nonce)).toBe(v.code);
	}
	expect(() =>
		pairingCode(new Uint8Array(31), new Uint8Array(32), new Uint8Array(64))
	).toThrow('KEY_LENGTH');
});

test('the vector envelopes open for their recipient from their sender', () => {
	for (const v of vectors.wrap) {
		const recipient = unsafeKeyHandle(unhex(v.recipient_private_hex));
		const opened = unwrapExtensionUnlock(
			recipient,
			v.envelope,
			unhex(v.sender_public_hex),
			v.origin,
			v.user_id,
			unhex(v.unlock_nonce_hex)
		);
		expect(unsafeExportKey(opened)).toEqual(unhex(v.key_hex));
	}
});

test('a wrong sender, origin, account or nonce is refused', () => {
	const desktop = newKeyPair();
	const extension = newKeyPair();
	const other = newKeyPair();
	const account = newKeyPair();
	const nonce = new Uint8Array(32).fill(1);
	const envelope = wrapExtensionUnlock(
		account.handle,
		desktop.handle,
		extension.publicKey,
		'https://vault.example',
		'u1',
		nonce
	);
	const open = (
		sender: Uint8Array,
		origin: string,
		user: string,
		n: Uint8Array
	) =>
		unwrapExtensionUnlock(
			extension.handle,
			envelope,
			sender,
			origin,
			user,
			n
		);
	expect(
		publicKeyOf(
			open(desktop.publicKey, 'https://vault.example', 'u1', nonce)
		)
	).toEqual(account.publicKey);
	for (const [sender, origin, user, n] of [
		[other.publicKey, 'https://vault.example', 'u1', nonce],
		[desktop.publicKey, 'https://other.example', 'u1', nonce],
		[desktop.publicKey, 'https://vault.example', 'u2', nonce],
		[
			desktop.publicKey,
			'https://vault.example',
			'u1',
			new Uint8Array(32).fill(2),
		],
	] as const)
		expect(() => open(sender, origin, user, n)).toThrow('DECRYPT_FAILED');
});
