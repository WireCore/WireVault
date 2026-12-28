import prisma from 'database';
import { ErrorCodes } from 'utils/ErrorCodes';
import { itemDto } from 'utils/dto';
import { HttpError } from 'utils/http';
import { assertRevision, conflict } from 'utils/revision';
import { authRequest, record } from './AuditService';
import { isManager } from './OrgService';
import {
	assertDataWriter,
	assertNotDataVault,
	lockOrg,
	recheckLocked,
	requireAccess,
	type Access,
	type Role,
} from './VaultService';
import {
	assertLimit,
	assertWritable,
	notExpired,
	scopeOf,
} from './WireCloudPlanService';
import { Prisma } from '../generated/prisma/client';
import {
	deleteBlobs,
	dropAttachments,
	moveAttachmentUsage,
	ownerOf,
	retried,
} from './AttachmentService';

const HISTORY_MAX = 100;
/// Data plus history of one item, in bytes (base64 text): any item fits alone
/// in a 4 MiB rotation batch, also with 100 attachments of at most 2048
/// characters of metadata each (about 3.7 MiB counted, under 3.9 MB as
/// JSON).
const ITEM_BYTES_MAX = 3_670_016;
export const notFound = () => new HttpError(404, ErrorCodes.ITEM_NOT_FOUND);

type ItemFields = {
	itemKey: string;
	itemKeyVersion: number;
	vaultKeyVersion: number;
	schemaVersion: number;
	data: string;
};

type Tx = Prisma.TransactionClient;

/// New content goes under the vault's current key (during a rotation the new
/// one): 409 RO-VER for any other version.
function assertKeyVersion(version: number, access: Pick<Access, 'vault'>) {
	if (version !== access.vault.keyVersion) {
		throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
	}
}

/// A vault without grant looks like a missing item: 404 IT-NF.
export async function asItemNotFound<T>(run: () => Promise<T>) {
	try {
		return await run();
	} catch (error) {
		if (error instanceof HttpError && error.status === 404) {
			throw notFound();
		}
		throw error;
	}
}

/// How the caller reaches an item: through its vault (an `Access`), or
/// through an item grant (`via: 'item'`), which reaches this item only.
export type ItemAccess = Pick<Access, 'role' | 'orgId' | 'vault'> & {
	via: Access['via'] | 'item';
};

// A Map, so that a role string from the database never hits the prototype.
const RANK = new Map([
	['read', 1],
	['write', 2],
	['manage', 3],
]);
const rank = (role: string) => RANK.get(role) ?? 0;

/// Of `others`, the users who share an organisation with `userId` where
/// both memberships are active: not dormant, not past WireCloud's read-only
/// time. The shared-org test of item grants to account keys.
export async function sharingOrg(client: Tx, userId: string, others: string[]) {
	const active = (): Prisma.MemberWhereInput => ({
		dormantAt: null,
		...notExpired(),
	});
	if (!others.length) return new Set<string>();
	const mine = await client.member.findMany({
		where: { userId, ...active() },
		select: { organizationId: true },
	});
	if (!mine.length) return new Set<string>();
	const theirs = await client.member.findMany({
		where: {
			userId: { in: others },
			organizationId: { in: mine.map((m) => m.organizationId) },
			...active(),
		},
		select: { userId: true },
	});
	return new Set(theirs.map((m) => m.userId));
}

/// The item grants that reach `userId` (only of item `itemId`, if given):
/// their own `user` grant on an item of a private vault whose owner shares
/// an organisation with them, a grant to one of their memberships (`member`)
/// or to a team they are in (`team`), both of the item vault's organisation.
/// Dormant memberships and teams count as absent, a service account gets
/// none. Only grants of the item's current key, on live items outside data
/// vaults (a trashed item is not shared while it is in the trash).
export async function grantsFor(
	userId: string,
	client: Tx = prisma,
	itemId?: string
) {
	const user = await client.user.findUnique({
		where: { id: userId },
		select: { serviceOrgId: true },
	});
	if (!user || user.serviceOrgId) return [];
	const members = await client.member.findMany({
		where: { userId, dormantAt: null, ...notExpired() },
		select: { id: true, organizationId: true },
	});
	const orgIds = members.map((m) => m.organizationId);
	const teams = orgIds.length
		? await client.team.findMany({
				where: {
					organizationId: { in: orgIds },
					dormantAt: null,
					members: { some: { userId } },
				},
				select: { id: true, organizationId: true },
			})
		: [];
	const grants = await client.itemGrant.findMany({
		where: {
			...(itemId && { itemId }),
			OR: [
				{ granteeType: 'user', granteeId: userId },
				{
					granteeType: 'member',
					granteeId: { in: members.map((m) => m.id) },
				},
				{
					granteeType: 'team',
					granteeId: { in: teams.map((t) => t.id) },
				},
			],
		},
		include: {
			item: { include: { vault: { omit: { folders: true } } } },
		},
		orderBy: { createdAt: 'asc' },
	});
	// The organisation a member or team grant must belong to.
	const orgOf = new Map([
		...members.map((m) => [m.id, m.organizationId] as const),
		...teams.map((t) => [t.id, t.organizationId] as const),
	]);
	const owners = grants
		.filter((g) => g.granteeType === 'user')
		.map((g) => g.item.vault.ownerUserId ?? '');
	const sharing = await sharingOrg(client, userId, owners);
	return grants.filter(
		({ item, ...g }) =>
			g.keyVersion === item.itemKeyVersion &&
			!item.deletedAt &&
			!item.purgedAt &&
			!item.vault.dataFor &&
			(g.granteeType === 'user'
				? item.vault.ownerOrgId === null &&
					sharing.has(item.vault.ownerUserId ?? '')
				: item.vault.ownerOrgId === orgOf.get(g.granteeId))
	);
}

/// `need` on the item: through its vault or, unless `vaultOnly`, through an
/// item grant (the best role of the grants that reach the caller). Without
/// either 404 IT-NF; a role too weak 403 A-NATR.
export async function itemAccess(
	userId: string,
	item: { id: string; vaultId: string },
	need: Role,
	client: Tx = prisma,
	vaultOnly = false
): Promise<ItemAccess> {
	try {
		return await requireAccess(userId, item.vaultId, need, client);
	} catch (error) {
		if (vaultOnly || !(error instanceof HttpError)) throw error;
		if (error.status !== 404 && error.status !== 403) throw error;
		const grants = await grantsFor(userId, client, item.id);
		if (!grants.length) throw error.status === 404 ? notFound() : error;
		const best = grants.reduce((a, b) =>
			rank(b.role) > rank(a.role) ? b : a
		);
		if (rank(best.role) < rank(need)) {
			throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
		}
		const { vault } = best.item;
		return { role: best.role, via: 'item', orgId: vault.ownerOrgId, vault };
	}
}

/// In a write's transaction: `need` checked again, so that a caller revoked
/// while this request waited is refused. An org vault under the org lock, an
/// item grant of a private vault under the item row (a revoke takes it
/// first, too).
export async function recheckItem(
	tx: Tx,
	userId: string,
	itemId: string,
	access: ItemAccess,
	need: Role
): Promise<ItemAccess> {
	if (access.via !== 'item') {
		return asItemNotFound(() =>
			recheckLocked(tx, userId, access as Access, need)
		);
	}
	if (access.orgId) await lockOrg(tx, access.orgId);
	else
		await tx.$queryRaw`SELECT id FROM Item WHERE id = ${itemId} FOR UPDATE`;
	return asItemNotFound(() =>
		itemAccess(userId, { id: itemId, vaultId: access.vault.id }, need, tx)
	);
}

/// The item for a user who holds `need` on it: through its vault or an item
/// grant (with `vaultOnly` only the vault: trash, restore and purge). A
/// missing item, a tombstone and a vault without grant all look the same:
/// 404 IT-NF.
export async function load(
	userId: string,
	id: string,
	need: Role,
	vaultOnly = false
) {
	const item = await prisma.item.findUnique({ where: { id } });
	if (!item || item.purgedAt) throw notFound();
	const access = await asItemNotFound(() =>
		itemAccess(userId, item, need, prisma, vaultOnly)
	);
	return { item, access };
}

/// Applies `data` if the item is still at `expected`; the conditional update
/// is what stops a lost update. `inTx` runs in the same transaction.
/// `restoring`: a trashed item counts against the items limit again.
async function change(
	userId: string,
	id: string,
	expected: number,
	need: Role,
	data: Record<string, unknown>,
	inTx?: (
		tx: Tx,
		item: Awaited<ReturnType<typeof load>>['item'],
		access: ItemAccess
	) => Promise<void>,
	restoring = false,
	vaultOnly = false
) {
	const { item, access } = await load(userId, id, need, vaultOnly);
	assertRevision(item.revision, expected, itemDto(item));
	await prisma.$transaction(async (tx) => {
		const fresh = await recheckItem(tx, userId, id, access, need);
		await assertDataWriter(userId, fresh, tx);
		const scope = scopeOf(fresh.vault);
		await assertWritable(tx, scope);
		if (restoring && item.deletedAt && !fresh.vault.dataFor) {
			await assertLimit(tx, scope, 'items', 1);
		}
		const { count } = await tx.item.updateMany({
			where: { id, revision: expected },
			data: { ...data, revision: { increment: 1 } },
		});
		if (count === 0) {
			const current = await tx.item.findUnique({ where: { id } });
			throw current && !current.purgedAt
				? conflict(itemDto(current))
				: notFound();
		}
		await inTx?.(tx, item, fresh);
	});
	return { revision: expected + 1 };
}

export async function create(
	userId: string,
	input: ItemFields & { id: string; vaultId: string }
) {
	const access = await requireAccess(userId, input.vaultId, 'write');
	if (await prisma.item.findUnique({ where: { id: input.id } })) {
		throw new HttpError(409, ErrorCodes.ITEM_EXISTS);
	}
	try {
		return await prisma.$transaction(async (tx) => {
			const fresh = await recheckLocked(tx, userId, access, 'write');
			await assertDataWriter(userId, fresh, tx);
			assertKeyVersion(input.vaultKeyVersion, fresh);
			const scope = scopeOf(fresh.vault);
			await assertWritable(tx, scope);
			if (!fresh.vault.dataFor) await assertLimit(tx, scope, 'items', 1);
			return tx.item.create({ data: input });
		});
	} catch (error) {
		// A parallel create of the same id won the race.
		if (error instanceof Prisma.PrismaClientKnownRequestError) {
			if (error.code === 'P2002') {
				throw new HttpError(409, ErrorCodes.ITEM_EXISTS);
			}
			// The vault was removed after the access check.
			if (error.code === 'P2003') {
				throw new HttpError(404, ErrorCodes.VAULT_NOT_FOUND);
			}
		}
		throw error;
	}
}

export async function update(
	userId: string,
	id: string,
	revision: number,
	input: Partial<ItemFields>
) {
	const data = { ...input, editedAt: new Date() };
	return change(
		userId,
		id,
		revision,
		'write',
		data,
		async (tx, item, fresh) => {
			// An item not rotated yet is rotated first (rotation/items).
			assertKeyVersion(item.vaultKeyVersion, fresh);
			assertKeyVersion(
				input.vaultKeyVersion ?? item.vaultKeyVersion,
				fresh
			);
			// Item keys change only through a rotation, which re-seals the
			// history along with them.
			if (
				(input.itemKey ?? item.itemKey) !== item.itemKey ||
				(input.itemKeyVersion ?? item.itemKeyVersion) !==
					item.itemKeyVersion
			) {
				throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
			}
			if (input.data === undefined || item.data === null) return;
			// The AAD does not bind the ciphertext to a revision, so the old
			// blob can be copied as it is.
			await tx.itemHistory.create({
				data: {
					itemId: id,
					revision: item.revision,
					itemKeyVersion: item.itemKeyVersion,
					schemaVersion: item.schemaVersion,
					data: item.data,
				},
			});
			// Newest first: at most HISTORY_MAX versions and, with the new
			// data, ITEM_BYTES_MAX; the oldest go.
			const rows = await tx.$queryRaw<{ id: string; size: bigint }[]>`
				SELECT id, LENGTH(data) AS size FROM ItemHistory
				WHERE itemId = ${id} ORDER BY revision DESC`;
			let bytes = input.data.length;
			const old = rows.filter(
				(h, i) =>
					(bytes += Number(h.size)) > ITEM_BYTES_MAX ||
					i >= HISTORY_MAX
			);
			if (old.length) {
				await tx.itemHistory.deleteMany({
					where: { id: { in: old.map((h) => h.id) } },
				});
			}
		}
	);
}

// Trash, restore and purge only through the vault, never an item grant.
export const trash = (userId: string, id: string, revision: number) =>
	change(
		userId,
		id,
		revision,
		'write',
		{ deletedAt: new Date() },
		undefined,
		false,
		true
	);

export const restore = (userId: string, id: string, revision: number) =>
	change(
		userId,
		id,
		revision,
		'write',
		{ deletedAt: null },
		undefined,
		true,
		true
	);

/// Only from the trash. Leaves a tombstone: no data, no key, no history, no
/// attachments (their files go after the commit), no item grants.
export async function purge(userId: string, id: string, revision: number) {
	const { item } = await load(userId, id, 'write', true);
	if (!item.deletedAt) throw new HttpError(409, ErrorCodes.ITEM_NOT_TRASHED);
	let blobIds: string[] = [];
	const result = await change(
		userId,
		id,
		revision,
		'write',
		{ data: null, itemKey: null, purgedAt: new Date() },
		async (tx, _item, fresh) => {
			await tx.itemHistory.deleteMany({ where: { itemId: id } });
			// Per-user metadata of a purged item is dead weight.
			await tx.itemUserMeta.deleteMany({ where: { itemId: id } });
			// Its folder and org collections too.
			await tx.itemOrgMeta.deleteMany({ where: { itemId: id } });
			await tx.itemGrant.deleteMany({ where: { itemId: id } });
			// Last: it releases the owner's storage usage.
			blobIds = await dropAttachments(
				tx,
				Prisma.sql`itemId = ${id}`,
				ownerOf(fresh.vault)
			);
		},
		false,
		true
	);
	await deleteBlobs(blobIds);
	return result;
}

/// Moves the item to vault `vaultId` (docs/CLIENT.md "Moving an item"):
/// `write` on both vaults through vault grants (never an item grant or
/// emergency access), no data vault on either side (403 DV-OP). Only the
/// item key is wrapped anew for the target vault (`itemKey`, under its
/// current key `vaultKeyVersion`); data, history and attachments stay under
/// the unchanged item key. Out of an org vault into a vault outside that
/// org only as the export policy allows (403 IT-EXP); a trashed item not at
/// all (409 IT-DEL). When the owner of the
/// storage changes, the attachments' usage moves along and the item grants
/// go, and its folder and org collections (`ItemOrgMeta`). The item key is
/// marked stale (a manager's client rotates it), except between private
/// vaults of one owner.
export async function move(
	userId: string,
	id: string,
	revision: number,
	input: {
		vaultId: string;
		itemKey: string;
		itemKeyVersion: number;
		vaultKeyVersion: number;
	},
	quota: number
) {
	const { item, access } = await load(userId, id, 'write', true);
	if (input.vaultId === item.vaultId) {
		throw new HttpError(400, ErrorCodes.INVALID_PAYLOAD, 'same vault');
	}
	// Restored first: the trash stays with its vault.
	if (item.deletedAt) throw new HttpError(409, ErrorCodes.ITEM_TRASHED);
	const target = await requireAccess(userId, input.vaultId, 'write');
	for (const a of [access as Access, target]) {
		assertNotDataVault(a.vault);
		// Emergency grants are `read`; refused here whatever they say.
		if (a.grant.emergencyContactId) {
			throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
		}
	}
	assertRevision(item.revision, revision, itemDto(item));
	if (input.itemKeyVersion !== item.itemKeyVersion) {
		throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
	}
	const request = authRequest.getStore();
	await retried(() =>
		prisma.$transaction(async (tx) => {
			// Both org locks, in a fixed order, then both rights again.
			const orgs = [
				...new Set(
					[access.orgId, target.orgId].flatMap((o) => o ?? [])
				),
			].sort();
			for (const org of orgs) await lockOrg(tx, org);
			const from = await asItemNotFound(() =>
				requireAccess(userId, item.vaultId, 'write', tx)
			);
			const to = await requireAccess(userId, input.vaultId, 'write', tx);
			assertKeyVersion(input.vaultKeyVersion, to);
			if (from.orgId && from.orgId !== to.orgId) {
				await assertMayExport(tx, userId, from.orgId);
			}
			const [source, dest] = [scopeOf(from.vault), scopeOf(to.vault)];
			await assertWritable(tx, source);
			await assertWritable(tx, dest);
			if (JSON.stringify(source) !== JSON.stringify(dest)) {
				await assertLimit(tx, dest, 'items', 1);
			}
			const { count } = await tx.item.updateMany({
				where: { id, revision },
				data: {
					vaultId: input.vaultId,
					itemKey: input.itemKey,
					vaultKeyVersion: input.vaultKeyVersion,
					revision: { increment: 1 },
				},
			});
			if (count === 0) {
				const current = await tx.item.findUnique({ where: { id } });
				throw current && !current.purgedAt
					? conflict(itemDto(current))
					: notFound();
			}
			const [owner, newOwner] = [ownerOf(from.vault), ownerOf(to.vault)];
			const sameOwner =
				owner.type === newOwner.type && owner.id === newOwner.id;
			if (!sameOwner) {
				await moveAttachmentUsage(tx, id, owner, newOwner, quota);
				await tx.itemGrant.deleteMany({ where: { itemId: id } });
				await tx.itemOrgMeta.deleteMany({ where: { itemId: id } });
			}
			// The source vault's readers hold the item key: a new one, as
			// when a reader leaves a vault. Not between the own private
			// vaults: the only other readers there are the owner's emergency
			// `view` contacts, chosen by the owner, whose grant stays on the
			// source vault (accepted, no new key for that).
			if (!sameOwner || owner.type === 'org') {
				await tx.item.update({
					where: { id },
					data: { keyStale: true },
				});
			}
			for (const orgId of orgs) {
				await record(tx, {
					orgId,
					actorUserId: userId,
					action: 'item.move',
					targetType: 'item',
					targetId: id,
					data: { itemId: id, from: item.vaultId, to: input.vaultId },
					request,
				});
			}
		})
	);
	return { revision: revision + 1 };
}

/// Moving an item out of org `orgId` follows its export policy: members
/// only while `exportAllowed`, owners and admins always (403 IT-EXP).
async function assertMayExport(tx: Tx, userId: string, orgId: string) {
	const key = await tx.orgKey.findUnique({ where: { orgId } });
	const member = await tx.member.findFirst({
		where: { userId, organizationId: orgId },
	});
	if (key?.exportAllowed === false && !(member && isManager(member.role))) {
		throw new HttpError(403, ErrorCodes.ITEM_EXPORT_BLOCKED);
	}
}

export async function history(userId: string, id: string) {
	// Through the vault only: an item grant shares the current version, not
	// the values it replaced; neither does an emergency `view` grant.
	const { access } = await load(userId, id, 'read', true);
	// `vaultOnly`: always a vault path.
	if ((access as Access).grant.emergencyContactId) throw notFound();
	return prisma.itemHistory.findMany({
		where: { itemId: id },
		orderBy: { revision: 'desc' },
	});
}

const ROW_CHARS = 1_000_000;

/// Slices rows so one INSERT stays well below MariaDB's max_allowed_packet.
function* batches<T extends { data: string }>(rows: T[]) {
	let batch: T[] = [];
	let size = 0;
	for (const row of rows) {
		if (batch.length && size + row.data.length > ROW_CHARS) {
			yield batch;
			batch = [];
			size = 0;
		}
		batch.push(row);
		size += row.data.length;
	}
	if (batch.length) yield batch;
}

type ImportEntry = ItemFields & {
	id: string;
	trashed?: boolean;
	meta?: string;
	orgMeta?: { data: string; itemKeyVersion: number };
	history?: { data: string; schemaVersion: number; itemKeyVersion: number }[];
};

/// All or nothing: the whole batch is one transaction. The history becomes
/// revisions 1..n, the item n + 1.
export async function importItems(
	userId: string,
	vaultId: string,
	entries: ImportEntry[]
) {
	const tooLarge = entries.some(
		(e) =>
			e.data.length +
				(e.history ?? []).reduce((n, h) => n + h.data.length, 0) >
			ITEM_BYTES_MAX
	);
	if (tooLarge) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			'item with history over 3.5 MiB'
		);
	}
	if (
		entries.some(
			(e) => e.orgMeta && e.orgMeta.itemKeyVersion !== e.itemKeyVersion
		)
	) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			'orgMeta under another item key'
		);
	}
	const access = await requireAccess(userId, vaultId, 'write');
	if (access.vault.dataFor && entries.some((e) => e.orgMeta)) {
		throw new HttpError(400, ErrorCodes.ITEM_ORG_META_DATA_VAULT);
	}
	const now = new Date();
	try {
		await prisma.$transaction(
			async (tx) => {
				const fresh = await recheckLocked(tx, userId, access, 'write');
				await assertDataWriter(userId, fresh, tx);
				for (const e of entries)
					assertKeyVersion(e.vaultKeyVersion, fresh);
				// The whole batch or nothing; trashed entries do not count.
				const scope = scopeOf(fresh.vault);
				await assertWritable(tx, scope);
				if (!fresh.vault.dataFor) {
					await assertLimit(
						tx,
						scope,
						'items',
						entries.filter((e) => !e.trashed).length
					);
				}
				const ids = entries.map((e) => e.id);
				if (await tx.item.count({ where: { id: { in: ids } } })) {
					throw new HttpError(409, ErrorCodes.ITEM_EXISTS);
				}
				const rows = entries.map((e) => ({
					id: e.id,
					vaultId,
					itemKey: e.itemKey,
					itemKeyVersion: e.itemKeyVersion,
					vaultKeyVersion: e.vaultKeyVersion,
					schemaVersion: e.schemaVersion,
					data: e.data,
					revision: (e.history?.length ?? 0) + 1,
					deletedAt: e.trashed ? now : null,
				}));
				for (const batch of batches(rows)) {
					await tx.item.createMany({ data: batch });
				}
				const history = entries.flatMap((e) =>
					(e.history ?? []).map((h, i) => ({
						itemId: e.id,
						revision: i + 1,
						...h,
					}))
				);
				for (const batch of batches(history)) {
					await tx.itemHistory.createMany({ data: batch });
				}
				const metas = entries.flatMap((e) =>
					e.meta ? [{ userId, itemId: e.id, data: e.meta }] : []
				);
				for (const batch of batches(metas)) {
					await tx.itemUserMeta.createMany({ data: batch });
				}
				const orgMetas = entries.flatMap((e) =>
					e.orgMeta ? [{ itemId: e.id, ...e.orgMeta }] : []
				);
				for (const batch of batches(orgMetas)) {
					await tx.itemOrgMeta.createMany({ data: batch });
				}
			},
			{ timeout: 60_000 }
		);
	} catch (error) {
		if (error instanceof Prisma.PrismaClientKnownRequestError) {
			// The same id twice in one batch, or a parallel import won.
			if (error.code === 'P2002') {
				throw new HttpError(409, ErrorCodes.ITEM_EXISTS);
			}
			// The vault was removed after the access check.
			if (error.code === 'P2003') {
				throw new HttpError(404, ErrorCodes.VAULT_NOT_FOUND);
			}
		}
		throw error;
	}
}

/// One page of the history of the vault's live items, ordered by id (stable,
/// not chronological: clients group by item and sort by revision).
export async function exportHistory(
	userId: string,
	vaultId: string,
	after: string | undefined,
	limit: number
) {
	const access = await requireAccess(userId, vaultId, 'read');
	// Emergency `view` access reads the current versions only.
	if (access.grant.emergencyContactId) {
		throw new HttpError(404, ErrorCodes.VAULT_NOT_FOUND);
	}
	const rows = await prisma.itemHistory.findMany({
		where: {
			item: { vaultId, purgedAt: null },
			...(after ? { id: { gt: after } } : {}),
		},
		orderBy: { id: 'asc' },
		take: limit + 1,
	});
	const entries = rows.slice(0, limit).map((h) => ({
		id: h.id,
		itemId: h.itemId,
		revision: h.revision,
		itemKeyVersion: h.itemKeyVersion,
		schemaVersion: h.schemaVersion,
		data: h.data,
		createdAt: h.createdAt,
	}));
	return {
		entries,
		next: rows.length > limit ? entries[limit - 1].id : null,
	};
}
