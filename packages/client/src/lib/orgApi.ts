import { apiFetch } from './http';
import type { OrgRole } from './vaultApi';

/// Organisations, members and invitations themselves go through better-auth
/// (`authClient.organization`); these are the key, policy and read routes.

export type MemberDto = {
	memberId: string;
	userId: string;
	name: string;
	email: string;
	role: OrgRole;
	joinedAt: string;
	// The membership key's public half (base64); null while the member waits.
	// `stale`: a departed org key holder could open it.
	key: null | { keyId: number; publicKey: string; stale: boolean };
	orgKeyGranted: boolean;
	// Only filled for owners and admins.
	recovery: boolean;
	// A service account, no person: the provisioner or an automation account.
	service: boolean;
	serviceKind: 'provisioner' | 'automation' | null;
};
export type InvitationDto = {
	id: string;
	email: string;
	role: OrgRole;
	status: string;
	expiresAt: string;
	link: string;
};
export type AuditEventDto = {
	id: string;
	action: string;
	actorUserId: string | null;
	targetType: string;
	targetId: string;
	data: unknown;
	ip: string | null;
	userAgent: string | null;
	createdAt: string;
};
/// Public (no session): what the join page of an invitation shows. 404 I-IV
/// for anything that is not a pending, unexpired invitation.
export type OrgInvitationInfo = {
	orgName: string;
	role: OrgRole;
	email: string;
	expiresAt: string;
	orgKey: null | { keyId: number; publicKey: string };
};
export type KeyRequestDto = {
	id: string;
	orgId: string;
	kind: 'org_key' | 'vault_org' | 'team_key' | 'team_org';
	// The org key id, for team requests the team key id.
	keyId: number;
	member?: {
		memberId: string;
		userId: string;
		name: string;
		key: { keyId: number; publicKey: string };
	};
	vault?: { id: string; keyVersion: number };
	team?: { id: string; keyId: number; publicKey: string };
	org: { keyId: number; publicKey: string };
};
export type MembershipKeyBody = {
	keyId: number;
	publicKey: string;
	privateWrap: string;
};

const org = (orgId: string) => `/api/v1/orgs/${encodeURIComponent(orgId)}`;

/// The org key once, with the caller's membership key unless they have one.
export const putOrgKeys = (
	orgId: string,
	body: {
		keyId: number;
		publicKey: string;
		membership?: Omit<MembershipKeyBody, 'keyId'>;
		grant: { envelope: string };
	}
) => apiFetch<void>(`${org(orgId)}/keys`, { method: 'PUT', body });

export const putMembershipKey = (orgId: string, body: MembershipKeyBody) =>
	apiFetch<void>(`${org(orgId)}/membership-key`, { method: 'PUT', body });

export const listMembers = (orgId: string) =>
	apiFetch<MemberDto[]>(`${org(orgId)}/members`);

export const listInvitations = (orgId: string) =>
	apiFetch<InvitationDto[]>(`${org(orgId)}/invitations`);

/// Needs a fresh session (403 A-RA otherwise).
export const setPolicy = (
	orgId: string,
	policy: {
		adminsSeeAllVaults?: boolean;
		recoveryEnabled?: boolean;
		exportAllowed?: boolean;
	}
) => apiFetch<void>(`${org(orgId)}/policy`, { method: 'PATCH', body: policy });

export type ProvisionerDto = {
	memberId: string;
	setUp: boolean;
	// Not set up and the setup token ran out: remove it and create it anew.
	setupExpired: boolean;
	// Base64; null until the CLI has set it up.
	membershipPublicKey: string | null;
	lastSeenAt: string | null;
};

/// Needs a fresh session (403 A-RA) and the key proof (K-PR). The setup token
/// comes back once.
export const createProvisioner = (orgId: string) =>
	apiFetch<{ memberId: string; setupToken: string }>(
		`${org(orgId)}/provisioner`,
		{ method: 'POST' }
	);

/// `null` while the org has none (404 PV-NF).
export const getProvisioner = (orgId: string) =>
	apiFetch<ProvisionerDto>(`${org(orgId)}/provisioner`).catch((e) => {
		if ((e as { code?: string }).code === 'PV-NF') return null;
		throw e;
	});

/// The own membership key wrapped to the org key `orgKeyId`.
export const putMembershipRecovery = (
	orgId: string,
	body: { orgKeyId: number; envelope: string }
) =>
	apiFetch<void>(`${org(orgId)}/membership-key/recovery`, {
		method: 'PUT',
		body,
	});

export type VaultWrap = {
	vaultId: string;
	keyVersion: number;
	envelope: string;
};
export type TeamWrap = { teamId: string; keyId: number; envelope: string };
export type OrgWrap = { keyId: number; envelope: string };

/// Every envelope wrapped to the own membership key (all versions).
export const membershipEnvelopes = (orgId: string) =>
	apiFetch<{
		vaultGrants: VaultWrap[];
		teamKeyGrants: TeamWrap[];
		orgKeyGrants: OrgWrap[];
	}>(`${org(orgId)}/membership-key/envelopes`);

/// Vault grants of a membership rotation too large for one request, wrapped
/// to the new key `publicKey` (`keyId`: current + 1) and sent ahead in pages;
/// `rotateMembershipKey` to that key then sends the rest.
export const stageMembershipVaultGrants = (
	orgId: string,
	body: { keyId: number; publicKey: string; vaultGrants: VaultWrap[] }
) =>
	apiFetch<void>(`${org(orgId)}/membership-key/rotate/vault-grants`, {
		method: 'POST',
		body,
	});

/// A new own membership key (`keyId`: current + 1, 409 M-VER) with exactly
/// every envelope of `membershipEnvelopes` re-wrapped (409 K-SET); `recovery`
/// while recovery is on. 409 RO-ORD while the org key is stale.
export const rotateMembershipKey = (
	orgId: string,
	body: MembershipKeyBody & {
		recovery: { orgKeyId: number; envelope: string } | null;
		vaultGrants: VaultWrap[];
		teamKeyGrants: TeamWrap[];
		orgKeyGrants: OrgWrap[];
	}
) =>
	apiFetch<void>(`${org(orgId)}/membership-key/rotate`, {
		method: 'POST',
		body,
	});

/// Newest first; `before` is the id of the last event of the previous page.
export const listAudit = (orgId: string, before?: string, limit = 50) =>
	apiFetch<AuditEventDto[]>(
		`${org(orgId)}/audit?limit=${limit}` +
			(before ? `&before=${encodeURIComponent(before)}` : '')
	);

/// What this user can fulfil, across all organisations, oldest first.
export const listKeyRequests = () =>
	apiFetch<KeyRequestDto[]>('/api/v1/key-requests');

/// `orgKeyId` is required for wraps to the org key (`vault_org`, `team_org`).
export const fulfilKeyRequest = (
	id: string,
	body: { envelope: string; orgKeyId?: number }
) =>
	apiFetch<void>(`/api/v1/key-requests/${encodeURIComponent(id)}`, {
		method: 'POST',
		body,
	});

export const getOrgInvitation = (id: string) =>
	apiFetch<OrgInvitationInfo>(
		`/api/v1/org-invitations/${encodeURIComponent(id)}`
	);
