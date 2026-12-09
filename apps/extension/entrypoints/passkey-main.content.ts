// SPIKE (phase 0): throwaway passkey experiment, rebuilt in phase 3
import { fromB64url, toB64url } from '@@/utils/webauthn';

// Main world: replaces navigator.credentials.create/get for publicKey requests.
export default defineContentScript({
	matches: ['http://localhost/*', 'https://webauthn.io/*'],
	world: 'MAIN',
	runAt: 'document_start',
	main() {
		const creds = navigator.credentials;
		const origCreate = creds.create.bind(creds);
		const origGet = creds.get.bind(creds);
		let nextId = 0;

		const ask = (request: object) =>
			new Promise<Record<string, string | boolean>>((resolve, reject) => {
				const id = nextId++;
				const onReply = (ev: MessageEvent) => {
					const d = ev.data as
						| {
								source?: string;
								id?: number;
								response?: Record<string, string>;
						  }
						| undefined;
					if (d?.source !== 'wirevault-passkey-reply' || d.id !== id)
						return;
					window.removeEventListener('message', onReply);
					if (d.response?.error)
						reject(new DOMException(d.response.error));
					else resolve(d.response ?? {});
				};
				window.addEventListener('message', onReply);
				window.postMessage(
					{ source: 'wirevault-passkey', id, request },
					window.location.origin
				);
			});

		const buf = (s: string) => fromB64url(s).buffer as ArrayBuffer;
		const bytes = (b: BufferSource) =>
			toB64url(
				b instanceof ArrayBuffer
					? new Uint8Array(b)
					: new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
			);

		creds.create = async (options?: CredentialCreationOptions) => {
			const pk = options?.publicKey;
			if (!pk) return origCreate(options);
			const r = await ask({
				type: 'create',
				rpId: pk.rp.id ?? location.hostname,
				origin: location.origin,
				challenge: bytes(pk.challenge),
				userId: bytes(pk.user.id),
				userName: pk.user.name,
			});
			const id = r.credentialId as string;
			return {
				id,
				rawId: buf(id),
				type: 'public-key',
				authenticatorAttachment: 'platform',
				response: {
					clientDataJSON: buf(r.clientDataJSON as string),
					attestationObject: buf(r.attestationObject as string),
					getPublicKey: () => buf(r.publicKeySpki as string),
					getAuthenticatorData: () =>
						buf(r.authenticatorData as string),
					getPublicKeyAlgorithm: () => -7,
					getTransports: () => ['internal'],
				},
				getClientExtensionResults: () => ({}),
			} as unknown as Credential;
		};

		creds.get = async (options?: CredentialRequestOptions) => {
			const pk = options?.publicKey;
			if (!pk) return origGet(options);
			const r = await ask({
				type: 'get',
				rpId: pk.rpId ?? location.hostname,
				origin: location.origin,
				challenge: bytes(pk.challenge),
				allowIds: (pk.allowCredentials ?? []).map((c) => bytes(c.id)),
			});
			if (r.notFound) return origGet(options); // not ours: let the browser try
			const id = r.credentialId as string;
			return {
				id,
				rawId: buf(id),
				type: 'public-key',
				authenticatorAttachment: 'platform',
				response: {
					clientDataJSON: buf(r.clientDataJSON as string),
					authenticatorData: buf(r.authenticatorData as string),
					signature: buf(r.signature as string),
					userHandle: buf(r.userHandle as string),
				},
				getClientExtensionResults: () => ({}),
			} as unknown as Credential;
		};
	},
});
