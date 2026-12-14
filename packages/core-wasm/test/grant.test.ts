import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

// Single-item sharing and emergency access wraps (vectors written by
// scripts/vectors/grant.mjs and scripts/vectors/emergency.mjs).
const {
	initSync,
	newKeyPair,
	newSymmetricKey,
	publicKeyOf,
	unwrapEmergencyAccountKey,
	unwrapEmergencyVaultKey,
	unwrapItemGrant,
	wrapEmergencyAccountKey,
	wrapEmergencyVaultKey,
	wrapItemGrant,
} = wasm;
const { unsafeExportKey, unsafeKeyHandle } = wasm;

type Case = Record<string, string> & { item_key_version: number };
const read = (name: string) =>
	JSON.parse(
		readFileSync(
			new URL(
				`../../../crates/core/tests/vectors/${name}.json`,
				import.meta.url
			),
			'utf8'
		)
	);
const grants = read('grant').grants as Case[];
const emergency = read('emergency').wraps as Case[];
const unhex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

test('item grant vectors open, and only for their item and version', () => {
	for (const v of grants) {
		const recipient = unsafeKeyHandle(unhex(v.recipient_private_hex));
		const key = unwrapItemGrant(
			recipient,
			v.envelope,
			v.item_id,
			v.item_key_version
		);
		expect(unsafeExportKey(key)).toEqual(unhex(v.key_hex));
		expect(() =>
			unwrapItemGrant(
				recipient,
				v.envelope,
				v.item_id,
				v.item_key_version + 1
			)
		).toThrow('DECRYPT_FAILED');
	}
	const recipient = newKeyPair();
	const item = newSymmetricKey();
	const wrapped = wrapItemGrant(item, recipient.publicKey, 'i1', 1);
	expect(
		unsafeExportKey(unwrapItemGrant(recipient.handle, wrapped, 'i1', 1))
	).toEqual(unsafeExportKey(item));
});

test('emergency vectors open with their kind', () => {
	for (const v of emergency) {
		const trustee = unsafeKeyHandle(unhex(v.recipient_private_hex));
		const key =
			v.kind === 'view'
				? unwrapEmergencyVaultKey(trustee, v.envelope, v.contact_id)
				: unwrapEmergencyAccountKey(
						trustee,
						v.envelope,
						v.contact_id,
						unhex(v.key_public_hex)
					);
		expect(unsafeExportKey(key)).toEqual(unhex(v.key_hex));
	}
});

test('emergency wraps: kind, contact and owner are checked', () => {
	const [owner, trustee, stranger] = [
		newKeyPair(),
		newKeyPair(),
		newKeyPair(),
	];
	const vault = newSymmetricKey();
	const view = wrapEmergencyVaultKey(vault, trustee.publicKey, 'c1');
	const takeover = wrapEmergencyAccountKey(
		owner.handle,
		trustee.publicKey,
		'c1'
	);
	expect(
		unsafeExportKey(unwrapEmergencyVaultKey(trustee.handle, view, 'c1'))
	).toEqual(unsafeExportKey(vault));
	const opened = unwrapEmergencyAccountKey(
		trustee.handle,
		takeover,
		'c1',
		owner.publicKey
	);
	expect(publicKeyOf(opened)).toEqual(owner.publicKey);
	expect(() =>
		unwrapEmergencyVaultKey(trustee.handle, takeover, 'c1')
	).toThrow('DECRYPT_FAILED');
	expect(() => unwrapEmergencyVaultKey(trustee.handle, view, 'c2')).toThrow(
		'DECRYPT_FAILED'
	);
	expect(() =>
		unwrapEmergencyAccountKey(
			trustee.handle,
			takeover,
			'c1',
			stranger.publicKey
		)
	).toThrow('KEY_MISMATCH');
});
