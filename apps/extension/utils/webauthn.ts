// SPIKE (phase 0): throwaway passkey experiment, rebuilt in phase 3
import { encodeCbor, type CborValue } from './cbor';

export type StoredPasskey = {
	credentialId: string; // base64url
	rpId: string;
	userId: string; // base64url
	userName: string;
	privateKeyJwk: JsonWebKey; // shortcut: unencrypted, phase 3 puts it in the vault
	signCount: number;
};

const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

export const toB64url = (b: Uint8Array): string =>
	btoa(String.fromCharCode(...b))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replaceAll('=', '');

export const fromB64url = (s: string): Uint8Array =>
	Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
		c.charCodeAt(0)
	);

const concat = (...parts: Uint8Array[]): Uint8Array => {
	const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
};

const sha256 = async (d: Uint8Array): Promise<Uint8Array> =>
	new Uint8Array(await crypto.subtle.digest('SHA-256', d as BufferSource));

const clientData = (
	type: string,
	challenge: Uint8Array,
	origin: string
): Uint8Array =>
	new TextEncoder().encode(
		JSON.stringify({
			type,
			challenge: toB64url(challenge),
			origin,
			crossOrigin: false,
		})
	);

const header = async (
	rpId: string,
	flags: number,
	signCount: number
): Promise<Uint8Array> => {
	const count = new Uint8Array(4);
	new DataView(count.buffer).setUint32(0, signCount);
	return concat(
		await sha256(new TextEncoder().encode(rpId)),
		Uint8Array.of(flags),
		count
	);
};

/** WebCrypto gives raw r||s; WebAuthn wants an ASN.1 DER SEQUENCE of two INTEGERs. */
export function rawToDerSignature(raw: Uint8Array): Uint8Array {
	const int = (b: Uint8Array): Uint8Array => {
		let i = 0;
		while (i < b.length - 1 && b[i] === 0) i++;
		const v = b.slice(i);
		const body = v[0] & 0x80 ? concat(Uint8Array.of(0), v) : v;
		return concat(Uint8Array.of(0x02, body.length), body);
	};
	const body = concat(int(raw.slice(0, 32)), int(raw.slice(32, 64)));
	// shortcut: body is at most 70 bytes, so the short length form always fits
	return concat(Uint8Array.of(0x30, body.length), body);
}

export async function createCredential(opts: {
	rpId: string;
	origin: string;
	challenge: Uint8Array;
	userId: Uint8Array;
	userName: string;
}) {
	const pair = await crypto.subtle.generateKey(
		{ name: 'ECDSA', namedCurve: 'P-256' },
		true,
		['sign', 'verify']
	);
	const privateKeyJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
	const credentialId = crypto.getRandomValues(new Uint8Array(16));
	const publicKeyCose = encodeCbor(
		new Map<number, CborValue>([
			[1, 2],
			[3, -7],
			[-1, 1],
			[-2, fromB64url(privateKeyJwk.x!)],
			[-3, fromB64url(privateKeyJwk.y!)],
		])
	);
	const authData = concat(
		await header(opts.rpId, UP | UV | AT, 0),
		new Uint8Array(16),
		Uint8Array.of(0, credentialId.length),
		credentialId,
		publicKeyCose
	);
	return {
		credentialId,
		clientDataJSON: clientData(
			'webauthn.create',
			opts.challenge,
			opts.origin
		),
		attestationObject: encodeCbor(
			new Map<string, CborValue>([
				['fmt', 'none'],
				['attStmt', new Map()],
				['authData', authData],
			])
		),
		publicKeyCose,
		authData,
		stored: {
			credentialId: toB64url(credentialId),
			rpId: opts.rpId,
			userId: toB64url(opts.userId),
			userName: opts.userName,
			privateKeyJwk,
			signCount: 0,
		} satisfies StoredPasskey,
	};
}

/** Bumps `stored.signCount`; the caller persists it. */
export async function getAssertion(opts: {
	rpId: string;
	origin: string;
	challenge: Uint8Array;
	stored: StoredPasskey;
}) {
	opts.stored.signCount += 1;
	const authenticatorData = await header(
		opts.rpId,
		UP | UV,
		opts.stored.signCount
	);
	const clientDataJSON = clientData(
		'webauthn.get',
		opts.challenge,
		opts.origin
	);
	const key = await crypto.subtle.importKey(
		'jwk',
		opts.stored.privateKeyJwk,
		{ name: 'ECDSA', namedCurve: 'P-256' },
		false,
		['sign']
	);
	const raw = new Uint8Array(
		await crypto.subtle.sign(
			{ name: 'ECDSA', hash: 'SHA-256' },
			key,
			concat(
				authenticatorData,
				await sha256(clientDataJSON)
			) as BufferSource
		)
	);
	return {
		clientDataJSON,
		authenticatorData,
		signature: rawToDerSignature(raw),
		userHandle: fromB64url(opts.stored.userId),
	};
}
