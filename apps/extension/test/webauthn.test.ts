import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, expect, test } from 'vitest';
import { decode } from 'cbor-x';
import {
	initSync,
	newSymmetricKey,
	openItem,
	sealItem,
} from '@wirevault/core-wasm';
import {
	createCredential,
	getAssertion,
	rawToDerSignature,
	readRequest,
	toCredential,
} from '../utils/webauthn';

beforeAll(() => {
	initSync({
		module: readFileSync(
			fileURLToPath(
				import.meta.resolve('@wirevault/core-wasm/core_bg.wasm')
			)
		),
	});
});

const fromB64url = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const utf8 = (s: string) => new TextDecoder().decode(fromB64url(s));
const sha256 = async (d: Uint8Array | string) =>
	new Uint8Array(
		await crypto.subtle.digest(
			'SHA-256',
			typeof d === 'string'
				? new TextEncoder().encode(d)
				: (d as BufferSource)
		)
	);
const challenge = b64url(Uint8Array.from({ length: 32 }, (_, i) => i));
const user = {
	id: b64url(Uint8Array.of(1, 2, 3, 4)),
	name: 'u',
	displayName: 'U',
};
const base = { rpId: 'localhost', origin: 'http://localhost:5174' };
const made = () => createCredential({ ...base, challenge, user });

test('createCredential returns a none attestation that parses', async () => {
	const { response } = await made();
	const att = decode(fromB64url(response.attestationObject)) as {
		fmt: string;
		attStmt: object;
		authData: Uint8Array;
	};
	expect(att.fmt).toBe('none');
	expect(att.attStmt).toEqual({});
	const a = new Uint8Array(att.authData);
	expect(b64url(a)).toBe(response.authenticatorData);
	expect(a.slice(0, 32)).toEqual(await sha256('localhost'));
	// UP, UV, AT; backup eligible and backed up: the vault syncs it.
	expect(a[32]).toBe(0x5d);
	expect(a.slice(37, 53)).toEqual(new Uint8Array(16));
	expect((a[53] << 8) | a[54]).toBe(16);
	expect(b64url(a.slice(55, 71))).toBe(response.credentialId);
	const cose = decode(a.slice(71)) as Record<number, number | Uint8Array>;
	expect(cose[3]).toBe(-7);
	// The SPKI's last 64 bytes are x || y.
	const spki = fromB64url(response.publicKey);
	expect(new Uint8Array(cose[-2] as Uint8Array)).toEqual(
		spki.slice(-64, -32)
	);
	expect(new Uint8Array(cose[-3] as Uint8Array)).toEqual(spki.slice(-32));
});

test('clientDataJSON carries type, challenge as base64url and origin', async () => {
	const { response } = await made();
	expect(utf8(response.clientDataJSON)).toBe(
		JSON.stringify({
			type: 'webauthn.create',
			challenge,
			origin: 'http://localhost:5174',
			crossOrigin: false,
		})
	);
});

test('the stored value is a passkey field value the core accepts', async () => {
	const { value, response } = await made();
	expect(value).toEqual({
		credentialId: response.credentialId,
		rpId: 'localhost',
		userHandle: user.id,
		userName: 'u',
		userDisplayName: 'U',
		privateKey: expect.stringMatching(/^[A-Za-z0-9+/]+=*$/),
		algorithm: -7,
		signCount: 0,
		createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
		discoverable: true,
	});
	// The response for the page holds no private key.
	expect(JSON.stringify(response)).not.toContain(value.privateKey);
	const item = {
		type: 'login',
		templateVersion: 1,
		title: 'x',
		sections: [
			{
				id: 'main',
				label: null,
				fields: [
					{
						id: 'pk',
						type: 'passkey',
						role: null,
						label: null,
						value,
					},
				],
			},
		],
	};
	const key = newSymmetricKey();
	expect(openItem(key, sealItem(key, 'i', 1, item), 'i', 1, 1)).toEqual(item);
});

test('the assertion verifies over authData || sha256(clientDataJSON)', async () => {
	const { value, response } = await made();
	const g = await getAssertion({
		origin: base.origin,
		challenge,
		passkey: value,
	});
	expect(g.credentialId).toBe(value.credentialId);
	expect(g.userHandle).toBe(user.id);
	const authData = fromB64url(g.authenticatorData);
	expect(authData.slice(0, 32)).toEqual(await sha256('localhost'));
	expect(authData[32]).toBe(0x1d);
	// No counter: always 0 (WireVault writes none back).
	expect(new DataView(authData.buffer).getUint32(33)).toBe(0);
	expect(JSON.parse(utf8(g.clientDataJSON))).toEqual({
		type: 'webauthn.get',
		challenge,
		origin: base.origin,
		crossOrigin: false,
	});
	// DER back to raw r||s, then verify with the registered public key.
	const der = fromB64url(g.signature);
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
	const key = await crypto.subtle.importKey(
		'spki',
		fromB64url(response.publicKey),
		{ name: 'ECDSA', namedCurve: 'P-256' },
		false,
		['verify']
	);
	const signed = new Uint8Array([
		...authData,
		...(await sha256(fromB64url(g.clientDataJSON))),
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

const create = {
	type: 'create',
	rpId: 'bank.example',
	challenge,
	user,
	algs: [-7, -257],
	exclude: [],
};

test('readRequest keeps only the typed keys of create and get', () => {
	expect(readRequest({ ...create, origin: 'https://evil.test' })).toEqual(
		create
	);
	expect(readRequest({ ...create, rpId: null })).toEqual({
		...create,
		rpId: null,
	});
	expect(
		readRequest({
			type: 'get',
			rpId: 'bank.example',
			challenge,
			allow: ['AAAA'],
			origin: 'https://bank.example',
		})
	).toEqual({
		type: 'get',
		rpId: 'bank.example',
		challenge,
		allow: ['AAAA'],
	});
});

test('readRequest refuses other types, wrong shapes and oversized values', () => {
	const id = (n: number) => 'A'.repeat(Math.ceil((n * 4) / 3));
	for (const bad of [
		null,
		'create',
		{ ...create, type: 'fill' },
		{ ...create, challenge: '' },
		{ ...create, challenge: 'not base64url!' },
		{ ...create, challenge: id(1025) },
		{ ...create, rpId: 'x'.repeat(254) },
		{ ...create, rpId: 7 },
		{ ...create, user: { ...user, id: '' } },
		{ ...create, user: { ...user, id: id(65) } },
		{ ...create, user: { ...user, name: 'n'.repeat(257) } },
		{ ...create, user: { ...user, displayName: 1 } },
		{ ...create, algs: ['-7'] },
		{ ...create, algs: Array(33).fill(-7) },
		{ ...create, exclude: [id(1024)] },
		{ ...create, exclude: Array(65).fill('AAAA') },
		{ type: 'get', rpId: null, challenge, allow: 'AAAA' },
	])
		expect(readRequest(bad)).toBeNull();
});

test('toCredential: errors by name, the browser, and credentials with toJSON', async () => {
	for (const name of ['NotAllowedError', 'InvalidStateError']) {
		const error = toCredential({ error: name }, {});
		expect(error).toBeInstanceOf(DOMException);
		expect((error as DOMException).name).toBe(name);
	}
	// Anything unknown is refused, never passed on as a credential.
	expect((toCredential({}, {}) as DOMException).name).toBe('NotAllowedError');
	expect(toCredential({ browser: true }, {})).toBeNull();

	const { response } = await made();
	const created = toCredential(
		{ credential: response },
		{ credProps: { rk: true } }
	) as unknown as {
		id: string;
		rawId: ArrayBuffer;
		response: { getPublicKey(): ArrayBuffer; getTransports(): string[] };
		getClientExtensionResults(): object;
		toJSON(): object;
	};
	expect(created.id).toBe(response.credentialId);
	expect(b64url(new Uint8Array(created.rawId))).toBe(response.credentialId);
	expect(b64url(new Uint8Array(created.response.getPublicKey()))).toBe(
		response.publicKey
	);
	expect(created.getClientExtensionResults()).toEqual({
		credProps: { rk: true },
	});
	expect(created.toJSON()).toEqual({
		id: response.credentialId,
		rawId: response.credentialId,
		type: 'public-key',
		authenticatorAttachment: 'platform',
		response: {
			clientDataJSON: response.clientDataJSON,
			attestationObject: response.attestationObject,
			authenticatorData: response.authenticatorData,
			publicKey: response.publicKey,
			publicKeyAlgorithm: -7,
			transports: ['internal'],
		},
		clientExtensionResults: { credProps: { rk: true } },
	});

	const signed = {
		credentialId: 'AQID',
		clientDataJSON: 'e30',
		authenticatorData: 'AAAA',
		signature: 'MAY',
		userHandle: 'BAU',
	};
	const got = toCredential({ credential: signed }, {}) as unknown as {
		response: { signature: ArrayBuffer };
		toJSON(): object;
	};
	expect(b64url(new Uint8Array(got.response.signature))).toBe('MAY');
	expect(got.toJSON()).toEqual({
		id: 'AQID',
		rawId: 'AQID',
		type: 'public-key',
		authenticatorAttachment: 'platform',
		response: {
			clientDataJSON: 'e30',
			authenticatorData: 'AAAA',
			signature: 'MAY',
			userHandle: 'BAU',
		},
		clientExtensionResults: {},
	});
});
