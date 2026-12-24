import {
	Avatar,
	Badge,
	Text,
	type BadgeProps,
} from '@wirecore/wirelayer-native';
import { ChevronRight, type LucideIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { useColor } from './useColor';

export type RowBadge = { text: string; variant: BadgeProps['variant'] };

/// The boards' link row (M-Mehr, M-Einstellungen, M-Organisation): an
/// icon, the label, a value or a badge, a chevron.
export function LinkRow({
	icon: Icon,
	label,
	value,
	badge,
	onPress,
	testID,
}: {
	icon: LucideIcon;
	label: string;
	value?: string;
	badge?: RowBadge;
	onPress: () => void;
	testID?: string;
}) {
	const muted = useColor('text-muted');
	return (
		<Pressable
			role="link"
			onPress={onPress}
			testID={testID}
			className="min-h-[52px] flex-row items-center gap-3 px-3.5"
		>
			<Icon size={20} color={muted} />
			<Text className="flex-1 text-base">{label}</Text>
			{!!value && (
				<Text variant="muted" className="text-sm">
					{value}
				</Text>
			)}
			{badge && <Badge variant={badge.variant}>{badge.text}</Badge>}
			<ChevronRight size={18} color={muted} />
		</Pressable>
	);
}

/// The boards' row of a person, team or Send: a round (person) or square
/// tile, a title, a line below, and at the end a badge, a button or a
/// chevron (M-Sends, M-Notfall, M-Organisation, M-Eintrag-teilen).
export function PersonRow({
	name,
	icon,
	title,
	subtitle,
	badge,
	trailing,
	onPress,
	testID,
}: {
	name?: string;
	icon?: LucideIcon;
	title: string;
	subtitle?: string;
	badge?: RowBadge;
	trailing?: ReactNode;
	onPress?: () => void;
	testID?: string;
}) {
	const muted = useColor('text-muted');
	const body = (
		<>
			<Avatar
				name={name}
				icon={icon}
				shape={icon ? 'square' : 'circle'}
				size="lg"
			/>
			<View className="flex-1 gap-px">
				<Text
					numberOfLines={1}
					className="font-sans-semibold text-base"
				>
					{title}
				</Text>
				{!!subtitle && (
					<Text
						variant="muted"
						numberOfLines={1}
						className="text-[13px]"
					>
						{subtitle}
					</Text>
				)}
			</View>
			{badge && <Badge variant={badge.variant}>{badge.text}</Badge>}
			{trailing}
			{onPress && !trailing && <ChevronRight size={18} color={muted} />}
		</>
	);
	const className =
		'min-h-[62px] flex-row items-center gap-3 py-[9px] pl-3.5 pr-3.5';
	return onPress ? (
		<Pressable
			role="link"
			onPress={onPress}
			testID={testID}
			className={className}
		>
			{body}
		</Pressable>
	) : (
		<View testID={testID} className={className}>
			{body}
		</View>
	);
}
