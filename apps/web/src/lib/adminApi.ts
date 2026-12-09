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
