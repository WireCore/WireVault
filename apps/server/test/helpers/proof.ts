import {
	createPublicKey,
	diffieHellman,
	generateKeyPairSync,
	hkdfSync,
} from 'node:crypto';

/// A throwaway user key pair and the user side of the possession proof: same
/// shared secret as the server, same info.
export function proofUser() {
	const user = generateKeyPairSync('x25519');
	const userPublic = Buffer.from(
		user.publicKey.export({ format: 'jwk' }).x as string,
		'base64url'
	);
	function userTag(serverPublicKey: string, nonce: string) {
		const server = Buffer.from(serverPublicKey, 'base64');
		const shared = diffieHellman({
			privateKey: user.privateKey,
			publicKey: createPublicKey({
				key: {
					kty: 'OKP',
					crv: 'X25519',
					x: server.toString('base64url'),
				},
				format: 'jwk',
			}),
		});
		const info = Buffer.concat([
			Buffer.from('wirevault/proof/v1'),
			server,
			userPublic,
		]);
		return Buffer.from(
			hkdfSync('sha256', shared, Buffer.from(nonce, 'base64'), info, 32)
		).toString('base64');
	}
	return { userPublic, userTag };
}
