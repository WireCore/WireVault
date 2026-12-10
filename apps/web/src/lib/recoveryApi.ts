import { apiFetch } from './http';

/// An org that can recover the caller's account, with the own open request.
export type RecoveryOrgDto = {
	orgId: string;
	name: string;
	orgKey: { keyId: number; publicKey: string };
	request: null | { id: string; userKeyId: number; createdAt: string };
};
/// An open request as an owner or admin holding the org key sees it.
export type RecoveryRequestDto = {
	id: string;
	memberId: string;
	userId: string;
	name: string;
	email: string;
	createdAt: string;
	// The account key the membership key is to be wrapped to.
	userKey: { keyId: number; publicKey: string };
	membershipKey: { keyId: number; publicKey: string };
	recovery: { orgKeyId: number; envelope: string };
};

const enc = encodeURIComponent;

export const recoveryOrgs = () =>
	apiFetch<RecoveryOrgDto[]>('/api/v1/keys/me/recovery-orgs');

/// Needs a fresh session (403 A-RA).
export const requestRecovery = (orgId: string, userKeyId: number) =>
	apiFetch<{ id: string }>(`/api/v1/orgs/${enc(orgId)}/recovery-requests`, {
		method: 'POST',
		body: { userKeyId },
	});

export const listRequests = (orgId: string) =>
	apiFetch<RecoveryRequestDto[]>(
		`/api/v1/orgs/${enc(orgId)}/recovery-requests`
	);

/// Needs a fresh session and the proof.
export const approve = (id: string, privateWrap: string) =>
	apiFetch<void>(`/api/v1/recovery-requests/${enc(id)}/approve`, {
		method: 'POST',
		body: { privateWrap },
	});

/// The member cancels, an owner or admin rejects.
export const deleteRequest = (id: string) =>
	apiFetch<void>(`/api/v1/recovery-requests/${enc(id)}`, {
		method: 'DELETE',
	});
