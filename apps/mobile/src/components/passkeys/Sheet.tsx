import { IconButton, Text } from '@wirecore/wirelayer-native';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import { Check, Plus, X } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { passkeys } from '../../../modules/autofill/passkeys';
import { t } from '../../i18n';
import { Logo } from '../ui/Logo';
import { useColor } from '../ui/useColor';
import { ItemTile } from '../vault/ItemTile';

/// The sheet over the calling app (M-Passkey): dim area, handle, logo,
/// title and close; a tap outside closes it too.
export function PasskeySheet({
	title,
	label,
	children,
}: {
	title: string;
	label: string;
	children: ReactNode;
}) {
	const { bottom } = useSafeAreaInsets();
	return (
		<View
			className="flex-1 justify-end"
			style={{ backgroundColor: 'rgba(0, 0, 0, 0.6)' }}
		>
			<Pressable
				className="flex-1"
				aria-label={t('autofill.close')}
				onPress={() => passkeys?.cancel()}
			/>
			<View
				role="dialog"
				aria-label={label}
				className="gap-4 rounded-t-3xl bg-card px-4 pt-2.5"
				style={{ paddingBottom: bottom + 34 }}
				testID="passkey-sheet"
			>
				<View
					aria-hidden
					className="h-1 w-9 self-center rounded-full bg-line-2"
				/>
				<View className="flex-row items-center gap-2.5">
					<Logo size={36} />
					<Text
						role="heading"
						className="flex-1 font-sans-semibold text-[17px]"
						testID="passkey-title"
					>
						{title}
					</Text>
					<IconButton
						icon={X}
						label={t('autofill.close')}
						variant="text"
						size="lg"
						onPress={() => passkeys?.cancel()}
						testID="passkey-close"
					/>
				</View>
				{children}
			</View>
		</View>
	);
}

/// A row of the sheet (M-Passkey): the entry's tile (a plus for a new one),
/// title, subtitle and a check when chosen.
export function Choice({
	entry,
	title,
	subtitle,
	checked,
	onPress,
	testID,
}: {
	entry: DecryptedItem | null;
	title: string;
	subtitle?: string;
	checked: boolean;
	onPress: () => void;
	testID?: string;
}) {
	const fg = useColor('text-fg');
	return (
		<Pressable
			role="button"
			aria-selected={checked}
			onPress={onPress}
			className="min-h-[62px] flex-row items-center gap-3 px-3.5 py-[9px]"
			testID={testID}
		>
			{entry ? (
				<ItemTile entry={entry} />
			) : (
				<View className="h-10 w-10 items-center justify-center rounded-[10px] bg-line">
					<Plus size={20} color={fg} />
				</View>
			)}
			<View className="min-w-0 flex-1 gap-px">
				<Text
					numberOfLines={1}
					className="font-sans-semibold text-base"
				>
					{title}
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
			{checked && <Check size={20} color={fg} />}
		</Pressable>
	);
}
