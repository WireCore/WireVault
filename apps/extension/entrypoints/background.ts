// SPIKE (phase 0): throwaway passkey experiment, rebuilt in phase 3
import { storage } from 'wxt/utils/storage';
import {
	createCredential,
	getAssertion,
	fromB64url,
	toB64url,
	type StoredPasskey,
} from '@@/utils/webauthn';

type Request =
	| {
			type: 'create';
			rpId: string;
			origin: string;
			challenge: string;
			userId: string;
			userName: string;
	  }
	| {
			type: 'get';
			rpId: string;
			origin: string;
			challenge: string;
			allowIds: string[];
	  };

const passkeys = storage.defineItem<StoredPasskey[]>('local:passkeys', {
	fallback: [],
});

async function handle(req: Request) {
	if (req.type === 'create') {
		const r = await createCredential({
			rpId: req.rpId,
			origin: req.origin,
			challenge: fromB64url(req.challenge),
			userId: fromB64url(req.userId),
			userName: req.userName,
		});
		await passkeys.setValue([...(await passkeys.getValue()), r.stored]);
		const { x, y } = r.stored.privateKeyJwk;
		const pub = await crypto.subtle.importKey(
			'jwk',
			{ kty: 'EC', crv: 'P-256', x, y },
			{ name: 'ECDSA', namedCurve: 'P-256' },
			true,
			['verify']
		);
		return {
			credentialId: r.stored.credentialId,
			clientDataJSON: toB64url(r.clientDataJSON),
			attestationObject: toB64url(r.attestationObject),
			authenticatorData: toB64url(r.authData),
			publicKeySpki: toB64url(
				new Uint8Array(await crypto.subtle.exportKey('spki', pub))
			),
		};
	}
	const all = await passkeys.getValue();
	const stored = all.find(
		(p) =>
			p.rpId === req.rpId &&
			(!req.allowIds.length || req.allowIds.includes(p.credentialId))
	);
	if (!stored) return { notFound: true };
	const r = await getAssertion({
		rpId: req.rpId,
		origin: req.origin,
		challenge: fromB64url(req.challenge),
		stored,
	});
	await passkeys.setValue(all);
	return {
		credentialId: stored.credentialId,
		clientDataJSON: toB64url(r.clientDataJSON),
		authenticatorData: toB64url(r.authenticatorData),
		signature: toB64url(r.signature),
		userHandle: toB64url(r.userHandle),
	};
}

export default defineBackground(() => {
	browser.runtime.onMessage.addListener((msg: Request, _sender, reply) => {
		void handle(msg)
			.catch((e: unknown) => ({ error: String(e) }))
			.then(reply);
		return true; // answer asynchronously (works in Chrome and Firefox)
	});
});
