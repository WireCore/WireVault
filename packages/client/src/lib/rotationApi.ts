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
	// The vault name sealed under the current key, and whether a rotation is
	// due.
	name: string;
	icon?: string | null;
	// The folder tree under the current key and its own revision.
	folders?: string | null;
	foldersRevision?: number;
	keyStale: boolean;
	// `by` is a user id; `link` the new vault key sealed under the old one.
	rotating: null | { by: string; heartbeatAt: string; link: string | null };
	recipients: RotationRecipient[];
	// Live items still on the old key.
	remaining: number;
};
export type RotationGrant = Omit<RotationRecipient, 'publicKey'> & {
	envelope: string;
};
/// A stored folder tree comes along under the new key, or is `dropped` when
/// it did not open (the server audits it); `revision` is the one read (409
/// RO-FOLD if it is no longer stored).
export type RotationFolders =
	{ data: string; revision: number } | { dropped: true; revision: number };
/// An item's folder and org collections: `revision` is the one read, it must still be
/// stored (else the item comes back as a conflict).
export type RotationOrgMeta = {
	data: string;
	itemKeyVersion: number;
	revision: number;
};
/// A live item brings its new item key, data and every history entry, all
/// on the new item key version, and its stored org meta resealed, or
/// `dropped` when it did not open (the server removes and audits it).
export type RotationItem = {
	id: string;
	revision: number;
	vaultKeyVersion: number;
	itemKey: string;
	itemKeyVersion: number;
	data: string;
	history: { revision: number; data: string; itemKeyVersion: number }[];
	orgMeta?: RotationOrgMeta | { revision: number; dropped: true };
	// Every stored attachment, its metadata under the new item key (the
	// server refuses the batch otherwise: 409 RO-ATT).
	attachments?: RotationAttachment[];
	// The item grants under the new item key for exactly the item's
	// recipients (409 RO-SET with `itemId` otherwise), wrapped from the own
	// key `senderKeyId`.
	grants?: RotationItemGrant[];
	senderKeyId?: number;
};
export type RotationItemGrant = {
	granteeType: 'member' | 'team' | 'user';
	granteeId: string;
	keyId: number;
	envelope: string;
};
/// A grantee of an item grant and the key it holds now.
export type ItemRecipient = {
	granteeType: 'member' | 'team' | 'user';
	granteeId: string;
	role: 'read' | 'write';
	keyId: number;
	publicKey: string;
};
export type RotationAttachment = {
	id: string;
	meta: string;
	itemKeyVersion: number;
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
	// Automation account keys wrapped to the old org key (none if orphaned).
	serviceAccounts: {
		accountId: string;
		orgKeyId: number;
		envelope: string;
	}[];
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
		icon?: string;
		folders?: RotationFolders;
		link?: string;
		grants?: RotationGrant[];
	}
) => apiFetch<void>(vault(vaultId), { method: 'POST', body });

/// A stored item still to rotate, with its whole history.
export type PendingItem = {
	id: string;
	revision: number;
	itemKey: string;
	itemKeyVersion: number;
	vaultKeyVersion: number;
	schemaVersion: number;
	data: string;
	history: {
		revision: number;
		itemKeyVersion: number;
		schemaVersion: number;
		data: string;
	}[];
	orgMeta: RotationOrgMeta | null;
	attachments?: RotationAttachment[];
	// The item's grantees, whose grants move to the new item key.
	grants?: ItemRecipient[];
};

/// The items still to rotate by id after `after`: at most 50 and about
/// 3.75 MiB per page.
export const pendingItems = (vaultId: string, after?: string) =>
	apiFetch<{ items: PendingItem[]; next: string | null }>(
		`${vault(vaultId)}/items?limit=50` +
			(after ? `&after=${enc(after)}` : '')
	);

/// At most 50 items and 4 MiB.
export const rotateItems = (vaultId: string, items: RotationItem[]) =>
	apiFetch<{ conflicts: string[]; remaining: number }>(
		`${vault(vaultId)}/items`,
		{ method: 'POST', body: { items } }
	);

const item = (id: string) => `/api/v1/items/${enc(id)}/rotation`;

/// An item's grantees with their current keys, and whether it is marked.
export const getItemRotation = (itemId: string) =>
	apiFetch<{
		revision: number;
		itemKeyVersion: number;
		vaultKeyVersion: number;
		keyStale: boolean;
		recipients: ItemRecipient[];
	}>(item(itemId));

/// A new key for one item only (`manage`): a rotation entry under the
/// vault's current key.
export const rotateItemKey = (itemId: string, entry: RotationItem) =>
	apiFetch<{ revision: number }>(item(itemId), {
		method: 'POST',
		body: entry,
	});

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
		// `keyId`: the recipient's membership key the grant is wrapped to.
		grants: { memberId: string; keyId: number; envelope: string }[];
		teamOrgGrants: { teamId: string; envelope: string }[];
		vaultOrgGrants: {
			vaultId: string;
			keyVersion: number;
			envelope: string;
		}[];
		// Exactly the listed accounts, wrapped to the new org key (RO-SET).
		serviceAccountWraps: { accountId: string; envelope: string }[];
	}
) => apiFetch<void>(rekeyPath(orgId), { method: 'POST', body });
