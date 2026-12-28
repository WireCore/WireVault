import type { AttachmentDto } from './attachmentApi';
import { apiFetch } from './http';

export type VaultDto = {
	id: string;
	name: string;
	// The picture, sealed like the name (a server before it sends none).
	icon?: string | null;
	// The folder tree, sealed with the vault key, and its own revision (0:
	// none yet): `revision` does not count its writes. A rotation reseals it
	// at the same revision. A server before it sends neither.
	folders?: string | null;
	foldersRevision?: number;
	keyVersion: number;
	revision: number;
	role: 'read' | 'write' | 'manage';
	grant: { envelope: string; keyVersion: number };
	travelSafe: boolean;
	approvalRequired: boolean;
	// null: a private vault.
	orgId: string | null;
	// Which key `grant` is wrapped to: the user key, the caller's membership
	// key of `orgId`, the team key of `teamId` or the org key of `orgId`.
	// `emergency`: another account's private vault through granted emergency
	// access (read only), wrapped from its owner's account key to the user
	// key; never one of the own vaults.
	via: 'user' | 'member' | 'team' | 'org' | 'emergency';
	// Set for `via: 'team'` only.
	teamId: string | null;
	// Set for `via: 'emergency'` only.
	emergency?: { contactId: string; ownerName: string } | null;
	keyStale: boolean;
	// Since when someone who could read the vault lost access, until a
	// manager marks the secrets as changed (or the key rotates).
	exposedAt: string | null;
	// While a rotation to `keyVersion` runs: `by` is a user id; `fromGrant` is
	// the same path's grant of the old version, for items not rotated yet
	// (null for a grantee added during the rotation); `link` the new vault key
	// sealed under the old one, the only source of the new key a rotation
	// trusts.
	rotating: null | {
		by: string;
		heartbeatAt: string;
		fromGrant: null | { envelope: string; keyVersion: number };
		link: string | null;
	};
	// A hidden data vault (templates, collections) of the user or of `orgId`.
	data: boolean;
};
export type OrgRole = 'owner' | 'admin' | 'member';
export type TeamDto = {
	id: string;
	name: string;
	// `all`: the all-members team of the org.
	kind: 'custom' | 'all';
	isMember: boolean;
	// `wirecloud` mode: WireCloud manages name and members (403 WC-MG).
	managed?: boolean;
	key: null | {
		keyId: number;
		publicKey: string;
		stale: boolean;
		// The team key wrapped to the own membership key (team members and
		// owners and admins holding one).
		grant: null | { envelope: string };
		// Wrapped to the org key: only for owners and admins holding it, D36 on.
		orgGrant: null | { envelope: string };
	};
};
export type OrgDto = {
	id: string;
	name: string;
	slug: string;
	role: OrgRole;
	policy: {
		adminsSeeAllVaults: boolean;
		recoveryEnabled: boolean;
		exportAllowed: boolean;
	};
	orgKey: null | {
		keyId: number;
		publicKey: string;
		stale: boolean;
		// Only for owners and admins holding the org key.
		grant: null | { envelope: string };
	};
	membership: {
		memberId: string;
		key: null | {
			keyId: number;
			publicKey: string;
			privateWrap: string;
			// Present while a recovery wrap for the current org key exists.
			recovery: null | { orgKeyId: number };
			// A manager who could open the recovery wrap left: rotate it.
			stale: boolean;
		};
	};
	teams: TeamDto[];
	pendingKeyRequests: number;
	// Owners and admins of an org from WireCloud: false while the org key
	// exists but no active member holds it.
	keyHeldByActive?: boolean;
	// `wirecloud` mode, an org from WireCloud: writes refused while
	// suspended (409 WC-SUS).
	wirecloud?: { managed: true; suspended: boolean; limits: WireCloudLimits };
	// While suspended: until when it stays readable (ISO time).
	readOnlyUntil?: string;
};
/// A plan's limits; a missing key has no limit.
export type WireCloudLimits = {
	vaults?: number;
	items?: number;
	members?: number;
};
/// `wirecloud` mode: the private area's suspension and limits, and the orgs
/// whose `members` limit kept the user out.
export type WireCloudState = {
	privateSuspended: boolean;
	privateLimits: WireCloudLimits;
	refusedOrgs: { orgId: string; name: string }[];
};
export type VaultRole = 'read' | 'write' | 'manage';
export type GrantDto =
	| {
			id: string;
			granteeType: 'member';
			memberId: string;
			name: string;
			email: string;
			role: VaultRole;
			keyVersion: number;
	  }
	| {
			id: string;
			granteeType: 'team';
			teamId: string;
			teamName: string;
			role: VaultRole;
			keyVersion: number;
	  }
	| { id: string; granteeType: 'org'; role: 'manage'; keyVersion: number };
export type ItemDto = {
	id: string;
	vaultId: string;
	itemKey: string | null;
	itemKeyVersion: number;
	vaultKeyVersion: number;
	schemaVersion: number;
	data: string | null;
	revision: number;
	deletedAt: string | null;
	purgedAt: string | null;
	updatedAt: string;
	// The last save of the content (not trash, restore or rotation).
	editedAt: string;
	// Oldest first; empty for a tombstone.
	attachments?: AttachmentDto[];
	// An item grant was revoked: a client with `manage` on the vault gives
	// the item a new key (rotation engine).
	keyStale?: boolean;
};
/// An item grant as the recipient gets it: the item key `keyVersion`
/// wrapped to the caller's account key (`user`), membership key (`member`)
/// or a team key (`team`), key id `granteeKeyId`, from the key `senderKeyId`
/// of `createdBy`: their membership key in the item's org (`member`), their
/// account key (`user`).
export type ItemGrantEnvelopeDto = {
	id: string;
	granteeType: 'member' | 'team' | 'user';
	granteeId: string;
	granteeKeyId: number;
	role: 'read' | 'write';
	keyVersion: number;
	envelope: string;
	senderType: 'member' | 'user';
	senderKeyId: number;
	createdBy: string;
};
/// An item shared with the caller (not through a vault they see): the
/// best role of its grants and the org of its vault (null: private).
export type SharedItemDto = ItemDto & {
	orgId: string | null;
	role: 'read' | 'write';
	grants: ItemGrantEnvelopeDto[];
};
/// A grant of an item, as its vault's managers list it.
export type ItemGrantDto = {
	id: string;
	granteeType: 'member' | 'team' | 'user';
	granteeId: string;
	granteeKeyId: number;
	name: string | null;
	email: string | null;
	role: 'read' | 'write';
	keyVersion: number;
	createdBy: string;
	createdAt: string;
};
/// Someone who shares an org with the caller, with their account key.
export type PersonDto = {
	userId: string;
	name: string;
	email: string;
	key: null | { keyId: number; publicKey: string };
};
export type FolderDto = {
	id: string;
	parentId: string | null;
	name: string;
	revision: number;
	deletedAt: string | null;
};
export type MetaDto = { itemId: string; data: string; revision: number };
/// An item's folder and org collections (of private vaults too), sealed
/// under its item key `itemKeyVersion`.
export type OrgMetaDto = MetaDto & { itemKeyVersion: number };
export type SyncDto = {
	vaults: VaultDto[];
	items: ItemDto[];
	folders: FolderDto[];
	metas: MetaDto[];
	orgMetas: OrgMetaDto[];
	orgs: OrgDto[];
	// Items shared with the caller through item grants.
	shared?: SharedItemDto[];
	wirecloud?: WireCloudState;
	// The account's picture, a data URL.
	image?: string | null;
};
export type HistoryDto = {
	revision: number;
	itemKeyVersion: number;
	schemaVersion: number;
	data: string;
	createdAt: string;
};
export type HistoryEntryDto = HistoryDto & { id: string; itemId: string };
export type ImportItem = {
	id: string;
	itemKey: string;
	itemKeyVersion: number;
	vaultKeyVersion: number;
	schemaVersion: number;
	data: string;
	trashed?: boolean;
	meta?: string;
	// The place in the vault, under the item key.
	orgMeta?: { data: string; itemKeyVersion: number };
	history?: { data: string; schemaVersion: number; itemKeyVersion: number }[];
};
export type Revision = { revision: number };
export type ItemFields = {
	itemKey: string;
	itemKeyVersion: number;
	vaultKeyVersion: number;
	schemaVersion: number;
	data: string;
};

const KEYS = '/api/v1/keys/me/proof';
const enc = encodeURIComponent;
const post = <T>(path: string, ifMatch: number) =>
	apiFetch<T>(path, { method: 'POST', ifMatch });
const remove = (path: string, ifMatch: number) =>
	apiFetch<void>(path, { method: 'DELETE', ifMatch });

// Standard base64 on the wire, bytes in the app.
export const fromB64 = (text: string) =>
	Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
export const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

export async function proofChallenge() {
	const reply = await apiFetch<{
		id: string;
		serverPublicKey: string;
		nonce: string;
	}>(KEYS + '/challenge', { method: 'POST' });
	return {
		id: reply.id,
		serverPublicKey: fromB64(reply.serverPublicKey),
		nonce: fromB64(reply.nonce),
	};
}

export const sendProof = (id: string, tag: Uint8Array) =>
	apiFetch<void>(KEYS, { method: 'POST', body: { id, tag: toB64(tag) } });

export const sync = () => apiFetch<SyncDto>('/api/v1/sync');

export const createVault = (body: {
	id: string;
	name: string;
	icon?: string;
	keyVersion: number;
	grant: { envelope: string };
	// An organisation vault: `grant` is wrapped to the own membership key,
	// `orgGrant` (with D36 on) to the org key `orgKeyId`.
	orgId?: string;
	orgGrant?: { envelope: string; orgKeyId: number };
	// A data vault: never with `orgGrant`. An org's comes with its grant
	// `manage` to the all-members team, wrapped to its team key `keyId`.
	data?: boolean;
	teamGrant?: { teamId: string; keyId: number; envelope: string };
}) => apiFetch<VaultDto>('/api/v1/vaults', { method: 'POST', body });

const grants = (vaultId: string) => `/api/v1/vaults/${enc(vaultId)}/grants`;

export const listGrants = (vaultId: string) =>
	apiFetch<GrantDto[]>(grants(vaultId));

/// `envelope` is the vault key wrapped to the member's membership key
/// `membershipKeyId` or to the team key.
export const createGrant = (
	vaultId: string,
	body: { role: VaultRole; keyVersion: number; envelope: string } & (
		{ memberId: string; membershipKeyId: number } | { teamId: string }
	)
) => apiFetch<GrantDto>(grants(vaultId), { method: 'POST', body });

// Both answer 204 without a body: re-read the list afterwards.
export const updateGrant = (
	vaultId: string,
	grantId: string,
	role: VaultRole
) =>
	apiFetch<void>(`${grants(vaultId)}/${enc(grantId)}`, {
		method: 'PATCH',
		body: { role },
	});

export const revokeGrant = (vaultId: string, grantId: string) =>
	apiFetch<void>(`${grants(vaultId)}/${enc(grantId)}`, { method: 'DELETE' });

const itemGrants = (itemId: string) => `/api/v1/items/${enc(itemId)}/grants`;

/// The grants of an item (`manage` on its vault).
export const listItemGrants = (itemId: string) =>
	apiFetch<ItemGrantDto[]>(itemGrants(itemId));

/// `envelope`: the item key `keyVersion` wrapped from the own key
/// `senderKeyId` to the recipient's key `granteeKeyId`.
export const createItemGrant = (
	itemId: string,
	body: {
		granteeType: 'member' | 'team' | 'user';
		granteeId: string;
		granteeKeyId: number;
		role: 'read' | 'write';
		keyVersion: number;
		senderKeyId: number;
		envelope: string;
	}
) => apiFetch<ItemGrantDto>(itemGrants(itemId), { method: 'POST', body });

export const updateItemGrant = (
	itemId: string,
	grantId: string,
	role: 'read' | 'write'
) =>
	apiFetch<void>(`${itemGrants(itemId)}/${enc(grantId)}`, {
		method: 'PATCH',
		body: { role },
	});

export const revokeItemGrant = (itemId: string, grantId: string) =>
	apiFetch<void>(`${itemGrants(itemId)}/${enc(grantId)}`, {
		method: 'DELETE',
	});

/// The people of the own organisations, with their account keys.
export const people = () => apiFetch<PersonDto[]>('/api/v1/people');

export const updateVault = (
	id: string,
	revision: number,
	body: { name?: string; icon?: string | null }
) =>
	apiFetch<Revision>(`/api/v1/vaults/${enc(id)}`, {
		method: 'PATCH',
		ifMatch: revision,
		body,
	});

/// The vault's folder tree, sealed with the vault key `keyVersion` (write
/// right). `revision` is the tree's own, 0 while there is none.
export const putFolders = (
	id: string,
	revision: number,
	body: { data: string; keyVersion: number }
) =>
	apiFetch<Revision>(`/api/v1/vaults/${enc(id)}/folders`, {
		method: 'PUT',
		ifMatch: revision,
		body,
	});

/// `withItems`: an own private vault goes with its items.
export const deleteVault = (id: string, revision: number, withItems = false) =>
	remove(
		`/api/v1/vaults/${enc(id)}${withItems ? '?withItems=1' : ''}`,
		revision
	);

export const createItem = (
	vaultId: string,
	body: ItemFields & { id: string }
) =>
	apiFetch<Revision>(`/api/v1/vaults/${enc(vaultId)}/items`, {
		method: 'POST',
		body,
	});

export const updateItem = (
	id: string,
	revision: number,
	body: Partial<ItemFields> & { data: string; schemaVersion: number }
) =>
	apiFetch<Revision>(`/api/v1/items/${enc(id)}`, {
		method: 'PUT',
		ifMatch: revision,
		body,
	});

export const trashItem = (id: string, revision: number) =>
	post<Revision>(`/api/v1/items/${enc(id)}/trash`, revision);

export const restoreItem = (id: string, revision: number) =>
	post<Revision>(`/api/v1/items/${enc(id)}/restore`, revision);

/// Moves the item to vault `vaultId`: its item key wrapped for that vault.
export const moveItem = (
	id: string,
	revision: number,
	body: {
		vaultId: string;
		itemKey: string;
		itemKeyVersion: number;
		vaultKeyVersion: number;
	}
) =>
	apiFetch<Revision>(`/api/v1/items/${enc(id)}/move`, {
		method: 'POST',
		ifMatch: revision,
		body,
	});

export const purgeItem = (id: string, revision: number) =>
	remove(`/api/v1/items/${enc(id)}`, revision);

export const itemHistory = (id: string) =>
	apiFetch<HistoryDto[]>(`/api/v1/items/${enc(id)}/history`);

/// One page of the version history of all items of a vault, ordered by id.
export const vaultHistory = (vaultId: string, after?: string) =>
	apiFetch<{ entries: HistoryEntryDto[]; next: string | null }>(
		`/api/v1/vaults/${enc(vaultId)}/history?limit=500` +
			(after ? `&after=${enc(after)}` : '')
	);

/// All or nothing: one request is one transaction on the server.
export const importItems = (vaultId: string, items: ImportItem[]) =>
	apiFetch<{ imported: number }>(
		`/api/v1/vaults/${enc(vaultId)}/items/import`,
		{ method: 'POST', body: { items } }
	);

/// `revision` is the stored one; omit it while the item has no metadata yet.
export const putMeta = (id: string, data: string, revision?: number) =>
	apiFetch<Revision>(`/api/v1/items/${enc(id)}/meta`, {
		method: 'PUT',
		ifMatch: revision,
		body: { data },
	});

/// The folder and org collections of an item (write right). `revision` as
/// `putMeta`.
export const putOrgMeta = (
	id: string,
	body: { data: string; itemKeyVersion: number },
	revision?: number
) =>
	apiFetch<Revision>(`/api/v1/items/${enc(id)}/org-meta`, {
		method: 'PUT',
		ifMatch: revision,
		body,
	});

export const createFolder = (body: {
	id: string;
	parentId: string | null;
	name: string;
}) => apiFetch<Revision>('/api/v1/folders', { method: 'POST', body });

export const updateFolder = (
	id: string,
	revision: number,
	body: { parentId: string | null; name: string }
) =>
	apiFetch<Revision>(`/api/v1/folders/${enc(id)}`, {
		method: 'PUT',
		ifMatch: revision,
		body,
	});

export const deleteFolder = (id: string, revision: number) =>
	remove(`/api/v1/folders/${enc(id)}`, revision);

/// Marks the secrets of an exposed vault as changed (`manage`).
export const clearExposure = (vaultId: string) =>
	apiFetch<void>(`/api/v1/vaults/${enc(vaultId)}/exposure`, {
		method: 'DELETE',
	});
