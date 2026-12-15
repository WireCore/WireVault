import type { WrapJs } from '@wirevault/core-wasm';
import { apiFetch } from './http';
import { toWire } from './keysApi';
import { fromB64, toB64 } from './vaultApi';

export type EmergencyKind = 'view' | 'takeover';
export type EmergencyState =
	| 'invited'
	| 'accepted'
	| 'ready'
	| 'requested'
	| 'rejected'
	| 'granted'
	| 'revoked';
/// An account key as the server lists it (public key in base64).
export type AccountKeyDto = { keyId: number; publicKey: string };
type ContactBase = {
	id: string;
	kind: EmergencyKind;
	waitDays: number;
	state: EmergencyState;
	createdAt: string;
	acceptedAt: string | null;
	readyAt: string | null;
	requestedAt: string | null;
	// Only while `requested`.
	waitEndsAt: string | null;
	rejectedAt: string | null;
	grantedAt: string | null;
	revokedAt: string | null;
};
/// A contact of the caller as owner. `stale`: the uploaded wraps no longer
/// fit (a key changed, a private vault was added, deleted or rotated).
export type OwnedContactDto = ContactBase & {
	email: string;
	grantee: null | {
		userId: string;
		name: string;
		email: string;
		key: AccountKeyDto | null;
	};
	// The owner's pin of the person's key, sealed with the own user data key.
	ownerPin: string | null;
	stale: boolean;
};
/// A contact that names the caller (or an open invitation to their
/// address). `account`: the takeover wrap, only once granted.
export type TrustedContactDto = ContactBase & {
	owner: {
		userId: string;
		name: string;
		email: string;
		key: AccountKeyDto | null;
	};
	account: null | { keyId: number; envelope: string };
};
export type EmergencyDto = {
	contacts: OwnedContactDto[];
	trusted: TrustedContactDto[];
};

const BASE = '/api/v1/emergency';
const contact = (id: string) => `${BASE}/contacts/${encodeURIComponent(id)}`;

export const getEmergency = () => apiFetch<EmergencyDto>(BASE);

/// 409 EM-MAIL without SMTP on the server.
export const invite = (body: {
	email: string;
	kind: EmergencyKind;
	waitDays: number;
}) => apiFetch<OwnedContactDto>(`${BASE}/contacts`, { method: 'POST', body });

/// The person's and the owner's single steps.
export const step = (
	id: string,
	name: 'accept' | 'request' | 'reject' | 'approve'
) => apiFetch<void>(`${contact(id)}/${name}`, { method: 'POST' });

/// The owner revokes; the person (or the invited address) declines or leaves.
export const end = (id: string) =>
	apiFetch<void>(contact(id), { method: 'DELETE' });

/// The owner's sealed pin of the person's account key.
export const putPin = (id: string, pin: string) =>
	apiFetch<void>(`${contact(id)}/pin`, { method: 'PUT', body: { pin } });

export const putWraps = (
	id: string,
	body: {
		granteeKeyId: number;
		vaults?: { vaultId: string; keyVersion: number; envelope: string }[];
		account?: { envelope: string };
	}
) => apiFetch<void>(`${contact(id)}/wraps`, { method: 'PUT', body });

/// The challenge for the owner's key, bound to the contact and the session.
export async function takeoverChallenge(id: string) {
	const reply = await apiFetch<{
		id: string;
		serverPublicKey: string;
		nonce: string;
	}>(`${contact(id)}/takeover/challenge`, { method: 'POST' });
	return {
		id: reply.id,
		serverPublicKey: fromB64(reply.serverPublicKey),
		nonce: fromB64(reply.nonce),
	};
}

/// Needs a fresh sign-in (403 A-RA) and the own proof (403 K-PR).
export const takeover = (
	id: string,
	body: { challengeId: string; tag: Uint8Array; password: WrapJs }
) =>
	apiFetch<void>(`${contact(id)}/takeover`, {
		method: 'POST',
		body: {
			challengeId: body.challengeId,
			tag: toB64(body.tag),
			password: toWire(body.password),
		},
	});
