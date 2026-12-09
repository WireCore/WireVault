import {
	createHash,
	createSign,
	generateKeyPairSync,
	randomBytes,
	type KeyObject,
} from 'node:crypto';

// Just enough CBOR for an attestation `none` object and a COSE key.
function cbor(value: unknown): Buffer {
	const head = (major: number, n: number) => {
		if (n < 24) return Buffer.from([(major << 5) | n]);
		if (n < 256) return Buffer.from([(major << 5) | 24, n]);
		return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
	};
	if (typeof value === 'number') {
		return value >= 0 ? head(0, value) : head(1, -1 - value);
	}
	if (typeof value === 'string') {
		const bytes = Buffer.from(value);
		return Buffer.concat([head(3, bytes.length), bytes]);
	}
	if (Buffer.isBuffer(value)) {
		return Buffer.concat([head(2, value.length), value]);
	}
	const entries = Object.entries(value as Record<string, unknown>);
	return Buffer.concat([
		head(5, entries.length),
		...entries.flatMap(([k, v]) => [
			cbor(/^-?\d+$/.test(k) ? Number(k) : k),
			cbor(v),
		]),
	]);
}

const b64u = (b: Buffer) => b.toString('base64url');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();

/// A software authenticator: P-256 (ES256), attestation `none`, user
/// verification always performed. One instance is one passkey.
export function softwareAuthenticator(origin: string, rpId: string) {
	const {
		privateKey,
		publicKey,
	}: { privateKey: KeyObject; publicKey: KeyObject } = generateKeyPairSync(
		'ec',
		{ namedCurve: 'P-256' }
	);
	const credentialId = randomBytes(16);
	const jwk = publicKey.export({ format: 'jwk' });
	let counter = 0;

	const clientData = (type: string, challenge: string) =>
		Buffer.from(JSON.stringify({ type, challenge, origin }));
	const flags = (attested: boolean) => (attested ? 0x45 : 0x05); // UP + UV (+ AT)
	const counterBytes = () => {
		const b = Buffer.alloc(4);
		b.writeUInt32BE(counter);
		return b;
	};

	return {
		id: b64u(credentialId),
		/// The `response` for `verify-registration`.
		register(challenge: string) {
			const cose = cbor({
				1: 2,
				3: -7,
				'-1': 1,
				'-2': Buffer.from(jwk.x!, 'base64url'),
				'-3': Buffer.from(jwk.y!, 'base64url'),
			});
			const idLength = Buffer.alloc(2);
			idLength.writeUInt16BE(credentialId.length);
			const authData = Buffer.concat([
				sha256(rpId),
				Buffer.from([flags(true)]),
				counterBytes(),
				Buffer.alloc(16), // AAGUID
				idLength,
				credentialId,
				cose,
			]);
			return {
				id: b64u(credentialId),
				rawId: b64u(credentialId),
				type: 'public-key',
				response: {
					clientDataJSON: b64u(
						clientData('webauthn.create', challenge)
					),
					attestationObject: b64u(
						cbor({ fmt: 'none', attStmt: {}, authData })
					),
					transports: ['internal'],
				},
				clientExtensionResults: {},
			};
		},
		/// The `response` for `verify-authentication`.
		authenticate(challenge: string, userVerified = true) {
			counter += 1;
			const authData = Buffer.concat([
				sha256(rpId),
				Buffer.from([userVerified ? flags(false) : 0x01]),
				counterBytes(),
			]);
			const clientDataJSON = clientData('webauthn.get', challenge);
			const signature = createSign('sha256')
				.update(Buffer.concat([authData, sha256(clientDataJSON)]))
				.sign(privateKey);
			return {
				id: b64u(credentialId),
				rawId: b64u(credentialId),
				type: 'public-key',
				response: {
					clientDataJSON: b64u(clientDataJSON),
					authenticatorData: b64u(authData),
					signature: b64u(signature),
				},
				clientExtensionResults: {},
			};
		},
	};
}
