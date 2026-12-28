/// The wire shapes shared by the sync response and the 409 S-CF bodies, one
/// mapper each so both always agree.

export const vaultDto = (
	v: {
		id: string;
		name: string;
		icon: string | null;
		folders: string | null;
		foldersRevision: number;
		keyVersion: number;
		travelSafe: boolean;
		approvalRequired: boolean;
		revision: number;
		ownerOrgId: string | null;
		keyStale: boolean;
		exposedAt: Date | null;
		rotatingTo: number | null;
		rotationBy: string | null;
		rotationHeartbeatAt: Date | null;
		rotationLink: string | null;
		dataFor: string | null;
	},
	/// The caller's path to the vault: its role, the grant it came with and,
	/// while a rotation runs, the grant of the same path to the old version.
	a: {
		role: string;
		via: 'user' | 'member' | 'team' | 'org';
		grant: { keyVersion: number; envelope: string; granteeId: string };
		fromGrant?: { keyVersion: number; envelope: string } | null;
		/// Another account's private vault through granted emergency access.
		emergency?: { contactId: string; ownerName: string } | null;
	}
) => ({
	id: v.id,
	name: v.name,
	icon: v.icon,
	// The sealed folder tree; 0 while there never was one.
	folders: v.folders,
	foldersRevision: v.foldersRevision,
	keyVersion: v.keyVersion,
	revision: v.revision,
	role: a.role,
	grant: { envelope: a.grant.envelope, keyVersion: a.grant.keyVersion },
	travelSafe: v.travelSafe,
	approvalRequired: v.approvalRequired,
	orgId: v.ownerOrgId,
	// `emergency`: another account's private vault (read only), never one of
	// the caller's own; `grant` opens with the emergency AAD of the contact.
	via: a.emergency ? 'emergency' : a.via,
	// The team whose key opens `grant`, for `via: 'team'`.
	teamId: a.via === 'team' ? a.grant.granteeId : null,
	emergency: a.emergency ?? null,
	keyStale: v.keyStale,
	exposedAt: v.exposedAt,
	// A hidden data vault (templates, collections).
	data: Boolean(v.dataFor),
	// Items not rotated yet open with the old version's key (`fromGrant`).
	rotating:
		v.rotatingTo === null
			? null
			: {
					by: v.rotationBy,
					heartbeatAt: v.rotationHeartbeatAt,
					// The new vault key sealed under the old one.
					link: v.rotationLink,
					fromGrant: a.fromGrant
						? {
								envelope: a.fromGrant.envelope,
								keyVersion: a.fromGrant.keyVersion,
							}
						: null,
				},
});

export const itemDto = (i: {
	id: string;
	vaultId: string;
	itemKey: string | null;
	itemKeyVersion: number;
	vaultKeyVersion: number;
	schemaVersion: number;
	data: string | null;
	revision: number;
	deletedAt: Date | null;
	purgedAt: Date | null;
	updatedAt: Date;
	editedAt: Date;
	keyStale: boolean;
}) => ({
	id: i.id,
	vaultId: i.vaultId,
	itemKey: i.itemKey,
	itemKeyVersion: i.itemKeyVersion,
	vaultKeyVersion: i.vaultKeyVersion,
	schemaVersion: i.schemaVersion,
	data: i.data,
	revision: i.revision,
	deletedAt: i.deletedAt,
	purgedAt: i.purgedAt,
	updatedAt: i.updatedAt,
	editedAt: i.editedAt,
	// An item grant was revoked: its item key should be rotated.
	keyStale: i.keyStale,
});

/// An attachment record; the file itself comes from its own route.
export const attachmentDto = (a: {
	id: string;
	size: number;
	meta: string;
	itemKeyVersion: number;
	createdAt: Date;
}) => ({
	id: a.id,
	size: a.size,
	meta: a.meta,
	itemKeyVersion: a.itemKeyVersion,
	createdAt: a.createdAt,
});

export const folderDto = (f: {
	id: string;
	parentId: string | null;
	name: string;
	revision: number;
	deletedAt: Date | null;
}) => ({
	id: f.id,
	parentId: f.parentId,
	name: f.name,
	revision: f.revision,
	deletedAt: f.deletedAt,
});

export const metaDto = (m: {
	itemId: string;
	data: string;
	revision: number;
}) => ({ itemId: m.itemId, data: m.data, revision: m.revision });

export const orgMetaDto = (m: {
	itemId: string;
	data: string;
	itemKeyVersion: number;
	revision: number;
}) => ({
	itemId: m.itemId,
	data: m.data,
	itemKeyVersion: m.itemKeyVersion,
	revision: m.revision,
});
