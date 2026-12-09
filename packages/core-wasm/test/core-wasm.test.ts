import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import {
	aadItemBlob,
	aadItemKey,
	breachCount,
	breachQuery,
	deriveKey,
	generateKeyPair,
	importSshKey,
	initSync,
	open,
	seal,
	unwrapKey,
	wrapKey,
} from '../pkg/core.js';

const core = new URL('../../../crates/core/', import.meta.url);
const vectors = JSON.parse(
	readFileSync(new URL('tests/vectors/crypto-v1.json', core), 'utf8')
) as {
	kdf: {
		password: string;
		salt_hex: string;
		m: number;
		t: number;
		p: number;
		key_hex: string;
	}[];
	aead: {
		key_hex: string;
		envelope: string;
		aad_hex: string;
		plaintext_hex: string;
	}[];
	wrap: {
		envelope: string;
		recipient_private_hex: string;
		aad_hex: string;
		key_hex: string;
	}[];
	aad: {
		item_blob: {
			item_id: string;
			item_key_version: number;
			schema_version: number;
			hex: string;
		}[];
		item_key: {
			vault_id: string;
			vault_key_version: number;
			hex: string;
		}[];
	};
};
const fixture = (name: string) =>
	new Uint8Array(readFileSync(new URL(`tests/fixtures/ssh/${name}`, core)));
const expected = JSON.parse(
	readFileSync(new URL('tests/fixtures/ssh/expected.json', core), 'utf8')
) as { file: string; fingerprintSha256: string; algorithm: string }[];

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const unhex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

test('derives the vector keys', () => {
	for (const v of vectors.kdf)
		expect(
			hex(deriveKey(v.password, unhex(v.salt_hex), v.m, v.t, v.p))
		).toBe(v.key_hex);
});

test('opens envelopes made by native rust', () => {
	for (const v of vectors.aead)
		expect(hex(open(unhex(v.key_hex), v.envelope, unhex(v.aad_hex)))).toBe(
			v.plaintext_hex
		);
});

test('unwraps keys made by native rust', () => {
	for (const v of vectors.wrap)
		expect(
			hex(
				unwrapKey(
					v.envelope,
					unhex(v.recipient_private_hex),
					unhex(v.aad_hex)
				)
			)
		).toBe(v.key_hex);
});

test('aad encodings match', () => {
	for (const v of vectors.aad.item_blob)
		expect(
			hex(aadItemBlob(v.item_id, v.item_key_version, v.schema_version))
		).toBe(v.hex);
	for (const v of vectors.aad.item_key)
		expect(hex(aadItemKey(v.vault_id, v.vault_key_version))).toBe(v.hex);
});

test('seal/open and wrap/unwrap roundtrip in wasm', () => {
	const key = deriveKey(
		'pw',
		unhex('0102030405060708090a0b0c0d0e0f10'),
		19456,
		2,
		1
	);
	const aad = new Uint8Array([1, 2, 3]);
	const msg = new TextEncoder().encode('hello');
	expect(open(key, seal(key, msg, aad), aad)).toEqual(msg);

	const pair = generateKeyPair();
	expect(pair.privateKey).toHaveLength(32);
	expect(pair.publicKey).toHaveLength(32);
	const wrapped = wrapKey(key, pair.publicKey, aad);
	expect(unwrapKey(wrapped, pair.privateKey, aad)).toEqual(key);
});

test('wrong aad throws DECRYPT_FAILED', () => {
	const v = vectors.aead[1];
	const k = unhex(v.key_hex);
	expect(() => open(k, v.envelope, new Uint8Array([9]))).toThrow(
		'DECRYPT_FAILED'
	);
});

test('a key of the wrong length throws KEY_LENGTH', () => {
	expect(() =>
		seal(new Uint8Array(5), new Uint8Array(), new Uint8Array())
	).toThrow('KEY_LENGTH');
});

test('imports an ssh fixture with the expected fingerprint', () => {
	const e = expected.find((x) => x.file === 'openssh_ed25519')!;
	const key = importSshKey(fixture('openssh_ed25519'));
	expect(key.fingerprintSha256).toBe(e.fingerprintSha256);
	expect(key.algorithm).toBe(e.algorithm);
	expect(key.privateOpenssh).toContain('OPENSSH PRIVATE KEY');
});

test('encrypted ssh key without passphrase throws SSH_PASSPHRASE_REQUIRED', () => {
	const enc = fixture('openssh_ed25519_enc');
	expect(() => importSshKey(enc)).toThrow('SSH_PASSPHRASE_REQUIRED');
	expect(() => importSshKey(enc, 'nope')).toThrow('SSH_WRONG_PASSPHRASE');
	expect(importSshKey(enc, 'wirevault-test').fingerprintSha256).toMatch(
		/^SHA256:/
	);
});

test('breach query and count', () => {
	const q = breachQuery('password');
	expect(q.prefix).toBe('5BAA6');
	expect(breachCount(`${q.suffix}:3\n`, q.suffix)).toBe(3);
});
