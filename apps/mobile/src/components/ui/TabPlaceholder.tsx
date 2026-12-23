import { Text } from '@wirecore/wirelayer-native';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { t, useLocale, type TextKey } from '../../i18n';

/// An empty tab until its task builds the screen.
export function TabPlaceholder({ title }: { title: TextKey }) {
	useLocale();
	const { top } = useSafeAreaInsets();
	return (
		<View className="flex-1 bg-bg px-6" style={{ paddingTop: top + 16 }}>
			<Text
				role="heading"
				className="font-sans-semibold text-2xl leading-[29px]"
			>
				{t(title)}
			</Text>
		</View>
	);
}
