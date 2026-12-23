import { Text } from '@wirecore/wirelayer-native';
import type { LucideIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useResolveClassNames } from 'uniwind';

/// The boards' full-screen notice: an icon tile, a big title, a text, more
/// content below, and the buttons at the bottom (M-Update, M-Biometrie).
export function Hint({
	icon: Icon,
	title,
	text,
	children,
	actions,
}: {
	icon: LucideIcon;
	title: string;
	text: string;
	children?: ReactNode;
	actions: ReactNode;
}) {
	const { top, bottom } = useSafeAreaInsets();
	const { color } = useResolveClassNames('text-fg');
	return (
		<View
			className="flex-1 bg-bg px-6"
			style={{ paddingTop: top + 66, paddingBottom: bottom + 40 }}
		>
			<View className="gap-5">
				<View className="size-[72px] items-center justify-center rounded-[20px] bg-line">
					<Icon size={34} color={color} />
				</View>
				<View className="gap-2">
					<Text
						role="heading"
						className="font-sans-bold text-[30px] leading-[34px] tracking-[-1.35px]"
					>
						{title}
					</Text>
					<Text variant="muted" className="text-base leading-6">
						{text}
					</Text>
				</View>
				{children}
			</View>
			<View className="mt-auto gap-3">{actions}</View>
		</View>
	);
}
