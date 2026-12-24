// Writes crates/core/tests/vectors/passkey.json: ES256 passkeys of the field
// type `passkey` (docs/CLIENT.md) with fixed keys and ids, the authenticator
// data, attestation object (`none`) and public key of their creation, and the
// authenticator data of a sign-in, computed here with Node's crypto,
// independently of the core. The signatures are the core's RFC 6979 output
// (Node signs with a random nonce): kept from the current file and checked
// here with Node's verify; a new case's is pasted from the failing
// `cargo test -p wirevault-core --test passkey` run. The core
// (crates/core/tests/passkey.rs, crates/core-native/tests/dispatch.rs), the
// extension (apps/extension/test/passkey-vectors.test.ts) and the app's
// Kotlin (PasskeyTest.kt) read it.
// Run in the dev container: node scripts/vectors/passkey.mjs
import {
	createECDH,
	createHash,
	createPrivateKey,
	createPublicKey,
	verify,
} from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const out = new URL(
	'../../crates/core/tests/vectors/passkey.json',
	import.meta.url
);
const old = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;

const sha256 = (b) => createHash('sha256').update(b).digest();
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
	// eslint-disable-next-line security/detect-object-injection -- i is the map index
	const signature = old?.cases?.[i]?.get?.signature ?? '';
	if (
		signature &&
		!verify(
			'sha256',
			Buffer.concat([signedData, clientDataHash]),
			{ key: spki, format: 'der', type: 'spki', dsaEncoding: 'der' },
			Buffer.from(signature, 'base64url')
		)
	)
		throw new Error(`case ${i}: the kept signature does not verify`);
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
