import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { proofTag } from '../../src/services/KeyProofService';

const { proof } = JSON.parse(
	readFileSync(
		new URL(
			'../../../../crates/core/tests/vectors/crypto-v1.json',
			import.meta.url
		),
		'utf8'
	)
) as { proof: Record<string, string> };
const hex = (s: string) => Buffer.from(s, 'hex');

test('proofTag reproduces the core vector', () => {
	// Node builds an X25519 key from PKCS#8 DER: fixed prefix + 32 private bytes.
	const serverPrivate = createPrivateKey({
		key: Buffer.concat([
			hex('302e020100300506032b656e04220420'),
			hex(proof.server_epk_private_hex),
		]),
		format: 'der',
		type: 'pkcs8',
	});
	const tag = proofTag(
		serverPrivate,
		hex(proof.user_public_hex),
		hex(proof.server_epk_hex),
		hex(proof.nonce_hex)
	);
	expect(tag.toString('hex')).toBe(proof.tag_hex);
});
