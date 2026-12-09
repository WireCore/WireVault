// SPIKE (phase 0): throwaway passkey experiment, rebuilt in phase 3
import { expect, test } from 'vitest';
import { decode } from 'cbor-x';
import {
	createCredential,
	getAssertion,
	rawToDerSignature,
} from '../utils/webauthn';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const utf8 = (b: Uint8Array) => new TextDecoder().decode(b);
const sha256 = async (d: Uint8Array | string) =>
	new Uint8Array(
		await crypto.subtle.digest(
			'SHA-256',
			typeof d === 'string'
				? new TextEncoder().encode(d)
				: (d as BufferSource)
		)
	);
const challenge = Uint8Array.from({ length: 32 }, (_, i) => i);
const userId = Uint8Array.of(1, 2, 3, 4);
const base = {
	rpId: 'localhost',
	origin: 'http://localhost:5174',
};
const reg = () =>
	createCredential({ ...base, challenge, userId, userName: 'u' });

test('createCredential returns a none attestation that parses', async () => {
	const r = await reg();
	const att = decode(r.attestationObject) as {
		fmt: string;
		attStmt: object;
		authData: Uint8Array;
	};
	expect(att.fmt).toBe('none');
	expect(att.attStmt).toEqual({});
	const a = new Uint8Array(att.authData);
	expect(a.slice(0, 32)).toEqual(await sha256('localhost'));
	expect(a[32] & 0x45).toBe(0x45);
	expect(a[32] & 0x18).toBe(0); // BE/BS unset
	expect(a.slice(37, 53)).toEqual(new Uint8Array(16));
	expect((a[53] << 8) | a[54]).toBe(16);
	expect(a.slice(55, 71)).toEqual(r.credentialId);
	expect(a.slice(71)).toEqual(r.publicKeyCose);
	const cose = decode(r.publicKeyCose) as Record<number, number>;
	expect(cose[3]).toBe(-7);
});

test('clientDataJSON carries type, challenge as base64url and origin', async () => {
	const r = await reg();
	expect(utf8(r.clientDataJSON)).toBe(
		JSON.stringify({
			type: 'webauthn.create',
			challenge: b64url(challenge),
			origin: 'http://localhost:5174',
			crossOrigin: false,
		})
	);
});

test('assertion signature verifies over authData || sha256(clientDataJSON)', async () => {
	const r = await reg();
	const g = await getAssertion({ ...base, challenge, stored: r.stored });
	expect(g.authenticatorData[32]).toBe(0x05);
	expect(JSON.parse(utf8(g.clientDataJSON)).type).toBe('webauthn.get');
	expect(g.userHandle).toEqual(userId);
	// DER back to raw r||s, then verify with the registered public key.
	const der = g.signature;
	expect(der[0]).toBe(0x30);
	let o = 2;
	const raw = new Uint8Array(64);
	for (const off of [0, 32]) {
		expect(der[o]).toBe(0x02);
		const len = der[o + 1];
		const int = der.slice(o + 2, o + 2 + len);
		raw.set(int.slice(-32), off + Math.max(0, 32 - int.length));
		o += 2 + len;
	}
	const { x, y } = r.stored.privateKeyJwk;
	const key = await crypto.subtle.importKey(
		'jwk',
		{ kty: 'EC', crv: 'P-256', x, y },
		{ name: 'ECDSA', namedCurve: 'P-256' },
		false,
		['verify']
	);
	const signed = new Uint8Array([
		...g.authenticatorData,
		...(await sha256(g.clientDataJSON)),
	]);
	expect(
		await crypto.subtle.verify(
			{ name: 'ECDSA', hash: 'SHA-256' },
			key,
			raw,
			signed
		)
	).toBe(true);
});

test('signCount increases with each assertion', async () => {
	const r = await reg();
	const count = (a: Uint8Array) =>
		new DataView(a.buffer, a.byteOffset).getUint32(33);
	const g1 = await getAssertion({ ...base, challenge, stored: r.stored });
	const g2 = await getAssertion({ ...base, challenge, stored: r.stored });
	expect(count(g2.authenticatorData)).toBe(count(g1.authenticatorData) + 1);
});

test('rawToDerSignature handles high-bit and leading-zero r/s', () => {
	const r = new Uint8Array(32).fill(0x11);
	const s = new Uint8Array(32).fill(0x22);
	r[0] = 0x80; // high bit: needs a 0x00 prefix
	s[0] = 0x00; // leading zeros: stripped
	s[1] = 0x00;
	expect(hex(rawToDerSignature(new Uint8Array([...r, ...s])))).toBe(
		'3043' + '022100' + '80' + '11'.repeat(31) + '021e' + '22'.repeat(30)
	);
	const zero = new Uint8Array(64);
	expect(hex(rawToDerSignature(zero))).toBe('3006020100020100');
});
