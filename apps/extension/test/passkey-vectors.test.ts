import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { encodeCbor, type CborValue } from '../utils/cbor';
import { getAssertion, type PasskeyValue } from '../utils/webauthn';

// The core's passkey vectors (crates/core/tests/vectors/passkey.json), which
// the mobile app's Rust core answers byte for byte: a passkey made on the
// phone signs here, and the extension's encoding is the core's.
type Case = {
	rpId: string;
	origin: string;
	privateKey: string;
	credentialId: string;
	publicKey: string;
	create: { authenticatorData: string; attestationObject: string };
	get: {
		challenge: string;
		clientDataJSON: string;
		clientDataHash: string;
		authenticatorData: string;
		signature: string;
	};
};
const { cases } = JSON.parse(
	readFileSync(
		new URL(
			'../../../crates/core/tests/vectors/passkey.json',
			import.meta.url
		),
		'utf8'
	)
) as { cases: Case[] };

const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));
const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64url');

const passkey = (c: Case): PasskeyValue => ({
	credentialId: c.credentialId,
	rpId: c.rpId,
	userHandle: 'AQID',
	userName: 'u',
	userDisplayName: 'U',
	privateKey: c.privateKey,
	algorithm: -7,
	signCount: 0,
	createdAt: '2026-12-24T10:00:00Z',
	discoverable: true,
});

const verifies = async (
	c: Case,
	data: Uint8Array<ArrayBuffer>,
	der: Uint8Array
) => {
	// DER SEQUENCE { INTEGER r, INTEGER s } to WebCrypto's raw r || s.
	const int = (at: number) => {
		const v = der.slice(at + 2, at + 2 + der[at + 1]);
		const trimmed = v[0] === 0 ? v.slice(1) : v;
		const out = new Uint8Array(32);
		out.set(trimmed, 32 - trimmed.length);
		return { out, next: at + 2 + der[at + 1] };
	};
	const r = int(2);
	const s = int(r.next);
	const key = await crypto.subtle.importKey(
		'spki',
		bytes(c.publicKey),
		{ name: 'ECDSA', namedCurve: 'P-256' },
		false,
		['verify']
	);
	return crypto.subtle.verify(
		{ name: 'ECDSA', hash: 'SHA-256' },
		key,
		new Uint8Array([...r.out, ...s.out]),
		data
	);
};

test.each(cases)(
	'a sign-in for $rpId has the core’s data and verifies',
	async (c) => {
		const signed = await getAssertion({
			origin: c.origin,
			challenge: c.get.challenge,
			passkey: passkey(c),
		});
		expect(signed.clientDataJSON).toBe(c.get.clientDataJSON);
		expect(signed.authenticatorData).toBe(c.get.authenticatorData);
		const data = new Uint8Array([
			...bytes(c.get.authenticatorData),
			...bytes(c.get.clientDataHash),
		]);
		// The extension's own (random nonce) and the core's (RFC 6979).
		expect(await verifies(c, data, bytes(signed.signature))).toBe(true);
		expect(await verifies(c, data, bytes(c.get.signature))).toBe(true);
	}
);

test.each(cases)('a creation for $rpId encodes as the core’s', (c) => {
	const spki = bytes(c.publicKey);
	const id = bytes(c.credentialId);
	const auth = bytes(c.create.authenticatorData);
	const cose = encodeCbor(
		new Map<number, CborValue>([
			[1, 2],
			[3, -7],
			[-1, 1],
			[-2, spki.slice(-64, -32)],
			[-3, spki.slice(-32)],
		])
	);
	// rpIdHash, flags UP UV BE BS AT, counter 0, AAGUID 0, id, key.
	expect(auth[32]).toBe(0x5d);
	expect(auth.slice(33, 53)).toEqual(new Uint8Array(20));
	expect((auth[53] << 8) | auth[54]).toBe(id.length);
	expect(b64url(auth.slice(55, 55 + id.length))).toBe(c.credentialId);
	expect(auth.slice(55 + id.length)).toEqual(cose);
	const attestation = encodeCbor(
		new Map<string, CborValue>([
			['fmt', 'none'],
			['attStmt', new Map()],
			['authData', auth],
		])
	);
	expect(b64url(attestation)).toBe(c.create.attestationObject);
});
