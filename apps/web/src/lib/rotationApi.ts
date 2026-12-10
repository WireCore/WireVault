import { apiFetch } from './http';
import type { VaultRole } from './vaultApi';

/// Key rotation: a stale org key (`…/keys/rekey`), a stale team key and the
/// vault key in resumable batches. Every route needs the key proof.

/// One holder of a vault grant and the key it holds now: a member's
/// membership key, a team's team key or the org key (`keyId` of that key).
export type RotationRecipient = {
	granteeType: 'member' | 'team' | 'org';
	granteeId: string;
	role: VaultRole;
	keyId: number;
	publicKey: string;
};
export type RotationInfo = {
	fromVersion: number;
	toVersion: number;
	// `by` is a user id.
	rotating: null | { by: string; heartbeatAt: string };
	recipients: RotationRecipient[];
	// Live items still on the old key.
	remaining: number;
};
export type RotationGrant = Omit<RotationRecipient, 'publicKey'> & {
	envelope: string;
};
/// A live item brings its new item key, data and every history entry, all
/// on the new item key version.
export type RotationItem = {
	id: string;
	revision: number;
	vaultKeyVersion: number;
	itemKey: string;
	itemKeyVersion: number;
	data: string;
	history: { revision: number; data: string; itemKeyVersion: number }[];
};
export type TeamRotationInfo = {
	fromKeyId: number;
	toKeyId: number;
	recipients: {
		granteeType: 'member' | 'org';
		granteeId: string;
		keyId: number;
		publicKey: string;
	}[];
	// The team's vault grants to re-wrap, both versions while a vault rotates.
	vaults: { id: string; keyVersion: number }[];
};
export type RekeyInfo = {
	fromKeyId: number;
	toKeyId: number;
	orphaned: boolean;
	stale: boolean;
	recipients: { memberId: string; keyId: number; publicKey: string }[];
	teams: { teamId: string; keyId: number; publicKey: string }[];
	vaults: { id: string; keyVersion: number }[];
};

const enc = encodeURIComponent;
const vault = (id: string) => `/api/v1/vaults/${enc(id)}/rotation`;

export const getRotation = (vaultId: string) =>
	apiFetch<RotationInfo>(vault(vaultId));

/// With `name` and `grants` a fresh start; without, a resume or takeover.
export const startRotation = (
	vaultId: string,
	body: {
		fromVersion: number;
		toVersion: number;
		name?: string;
		grants?: RotationGrant[];
	}
) => apiFetch<void>(vault(vaultId), { method: 'POST', body });

/// At most 50 items and 4 MiB.
export const rotateItems = (vaultId: string, items: RotationItem[]) =>
	apiFetch<{ conflicts: string[]; remaining: number }>(
		`${vault(vaultId)}/items`,
		{ method: 'POST', body: { items } }
	);

/// The full grant set: created or replaced.
export const putRotationGrants = (
	vaultId: string,
	body: { toVersion: number; grants: RotationGrant[] }
) => apiFetch<void>(`${vault(vaultId)}/grants`, { method: 'PUT', body });

export const completeRotation = (vaultId: string, toVersion: number) =>
	apiFetch<void>(`${vault(vaultId)}/complete`, {
		method: 'POST',
		body: { toVersion },
	});

const team = (teamId: string) => `/api/v1/teams/${enc(teamId)}/rotation`;

export const getTeamRotation = (teamId: string) =>
	apiFetch<TeamRotationInfo>(team(teamId));

export const rotateTeam = (
	teamId: string,
	body: {
		fromKeyId: number;
		toKeyId: number;
		publicKey: string;
		grants: {
			granteeType: 'member' | 'org';
			granteeId: string;
			keyId: number;
			envelope: string;
		}[];
		vaultGrants: {
			vaultId: string;
			keyVersion: number;
			envelope: string;
		}[];
	}
) => apiFetch<void>(team(teamId), { method: 'POST', body });

const rekeyPath = (orgId: string) => `/api/v1/orgs/${enc(orgId)}/keys/rekey`;

export const getRekey = (orgId: string) =>
	apiFetch<RekeyInfo>(rekeyPath(orgId));

export const rekey = (
	orgId: string,
	body: {
		keyId: number;
		publicKey: string;
		grants: { memberId: string; envelope: string }[];
		teamOrgGrants: { teamId: string; envelope: string }[];
		vaultOrgGrants: {
			vaultId: string;
			keyVersion: number;
			envelope: string;
		}[];
	}
) => apiFetch<void>(rekeyPath(orgId), { method: 'POST', body });
