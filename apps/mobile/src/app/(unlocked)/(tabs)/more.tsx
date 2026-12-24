import { Text } from '@wirecore/wirelayer-native';
import { router } from 'expo-router';
import {
	ChevronRight,
	Lock,
	Settings,
	Trash2,
	type LucideIcon,
} from 'lucide-react-native';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useResolveClassNames } from 'uniwind';
import { t, useLocale } from '../../../i18n';
import { lockVault } from '../../../lib/locking';

/// M-Mehr's "Papierkorb", "Einstellungen" and "Jetzt sperren"; the rest of
/// the board comes with its features.
export default function More() {
	useLocale();
	const { top } = useSafeAreaInsets();
	return (
		<View
			className="flex-1 gap-4 bg-bg px-4"
			style={{ paddingTop: top + 16 }}
		>
			<Text
				role="heading"
				className="px-2 font-sans-semibold text-2xl leading-[29px]"
			>
				{t('nav.more')}
			</Text>
			<View className="overflow-hidden rounded-2xl border border-line bg-card">
				<Row
					icon={Trash2}
					label={t('trash.title')}
					onPress={() => router.push('/trash')}
					testID="more-trash"
				/>
			</View>
			<View className="overflow-hidden rounded-2xl border border-line bg-card">
				<Row
					icon={Settings}
					label={t('more.settings')}
					onPress={() => router.push('/settings')}
					testID="more-settings"
				/>
				<View className="ml-4 h-px bg-line" />
				<Row
					icon={Lock}
					label={t('more.lock')}
					onPress={() => void lockVault().catch(() => {})}
					testID="lock-now"
				/>
			</View>
		</View>
	);
}

function Row({
	icon: Icon,
	label,
	onPress,
	testID,
}: {
	icon: LucideIcon;
	label: string;
	onPress: () => void;
	testID: string;
}) {
	const { color } = useResolveClassNames('text-fg');
	const muted = useResolveClassNames('text-muted').color as string;
	return (
		<Pressable
			role="button"
			onPress={onPress}
			testID={testID}
			className="min-h-[52px] flex-row items-center gap-3 px-4 py-2.5"
		>
			<View className="size-8 items-center justify-center rounded-lg bg-line">
				<Icon size={17} color={color} />
			</View>
			<Text className="flex-1 font-sans-medium text-[15px]">{label}</Text>
			<ChevronRight size={18} color={muted} />
		</Pressable>
	);
}
