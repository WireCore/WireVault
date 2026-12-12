import { encodeCbor, type CborValue } from './cbor';

/// WebAuthn for the extension's passkeys (ES256, attestation `none`): the
/// request as it travels from the page to the background, the background's
/// keys and signatures (WebCrypto), and the credential the page gets. The
/// private key never leaves the background: the page sees only public data.

/// A `passkey` field's value (global constraints, "Feldtyp passkey").
export type PasskeyValue = {
	credentialId: string; // base64url
	rpId: string;
	userHandle: string; // base64url
	userName: string;
	userDisplayName: string;
	privateKey: string; // PKCS#8, base64
	algorithm: -7;
	signCount: number;
	createdAt: string;
	discoverable: boolean;
};

/// A page's call, binary values as base64url.
export type PasskeyRequest =
	| {
			type: 'create';
			rpId: string | null;
			challenge: string;
			user: { id: string; name: string; displayName: string };
			// pubKeyCredParams' algorithms; empty: the default (ES256 too).
			algs: number[];
			exclude: string[];
	  }
	| { type: 'get'; rpId: string | null; challenge: string; allow: string[] };

/// What the page gets: public data only, base64url.
export type CreatedCredential = {
	credentialId: string;
	clientDataJSON: string;
	attestationObject: string;
	authenticatorData: string;
	publicKey: string; // SPKI
};
export type SignedCredential = {
	credentialId: string;
	clientDataJSON: string;
	authenticatorData: string;
	signature: string;
	userHandle: string;
};

const B64URL = /^[\w-]+$/;
const bin = (v: unknown, maxBytes: number): v is string =>
	typeof v === 'string' &&
	B64URL.test(v) &&
	v.length <= Math.ceil((maxBytes * 4) / 3);
const text = (v: unknown, max: number): v is string =>
	typeof v === 'string' && v.length <= max;
// Credential ids: at most 1023 bytes each (WebAuthn), at most 64 of them.
const ids = (v: unknown) =>
	Array.isArray(v) && v.length <= 64 && v.every((id) => bin(id, 1023))
		? v
		: null;

/// The request with only its typed keys, or null: anything else, and any
/// value over its bound, is refused. The relay forwards nothing else, and
/// the background reads it again.
export function readRequest(raw: unknown): PasskeyRequest | null {
	if (typeof raw !== 'object' || raw === null) return null;
	const r = raw as Record<string, unknown>;
	const rpId = r.rpId ?? null;
	if ((rpId !== null && !text(rpId, 253)) || !bin(r.challenge, 1024))
		return null;
	if (r.type === 'get') {
		const allow = ids(r.allow);
		return allow && { type: 'get', rpId, challenge: r.challenge, allow };
	}
	const u = (r.user ?? {}) as Record<string, unknown>;
	const exclude = ids(r.exclude);
	if (
		r.type !== 'create' ||
		!exclude ||
		!bin(u.id, 64) ||
		!text(u.name, 256) ||
		!text(u.displayName, 256) ||
		!Array.isArray(r.algs) ||
		r.algs.length > 32 ||
		!r.algs.every(Number.isInteger)
	)
		return null;
	return {
		type: 'create',
		rpId,
		challenge: r.challenge,
		user: { id: u.id, name: u.name, displayName: u.displayName },
		algs: r.algs as number[],
		exclude,
	};
}

// User present, user verified (the unlocked vault and the click),
// backup eligible and backed up (the vault syncs it); attested data.
const UP = 0x01;
const UV = 0x04;
const BE = 0x08;
const BS = 0x10;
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

const clientData = (type: string, challenge: string, origin: string) =>
	new TextEncoder().encode(
		JSON.stringify({ type, challenge, origin, crossOrigin: false })
	);

const header = async (rpId: string, flags: number, signCount: number) => {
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

const P256 = { name: 'ECDSA', namedCurve: 'P-256' } as const;

/// Background: a new ES256 key for `rpId`, its field value (with the
/// private key, for the vault) and the page's response (without).
export async function createCredential(opts: {
	rpId: string;
	origin: string;
	challenge: string;
	user: { id: string; name: string; displayName: string };
}): Promise<{ value: PasskeyValue; response: CreatedCredential }> {
	const pair = await crypto.subtle.generateKey(P256, true, ['sign']);
	const pkcs8 = new Uint8Array(
		await crypto.subtle.exportKey('pkcs8', pair.privateKey)
	);
	// 0x04 || x || y
	const point = new Uint8Array(
		await crypto.subtle.exportKey('raw', pair.publicKey)
	);
	const spki = new Uint8Array(
		await crypto.subtle.exportKey('spki', pair.publicKey)
	);
	const credentialId = crypto.getRandomValues(new Uint8Array(16));
	const publicKeyCose = encodeCbor(
		new Map<number, CborValue>([
			[1, 2],
			[3, -7],
			[-1, 1],
			[-2, point.slice(1, 33)],
			[-3, point.slice(33)],
		])
	);
	const authData = concat(
		await header(opts.rpId, UP | UV | BE | BS | AT, 0),
		new Uint8Array(16),
		Uint8Array.of(0, credentialId.length),
		credentialId,
		publicKeyCose
	);
	const id = toB64url(credentialId);
	return {
		value: {
			credentialId: id,
			rpId: opts.rpId,
			userHandle: opts.user.id,
			userName: opts.user.name,
			userDisplayName: opts.user.displayName,
			privateKey: btoa(String.fromCharCode(...pkcs8)),
			algorithm: -7,
			signCount: 0,
			createdAt: new Date().toISOString(),
			discoverable: true,
		},
		response: {
			credentialId: id,
			clientDataJSON: toB64url(
				clientData('webauthn.create', opts.challenge, opts.origin)
			),
			attestationObject: toB64url(
				encodeCbor(
					new Map<string, CborValue>([
						['fmt', 'none'],
						['attStmt', new Map()],
						['authData', authData],
					])
				)
			),
			authenticatorData: toB64url(authData),
			publicKey: toB64url(spki),
		},
	};
}

/// Background: the assertion of `passkey` with counter `signCount`.
export async function getAssertion(opts: {
	origin: string;
	challenge: string;
	passkey: PasskeyValue;
	signCount: number;
}): Promise<SignedCredential> {
	const authenticatorData = await header(
		opts.passkey.rpId,
		UP | UV | BE | BS,
		opts.signCount
	);
	const clientDataJSON = clientData(
		'webauthn.get',
		opts.challenge,
		opts.origin
	);
	const key = await crypto.subtle.importKey(
		'pkcs8',
		Uint8Array.from(atob(opts.passkey.privateKey), (c) => c.charCodeAt(0)),
		P256,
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
		credentialId: opts.passkey.credentialId,
		clientDataJSON: toB64url(clientDataJSON),
		authenticatorData: toB64url(authenticatorData),
		signature: toB64url(rawToDerSignature(raw)),
		userHandle: opts.passkey.userHandle,
	};
}

/// The background's answer to a page's call, as the relay passes it on.
export type PageAnswer =
	| { browser: true }
	| { error: string }
	| { credential: CreatedCredential | SignedCredential };

/// In the page: what `navigator.credentials` returns for `answer` (`toJSON`
/// and `getClientExtensionResults` included), the error it throws, or null
/// for the browser's own implementation.
export function toCredential(
	answer: unknown,
	extensions: Record<string, unknown>
): Credential | DOMException | null {
	const a = (answer ?? {}) as Partial<
		{ browser: true; error: string } & {
			credential: Record<string, string>;
		}
	>;
	if (a.browser) return null;
	const c = a.credential;
	if (!c) {
		return a.error === 'InvalidStateError'
			? new DOMException(
					'The authenticator already holds a credential of the list.',
					a.error
				)
			: new DOMException(
					'The request is not allowed.',
					'NotAllowedError'
				);
	}
	const buf = (s: string) => fromB64url(s).buffer as ArrayBuffer;
	const created = 'attestationObject' in c;
	const response = created
		? {
				clientDataJSON: buf(c.clientDataJSON),
				attestationObject: buf(c.attestationObject),
				getPublicKey: () => buf(c.publicKey),
				getAuthenticatorData: () => buf(c.authenticatorData),
				getPublicKeyAlgorithm: () => -7,
				getTransports: () => ['internal'],
			}
		: {
				clientDataJSON: buf(c.clientDataJSON),
				authenticatorData: buf(c.authenticatorData),
				signature: buf(c.signature),
				userHandle: buf(c.userHandle),
			};
	const responseJson = created
		? {
				clientDataJSON: c.clientDataJSON,
				attestationObject: c.attestationObject,
				authenticatorData: c.authenticatorData,
				publicKey: c.publicKey,
				publicKeyAlgorithm: -7,
				transports: ['internal'],
			}
		: {
				clientDataJSON: c.clientDataJSON,
				authenticatorData: c.authenticatorData,
				signature: c.signature,
				userHandle: c.userHandle,
			};
	const kind = { type: 'public-key', authenticatorAttachment: 'platform' };
	return {
		id: c.credentialId,
		rawId: buf(c.credentialId),
		...kind,
		response,
		getClientExtensionResults: () => extensions,
		toJSON: () => ({
			id: c.credentialId,
			rawId: c.credentialId,
			...kind,
			response: responseJson,
			clientExtensionResults: extensions,
		}),
	} as unknown as Credential;
}
