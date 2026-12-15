import prisma from 'database';
import { ErrorCodes } from 'utils/ErrorCodes';
import { itemDto } from 'utils/dto';
import { HttpError } from 'utils/http';
import { assertRevision, conflict } from 'utils/revision';
import {
	assertDataWriter,
	recheckLocked,
	requireAccess,
	type Access,
	type Role,
} from './VaultService';
import { assertLimit, assertWritable, scopeOf } from './WireCloudPlanService';
import { Prisma } from '../generated/prisma/client';
import { deleteBlobs, dropAttachments, ownerOf } from './AttachmentService';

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
function assertKeyVersion(version: number, access: Access) {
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

/// The item for a user who holds `need` on its vault, with that access. A
/// missing item, a tombstone and a vault without grant all look the same:
/// 404 IT-NF.
export async function load(userId: string, id: string, need: Role) {
	const item = await prisma.item.findUnique({ where: { id } });
	if (!item || item.purgedAt) throw notFound();
	const access = await asItemNotFound(() =>
		requireAccess(userId, item.vaultId, need)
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
		access: Access
	) => Promise<void>,
	restoring = false
) {
	const { item, access } = await load(userId, id, need);
	assertRevision(item.revision, expected, itemDto(item));
	await prisma.$transaction(async (tx) => {
		const fresh = await asItemNotFound(() =>
			recheckLocked(tx, userId, access, need)
		);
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

export const trash = (userId: string, id: string, revision: number) =>
	change(userId, id, revision, 'write', { deletedAt: new Date() });

export const restore = (userId: string, id: string, revision: number) =>
	change(userId, id, revision, 'write', { deletedAt: null }, undefined, true);

/// Only from the trash. Leaves a tombstone: no data, no key, no history, no
/// attachments (their files go after the commit).
export async function purge(userId: string, id: string, revision: number) {
	const { item } = await load(userId, id, 'write');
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
			// Its org collection assignment too.
			await tx.itemOrgMeta.deleteMany({ where: { itemId: id } });
			// Last: it releases the owner's storage usage.
			blobIds = await dropAttachments(
				tx,
				Prisma.sql`itemId = ${id}`,
				ownerOf(fresh.vault)
			);
		}
	);
	await deleteBlobs(blobIds);
	return result;
}

export async function history(userId: string, id: string) {
	await load(userId, id, 'read');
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
	const access = await requireAccess(userId, vaultId, 'write');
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
	await requireAccess(userId, vaultId, 'read');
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
