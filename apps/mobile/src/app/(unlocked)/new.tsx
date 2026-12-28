import { IconButton, Text } from '@wirecore/wirelayer-native';
import { useItemsStore } from '@wirevault/client/stores/items';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import {
	ChevronLeft,
	ChevronRight,
	Globe,
	LayoutTemplate,
	ScanQrCode,
	type LucideIcon,
} from 'lucide-react-native';
import { useCallback } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CardGroup } from '../../components/ui/CardGroup';
import { useColor } from '../../components/ui/useColor';
import { ICONS } from '../../components/vault/ItemTile';
import { t, useLocale } from '../../i18n';
import { scanned } from '../../lib/scanned';
import { useStoreVersion } from '../../lib/storeBridge';
import { typeGroups } from '../../lib/typeChoices';
import { selectLists } from '../../lib/vaultData';

/// M-Typauswahl: the type of a new item, then M-Neu. "QR-Code scannen"
/// makes a login from an otpauth code. `vault`, `folder`: what the
/// list showed.
export default function NewItem() {
	const locale = useLocale();
	const { vault, folder } = useLocalSearchParams<{
		vault?: string;
		folder?: string;
	}>();
	const { top, bottom } = useSafeAreaInsets();
	useStoreVersion(useItemsStore(), selectLists);
	const groups = typeGroups(locale);
	// Back from the scanner with a secret: on to M-Neu with it.
	useFocusEffect(
		useCallback(() => {
			if (scanned.totp)
				router.replace({
					pathname: '/edit',
					params: { type: 'login', scanned: '1', vault, folder },
				});
			scanned.wanted = false;
		}, [vault, folder])
	);
	const open = (type: string, vaultId = vault) =>
		router.replace({
			pathname: '/edit',
			params: {
				type,
				vault: vaultId,
				folder: vaultId === vault ? folder : undefined,
			},
		});
	return (
		<View className="flex-1 bg-bg">
			<View
				className="flex-row items-center gap-1 pb-1 pl-1 pr-2"
				style={{ paddingTop: top + 6 }}
			>
				<IconButton
					icon={ChevronLeft}
					label={t('item.back')}
					variant="text"
					size="lg"
					onPress={() => router.back()}
				/>
				<Text
					role="heading"
					className="flex-1 font-sans-semibold text-[17px]"
				>
					{t('new.title')}
				</Text>
			</View>
			<ScrollView
				contentContainerClassName="gap-5 px-4 pt-2"
				contentContainerStyle={{ paddingBottom: bottom + 24 }}
				testID="type-choice"
			>
				{groups.map((group) => (
					<CardGroup
						key={group.title ?? ''}
						title={group.title ?? undefined}
					>
						{group.choices.map((c) => (
							<Row
								key={c.type}
								icon={
									c.type.startsWith('t:')
										? LayoutTemplate
										: (ICONS[c.type] ?? Globe)
								}
								label={c.name}
								onPress={() => open(c.type, c.vaultId ?? vault)}
								testID={`type-${c.type}`}
							/>
						))}
					</CardGroup>
				))}
				<CardGroup title={t('new.quick')}>
					<Row
						icon={ScanQrCode}
						label={t('new.scan')}
						onPress={() => {
							scanned.wanted = true;
							router.push('/scan');
						}}
						testID="type-scan"
					/>
				</CardGroup>
			</ScrollView>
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
	const fg = useColor('text-fg');
	const muted = useColor('text-muted');
	return (
		<Pressable
			role="button"
			onPress={onPress}
			testID={testID}
			className="min-h-[52px] flex-row items-center gap-3 px-4 py-2.5"
		>
			<View className="size-8 items-center justify-center rounded-lg bg-line">
				<Icon size={17} color={fg} />
			</View>
			<Text className="flex-1 font-sans-medium text-[15px]">{label}</Text>
			<ChevronRight size={18} color={muted} />
		</Pressable>
	);
}
