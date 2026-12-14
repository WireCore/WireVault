import { apiFetch } from './http';

/// Automation service accounts of an org (owners and admins, key proof).
/// Creating an account or a token also needs a fresh session (403 A-RA).

export type ServiceTokenDto = {
	id: string;
	name: string | null;
	expiresAt: string;
	revokedAt: string | null;
	createdAt: string;
};
export type ServiceAccountDto = {
	id: string;
	memberId: string | null;
	name: string;
	createdAt: string;
	// The account public key (base64).
	publicKey: string | null;
	// A manager who could open the account key left: recreate the account.
	keyExposedAt: string | null;
	// The account private key wrapped to the org key; null after an
	// orphaned org key rotation (no new tokens then).
	orgWrap: { orgKeyId: number; envelope: string } | null;
	membershipKey: { keyId: number; publicKey: string } | null;
	tokens: ServiceTokenDto[];
};

const base = (orgId: string) =>
	`/api/v1/orgs/${encodeURIComponent(orgId)}/service-accounts`;
const account = (orgId: string, id: string) =>
	`${base(orgId)}/${encodeURIComponent(id)}`;

export const listServiceAccounts = (orgId: string) =>
	apiFetch<ServiceAccountDto[]>(base(orgId));

/// 409 SA-LIM at 50 accounts; the org wrap must name the current org key.
export const createServiceAccount = (
	orgId: string,
	body: {
		name: string;
		publicKey: string;
		membership: { publicKey: string; privateWrap: string };
		orgWrap: { orgKeyId: number; envelope: string };
	}
) =>
	apiFetch<{ id: string; memberId: string; name: string }>(base(orgId), {
		method: 'POST',
		body,
	});

export const deleteServiceAccount = (orgId: string, id: string) =>
	apiFetch<void>(account(orgId, id), { method: 'DELETE' });

/// `authKeyHash`: SHA-256 of the auth key (base64); `expiresAt` at most a
/// year ahead (400 V-IP).
export const createServiceToken = (
	orgId: string,
	id: string,
	body: {
		tokenId: string;
		authKeyHash: string;
		wrappedKey: string;
		expiresAt: string;
		name?: string;
	}
) =>
	apiFetch<ServiceTokenDto>(`${account(orgId, id)}/tokens`, {
		method: 'POST',
		body,
	});

export const revokeServiceToken = (
	orgId: string,
	id: string,
	tokenId: string
) =>
	apiFetch<void>(
		`${account(orgId, id)}/tokens/${encodeURIComponent(tokenId)}`,
		{ method: 'DELETE' }
	);
