import prisma from 'database';
import { isManager } from 'services/OrgService';
import { folderDto, itemDto, metaDto } from 'utils/dto';
import { toBase64 } from 'utils/http';
import { listForUser } from './VaultService';

/// Everything the user can see, tombstones included, in the wire shapes.
export async function sync(userId: string) {
	const vaults = await listForUser(userId);
	const vaultIds = vaults.map((v) => v.id);
	const [items, folders, metas, orgs] = await Promise.all([
		prisma.item.findMany({ where: { vaultId: { in: vaultIds } } }),
		prisma.folder.findMany({ where: { userId } }),
		prisma.itemUserMeta.findMany({
			where: { userId, item: { vaultId: { in: vaultIds } } },
		}),
		listOrgs(userId),
	]);
	return {
		vaults,
		items: items.map(itemDto),
		folders: folders.map(folderDto),
		metas: metas.map(metaDto),
		orgs,
	};
}

/// The user's organisations with what their client needs for the keys: the
/// org key (its private half only for owners and admins who hold it), their
/// own membership key and, for owners and admins, how many key requests wait.
async function listOrgs(userId: string) {
	const members = await prisma.member.findMany({
		where: { userId },
		include: {
			organization: { include: { orgKey: true } },
			membershipKey: true,
			orgKeyGrants: true,
		},
		orderBy: { createdAt: 'asc' },
	});
	return Promise.all(
		members.map(async (m) => {
			const org = m.organization;
			const key = org.orgKey;
			const manager = isManager(m.role);
			const grant =
				manager && key
					? m.orgKeyGrants.find((g) => g.keyId === key.keyId)
					: undefined;
			return {
				id: org.id,
				name: org.name,
				slug: org.slug,
				role: m.role,
				// Without keys there is no row yet; D36 starts on.
				policy: { adminsSeeAllVaults: key?.adminsSeeAllVaults ?? true },
				orgKey: key && {
					keyId: key.keyId,
					publicKey: toBase64(key.publicKey),
					stale: key.stale,
					grant: grant ? { envelope: grant.envelope } : null,
				},
				membership: {
					memberId: m.id,
					key: m.membershipKey && {
						keyId: m.membershipKey.keyId,
						publicKey: toBase64(m.membershipKey.publicKey),
						privateWrap: m.membershipKey.privateWrap,
					},
				},
				pendingKeyRequests: manager
					? await prisma.keyRequest.count({
							where: { orgId: org.id },
						})
					: 0,
			};
		})
	);
}
