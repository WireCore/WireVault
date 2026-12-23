import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import {
	aadItemBlob,
	aadItemKey,
	breachCount,
	breachQuery,
	unsafeDeriveKey,
	unsafeGenerateKeyPair,
	hasKey,
	importSshKey,
	initSync,
	lockAll,
	newRecoveryCodes,
	releaseKey,
	rewrapPassword,
	setupAccount,
	sshCertificate,
	unlockAccount,
	unsafeOpen,
	unsafeUnwrapKey,
	type WrapJs,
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
	account: {
		envelope: string;
		key_id: number;
		kind: 'password' | 'recovery_code';
		m: number;
		t: number;
		p: number;
		password: string;
		public_key_hex: string;
		salt_hex: string;
		user_id: string;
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
			hex(unsafeDeriveKey(v.password, unhex(v.salt_hex), v.m, v.t, v.p))
		).toBe(v.key_hex);
});

test('opens envelopes made by native rust', () => {
	for (const v of vectors.aead)
		expect(
			hex(unsafeOpen(unhex(v.key_hex), v.envelope, unhex(v.aad_hex)))
		).toBe(v.plaintext_hex);
});

test('unwraps keys made by native rust', () => {
	for (const v of vectors.wrap)
		expect(
			hex(
				unsafeUnwrapKey(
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

test('generates a key pair of 32 byte keys', () => {
	const pair = unsafeGenerateKeyPair();
	expect(pair.privateKey).toHaveLength(32);
	expect(pair.publicKey).toHaveLength(32);
});

test('wrong aad throws DECRYPT_FAILED', () => {
	const v = vectors.aead[1];
	const k = unhex(v.key_hex);
	expect(() => unsafeOpen(k, v.envelope, new Uint8Array([9]))).toThrow(
		'DECRYPT_FAILED'
	);
});

test('a key of the wrong length throws KEY_LENGTH', () => {
	expect(() =>
		unsafeOpen(new Uint8Array(5), 'wv1.x', new Uint8Array())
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

test('judges an ssh certificate of a stored key as the agents do', () => {
	const text = (path: string) =>
		readFileSync(new URL(`tests/fixtures/${path}`, core), 'utf8');
	const ed = text('ssh/openssh_ed25519.pub');
	const now = Date.UTC(2026, 11, 23) / 1000;
	expect(sshCertificate(text('ssh-cert/window-cert.pub'), ed, now)).toEqual({
		status: 'valid',
		keyId: 'wirevault-window',
		principals: ['tester', 'admin'],
		validAfter: 1735689600,
		validBefore: 2366841600,
	});
	const forever = sshCertificate(text('ssh-cert/ed25519-cert.pub'), ed, now);
	expect([forever.validAfter, forever.validBefore]).toEqual([null, null]);
	expect(
		sshCertificate(text('ssh-cert/expired-cert.pub'), ed, now).status
	).toBe('expired');
	expect(
		sshCertificate(
			text('ssh-cert/ed25519-cert.pub'),
			text('ssh/openssh_rsa3072.pub'),
			now
		).status
	).toBe('otherKey');
	expect(() =>
		sshCertificate('ssh-ed25519-cert-v01@openssh.com AAAA', ed, now)
	).toThrow('SSH_MALFORMED');
});

test('breach query and count', () => {
	const q = breachQuery('password');
	expect(q.prefix).toBe('5BAA6');
	expect(breachCount(`${q.suffix}:3\n`, q.suffix)).toBe(3);
});

const PW = 'correct horse battery';

test('setupAccount returns a handle, never the private key', () => {
	const s = setupAccount('u1', 1, PW);
	expect(typeof s.keyHandle).toBe('number');
	expect(Object.keys(s)).not.toContain('privateKey');
	expect(s.recovery).toHaveLength(8);
	expect(s.publicKey).toHaveLength(32);
	expect(s.password.kdfSalt).toBeInstanceOf(Uint8Array);
	for (const r of s.recovery) {
		expect(r.wrap.kdfSalt).toBeInstanceOf(Uint8Array);
		expect(r.code.startsWith(r.label)).toBe(true);
	}
});

test('unlockAccount with password and with a recovery code', () => {
	const s = setupAccount('u1', 1, PW);
	const h1 = unlockAccount('u1', 1, 'password', PW, s.password, s.publicKey);
	const r = s.recovery[3];
	const h2 = unlockAccount(
		'u1',
		1,
		'recovery_code',
		r.code,
		r.wrap,
		s.publicKey
	);
	expect(hasKey(h1)).toBe(true);
	expect(hasKey(h2)).toBe(true);
	expect(new Set([s.keyHandle, h1, h2]).size).toBe(3);
});

test('unlockAccount with a wrong password throws DECRYPT_FAILED', () => {
	const s = setupAccount('u1', 1, PW);
	expect(() =>
		unlockAccount('u1', 1, 'password', 'nope', s.password, s.publicKey)
	).toThrow('DECRYPT_FAILED');
});

test('unlockAccount with a tampered public key throws KEY_MISMATCH', () => {
	const s = setupAccount('u1', 1, PW);
	const flipped = s.publicKey.slice();
	flipped[0] ^= 1;
	expect(() =>
		unlockAccount('u1', 1, 'password', PW, s.password, flipped)
	).toThrow('KEY_MISMATCH');
});

test('unlockAccount with weak server params throws KDF_PARAMS', () => {
	const s = setupAccount('u1', 1, PW);
	const weak: WrapJs = {
		...s.password,
		kdfParams: { m: 1024, t: 1, p: 1 },
	};
	expect(() =>
		unlockAccount('u1', 1, 'password', PW, weak, s.publicKey)
	).toThrow('KDF_PARAMS');
});

test('rewrapPassword produces a wrap that unlocks with the new password', () => {
	const s = setupAccount('u1', 1, PW);
	const wrap = rewrapPassword(s.keyHandle, 'u1', 1, 'new password');
	expect(wrap.kdfSalt).toBeInstanceOf(Uint8Array);
	expect(
		hasKey(
			unlockAccount(
				'u1',
				1,
				'password',
				'new password',
				wrap,
				s.publicKey
			)
		)
	).toBe(true);
	expect(() =>
		unlockAccount('u1', 1, 'password', PW, wrap, s.publicKey)
	).toThrow('DECRYPT_FAILED');
});

test('newRecoveryCodes returns eight codes that unlock the same key', () => {
	const s = setupAccount('u1', 1, PW);
	const codes = newRecoveryCodes(s.keyHandle, 'u1', 1);
	expect(codes).toHaveLength(8);
	expect(codes[0].wrap.kdfSalt).toBeInstanceOf(Uint8Array);
	expect(codes[0].code).not.toBe(s.recovery[0].code);
	const h = unlockAccount(
		'u1',
		1,
		'recovery_code',
		codes[0].code,
		codes[0].wrap,
		s.publicKey
	);
	expect(hasKey(h)).toBe(true);
});

test('releaseKey and lockAll invalidate handles', () => {
	const s = setupAccount('u1', 1, PW);
	const h = unlockAccount('u1', 1, 'password', PW, s.password, s.publicKey);
	releaseKey(h);
	expect(hasKey(h)).toBe(false);
	expect(() => rewrapPassword(h, 'u1', 1, 'x')).toThrow('UNKNOWN_KEY_HANDLE');
	expect(() => newRecoveryCodes(h, 'u1', 1)).toThrow('UNKNOWN_KEY_HANDLE');
	expect(hasKey(s.keyHandle)).toBe(true);
	lockAll();
	expect(hasKey(s.keyHandle)).toBe(false);
	expect(() => rewrapPassword(s.keyHandle, 'u1', 1, 'x')).toThrow(
		'UNKNOWN_KEY_HANDLE'
	);
});

test('a wrap produced by native rust unlocks in wasm', () => {
	for (const v of vectors.account) {
		const wrap: WrapJs = {
			kdfSalt: unhex(v.salt_hex),
			kdfParams: { m: v.m, t: v.t, p: v.p },
			envelope: v.envelope,
		};
		const h = unlockAccount(
			v.user_id,
			v.key_id,
			v.kind,
			v.password,
			wrap,
			unhex(v.public_key_hex)
		);
		expect(hasKey(h)).toBe(true);
	}
	expect(vectors.account.map((v) => v.kind)).toContain('recovery_code');
});
