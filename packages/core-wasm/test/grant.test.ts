import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

// Single-item sharing and emergency access wraps, authenticated from the
// sharer's or owner's key (vectors written by scripts/vectors/grant.mjs and
// scripts/vectors/emergency.mjs).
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

type Case = Record<string, string> & {
	item_key_version: number;
	vault_key_version: number;
	account_key_version: number;
};
const read = (name: string): unknown =>
	JSON.parse(
		readFileSync(
			new URL(
				`../../../crates/core/tests/vectors/${name}.json`,
				import.meta.url
			),
			'utf8'
		)
	);
const grants = (read('grant') as { grants: Case[] }).grants;
const emergency = (read('emergency') as { wraps: Case[] }).wraps;
const unhex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

test('item grant vectors open from their sender, for their item and version only', () => {
	for (const v of grants) {
		const recipient = unsafeKeyHandle(unhex(v.recipient_private_hex));
		const sender = unhex(v.sender_public_hex);
		const key = unwrapItemGrant(
			recipient,
			v.envelope,
			sender,
			v.item_id,
			v.item_key_version
		);
		expect(unsafeExportKey(key)).toEqual(unhex(v.key_hex));
		expect(() =>
			unwrapItemGrant(
				recipient,
				v.envelope,
				sender,
				v.item_id,
				v.item_key_version + 1
			)
		).toThrow('DECRYPT_FAILED');
		expect(() =>
			unwrapItemGrant(
				recipient,
				v.envelope,
				unhex(v.recipient_public_hex),
				v.item_id,
				v.item_key_version
			)
		).toThrow('DECRYPT_FAILED');
	}
});

test('a new item grant needs the sharer key', () => {
	const [sender, recipient, other] = [
		newKeyPair(),
		newKeyPair(),
		newKeyPair(),
	];
	const item = newSymmetricKey();
	const wrapped = wrapItemGrant(
		item,
		sender.handle,
		recipient.publicKey,
		'i1',
		1
	);
	expect(wrapped).toMatch(/^wv1\.x25519a-xc20p\./);
	expect(
		unsafeExportKey(
			unwrapItemGrant(
				recipient.handle,
				wrapped,
				sender.publicKey,
				'i1',
				1
			)
		)
	).toEqual(unsafeExportKey(item));
	const forged = wrapItemGrant(
		item,
		other.handle,
		recipient.publicKey,
		'i1',
		1
	);
	expect(() =>
		unwrapItemGrant(recipient.handle, forged, sender.publicKey, 'i1', 1)
	).toThrow('DECRYPT_FAILED');
});

test('emergency vectors open with their kind, owner and binding', () => {
	for (const v of emergency) {
		const trustee = unsafeKeyHandle(unhex(v.recipient_private_hex));
		const owner = unhex(v.sender_public_hex);
		const key =
			v.kind === 'view'
				? unwrapEmergencyVaultKey(
						trustee,
						v.envelope,
						owner,
						v.contact_id,
						v.vault_id,
						v.vault_key_version
					)
				: unwrapEmergencyAccountKey(
						trustee,
						v.envelope,
						owner,
						v.contact_id,
						v.account_key_version
					);
		expect(unsafeExportKey(key)).toEqual(unhex(v.key_hex));
	}
});

test('emergency wraps: vault, version, contact and owner are checked', () => {
	const [owner, trustee, stranger] = [
		newKeyPair(),
		newKeyPair(),
		newKeyPair(),
	];
	const vault = newSymmetricKey();
	const view = wrapEmergencyVaultKey(
		vault,
		owner.handle,
		trustee.publicKey,
		'c1',
		'v1',
		2
	);
	expect(
		unsafeExportKey(
			unwrapEmergencyVaultKey(
				trustee.handle,
				view,
				owner.publicKey,
				'c1',
				'v1',
				2
			)
		)
	).toEqual(unsafeExportKey(vault));
	for (const [from, vaultId, version] of [
		[owner.publicKey, 'v2', 2],
		[owner.publicKey, 'v1', 3],
		[stranger.publicKey, 'v1', 2],
	] as const) {
		expect(() =>
			unwrapEmergencyVaultKey(
				trustee.handle,
				view,
				from,
				'c1',
				vaultId,
				version
			)
		).toThrow('DECRYPT_FAILED');
	}
	const takeover = wrapEmergencyAccountKey(
		owner.handle,
		trustee.publicKey,
		'c1',
		1
	);
	const opened = unwrapEmergencyAccountKey(
		trustee.handle,
		takeover,
		owner.publicKey,
		'c1',
		1
	);
	expect(publicKeyOf(opened)).toEqual(owner.publicKey);
	expect(() =>
		unwrapEmergencyAccountKey(
			trustee.handle,
			takeover,
			owner.publicKey,
			'c1',
			2
		)
	).toThrow('DECRYPT_FAILED');
	const forged = wrapEmergencyAccountKey(
		stranger.handle,
		trustee.publicKey,
		'c1',
		1
	);
	expect(() =>
		unwrapEmergencyAccountKey(
			trustee.handle,
			forged,
			owner.publicKey,
			'c1',
			1
		)
	).toThrow('DECRYPT_FAILED');
});

test('emergency pin vectors open as user data of their owner and contact only', () => {
	const pins = (read('emergency') as { pins: Case[] }).pins;
	expect(pins.length).toBeGreaterThan(0);
	for (const v of pins) {
		const key = unsafeKeyHandle(unhex(v.data_key_hex));
		const open = (kind: string, user: string, contact: string) =>
			wasm.openUserData(key, kind, user, contact, v.envelope);
		const plain: unknown = JSON.parse(v.plaintext);
		expect(open('emergency-pin', v.user_id, v.contact_id)).toEqual(plain);
		expect(() => open('emergency-pin', 'u2', v.contact_id)).toThrow(
			'DECRYPT_FAILED'
		);
		expect(() => open('emergency-pin', v.user_id, 'other')).toThrow(
			'DECRYPT_FAILED'
		);
		expect(() => open('folder', v.user_id, v.contact_id)).toThrow(
			'DECRYPT_FAILED'
		);
		const sealed = wasm.sealUserData(
			key,
			'emergency-pin',
			v.user_id,
			v.contact_id,
			plain
		);
		expect(
			wasm.openUserData(
				key,
				'emergency-pin',
				v.user_id,
				v.contact_id,
				sealed
			)
		).toEqual(plain);
		wasm.releaseKey(key);
	}
});
