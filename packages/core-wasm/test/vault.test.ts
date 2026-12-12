import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

const {
	deriveUserDataKey,
	generatePassword,
	generateSshKey,
	initSync,
	itemTemplates,
	mergeItems,
	newItem,
	newSymmetricKey,
	openItem,
	openItemKey,
	openUserData,
	openVaultName,
	proveKeyPossession,
	publicKeyOf,
	sealItem,
	sealItemKey,
	sealUserData,
	sealVaultName,
	setupAccount,
	totpCode,
	unsafeKeyHandle,
	unwrapVaultKey,
	validateItem,
	wrapVaultKey,
} = wasm;

const vectors = JSON.parse(
	readFileSync(
		new URL(
			'../../../crates/core/tests/vectors/crypto-v1.json',
			import.meta.url
		),
		'utf8'
	)
) as {
	proof: Record<string, string>;
	user_data_key: { key_hex: string; private_hex: string };
};
const unhex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

const account = () =>
	setupAccount('user-1', 1, 'correct horse battery').keyHandle;

test('publicKeyOf returns the public key of an unlocked account handle', () => {
	const setup = setupAccount('user-1', 1, 'pw-for-test-1234');
	expect(publicKeyOf(setup.keyHandle)).toEqual(setup.publicKey);
	expect(() => publicKeyOf(999999)).toThrow('UNKNOWN_KEY_HANDLE');
});

test('proveKeyPossession matches the core vector', () => {
	const v = vectors.proof;
	const h = unsafeKeyHandle(unhex(v.user_private_hex));
	expect(publicKeyOf(h)).toEqual(unhex(v.user_public_hex));
	expect(
		Buffer.from(
			proveKeyPossession(h, unhex(v.server_epk_hex), unhex(v.nonce_hex))
		).toString('hex')
	).toBe(v.tag_hex);
	expect(() =>
		proveKeyPossession(h, new Uint8Array(32), unhex(v.nonce_hex))
	).toThrow('INVALID_PUBLIC_KEY');
});

test('user data key matches the core vector (checked via sealed data)', () => {
	const h = unsafeKeyHandle(unhex(vectors.user_data_key.private_hex));
	const mine = deriveUserDataKey(h);
	const ref = unsafeKeyHandle(unhex(vectors.user_data_key.key_hex));
	const env = sealUserData(mine, 'folder', 'u', 'f', 'x');
	expect(openUserData(ref, 'folder', 'u', 'f', env)).toBe('x');
});

test('vault key: wrap for own public key, unwrap with account handle, wrong vaultId → DECRYPT_FAILED', () => {
	const acc = account();
	const vk = newSymmetricKey();
	const env = wrapVaultKey(vk, publicKeyOf(acc), 'vault-1', 1);
	const opened = unwrapVaultKey(acc, env, 'vault-1', 1);
	// The unwrapped key opens what the original key sealed.
	const name = sealVaultName(vk, 'vault-1', 1, 'Private');
	expect(openVaultName(opened, 'vault-1', 1, name)).toBe('Private');
	expect(() => unwrapVaultKey(acc, env, 'vault-2', 1)).toThrow(
		'DECRYPT_FAILED'
	);
	expect(() => unwrapVaultKey(acc, env, 'vault-1', 2)).toThrow(
		'DECRYPT_FAILED'
	);
});

test('item key is bound to its vault', () => {
	const vk = newSymmetricKey();
	const ik = newSymmetricKey();
	const env = sealItemKey(vk, ik, 'v1', 1);
	const back = openItemKey(vk, env, 'v1', 1);
	const blob = sealItem(ik, 'i1', 1, newItem('login'));
	expect(openItem(back, blob, 'i1', 1, 1).type).toBe('login');
	expect(() => openItemKey(vk, env, 'v2', 1)).toThrow('DECRYPT_FAILED');
});

test('item roundtrip: newItem(login) → sealItem → openItem gives the same item', () => {
	const ik = newSymmetricKey();
	const item = newItem('login');
	item.title = 'Example';
	const env = sealItem(ik, 'item-1', 1, item);
	expect(openItem(ik, env, 'item-1', 1, 1)).toEqual(item);
});

test('unknown item, section and field keys and null values survive a roundtrip', () => {
	const ik = newSymmetricKey();
	const item = newItem('login');
	item.future = { a: [1, 'b'] };
	item.sections[0].x = 'keep';
	item.sections[0].fields[0].y = true;
	item.sections[0].fields[0].type = 'future-type';
	item.sections[0].fields[0].value = null;
	const back = openItem(ik, sealItem(ik, 'i', 1, item), 'i', 1, 1);
	expect(back.future).toEqual({ a: [1, 'b'] });
	expect(back.sections[0].x).toBe('keep');
	expect(back.sections[0].fields[0].y).toBe(true);
	expect(back.sections[0].fields[0].value).toBeNull();
});

test('openItem with blob of another item id → DECRYPT_FAILED', () => {
	const ik = newSymmetricKey();
	const env = sealItem(ik, 'item-1', 1, newItem('login'));
	expect(() => openItem(ik, env, 'item-2', 1, 1)).toThrow('DECRYPT_FAILED');
});

test('sealItem of an oversized item → ITEM_TOO_LARGE', () => {
	const ik = newSymmetricKey();
	const item = newItem('login');
	item.sections[0].fields[0].value = 'x'.repeat(65_536);
	for (let i = 0; i < 4; i++)
		item.sections.push({
			id: `s${i}`,
			label: null,
			fields: [
				{
					id: `f${i}`,
					type: 'text',
					role: null,
					label: null,
					value: 'y'.repeat(65_536),
				},
			],
		});
	expect(() => validateItem(item)).toThrow('ITEM_TOO_LARGE');
	expect(() => sealItem(ik, 'i', 1, item)).toThrow('ITEM_TOO_LARGE');
	expect(() => validateItem({ ...newItem('login'), type: '' })).toThrow(
		'ITEM_INVALID'
	);
});

test('1 MB in notes → ITEM_TOO_LARGE for validateItem and sealItem', () => {
	const item = newItem('note');
	item.sections[0].fields[0].value = 'n'.repeat(1_000_000);
	expect(() => validateItem(item)).toThrow('ITEM_TOO_LARGE');
	expect(() => sealItem(newSymmetricKey(), 'i', 1, item)).toThrow(
		'ITEM_TOO_LARGE'
	);
});

test('folder and item-meta user data do not cross', () => {
	const dk = deriveUserDataKey(account());
	const env = sealUserData(dk, 'folder', 'u', 'id1', { name: 'Work' });
	expect(openUserData(dk, 'folder', 'u', 'id1', env)).toEqual({
		name: 'Work',
	});
	expect(() => openUserData(dk, 'item-meta', 'u', 'id1', env)).toThrow(
		'DECRYPT_FAILED'
	);
	expect(() => sealUserData(dk, 'nope', 'u', 'id1', 1)).toThrow(
		'INVALID_USER_DATA_KIND'
	);
});

test('mergeItems reports conflicts', () => {
	const base = newItem('login');
	const mine = structuredClone(base);
	const theirs = structuredClone(base);
	mine.title = 'mine';
	theirs.title = 'theirs';
	const r = mergeItems(base, mine, theirs);
	expect(r.item.title).toBe('mine');
	expect(r.conflicts).toEqual(['title']);
	expect(itemTemplates().some((t) => t.type === 'login')).toBe(true);
});

test('totpCode for RFC vector', () => {
	const uri =
		'otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8';
	expect(totpCode(uri, 59)).toEqual({
		code: '94287082',
		remaining: 1,
		period: 30,
		digits: 8,
	});
	expect(() => totpCode(uri + '&period=0', 59)).toThrow('TOTP_INVALID');
	expect(() => totpCode(uri.replace('digits=8', 'digits=10'), 59)).toThrow(
		'TOTP_INVALID'
	);
});

test('generatePassword respects options; generateSshKey(ed25519) has SHA256 fingerprint', () => {
	const p = generatePassword({
		length: 24,
		lower: false,
		upper: false,
		digits: true,
		symbols: false,
	});
	expect(p.value).toMatch(/^[0-9]{24}$/);
	expect(p.entropyBits).toBeGreaterThan(70);
	expect(wasm.generatePassphrase({ words: 4 }).value.split('-')).toHaveLength(
		4
	);
	const k = generateSshKey('ed25519', 'me@example');
	expect(k.fingerprintSha256).toMatch(/^SHA256:/);
	expect(k.comment).toBe('me@example');
	expect(() => generateSshKey('dsa', '')).toThrow();
});

test('no export returns raw secret key bytes except the unsafe* helpers', () => {
	const names = Object.keys(wasm);
	expect(names).not.toContain('seal');
	expect(names).not.toContain('wrapKey');
	expect(names.filter((n) => n.startsWith('unsafe')).sort()).toEqual([
		'unsafeDeriveKey',
		// The extension's hand-over of the account key (handOver.test.ts).
		'unsafeExportKey',
		'unsafeGenerateKeyPair',
		'unsafeKeyHandle',
		'unsafeOpen',
		'unsafeUnwrapKey',
	]);
});
