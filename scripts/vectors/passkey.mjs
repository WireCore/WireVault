// Writes crates/core/tests/vectors/passkey.json: ES256 passkeys of the field
// type `passkey` (docs/CLIENT.md) with fixed keys and ids, the authenticator
// data, attestation object (`none`) and public key of their creation, and the
// authenticator data and signature of a sign-in, computed here with Node's
// crypto, independently of the core. Node signs with a random nonce, so the
// signature is deterministic ECDSA (RFC 6979, section 3.2) over Node's HMAC
// and P-256, checked against the RFC's own vector (A.2.5) and with Node's
// verify; the core must sign byte-equal. The core
// (crates/core/tests/passkey.rs, crates/core-native/tests/dispatch.rs), the
// extension (apps/extension/test/passkey-vectors.test.ts) and the app's
// Kotlin (PasskeyTest.kt) read it.
// Run in the dev container: node scripts/vectors/passkey.mjs
import {
	createECDH,
	createHash,
	createHmac,
	createPrivateKey,
	createPublicKey,
	verify,
} from 'node:crypto';
import { writeFileSync } from 'node:fs';

const out = new URL(
	'../../crates/core/tests/vectors/passkey.json',
	import.meta.url
);

const sha256 = (b) => createHash('sha256').update(b).digest();

// P-256's group order.
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const int = (b) => BigInt(`0x${Buffer.from(b).toString('hex')}`);
const octets = (x) => Buffer.from(x.toString(16).padStart(64, '0'), 'hex');
const hmac = (key, ...parts) =>
	createHmac('sha256', key).update(Buffer.concat(parts)).digest();
const power = (base, exponent) => {
	let result = 1n;
	for (let b = base % N, e = exponent; e; e >>= 1n, b = (b * b) % N)
		if (e & 1n) result = (result * b) % N;
	return result;
};
// A DER INTEGER, minimal with a leading zero where the high bit is set.
const derInt = (x) => {
	let b = Buffer.from(x.toString(16).padStart(64, '0'), 'hex');
	while (b.length > 1 && b[0] === 0 && b[1] < 0x80) b = b.subarray(1);
	if (b[0] >= 0x80) b = Buffer.concat([Buffer.of(0), b]);
	return Buffer.concat([Buffer.of(0x02, b.length), b]);
};

/// ECDSA P-256 / SHA-256 of `message` with the scalar `d`, nonce by RFC 6979
/// 3.2 (qlen = hlen = 256 bits); r and s as numbers. k·G comes from Node's
/// ECDH (its public key for the private key k).
function rfc6979(d, message) {
	const h = int(sha256(message));
	const x = octets(int(d));
	const h1 = octets(h % N);
	let v = Buffer.alloc(32, 1);
	let k = Buffer.alloc(32, 0);
	k = hmac(k, v, Buffer.of(0), x, h1);
	v = hmac(k, v);
	k = hmac(k, v, Buffer.of(1), x, h1);
	v = hmac(k, v);
	for (;;) {
		v = hmac(k, v);
		const nonce = int(v);
		if (nonce > 0n && nonce < N) {
			const ecdh = createECDH('prime256v1');
			ecdh.setPrivateKey(v);
			const r = int(ecdh.getPublicKey().subarray(1, 33)) % N;
			const s = (power(nonce, N - 2n) * (h + r * int(d))) % N;
			if (r && s) return { r, s };
		}
		k = hmac(k, v, Buffer.of(0));
		v = hmac(k, v);
	}
}

// RFC 6979 A.2.5, P-256 with SHA-256, message "sample".
const sample = rfc6979(
	Buffer.from(
		'c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721',
		'hex'
	),
	Buffer.from('sample')
);
if (
	sample.r !==
		0xefd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716n ||
	sample.s !==
		0xf7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8n
)
	throw new Error('RFC 6979 A.2.5 does not match');

const der = ({ r, s }) => {
	const body = Buffer.concat([derInt(r), derInt(s)]);
	return Buffer.concat([Buffer.of(0x30, body.length), body]);
};
const b64url = (b) => Buffer.from(b).toString('base64url');
const bytes = (n, from) =>
	Buffer.from(Array.from({ length: n }, (_, i) => from + i));

// A CBOR byte string (major type 2), lengths up to 65535.
const cborBytes = (b) =>
	Buffer.concat([
		b.length < 24
			? Buffer.of(0x40 | b.length)
			: b.length < 256
				? Buffer.of(0x58, b.length)
				: Buffer.of(0x59, b.length >> 8, b.length & 0xff),
		b,
	]);
const cborText = (s) =>
	Buffer.concat([Buffer.of(0x60 | s.length), Buffer.from(s)]);

const CASES = [
	{
		rpId: 'localhost',
		origin: 'http://localhost:8088',
		d: bytes(32, 0x11),
		credentialId: bytes(16, 0),
		challenge: bytes(32, 0x40),
	},
	{
		// rpId: a registrable suffix of the page's host; a 32-byte id.
		rpId: 'bank.example',
		origin: 'https://login.bank.example',
		d: bytes(32, 0xa0),
		credentialId: bytes(32, 0x80),
		challenge: bytes(16, 0x01),
	},
];

const cases = CASES.map((c, i) => {
	const ecdh = createECDH('prime256v1');
	ecdh.setPrivateKey(c.d);
	const point = ecdh.getPublicKey(); // 0x04 || x || y
	const [x, y] = [point.subarray(1, 33), point.subarray(33)];
	const jwk = {
		kty: 'EC',
		crv: 'P-256',
		d: b64url(c.d),
		x: b64url(x),
		y: b64url(y),
	};
	const privateKey = createPrivateKey({ key: jwk, format: 'jwk' });
	const spki = createPublicKey(privateKey).export({
		type: 'spki',
		format: 'der',
	});
	const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' });

	// UP, UV, BE, BS (+ AT); counter 0.
	const header = (flags) =>
		Buffer.concat([sha256(c.rpId), Buffer.of(flags), Buffer.alloc(4)]);
	// COSE_Key {1: 2, 3: -7, -1: 1, -2: x, -3: y}.
	const cose = Buffer.concat([
		Buffer.of(0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21),
		cborBytes(x),
		Buffer.of(0x22),
		cborBytes(y),
	]);
	const id = c.credentialId;
	const created = Buffer.concat([
		header(0x5d),
		Buffer.alloc(16),
		Buffer.of(id.length >> 8, id.length & 0xff),
		id,
		cose,
	]);
	const attestation = Buffer.concat([
		Buffer.of(0xa3),
		cborText('fmt'),
		cborText('none'),
		cborText('attStmt'),
		Buffer.of(0xa0),
		cborText('authData'),
		cborBytes(created),
	]);
	const clientDataJSON = Buffer.from(
		JSON.stringify({
			type: 'webauthn.get',
			challenge: b64url(c.challenge),
			origin: c.origin,
			crossOrigin: false,
		})
	);
	const clientDataHash = sha256(clientDataJSON);
	const signedData = header(0x1d);
	const signed = Buffer.concat([signedData, clientDataHash]);
	const signature = b64url(der(rfc6979(c.d, signed)));
	if (
		!verify(
			'sha256',
			signed,
			{ key: spki, format: 'der', type: 'spki', dsaEncoding: 'der' },
			Buffer.from(signature, 'base64url')
		)
	)
		throw new Error(`case ${i}: the signature does not verify`);
	return {
		rpId: c.rpId,
		origin: c.origin,
		privateKeyScalarHex: c.d.toString('hex'),
		privateKey: pkcs8.toString('base64'),
		credentialId: b64url(id),
		publicKey: b64url(spki),
		create: {
			authenticatorData: b64url(created),
			attestationObject: b64url(attestation),
		},
		get: {
			challenge: b64url(c.challenge),
			clientDataJSON: b64url(clientDataJSON),
			clientDataHash: b64url(clientDataHash),
			authenticatorData: b64url(signedData),
			signature,
		},
	};
});

writeFileSync(
	out,
	`${JSON.stringify(
		{
			comment:
				'ES256 passkeys (field type passkey): written by scripts/vectors/passkey.mjs with Node crypto; get.signature is the core RFC 6979 output, verified there.',
			cases,
		},
		null,
		'\t'
	)}\n`
);
