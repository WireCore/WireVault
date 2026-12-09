/// The wire shapes shared by the sync response and the 409 S-CF bodies, one
/// mapper each so both always agree.

export const vaultDto = (
	v: {
		id: string;
		name: string;
		keyVersion: number;
		travelSafe: boolean;
		approvalRequired: boolean;
		revision: number;
	},
	g: { role: string; keyVersion: number; envelope: string }
) => ({
	id: v.id,
	name: v.name,
	keyVersion: v.keyVersion,
	revision: v.revision,
	role: g.role,
	grant: { envelope: g.envelope, keyVersion: g.keyVersion },
	travelSafe: v.travelSafe,
	approvalRequired: v.approvalRequired,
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
