import prisma from 'database';
import { folderDto, itemDto, metaDto } from 'utils/dto';
import { listForUser } from './VaultService';

/// Everything the user can see, tombstones included, in the wire shapes.
export async function sync(userId: string) {
	const vaults = await listForUser(userId);
	const vaultIds = vaults.map((v) => v.id);
	const [items, folders, metas] = await Promise.all([
		prisma.item.findMany({ where: { vaultId: { in: vaultIds } } }),
		prisma.folder.findMany({ where: { userId } }),
		prisma.itemUserMeta.findMany({
			where: { userId, item: { vaultId: { in: vaultIds } } },
		}),
	]);
	return {
		vaults,
		items: items.map(itemDto),
		folders: folders.map(folderDto),
		metas: metas.map(metaDto),
	};
}
