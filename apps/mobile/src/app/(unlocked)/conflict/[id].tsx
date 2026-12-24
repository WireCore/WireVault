import { Button, IconButton, Text } from '@wirecore/wirelayer-native';
import { useItemsStore } from '@wirevault/client/stores/items';
import { router, useLocalSearchParams } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CardGroup } from '../../../components/ui/CardGroup';
import { ItemTile } from '../../../components/vault/ItemTile';
import { t, useLocale } from '../../../i18n';
import { conflictName } from '../../../lib/editing';
import { useStoreVersion } from '../../../lib/storeBridge';
import { typeText } from '../../../lib/typeText';

const selectConflicts = (s: ReturnType<typeof useItemsStore>) => s.conflicts;

/// M-Konflikt, as the desktop app does it: the client merged the change
/// with the one made elsewhere; for fields changed on both sides this
/// version was kept, the other stays in the item's history. "Verstanden"
/// clears the note; the history shows the other version.
export default function Conflict() {
	const locale = useLocale();
	const { id } = useLocalSearchParams<{ id: string }>();
	const { top, bottom } = useSafeAreaInsets();
	const items = useItemsStore();
	useStoreVersion(items, selectConflicts);
	const entry = items.items.get(id);
	const fields = items.conflicts.get(id) ?? [];
	if (!entry) return null;
	const { fieldLabel, sectionLabel } = typeText(
		entry.item.type,
		entry.vaultId,
		locale
	);
	const names = fields.map((f) =>
		conflictName(entry.item, f, {
			title: t('edit.name'),
			type: t('edit.type'),
			fieldLabel,
			sectionLabel,
		})
	);
	const done = () => {
		items.conflicts.delete(id);
		router.back();
	};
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
					{t('conflict.title')}
				</Text>
			</View>
			<ScrollView
				contentContainerClassName="gap-4 px-4 pt-2"
				testID="conflict"
			>
				<View className="flex-row items-center gap-3.5 px-1">
					<ItemTile entry={entry} large />
					<View className="flex-1 gap-0.5">
						<Text
							role="heading"
							className="font-sans-bold text-2xl tracking-[-0.84px]"
						>
							{entry.item.title}
						</Text>
						<Text variant="muted" className="text-[13px]">
							{t('conflict.elsewhere')}
						</Text>
					</View>
				</View>
				<Text className="px-1 text-[15px] leading-[22px]">
					{t('conflict.text')}
				</Text>
				<CardGroup>
					{names.map((name, i) => (
						<Text
							key={fields[i]}
							className="px-4 py-3.5 font-sans-semibold text-[15px]"
							testID={`conflict-${name}`}
						>
							{name}
						</Text>
					))}
				</CardGroup>
			</ScrollView>
			<View
				className="gap-2 border-t border-line px-4 pt-3"
				style={{ paddingBottom: bottom + 12 }}
			>
				<Button size="lg" block onPress={done} testID="conflict-ok">
					{t('conflict.ok')}
				</Button>
				<Button
					size="lg"
					block
					variant="secondary"
					onPress={() => {
						items.conflicts.delete(id);
						router.replace(`/history/${id}`);
					}}
					testID="conflict-history"
				>
					{t('conflict.history')}
				</Button>
				<Text variant="muted" className="text-center text-[13px]">
					{t('conflict.note')}
				</Text>
			</View>
		</View>
	);
}
