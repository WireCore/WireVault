import { Text } from '@wirecore/wirelayer-native';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/// A tab's big title, an optional line below and an action beside it
/// (M-Codes, M-Generator, M-Sicherheit).
export function TabHeader({
	title,
	subtitle,
	action,
}: {
	title: string;
	subtitle?: string;
	action?: ReactNode;
}) {
	const { top } = useSafeAreaInsets();
	return (
		<View
			className="flex-row items-center gap-2 pb-2 pl-5 pr-3"
			style={{ paddingTop: top + 8 }}
		>
			<View className="flex-1">
				<Text
					role="heading"
					className="font-sans-bold text-[28px] tracking-[-1.1px]"
				>
					{title}
				</Text>
				{!!subtitle && (
					<Text variant="muted" className="text-[13px] leading-5">
						{subtitle}
					</Text>
				)}
			</View>
			{action}
		</View>
	);
}
