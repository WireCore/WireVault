import type { WrapJs } from '@wirevault/core-wasm';
import { ApiError } from './errors';
import { apiFetch } from './http';

const BASE = '/api/v1/keys/me';

export type StoredWrap = WrapJs & {
	id: string;
	type: 'password' | 'recovery_code';
	label: string | null;
	usedAt: string | null;
};
// The key of an account recovery that waits for an org's approval.
export type PendingKey = {
	keyId: number;
	publicKey: string;
	createdAt: string;
};
// An older account key, sealed by an approved recovery: what only it opens
// stays locked until it is restored with its own password or codes.
export type SealedKey = {
	keyId: number;
	publicKey: Uint8Array;
	dataKeyWrap: string | null;
	createdAt: string;
	wraps: StoredWrap[];
};
export type StoredKeys = {
	keyId: number;
	publicKey: Uint8Array;
	// null: the data key is derived from the account key.
	dataKeyWrap: string | null;
	wraps: StoredWrap[];
	pending: PendingKey | null;
	sealed: SealedKey[];
};
type WireWrap = {
	kdfSalt: string;
	kdfParams: WrapJs['kdfParams'];
	envelope: string;
};

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) =>
	Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
export const toWire = (w: WrapJs): WireWrap => ({
	kdfSalt: toB64(w.kdfSalt),
	kdfParams: w.kdfParams,
	envelope: w.envelope,
});

const call = (method: string, path: string, body?: unknown) =>
	apiFetch<void>(BASE + path, { method, body });

/// `null` while the account has no keys yet (404 K-NF).
export async function getMyKeys(): Promise<StoredKeys | null> {
	try {
		type Wire = (WireWrap & StoredWrap)[];
		const data = await apiFetch<{
			keyId: number;
			publicKey: string;
			dataKeyWrap?: string | null;
			wraps: Wire;
			pending?: PendingKey | null;
			sealed?: (Omit<SealedKey, 'publicKey' | 'wraps'> & {
				publicKey: string;
				wraps: Wire;
			})[];
		}>(BASE);
		const wraps = (list: Wire) =>
			list.map((w) => ({ ...w, kdfSalt: fromB64(w.kdfSalt) }));
		return {
			keyId: data.keyId,
			publicKey: fromB64(data.publicKey),
			dataKeyWrap: data.dataKeyWrap ?? null,
			wraps: wraps(data.wraps),
			pending: data.pending ?? null,
			sealed: (data.sealed ?? []).map((k) => ({
				...k,
				publicKey: fromB64(k.publicKey),
				wraps: wraps(k.wraps),
			})),
		};
	} catch (error) {
		if (error instanceof ApiError && error.status === 404) return null;
		throw error;
	}
}

export async function createMyKeys(payload: {
	publicKey: Uint8Array;
	password: WrapJs;
	recovery: (WrapJs & { label: string })[];
}) {
	await call('POST', '', {
		publicKey: toB64(payload.publicKey),
		password: toWire(payload.password),
		recovery: payload.recovery.map((w) => ({
			...toWire(w),
			label: w.label,
		})),
	});
}

export const replacePasswordWrap = (wrap: WrapJs) =>
	call('PUT', '/password', { password: toWire(wrap) });

export const replaceRecoveryWraps = (list: (WrapJs & { label: string })[]) =>
	call('PUT', '/recovery', {
		recovery: list.map((w) => ({ ...toWire(w), label: w.label })),
	});

export const markRecoveryUsed = (id: string) =>
	call('POST', `/recovery/${encodeURIComponent(id)}/used`);

/// A pending key for an account recovery through an org (key id: active + 1,
/// 409 K-VER otherwise). Needs a fresh session (403 A-RA), not the proof.
export const setPending = (payload: {
	keyId: number;
	publicKey: Uint8Array;
	password: WrapJs;
	recovery: (WrapJs & { label: string })[];
	dataKeyWrap: string;
}) =>
	call('PUT', '/pending', {
		...payload,
		publicKey: toB64(payload.publicKey),
		password: toWire(payload.password),
		recovery: payload.recovery.map((w) => ({
			...toWire(w),
			label: w.label,
		})),
	});

/// Replaces the active key by `keyId` (active + 1, 409 K-VER) with exactly
/// every own grant and membership key re-wrapped (409 K-SET); 409 K-PEND or
/// K-SEAL while a pending or sealed key exists. Needs the proof and a fresh
/// session (403 A-RA).
export const rotate = (payload: {
	keyId: number;
	publicKey: Uint8Array;
	password: WrapJs;
	recovery: (WrapJs & { label: string })[];
	dataKeyWrap: string;
	grants: { vaultId: string; keyVersion: number; envelope: string }[];
	membershipKeys: { memberId: string; keyId: number; privateWrap: string }[];
}) =>
	call('POST', '/rotate', {
		...payload,
		publicKey: toB64(payload.publicKey),
		password: toWire(payload.password),
		recovery: payload.recovery.map((w) => ({
			...toWire(w),
			label: w.label,
		})),
	});

/// Needs the proof of the active key.
export const cancelPending = () => call('DELETE', '/pending');

/// Every own user grant and membership key; needs the proof.
export const getEnvelopes = () =>
	apiFetch<{
		grants: { vaultId: string; keyVersion: number; envelope: string }[];
		membershipKeys: {
			memberId: string;
			orgId: string;
			keyId: number;
			privateWrap: string;
		}[];
	}>(BASE + '/envelopes');

/// One batch (at most 500 entries in all) of what sealed key `keyId` opened,
/// re-wrapped to the active key. Idempotent; needs the proof.
export const mergeSealed = (
	keyId: number,
	batch: {
		grants: { vaultId: string; keyVersion: number; envelope: string }[];
		membershipKeys: {
			memberId: string;
			keyId: number;
			privateWrap: string;
		}[];
		// `revision`: as read (409 S-CF once changed).
		folders: { id: string; name: string; revision: number }[];
		metas: { itemId: string; data: string; revision: number }[];
		// The own Sends' `ownerMeta`, the requests' key and `ownerMeta`.
		sends: { id: string; ownerMeta: string }[];
		requests: {
			id: string;
			privateKey: string;
			ownerMeta: string | null;
		}[];
	}
) => call('POST', `/sealed/${keyId}/merge`, batch);

/// Gives up sealed key `keyId`. Needs the proof and a fresh session (A-RA).
export const deleteSealed = (keyId: number) =>
	call('DELETE', `/sealed/${keyId}`);
