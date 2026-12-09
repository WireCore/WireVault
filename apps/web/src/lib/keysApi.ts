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
export type StoredKeys = {
	keyId: number;
	publicKey: Uint8Array;
	wraps: StoredWrap[];
};
type WireWrap = {
	kdfSalt: string;
	kdfParams: WrapJs['kdfParams'];
	envelope: string;
};

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) =>
	Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const toWire = (w: WrapJs): WireWrap => ({
	kdfSalt: toB64(w.kdfSalt),
	kdfParams: w.kdfParams,
	envelope: w.envelope,
});

const call = (method: string, path: string, body?: unknown) =>
	apiFetch<void>(BASE + path, { method, body });

/// `null` while the account has no keys yet (404 K-NF).
export async function getMyKeys(): Promise<StoredKeys | null> {
	try {
		const data = await apiFetch<{
			keyId: number;
			publicKey: string;
			wraps: (WireWrap & StoredWrap)[];
		}>(BASE);
		return {
			keyId: data.keyId,
			publicKey: fromB64(data.publicKey),
			wraps: data.wraps.map((w) => ({
				...w,
				kdfSalt: fromB64(w.kdfSalt),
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
