import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { groupsOf } from '@wirevault/client/lib/collectionGroups';
import { useDataStore } from '@wirevault/client/stores/data';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';

/// The collections an item can show or change (`groupsOf`), each group with
/// its name. Empty: nothing to assign (no dialog, no menu entry).
export function useCollectionGroups(entry: () => DecryptedItem) {
	const { t } = useI18n();
	const items = useItemsStore();
	const data = useDataStore();
	const orgs = useOrgsStore();
	return computed(() =>
		groupsOf(entry(), { items, data }).map(({ scope, ...group }) => {
			const id = scope.kind === 'org' ? scope.orgId : 'user';
			return {
				...group,
				id,
				name:
					scope.kind === 'org'
						? (orgs.orgs.find((o) => o.id === id)?.name ?? '')
						: t('collections.personal'),
			};
		})
	);
}
