import { Text } from '@wirecore/wirelayer-native';
import { Children, Fragment, type ReactNode } from 'react';
import { View } from 'react-native';

/// The boards' grouped rows: a heading, then the rows in one card with a
/// line between them.
export function CardGroup({
	title,
	children,
	testID,
}: {
	title?: string;
	children: ReactNode;
	testID?: string;
}) {
	const rows = Children.toArray(children).filter(Boolean);
	if (!rows.length) return null;
	return (
		<View className="gap-2" testID={testID}>
			{title && (
				<Text
					role="heading"
					variant="muted"
					className="px-1 font-sans-semibold text-[13px]"
				>
					{title}
				</Text>
			)}
			<View className="overflow-hidden rounded-2xl border border-line bg-card">
				{rows.map((row, i) => (
					<Fragment key={i}>
						{i > 0 && <View className="ml-4 h-px bg-line" />}
						{row}
					</Fragment>
				))}
			</View>
		</View>
	);
}
