import { EmptyState, Text } from '@wirecore/wirelayer-native';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { fieldsOf, str } from '@wirevault/ui/itemText';
import { Timer } from 'lucide-react-native';
import { memo, useMemo } from 'react';
import { FlatList, View } from 'react-native';
import { TabHeader } from '../../../components/ui/TabHeader';
import { CopyButton } from '../../../components/vault/CopyButton';
import { ItemTile } from '../../../components/vault/ItemTile';
import { t, useLocale } from '../../../i18n';
import { useStoreVersion } from '../../../lib/storeBridge';
import { formatCode, totpRemaining } from '../../../lib/totp';
import { useSeconds, useTotp } from '../../../lib/useTotp';
import { selectLists } from '../../../lib/vaultData';
import { itemSubtitle } from '../../../lib/vaultList';

const secretOf = (e: DecryptedItem) =>
	str(fieldsOf(e.item).find((f) => f.type === 'totp' && str(f)));

/// M-Codes: every item with a TOTP secret, its code and the time left.
export default function CodesTab() {
	useLocale();
	const items = useItemsStore();
	const version = useStoreVersion(items, selectLists);
	const now = useSeconds();
	const list = useMemo(
		() =>
			[...items.items.values()]
				.filter((e) => !e.deletedAt && secretOf(e))
				.sort((a, b) => a.item.title.localeCompare(b.item.title)),
		// `version` tracks the store.
		[version]
	);
	return (
		<View className="flex-1 bg-bg">
			<TabHeader
				title={t('codes.title')}
				subtitle={t('codes.next', {
					seconds: String(totpRemaining(now, 30)),
				})}
			/>
			{list.length ? (
				<FlatList
					data={list}
					keyExtractor={(e) => e.id}
					contentContainerClassName="px-4 pb-5 pt-2"
					renderItem={({ item: e, index: i }) => (
						<View
							className={`overflow-hidden border-x border-line bg-card ${i === 0 ? 'rounded-t-2xl border-t' : ''} ${i === list.length - 1 ? 'rounded-b-2xl border-b' : ''}`}
						>
							{i > 0 && <View className="ml-4 h-px bg-line" />}
							<CodeRow entry={e} />
						</View>
					)}
					testID="codes-list"
				/>
			) : (
				<EmptyState
					className="flex-1 justify-center px-6"
					icon={Timer}
					title={t('codes.emptyTitle')}
					description={t('codes.emptyText')}
					headingLevel={2}
				/>
			)}
		</View>
	);
}

const CodeRow = memo(function CodeRow({ entry }: { entry: DecryptedItem }) {
	const totp = useTotp(secretOf(entry));
	const name = [entry.item.title, itemSubtitle(entry)]
		.filter(Boolean)
		.join(', ');
	return (
		<View
			className="min-h-[76px] flex-row items-center gap-3 py-2.5 pl-3.5 pr-1.5"
			testID={`code-${entry.item.title}`}
		>
			<ItemTile entry={entry} />
			<View className="flex-1 gap-0.5">
				<Text numberOfLines={1} variant="muted" className="text-[13px]">
					{name}
				</Text>
				<Text className="font-mono text-2xl" testID="code-value">
					{totp.invalid ? '––– –––' : formatCode(totp.code)}
				</Text>
				<View aria-hidden className="h-[3px] w-32 rounded-full bg-line">
					<View
						className="h-[3px] rounded-full bg-fg"
						style={{
							width: `${(totp.remaining / totp.period) * 100}%`,
						}}
					/>
				</View>
			</View>
			{!!totp.code && !totp.invalid && (
				<CopyButton
					value={() => totp.code}
					entry={entry}
					label={t('codes.copy', { title: entry.item.title })}
					testID={`copy-code-${entry.item.title}`}
				/>
			)}
		</View>
	);
});
