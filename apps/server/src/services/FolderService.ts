import prisma from 'database';
import { ErrorCodes } from 'utils/ErrorCodes';
import { folderDto as dto, metaDto } from 'utils/dto';
import { HttpError } from 'utils/http';
import { assertRevision, conflict } from 'utils/revision';
import { requireAccess } from './VaultService';
import { Prisma } from '../generated/prisma/client';

const notFound = () => new HttpError(404, ErrorCodes.FOLDER_NOT_FOUND);

type Db = Pick<typeof prisma, 'folder'>;

const own = (userId: string, id: string, db: Db = prisma) =>
	db.folder.findFirst({ where: { id, userId, deletedAt: null } });

/// A parent must be one of the user's own live folders.
async function requireParent(db: Db, userId: string, parentId: string) {
	if (!(await own(userId, parentId, db))) throw notFound();
}

/// Walks up from the new parent; meeting `id` on the way would close a loop.
async function assertNoCycle(
	db: Db,
	userId: string,
	id: string,
	parentId: string
) {
	const seen = new Set<string>();
	let next: string | null = parentId;
	while (next && !seen.has(next)) {
		if (next === id) throw new HttpError(400, ErrorCodes.FOLDER_CYCLE);
		seen.add(next);
		const folder: { parentId: string | null } | null =
			await db.folder.findFirst({ where: { id: next, userId } });
		next = folder?.parentId ?? null;
	}
}

export async function create(
	userId: string,
	input: { id: string; name: string; parentId?: string | null }
) {
	try {
		return await prisma.$transaction(async (tx) => {
			// Same lock as update and remove: the parent must not be deleted
			// between the check and the insert.
			await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`;
			if (input.parentId) await requireParent(tx, userId, input.parentId);
			if (await tx.folder.findUnique({ where: { id: input.id } })) {
				throw new HttpError(409, ErrorCodes.FOLDER_EXISTS);
			}
			return dto(
				await tx.folder.create({
					data: {
						id: input.id,
						userId,
						name: input.name,
						parentId: input.parentId ?? null,
					},
				})
			);
		});
	} catch (error) {
		// A parallel create of the same id won the race.
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === 'P2002'
		) {
			throw new HttpError(409, ErrorCodes.FOLDER_EXISTS);
		}
		throw error;
	}
}

export async function update(
	userId: string,
	id: string,
	revision: number,
	input: { name?: string; parentId?: string | null }
) {
	return prisma.$transaction(async (tx) => {
		// Two moves (A under B, B under A) must not both pass the cycle check
		// on stale reads: the user row serializes a user's folder changes.
		await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`;
		const folder = await own(userId, id, tx);
		if (!folder) throw notFound();
		assertRevision(folder.revision, revision, dto(folder));
		if (input.parentId) {
			await requireParent(tx, userId, input.parentId);
			await assertNoCycle(tx, userId, id, input.parentId);
		}
		const { count } = await tx.folder.updateMany({
			where: { id, userId, revision },
			data: { ...input, revision: { increment: 1 } },
		});
		if (count === 0) {
			const current = await own(userId, id, tx);
			throw current ? conflict(dto(current)) : notFound();
		}
		return { revision: revision + 1 };
	});
}

/// Marks the folder and all its subfolders deleted.
export async function remove(userId: string, id: string, revision: number) {
	await prisma.$transaction(async (tx) => {
		// Lock first, so a concurrent move or create under the subtree is
		// either seen by the walk below or waits for it.
		await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`;
		const folder = await own(userId, id, tx);
		if (!folder) throw notFound();
		assertRevision(folder.revision, revision, dto(folder));
		const { count } = await tx.folder.updateMany({
			where: { id, userId, revision },
			data: { deletedAt: new Date(), revision: { increment: 1 } },
		});
		if (count === 0) {
			const current = await own(userId, id, tx);
			throw current ? conflict(dto(current)) : notFound();
		}
		const ids = [id];
		for (let level = [id]; level.length;) {
			const children = await tx.folder.findMany({
				where: { userId, parentId: { in: level }, deletedAt: null },
				select: { id: true },
			});
			level = children.map((c) => c.id);
			ids.push(...level);
		}
		if (ids.length > 1) {
			await tx.folder.updateMany({
				where: { id: { in: ids.slice(1) }, userId },
				data: { deletedAt: new Date(), revision: { increment: 1 } },
			});
		}
	});
}

async function metaConflict(userId: string, itemId: string) {
	const row = await prisma.itemUserMeta.findUnique({
		where: { userId_itemId: { userId, itemId } },
	});
	return conflict(row && metaDto(row));
}

/// Sets the user's own metadata of an item. `expected` is 0 while there is no
/// row yet.
export async function putMeta(
	userId: string,
	itemId: string,
	expected: number,
	data: string
) {
	const item = await prisma.item.findUnique({ where: { id: itemId } });
	if (!item || item.purgedAt) {
		throw new HttpError(404, ErrorCodes.ITEM_NOT_FOUND);
	}
	try {
		await requireAccess(userId, item.vaultId, 'read');
	} catch (error) {
		if (error instanceof HttpError && error.status === 404) {
			throw new HttpError(404, ErrorCodes.ITEM_NOT_FOUND);
		}
		throw error;
	}
	const row = await prisma.itemUserMeta.findUnique({
		where: { userId_itemId: { userId, itemId } },
	});
	assertRevision(row?.revision ?? 0, expected, row && metaDto(row));
	if (!row) {
		try {
			await prisma.itemUserMeta.create({
				data: { userId, itemId, data },
			});
		} catch (error) {
			// A parallel first put won the race.
			if (
				error instanceof Prisma.PrismaClientKnownRequestError &&
				error.code === 'P2002'
			) {
				throw await metaConflict(userId, itemId);
			}
			throw error;
		}
		return { revision: 1 };
	}
	const { count } = await prisma.itemUserMeta.updateMany({
		where: { userId, itemId, revision: expected },
		data: { data, revision: { increment: 1 } },
	});
	if (count === 0) {
		throw await metaConflict(userId, itemId);
	}
	return { revision: expected + 1 };
}
