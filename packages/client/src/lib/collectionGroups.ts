import { canWrite } from '../model';
import type { DataScope, useDataStore } from '../stores/data';
import type { DecryptedItem, VaultInfo } from '../stores/items';
import { pathOptions } from './tree';

type Stores = {
	items: {
		vaults: VaultInfo[];
		metas: Map<string, { collections: string[] }>;
		orgMetas: Map<string, { collections: string[] }>;
		shared: Map<string, unknown>;
	};
	data: Pick<ReturnType<typeof useDataStore>, 'collectionNodes'>;
};
export type CollectionChoices = {
	scope: DataScope;
	entries: { value: string; label: string }[];
	assigned: string[];
	writable: boolean;
};

/// The collections an item can show or change: own collections for every
/// item but one shared with me (it has no meta of mine); the org's only for
/// its vaults' items, changed only with write right. Each is named by its
/// path. `assigned` can hold unknown ids. Empty: nothing to assign.
export function groupsOf(
	entry: Pick<DecryptedItem, 'id' | 'vaultId'>,
	{ items, data }: Stores
): CollectionChoices[] {
	if (items.shared.has(entry.id)) return [];
	const group = (
		scope: DataScope,
		metas: Stores['items']['metas'],
		writable: boolean
	) => ({
		scope,
		entries: pathOptions(data.collectionNodes(scope)),
		assigned: metas.get(entry.id)?.collections ?? [],
		writable,
	});
	const list = [group({ kind: 'user' }, items.metas, true)];
	const orgId = items.vaults.find((v) => v.id === entry.vaultId)?.orgId;
	if (orgId)
		list.push(
			group(
				{ kind: 'org', orgId },
				items.orgMetas,
				canWrite(items.vaults, entry.vaultId)
			)
		);
	return list.filter((g) =>
		g.entries.some((c) => g.writable || g.assigned.includes(c.value))
	);
}
