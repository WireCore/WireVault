// Writes crates/core/tests/vectors/grant.json: the item key wrapped from the
// sharer's key to a recipient's public key for single-item sharing
// (authenticated wrap `wv1.x25519a-xc20p`, AAD `item-grant`), computed here
// independently of the
// core (Node's X25519 and HKDF, XChaCha20-Poly1305 from @noble/ciphers).
// The core's tests (crates/core/tests/grant.rs) and the WASM tests
// recompute them. Exports the helpers send.mjs and emergency.mjs reuse.
// Run in the dev container: node scripts/vectors/grant.mjs
import {
	createPrivateKey,
	createPublicKey,
	diffieHellman,
	hkdfSync,
} from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { derivePublic } from './proof.mjs';

const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const dh = (privateRaw, publicRaw) =>
	diffieHellman({
		privateKey: createPrivateKey({
			key: Buffer.concat([PKCS8_PREFIX, privateRaw]),
			format: 'der',
			type: 'pkcs8',
		}),
		publicKey: createPublicKey({
			key: {
				kty: 'OKP',
				crv: 'X25519',
				x: publicRaw.toString('base64url'),
			},
			format: 'jwk',
		}),
	});

export const seq = (start, n) =>
	Buffer.from(Array.from({ length: n }, (_, i) => (start + i) & 0xff));
export const hex = (b) => Buffer.from(b).toString('hex');
export const b64 = (b) => Buffer.from(b).toString('base64url');
export const u32 = (n) => {
	const b = Buffer.alloc(4);
	b.writeUInt32BE(n);
	return b;
};
export const hkdf = (ikm, info) =>
	Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), info, 32));
export { derivePublic };

// `domain || 0x00 || for each field: u32 BE length || bytes` (aad.rs).
export function aad(domain, fields) {
	const parts = [Buffer.from(domain), Buffer.from([0])];
	for (const field of fields) {
		parts.push(u32(field.length), Buffer.from(field));
	}
	return Buffer.concat(parts);
}

// `wv1.xc20p.<nonce>.<ciphertext>` (aead.rs).
export const seal = (key, nonce, plaintext, bound) =>
	`wv1.xc20p.${b64(nonce)}.${b64(xchacha20poly1305(key, nonce, bound).encrypt(plaintext))}`;

// Anonymous wrap (wrap.rs): HKDF-SHA256(salt = empty, ikm = X25519(eph, R),
// info = "wirevault/wrap/v1" || epk || R), then XChaCha20-Poly1305.
export function wrap(key, recipientPublic, ephemeral, nonce, bound) {
	const epk = derivePublic(ephemeral);
	const wrapKey = hkdf(
		dh(ephemeral, recipientPublic),
		Buffer.concat([Buffer.from('wirevault/wrap/v1'), epk, recipientPublic])
	);
	const ct = xchacha20poly1305(wrapKey, nonce, bound).encrypt(key);
	return `wv1.x25519-xc20p.${b64(epk)}.${b64(nonce)}.${b64(ct)}`;
}

// One wrap case: the wrapped key, the recipient key pair, the fixed
// ephemeral key and nonce, the AAD and the envelope.
export function wrapCase({ key, recipient, ephemeral, nonce, bound }) {
	const recipientPublic = derivePublic(recipient);
	return {
		key_hex: hex(key),
		recipient_private_hex: hex(recipient),
		recipient_public_hex: hex(recipientPublic),
		ephemeral_private_hex: hex(ephemeral),
		nonce_hex: hex(nonce),
		aad_hex: hex(bound),
		envelope: wrap(key, recipientPublic, ephemeral, nonce, bound),
	};
}

// Authenticated wrap (wrap.rs): HKDF-SHA256(salt = empty,
// ikm = X25519(eph, R) || X25519(S, R),
// info = "wirevault/wrap-auth/v1" || epk || S_pub || R), then XChaCha20-Poly1305.
export function wrapFrom(
	key,
	sender,
	recipientPublic,
	ephemeral,
	nonce,
	bound
) {
	const epk = derivePublic(ephemeral);
	const wrapKey = hkdf(
		Buffer.concat([
			dh(ephemeral, recipientPublic),
			dh(sender, recipientPublic),
		]),
		Buffer.concat([
			Buffer.from('wirevault/wrap-auth/v1'),
			epk,
			derivePublic(sender),
			recipientPublic,
		])
	);
	const ct = xchacha20poly1305(wrapKey, nonce, bound).encrypt(key);
	return `wv1.x25519a-xc20p.${b64(epk)}.${b64(nonce)}.${b64(ct)}`;
}

// One authenticated wrap case: as wrapCase, plus the sender's key pair.
export function wrapFromCase({
	key,
	sender,
	recipient,
	ephemeral,
	nonce,
	bound,
}) {
	const recipientPublic = derivePublic(recipient);
	return {
		key_hex: hex(key),
		sender_private_hex: hex(sender),
		sender_public_hex: hex(derivePublic(sender)),
		recipient_private_hex: hex(recipient),
		recipient_public_hex: hex(recipientPublic),
		ephemeral_private_hex: hex(ephemeral),
		nonce_hex: hex(nonce),
		aad_hex: hex(bound),
		envelope: wrapFrom(
			key,
			sender,
			recipientPublic,
			ephemeral,
			nonce,
			bound
		),
	};
}

export function write(name, doc) {
	writeFileSync(
		new URL(`../../crates/core/tests/vectors/${name}`, import.meta.url),
		JSON.stringify(doc, null, '\t') + '\n'
	);
	console.log(`wrote ${name}`);
}

const grantCase = ({ itemId, version, ...rest }) => ({
	item_id: itemId,
	item_key_version: version,
	...wrapFromCase({
		...rest,
		bound: aad('wirevault/item-grant/v1', [
			Buffer.from(itemId),
			u32(version),
		]),
	}),
});

if (import.meta.url === `file://${process.argv[1]}`) {
	write('grant.json', {
		note: 'Single-item sharing: the item key wrapped from the sharer key to a public key (wv1.x25519a-xc20p, AAD item-grant). Generated by scripts/vectors/grant.mjs (Node crypto and @noble/ciphers, independent of the core).',
		grants: [
			grantCase({
				itemId: 'i1',
				version: 1,
				key: seq(0x80, 32),
				sender: seq(0x10, 32),
				recipient: seq(0x50, 32),
				ephemeral: seq(0x90, 32),
				nonce: seq(0xd0, 24),
			}),
			grantCase({
				itemId: '3f0c2a7e-91b4-4d2e-8a35-6c1e0b9d4f72',
				version: 7,
				key: seq(0x01, 32),
				sender: seq(0xa0, 32),
				recipient: seq(0xc0, 32),
				ephemeral: seq(0xe0, 32),
				nonce: seq(0x30, 24),
			}),
		],
	});
}
