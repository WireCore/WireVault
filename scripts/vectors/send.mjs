// Writes crates/core/tests/vectors/send.json: the file block stream (1 MiB
// blocks, AAD `file-block` with kind, id, index and last flag), a Send with
// and without password (Argon2id password key, HKDF content key and server
// proof), its sealed metadata, and a Reverse Send request (private key
// sealed with the owner's user data key, a submission's content key wrapped
// to the request's public key) and the owner's own metadata of a Send or
// request (sealed with the user data key), computed here independently of the core (Node's
// Argon2id, HKDF and X25519, XChaCha20-Poly1305 from @noble/ciphers, see
// grant.mjs). The core's tests (crates/core/tests/send.rs) and the WASM
// tests recompute them. Exports the block sealing attachment.mjs reuses.
// Run in the dev container: node scripts/vectors/send.mjs
import { argon2Sync, createHash } from 'node:crypto';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import {
	aad,
	derivePublic,
	hex,
	hkdf,
	seal,
	seq,
	u32,
	wrapCase,
	write,
} from './grant.mjs';

export const BLOCK_SIZE = 1 << 20;

export const blockAad = (kind, id, index, last) =>
	aad('wirevault/file-block/v1', [
		Buffer.from(kind),
		Buffer.from(id),
		u32(index),
		Buffer.from([last ? 1 : 0]),
	]);

// block = nonce || ciphertext || tag; stream = the blocks in order. Every
// block but the last holds exactly BLOCK_SIZE plaintext bytes.
export function sealBlocks(key, kind, id, plaintext, nonceOf) {
	const count = Math.max(1, Math.ceil(plaintext.length / BLOCK_SIZE));
	const parts = [];
	for (let i = 0; i < count; i++) {
		const nonce = nonceOf(i);
		const chunk = plaintext.subarray(i * BLOCK_SIZE, (i + 1) * BLOCK_SIZE);
		const bound = blockAad(kind, id, i, i === count - 1);
		parts.push(nonce, xchacha20poly1305(key, nonce, bound).encrypt(chunk));
	}
	return Buffer.concat(parts);
}

export function smallStream({ key, kind, id, plaintext, nonce }) {
	return {
		key_hex: hex(key),
		kind,
		id,
		plaintext_hex: hex(plaintext),
		nonce_hex: hex(nonce),
		stream_hex: hex(sealBlocks(key, kind, id, plaintext, () => nonce)),
	};
}

// Too big to inline: the plaintext is byte i = i % 251, block i's nonce is
// 24 bytes counting up from nonce_start + i; the stream is kept as SHA-256.
function bigStream({ key, kind, id, length, nonceStart }) {
	const plaintext = Buffer.from(Array.from({ length }, (_, i) => i % 251));
	const nonceOf = (i) => seq(nonceStart + i, 24);
	const stream = sealBlocks(key, kind, id, plaintext, nonceOf);
	return {
		key_hex: hex(key),
		kind,
		id,
		plaintext_len: length,
		nonce_start: nonceStart,
		stream_len: stream.length,
		stream_sha256_hex: createHash('sha256').update(stream).digest('hex'),
	};
}

function sendCase({
	id,
	link,
	password,
	salt,
	params,
	nonce,
	metaNonce,
	text,
}) {
	const passwordKey =
		password === null
			? null
			: Buffer.from(
					argon2Sync('argon2id', {
						message: Buffer.from(password.normalize('NFC')),
						nonce: salt,
						memory: params.m,
						passes: params.t,
						parallelism: params.p,
						tagLength: 32,
					})
				);
	const key =
		passwordKey === null
			? link
			: hkdf(Buffer.concat([link, passwordKey]), 'wirevault/send/key/v1');
	const meta = Buffer.from(
		JSON.stringify({ title: 'Zugang', fileName: null })
	);
	const metaAad = aad('wirevault/send-meta/v1', [Buffer.from(id)]);
	return {
		id,
		link_key_hex: hex(link),
		password,
		salt_hex: salt && hex(salt),
		params,
		password_key_hex: passwordKey && hex(passwordKey),
		// Bound to the link key too, which the server never sees.
		proof_hex:
			passwordKey &&
			hex(
				hkdf(
					Buffer.concat([link, passwordKey]),
					'wirevault/send/proof/v1'
				)
			),
		content_key_hex: hex(key),
		text: smallStream({
			key,
			kind: 'send',
			id,
			plaintext: Buffer.from(text),
			nonce,
		}),
		meta_aad_hex: hex(metaAad),
		meta_plaintext: meta.toString(),
		meta_nonce_hex: hex(metaNonce),
		meta_envelope: seal(key, metaNonce, meta, metaAad),
	};
}

function requestCase({ id, dataKey, requestPrivate, nonce, submission }) {
	const bound = aad('wirevault/send-request/v1', [Buffer.from(id)]);
	return {
		id,
		data_key_hex: hex(dataKey),
		request_private_hex: hex(requestPrivate),
		request_public_hex: hex(derivePublic(requestPrivate)),
		aad_hex: hex(bound),
		nonce_hex: hex(nonce),
		sealed_private_key: seal(dataKey, nonce, requestPrivate, bound),
		// The submission's content key wrapped to the request's public key.
		submission: wrapCase({
			key: submission.key,
			recipient: requestPrivate,
			ephemeral: submission.ephemeral,
			nonce: submission.nonce,
			bound,
		}),
		submission_meta_plaintext: '{"fileName":"scan.pdf"}',
		submission_meta_nonce_hex: hex(submission.metaNonce),
		submission_meta_envelope: seal(
			submission.key,
			submission.metaNonce,
			Buffer.from('{"fileName":"scan.pdf"}'),
			aad('wirevault/send-meta/v1', [Buffer.from(id)])
		),
		submission_text: smallStream({
			key: submission.key,
			kind: 'send',
			id,
			plaintext: Buffer.from('Hier die Unterlagen.'),
			nonce: submission.blockNonce,
		}),
	};
}

// A Send's title or a request's label, for the owner only.
function ownerMetaCase({ id, dataKey, nonce, plaintext }) {
	const bound = aad('wirevault/send-owner-meta/v1', [Buffer.from(id)]);
	return {
		id,
		data_key_hex: hex(dataKey),
		aad_hex: hex(bound),
		nonce_hex: hex(nonce),
		plaintext,
		envelope: seal(dataKey, nonce, Buffer.from(plaintext), bound),
	};
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const KDF_MIN = { m: 19456, t: 2, p: 1 };
	write('send.json', {
		note: 'File block streams, Send keys (Argon2id password key, HKDF content key and proof), Send metadata, Reverse Send wraps and the owner metadata. Generated by scripts/vectors/send.mjs (Node crypto and @noble/ciphers, independent of the core).',
		block_aad: [
			['send', 's1', 0, true],
			['attachment', 'a1', 2, false],
		].map(([kind, id, index, last]) => ({
			kind,
			id,
			index,
			last,
			aad_hex: hex(blockAad(kind, id, index, last)),
		})),
		streams: [
			smallStream({
				key: seq(0x00, 32),
				kind: 'send',
				id: 's1',
				plaintext: Buffer.alloc(0),
				nonce: seq(0x40, 24),
			}),
			smallStream({
				key: seq(0x20, 32),
				kind: 'attachment',
				id: 'a1',
				plaintext: Buffer.from('Grüße aus der Datei\n'),
				nonce: seq(0x60, 24),
			}),
		],
		big_streams: [
			bigStream({
				key: seq(0x10, 32),
				kind: 'send',
				id: '6f1b0d3c9a2e4b7f8c5d1e0a3b2c4d5e',
				length: 2 * BLOCK_SIZE + 5,
				nonceStart: 0x70,
			}),
			bigStream({
				key: seq(0x30, 32),
				kind: 'attachment',
				id: 'a2',
				length: BLOCK_SIZE,
				nonceStart: 0xa0,
			}),
		],
		sends: [
			sendCase({
				id: 's1',
				link: seq(0x80, 32),
				password: null,
				salt: null,
				params: null,
				nonce: seq(0xd0, 24),
				metaNonce: seq(0xe0, 24),
				text: 'Das WLAN-Passwort ist hunter2.',
			}),
			sendCase({
				id: '0c4f2a9e7b1d4e6f9a3c5b8d2e1f0a7c',
				link: seq(0xa0, 32),
				password: 'Grüne Wiese 🔑',
				salt: seq(0x10, 16),
				params: KDF_MIN,
				nonce: seq(0x30, 24),
				metaNonce: seq(0x50, 24),
				text: 'Nur mit Passwort.',
			}),
			// The same password typed in NFD (as macOS does): the core
			// normalises to NFC first, so the password key is the one above.
			sendCase({
				id: 's3',
				link: seq(0xc0, 32),
				password: 'Grüne Wiese 🔑'.normalize('NFD'),
				salt: seq(0x10, 16),
				params: KDF_MIN,
				nonce: seq(0x60, 24),
				metaNonce: seq(0x70, 24),
				text: 'NFD',
			}),
		],
		requests: [
			requestCase({
				id: 'r1',
				dataKey: seq(0x40, 32),
				requestPrivate: seq(0x60, 32),
				nonce: seq(0x80, 24),
				submission: {
					key: seq(0xb0, 32),
					ephemeral: seq(0xf0, 32),
					nonce: seq(0x05, 24),
					blockNonce: seq(0x15, 24),
					metaNonce: seq(0x25, 24),
				},
			}),
		],
		owner_metas: [
			ownerMetaCase({
				id: '1b4e28ba-2fa1-4d2b-883f-0016d3cca427',
				dataKey: seq(0x90, 32),
				nonce: seq(0x35, 24),
				plaintext: '{"title":"WLAN für Gäste"}',
			}),
			ownerMetaCase({
				id: 'r1',
				dataKey: seq(0x90, 32),
				nonce: seq(0x45, 24),
				plaintext: '{"label":"Verträge"}',
			}),
		],
	});
}
