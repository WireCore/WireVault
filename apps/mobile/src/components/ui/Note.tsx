import { Text } from '@wirecore/wirelayer-native';
import type { LucideIcon } from 'lucide-react-native';
import { View } from 'react-native';
import { useResolveClassNames } from 'uniwind';

// The icon tile per tone: danger and warn tinted (M-Eintrag, M-Karte).
const TILES = {
	plain: ['bg-line', 'text-fg'],
	danger: ['bg-danger/15', 'text-danger'],
	warn: ['bg-warn/15', 'text-warn'],
} as const;

/// The boards' hint box: an icon tile, a title and a muted text
/// (M-Verbinden-Fehler, M-Biometrie, M-Eintrag, M-Nur-lesen).
export function Note({
	icon: Icon,
	title,
	text,
	tone = 'plain',
	testID,
}: {
	icon: LucideIcon;
	title: string;
	text?: string;
	tone?: keyof typeof TILES;
	testID?: string;
}) {
	const [tile, ink] = TILES[tone];
	const { color } = useResolveClassNames(ink);
	return (
		<View
			className="flex-row items-start gap-3 rounded-xl border border-line-2 bg-card py-3 pl-3.5 pr-3"
			testID={testID}
		>
			<View
				className={`size-7 items-center justify-center rounded-lg ${tile}`}
			>
				<Icon size={16} color={color} />
			</View>
			<View className="flex-1 gap-0.5 pt-[3px]">
				<Text className="font-sans-semibold text-sm">{title}</Text>
				{!!text && (
					<Text
						variant="muted"
						className="text-[13px] leading-[19px]"
					>
						{text}
					</Text>
				)}
			</View>
		</View>
	);
}
