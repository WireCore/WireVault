// Independent check of the proof and user_data_key vectors with Node's crypto.
// Run in the dev container: node scripts/vectors/proof.mjs
// Exports possessionTag() for reuse by the server tests.
import assert from 'node:assert/strict';
import {
	createPrivateKey,
	createPublicKey,
	diffieHellman,
	hkdfSync,
} from 'node:crypto';
import { readFileSync } from 'node:fs';

const b64url = (b) => Buffer.from(b).toString('base64url');

// Node builds X25519 keys from the PKCS#8 DER form: fixed prefix + 32 private bytes.
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const privateKeyOf = (raw) =>
	createPrivateKey({
		key: Buffer.concat([PKCS8_PREFIX, raw]),
		format: 'der',
		type: 'pkcs8',
	});

export function derivePublic(raw) {
	return Buffer.from(
		createPublicKey(privateKeyOf(raw)).export({ format: 'jwk' }).x,
		'base64url'
	);
}

export function possessionTag(userPrivate, serverEpk, nonce) {
	const priv = privateKeyOf(userPrivate);
	const pub = createPublicKey({
		key: { kty: 'OKP', crv: 'X25519', x: b64url(serverEpk) },
		format: 'jwk',
	});
	const shared = diffieHellman({ privateKey: priv, publicKey: pub });
	const info = Buffer.concat([
		Buffer.from('wirevault/proof/v1'),
		serverEpk,
		derivePublic(userPrivate),
	]);
	return Buffer.from(hkdfSync('sha256', shared, nonce, info, 32));
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const v = JSON.parse(
		readFileSync(
			new URL(
				'../../crates/core/tests/vectors/crypto-v1.json',
				import.meta.url
			)
		)
	);
	const hex = (s) => Buffer.from(s, 'hex');
	const p = v.proof;
	assert.equal(
		derivePublic(hex(p.user_private_hex)).toString('hex'),
		p.user_public_hex
	);
	assert.equal(
		derivePublic(hex(p.server_epk_private_hex)).toString('hex'),
		p.server_epk_hex
	);
	const tag = possessionTag(
		hex(p.user_private_hex),
		hex(p.server_epk_hex),
		hex(p.nonce_hex)
	);
	assert.equal(tag.toString('hex'), p.tag_hex);
	const key = Buffer.from(
		hkdfSync(
			'sha256',
			hex(v.user_data_key.private_hex),
			Buffer.alloc(0),
			'wirevault/user-data/v1',
			32
		)
	);
	assert.equal(key.toString('hex'), v.user_data_key.key_hex);
	console.log('proof and user_data_key vectors match');
}
