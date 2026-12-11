import prisma from 'database';
import { ErrorCodes } from 'utils/ErrorCodes';
import { orgMetaDto } from 'utils/dto';
import { HttpError } from 'utils/http';
import { assertRevision } from 'utils/revision';
import { asItemNotFound, notFound } from './ItemService';
import { recheckLocked, requireAccess } from './VaultService';
import { assertWritable } from './WireCloudPlanService';

/// Sets which org collections an item of an org vault belongs to (`write`),
/// sealed with the item key `itemKeyVersion` (409 RO-VER unless it is the
/// item's). `expected` is 0 while there is no row yet. A private vault or a
/// data vault has none: 400 IOM-ORG. The item's revision stays.
export async function putOrgMeta(
	userId: string,
	itemId: string,
	expected: number,
	input: { data: string; itemKeyVersion: number }
) {
	const item = await prisma.item.findUnique({ where: { id: itemId } });
	if (!item || item.purgedAt) throw notFound();
	const access = await asItemNotFound(() =>
		requireAccess(userId, item.vaultId, 'write')
	);
	if (!access.orgId || access.vault.dataFor) {
		throw new HttpError(400, ErrorCodes.ITEM_ORG_META_NOT_ORG);
	}
	// Under the org lock, which a rotation holds too: the item key version
	// checked here is still the item's when the row is written.
	return prisma.$transaction(async (tx) => {
		await asItemNotFound(() => recheckLocked(tx, userId, access, 'write'));
		await assertWritable(tx, { orgId: access.orgId! });
		const fresh = await tx.item.findUnique({ where: { id: itemId } });
		if (!fresh || fresh.purgedAt) throw notFound();
		if (fresh.itemKeyVersion !== input.itemKeyVersion) {
			throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
		}
		const row = await tx.itemOrgMeta.findUnique({ where: { itemId } });
		assertRevision(row?.revision ?? 0, expected, row && orgMetaDto(row));
		if (row) {
			await tx.itemOrgMeta.update({
				where: { itemId },
				data: { ...input, revision: expected + 1 },
			});
		} else {
			await tx.itemOrgMeta.create({ data: { itemId, ...input } });
		}
		return { revision: expected + 1 };
	});
}
