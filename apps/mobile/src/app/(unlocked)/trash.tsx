import {
	Button,
	EmptyState,
	IconButton,
	Text,
	confirm,
} from '@wirecore/wirelayer-native';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { router } from 'expo-router';
import { ChevronLeft, Trash2, Undo2 } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorText } from '../../components/edit/FieldEditor';
import { ItemTile } from '../../components/vault/ItemTile';
import { t, useLocale } from '../../i18n';
import { compat } from '../../lib/compat';
import { canEdit } from '../../lib/editing';
import { formatDay } from '../../lib/itemView';
import { useStore, useStoreVersion } from '../../lib/storeBridge';
import { selectLists } from '../../lib/vaultData';

const selectReadOnly = (c: typeof compat) => c.readOnly;

/// M-Papierkorb: the trashed items, last deleted first, each with
/// "wiederherstellen"; "Leeren" deletes them for good.
export default function Trash() {
	const locale = useLocale();
	const { top, bottom } = useSafeAreaInsets();
	const items = useItemsStore();
	const version = useStoreVersion(items, selectLists);
	const readOnly = useStore(compat, selectReadOnly);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const trashed = useMemo(
		() =>
			[...items.items.values()]
				.filter((e) => e.deletedAt)
				.sort((a, b) => b.deletedAt!.localeCompare(a.deletedAt!)),
		// `version` tracks the store.
		[version]
	);

	async function empty() {
		const yes = await confirm({
			title: t('trash.emptyTitle'),
			description: t('trash.emptyText'),
			confirmLabel: t('trash.empty'),
			cancelLabel: t('edit.cancel'),
			status: 'danger',
		});
		if (!yes) return;
		setBusy(true);
		setError('');
		const { failed, total } = await items.emptyTrash();
		setBusy(false);
		if (failed)
			setError(
				t('trash.partial', {
					failed: String(failed),
					total: String(total),
				})
			);
	}

	async function restore(entry: DecryptedItem) {
		setError('');
		await items.restore(entry.id).catch((e: unknown) => {
			setError(errorText(e));
		});
	}

	return (
		<View className="flex-1 bg-bg">
			<View
				className="flex-row items-center gap-1 pb-1 pl-1 pr-2"
				style={{ paddingTop: top + 6 }}
			>
				<IconButton
					icon={ChevronLeft}
					label={t('item.back')}
					variant="text"
					size="lg"
					onPress={() => router.back()}
				/>
				<Text
					role="heading"
					className="flex-1 font-sans-semibold text-[17px]"
				>
					{t('trash.title')}
				</Text>
				{!readOnly && trashed.length > 0 && (
					<Button
						variant="text"
						color="danger"
						loading={busy}
						onPress={() => void empty()}
						testID="trash-empty"
					>
						{t('trash.empty')}
					</Button>
				)}
			</View>
			{!!error && (
				<Text className="px-5 py-2 text-danger" testID="trash-error">
					{error}
				</Text>
			)}
			{trashed.length ? (
				<FlatList
					data={trashed}
					keyExtractor={(e) => e.id}
					contentContainerClassName="px-4 pt-2"
					contentContainerStyle={{ paddingBottom: bottom + 24 }}
					renderItem={({ item: entry, index }) => (
						<View
							className={`flex-row items-center gap-3 border-x border-line bg-card py-[9px] pl-3.5 pr-1.5 ${index === 0 ? 'rounded-t-2xl border-t' : 'border-t'} ${index === trashed.length - 1 ? 'rounded-b-2xl border-b' : ''}`}
						>
							<ItemTile entry={entry} />
							<View className="flex-1 gap-px">
								<Text
									numberOfLines={1}
									className="font-sans-semibold text-base"
								>
									{entry.item.title}
								</Text>
								<Text variant="muted" className="text-[13px]">
									{t('trash.deletedOn', {
										date: formatDay(
											entry.deletedAt!,
											locale
										),
									})}
								</Text>
							</View>
							{canEdit(items, entry, readOnly) && (
								<IconButton
									icon={Undo2}
									label={t('trash.restore', {
										title: entry.item.title,
									})}
									variant="text"
									size="lg"
									onPress={() => void restore(entry)}
									testID={`restore-${entry.item.title}`}
								/>
							)}
						</View>
					)}
					ListFooterComponent={
						<Text
							variant="muted"
							className="px-1 pt-4 text-[13px] leading-5"
						>
							{t('trash.note')}
						</Text>
					}
					testID="trash-list"
				/>
			) : (
				<EmptyState
					className="flex-1 justify-center px-6"
					icon={Trash2}
					title={t('trash.emptyState')}
					description={t('trash.note')}
					headingLevel={2}
					testID="trash-none"
				/>
			)}
		</View>
	);
}
