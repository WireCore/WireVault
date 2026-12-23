import { Text } from '@wirecore/wirelayer-native';
import type { LucideIcon } from 'lucide-react-native';
import { View } from 'react-native';
import { useResolveClassNames } from 'uniwind';

/// The boards' hint box: an icon tile, a title and a muted text
/// (M-Verbinden-Fehler, M-Biometrie).
export function Note({
	icon: Icon,
	title,
	text,
}: {
	icon: LucideIcon;
	title: string;
	text: string;
}) {
	const { color } = useResolveClassNames('text-fg');
	return (
		<View className="flex-row items-start gap-3 rounded-xl border border-line-2 bg-card py-3 pl-3.5 pr-3">
			<View className="size-7 items-center justify-center rounded-lg bg-line">
				<Icon size={16} color={color} />
			</View>
			<View className="flex-1 gap-0.5 pt-[3px]">
				<Text className="font-sans-semibold text-sm">{title}</Text>
				<Text variant="muted" className="text-[13px] leading-[19px]">
					{text}
				</Text>
			</View>
		</View>
	);
}
