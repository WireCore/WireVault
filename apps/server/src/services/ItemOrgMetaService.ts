import prisma from 'database';
import { ErrorCodes } from 'utils/ErrorCodes';
import { orgMetaDto } from 'utils/dto';
import { HttpError } from 'utils/http';
import { assertRevision } from 'utils/revision';
import { asItemNotFound, notFound } from './ItemService';
import { recheckLocked, requireAccess } from './VaultService';
import { assertWritable, scopeOf } from './WireCloudPlanService';

/// Sets what everyone in the vault shares about an item: its folder and org
/// collections (`write`), sealed with the item key `itemKeyVersion` (409
/// RO-VER unless it is the item's). `expected` is 0 while there is no row
/// yet. An item of a data vault has none: 400 IOM-ORG. The item's revision
/// stays.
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
	if (access.vault.dataFor) {
		throw new HttpError(400, ErrorCodes.ITEM_ORG_META_DATA_VAULT);
	}
	return prisma.$transaction(async (tx) => {
		await asItemNotFound(() => recheckLocked(tx, userId, access, 'write'));
		await assertWritable(tx, scopeOf(access.vault));
		// A private vault has no org lock: the vault row keeps a rotation
		// out, which reads the org metas before it locks the items; the item
		// row a move and a purge. In this order, as a rotation takes them.
		if (!access.orgId) {
			await tx.$queryRaw`SELECT id FROM Vault WHERE id = ${item.vaultId} FOR UPDATE`;
		}
		const [fresh] = await tx.$queryRaw<
			{
				vaultId: string;
				itemKeyVersion: number;
				purgedAt: Date | null;
			}[]
		>`SELECT vaultId, itemKeyVersion, purgedAt FROM Item WHERE id = ${itemId} FOR UPDATE`;
		if (!fresh || fresh.purgedAt || fresh.vaultId !== item.vaultId) {
			throw notFound();
		}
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
