import {
	Alert,
	Button,
	Checkbox,
	Drawer,
	Text,
} from '@wirecore/wirelayer-native';
import { groupsOf } from '@wirevault/client/lib/collectionGroups';
import { onlineOnly } from '@wirevault/client/lib/offlineCache';
import { uuidv7 } from '@wirevault/client/lib/uuid';
import { useDataStore } from '@wirevault/client/stores/data';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { ChevronRight, Plus } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { t } from '../../i18n';
import { canChangeMeta } from '../../lib/itemView';
import { offline } from '../../lib/offline';
import { newScopes, type NodeEdit } from '../../lib/places';
import { useStore } from '../../lib/storeBridge';
import { errorText } from '../edit/FieldEditor';
import { CardGroup } from '../ui/CardGroup';
import { useColor } from '../ui/useColor';
import { NameSheet } from './NameSheet';

const selectOffline = (o: typeof offline) => o.on;

/// The item's row "Collections" and its sheet: a box per collection, by whose
/// they are, and "Neue Collection". Nothing where there is none to show or
/// change (as for an item shared with me). The screen renders it again when
/// the stores change.
export function Collections({
	entry,
	readOnly,
}: {
	entry: DecryptedItem;
	readOnly: boolean;
}) {
	const items = useItemsStore();
	const off = useStore(offline, selectOffline);
	const muted = useColor('text-muted');
	const [open, setOpen] = useState(false);
	const [edit, setEdit] = useState<NodeEdit | null>(null);
	const [error, setError] = useState('');

	const own = canChangeMeta(items, entry, readOnly);
	const groups = groupsOf(entry, { items, data: useDataStore() })
		.map(({ scope, entries, assigned, writable }) => {
			const change = scope.kind === 'user' ? own : writable && !readOnly;
			return {
				id: scope.kind === 'org' ? scope.orgId : 'user',
				name:
					scope.kind === 'org'
						? (useOrgsStore().orgs.find((o) => o.id === scope.orgId)
								?.name ?? '')
						: t('vault.ownCollections'),
				change,
				rows: entries
					.map((c) => ({ ...c, on: assigned.includes(c.value) }))
					.filter((c) => change || c.on),
			};
		})
		.filter((g) => g.rows.length);
	const areas = newScopes(readOnly, entry).map((scope) => ({
		kind: 'collection' as const,
		scope,
	}));
	if (!groups.length && !areas.length) return null;
	const names = groups.flatMap((g) =>
		g.rows.filter((c) => c.on).map((c) => c.label)
	);
	const value = names.join(', ') || t('organize.none');

	async function toggle(id: string, on: boolean) {
		setError('');
		try {
			await items.setCollection(entry.id, id, on).catch(onlineOnly);
		} catch (e) {
			setError(errorText(e));
		}
	}

	return (
		<CardGroup>
			<Pressable
				role="button"
				aria-label={`${t('organize.collections')}: ${value}`}
				onPress={() => {
					setError('');
					setOpen(true);
				}}
				className="min-h-16 flex-row items-center gap-3 py-[9px] pl-4 pr-3.5"
				testID="item-collections"
			>
				<View className="flex-1 gap-0.5">
					<Text variant="muted" className="text-[13px]">
						{t('organize.collections')}
					</Text>
					<Text className="text-base">{value}</Text>
				</View>
				<ChevronRight size={18} color={muted} />
			</Pressable>
			{open && (
				<Drawer
					open
					onOpenChange={setOpen}
					title={t('organize.collections')}
				>
					<View
						className="gap-4 px-3 py-2"
						testID="collections-sheet"
					>
						{off && (
							<Text variant="muted" className="text-[13px]">
								{t('organize.offline')}
							</Text>
						)}
						{!!error && (
							<Alert
								status="danger"
								variant="simple"
								testID="collections-error"
							>
								{error}
							</Alert>
						)}
						{groups.map((group) => (
							<View
								key={group.id}
								role="group"
								aria-label={group.name}
								className="gap-1"
							>
								<Text
									role="heading"
									variant="muted"
									className="text-[13px]"
								>
									{group.name}
								</Text>
								{group.rows.map((c) => (
									<Checkbox
										key={c.value}
										checked={c.on}
										disabled={off || !group.change}
										onCheckedChange={(on) =>
											void toggle(c.value, on)
										}
										className="min-h-12 items-center"
										testID={`assign-${c.label}`}
									>
										{c.label}
									</Checkbox>
								))}
							</View>
						))}
						{areas.length > 0 && (
							<Button
								variant="secondary"
								leadingIcon={Plus}
								disabled={off}
								onPress={() =>
									setEdit({
										mode: 'new',
										area: areas[0],
										id: uuidv7(),
										name: '',
										parentId: null,
									})
								}
								testID="collection-new"
							>
								{t('organize.collectionNew')}
							</Button>
						)}
					</View>
					{/* Made from here, the item goes into it. */}
					<NameSheet
						edit={edit}
						areas={areas}
						onClose={() => setEdit(null)}
						onSaved={(saved) => void toggle(saved.id, true)}
					/>
				</Drawer>
			)}
		</CardGroup>
	);
}
