import { Text } from '@wirecore/wirelayer-native';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import { router } from 'expo-router';
import { ShieldAlert, Users } from 'lucide-react-native';
import { memo, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { t } from '../../i18n';
import { useColor } from '../ui/useColor';
import { ItemTile } from './ItemTile';

/// A row of M-Tresor and M-Suche: tile, title, the line below, marks for a
/// leaked or shared item; `trailing` beside it (M-Suche's copy button).
export const ItemRow = memo(function ItemRow({
	entry,
	subtitle,
	leaked,
	shared,
	trailing,
}: {
	entry: DecryptedItem;
	subtitle: string;
	leaked?: boolean;
	shared?: boolean;
	trailing?: ReactNode;
}) {
	const danger = useColor('text-danger');
	const muted = useColor('text-muted');
	return (
		<View className="flex-row items-center pr-1.5">
			<Pressable
				role="button"
				onPress={() => router.push(`/item/${entry.id}`)}
				className="min-h-[62px] flex-1 flex-row items-center gap-3 py-[9px] pl-3.5 pr-2"
				testID={`item-${entry.item.title}`}
			>
				<ItemTile entry={entry} />
				<View className="flex-1 gap-px">
					<Text
						numberOfLines={1}
						className="font-sans-semibold text-base"
					>
						{entry.item.title}
					</Text>
					{!!subtitle && (
						<Text
							numberOfLines={1}
							variant="muted"
							className="text-[13px]"
						>
							{subtitle}
						</Text>
					)}
				</View>
				{leaked && (
					<View role="img" aria-label={t('vault.leaked')}>
						<ShieldAlert size={17} color={danger} />
					</View>
				)}
				{shared && (
					<View role="img" aria-label={t('vault.sharedMark')}>
						<Users size={17} color={muted} />
					</View>
				)}
			</Pressable>
			{trailing}
		</View>
	);
});
