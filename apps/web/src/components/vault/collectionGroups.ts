import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { pathOptions } from '@wirevault/client/lib/tree';
import { useDataStore } from '@wirevault/client/stores/data';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { canWrite } from './model';

/// The collections an item can show or change: own collections for every
/// item; the org's only for its vaults' items, changed only with write right.
/// Each is named by its path. Unknown ids are not shown. Empty: nothing to
/// assign (no dialog, no menu entry).
export function useCollectionGroups(entry: () => DecryptedItem) {
	const { t } = useI18n();
	const items = useItemsStore();
	const data = useDataStore();
	const orgs = useOrgsStore();
	return computed(() => {
		const e = entry();
		const own = items.metas.get(e.id)?.collections ?? [];
		const list = [
			{
				id: 'user',
				name: t('collections.personal'),
				entries: pathOptions(data.collectionNodes({ kind: 'user' })),
				assigned: own,
				writable: true,
			},
		];
		const org = items.vaults.find((v) => v.id === e.vaultId)?.orgId;
		if (org)
			list.push({
				id: org,
				name: orgs.orgs.find((o) => o.id === org)?.name ?? '',
				entries: pathOptions(
					data.collectionNodes({ kind: 'org', orgId: org })
				),
				assigned: items.orgMetas.get(e.id)?.collections ?? [],
				writable: canWrite(items.vaults, e.vaultId),
			});
		return list.filter((g) =>
			g.entries.some((c) => g.writable || g.assigned.includes(c.value))
		);
	});
}
