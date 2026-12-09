import prisma from 'database';
import { ErrorCodes } from 'utils/ErrorCodes';
import { itemDto } from 'utils/dto';
import { HttpError } from 'utils/http';
import { assertRevision, conflict } from 'utils/revision';
import { requireAccess, type Role } from './VaultService';
import { Prisma } from '../generated/prisma/client';

const HISTORY_MAX = 100;
const notFound = () => new HttpError(404, ErrorCodes.ITEM_NOT_FOUND);

type ItemFields = {
	itemKey: string;
	itemKeyVersion: number;
	vaultKeyVersion: number;
	schemaVersion: number;
	data: string;
};

/// The item for a user who holds `need` on its vault. A missing item, a
/// tombstone and a vault without grant all look the same: 404 IT-NF.
async function load(userId: string, id: string, need: Role) {
	const item = await prisma.item.findUnique({ where: { id } });
	if (!item || item.purgedAt) throw notFound();
	try {
		await requireAccess(userId, item.vaultId, need);
	} catch (error) {
		if (error instanceof HttpError && error.status === 404) {
			throw notFound();
		}
		throw error;
	}
	return item;
}

/// Applies `data` if the item is still at `expected`; the conditional update
/// is what stops a lost update. `inTx` runs in the same transaction.
async function change(
	userId: string,
	id: string,
	expected: number,
	need: Role,
	data: Record<string, unknown>,
	inTx?: (
		tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
		item: Awaited<ReturnType<typeof load>>
	) => Promise<void>
) {
	const item = await load(userId, id, need);
	assertRevision(item.revision, expected, itemDto(item));
	await prisma.$transaction(async (tx) => {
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
		await inTx?.(tx, item);
	});
	return { revision: expected + 1 };
}

export async function create(
	userId: string,
	input: ItemFields & { id: string; vaultId: string }
) {
	await requireAccess(userId, input.vaultId, 'write');
	if (await prisma.item.findUnique({ where: { id: input.id } })) {
		throw new HttpError(409, ErrorCodes.ITEM_EXISTS);
	}
	try {
		return await prisma.item.create({ data: input });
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
	return change(userId, id, revision, 'write', input, async (tx, item) => {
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
		const old = await tx.itemHistory.findMany({
			where: { itemId: id },
			orderBy: { revision: 'desc' },
			skip: HISTORY_MAX,
			select: { id: true },
		});
		if (old.length) {
			await tx.itemHistory.deleteMany({
				where: { id: { in: old.map((h) => h.id) } },
			});
		}
	});
}

export const trash = (userId: string, id: string, revision: number) =>
	change(userId, id, revision, 'write', { deletedAt: new Date() });

export const restore = (userId: string, id: string, revision: number) =>
	change(userId, id, revision, 'write', { deletedAt: null });

/// Only from the trash. Leaves a tombstone: no data, no key, no history.
export async function purge(userId: string, id: string, revision: number) {
	const item = await load(userId, id, 'write');
	if (!item.deletedAt) throw new HttpError(409, ErrorCodes.ITEM_NOT_TRASHED);
	return change(
		userId,
		id,
		revision,
		'write',
		{ data: null, itemKey: null, purgedAt: new Date() },
		async (tx) => {
			await tx.itemHistory.deleteMany({ where: { itemId: id } });
			// Per-user metadata of a purged item is dead weight.
			await tx.itemUserMeta.deleteMany({ where: { itemId: id } });
		}
	);
}

export async function history(userId: string, id: string) {
	await load(userId, id, 'read');
	return prisma.itemHistory.findMany({
		where: { itemId: id },
		orderBy: { revision: 'desc' },
	});
}
