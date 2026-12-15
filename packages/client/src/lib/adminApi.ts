import { apiFetch } from './http';

const BASE = '/api/v1/admin';

export type AdminUser = {
	id: string;
	email: string;
	name: string;
	instanceRole: string;
	emailVerified: boolean;
	createdAt: string;
	hasKeys: boolean;
	twoFactor: boolean;
};
export type Invite = {
	id: string;
	email: string | null;
	createdAt: string;
	expiresAt: string;
};
export type Link = { link: string; mailed: boolean };

export const listUsers = () => apiFetch<AdminUser[]>(BASE + '/users');

export const listInvites = () => apiFetch<Invite[]>(BASE + '/invites');

export const createInvite = (email?: string) =>
	apiFetch<Link & { id: string; expiresAt: string }>(BASE + '/invites', {
		method: 'POST',
		body: email ? { email } : {},
	});

export const revokeInvite = (id: string) =>
	apiFetch<void>(BASE + `/invites/${encodeURIComponent(id)}`, {
		method: 'DELETE',
	});

export const createPasswordReset = (userId: string) =>
	apiFetch<Link>(
		BASE + `/users/${encodeURIComponent(userId)}/password-reset`,
		{
			method: 'POST',
		}
	);

export const setRequire2fa = (enabled: boolean) =>
	apiFetch<void>(BASE + '/settings/require-2fa', {
		method: 'PUT',
		body: { enabled },
	});

export const reset2fa = (userId: string) =>
	apiFetch<void>(BASE + `/users/${encodeURIComponent(userId)}/reset-2fa`, {
		method: 'POST',
	});

/// File limits for Send and attachments, in bytes.
export type StorageLimits = {
	sendMaxFileBytes: number;
	sendQuotaPerAccountBytes: number;
	attachmentMaxFileBytes: number;
	attachmentQuotaPerOwnerBytes: number;
};

export const getStorageLimits = () =>
	apiFetch<{ limits: StorageLimits; max: StorageLimits }>(
		BASE + '/settings/storage'
	);

/// The last attachment sweep (`at` null: none yet) and how many attachment
/// records lack their file.
export const getStorageSweep = () =>
	apiFetch<{ at: string | null; missingFiles: number }>(
		BASE + '/storage/sweep'
	);

export const setStorageLimits = (limits: StorageLimits) =>
	apiFetch<void>(BASE + '/settings/storage', {
		method: 'PUT',
		body: limits,
	});
