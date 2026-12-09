import { ApiError } from './keysApi';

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

async function call(method: string, path: string, body?: unknown) {
	const response = await fetch(BASE + path, {
		method,
		headers:
			body === undefined ? {} : { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (!response.ok) {
		const reply = (await response.json().catch(() => null)) as {
			code?: string;
		} | null;
		throw new ApiError(reply?.code, response.status);
	}
	return response;
}

export const listUsers = async () =>
	(await (await call('GET', '/users')).json()) as AdminUser[];

export const listInvites = async () =>
	(await (await call('GET', '/invites')).json()) as Invite[];

export const createInvite = async (email?: string) =>
	(await (
		await call('POST', '/invites', email ? { email } : {})
	).json()) as Link & { id: string; expiresAt: string };

export const revokeInvite = (id: string) =>
	call('DELETE', `/invites/${encodeURIComponent(id)}`);

export const createPasswordReset = async (userId: string) =>
	(await (
		await call(
			'POST',
			`/users/${encodeURIComponent(userId)}/password-reset`
		)
	).json()) as Link;
