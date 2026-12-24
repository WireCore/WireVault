import { IconButton, Text } from '@wirecore/wirelayer-native';
import { router } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t } from '../../i18n';

/// The boards' header of a pushed screen: back, the title, an action
/// (M-Sends, M-Notfall, M-Organisation, M-Eintrag-teilen).
export function ScreenHeader({
	title,
	action,
	onBack = () => router.back(),
}: {
	title: string;
	action?: ReactNode;
	onBack?: () => void;
}) {
	const { top } = useSafeAreaInsets();
	return (
		<View
			className="flex-row items-center gap-1 pb-1 pl-1 pr-2"
			style={{ paddingTop: top + 6 }}
		>
			<IconButton
				icon={ChevronLeft}
				label={t('item.back')}
				variant="text"
				size="lg"
				onPress={onBack}
				testID="screen-back"
			/>
			<Text
				role="heading"
				numberOfLines={1}
				className="flex-1 font-sans-semibold text-[17px] tracking-[-0.26px]"
			>
				{title}
			</Text>
			{action}
		</View>
	);
}
