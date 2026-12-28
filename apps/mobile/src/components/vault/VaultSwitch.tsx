import { Drawer, Text } from '@wirecore/wirelayer-native';
import { useItemsStore } from '@wirevault/client/stores/items';
import {
	Folder,
	Layers,
	Lock,
	Star,
	Users,
	type LucideIcon,
} from 'lucide-react-native';
import { useMemo } from 'react';
import { Image, Pressable, ScrollView, View } from 'react-native';
import { t, useLocale } from '../../i18n';
import { useStoreVersion } from '../../lib/storeBridge';
import { selectLists } from '../../lib/vaultData';
import { scopeChoices, type Scope } from '../../lib/vaultList';
import { useColor } from '../ui/useColor';

const same = (a: Scope, b: Scope) =>
	a.kind === b.kind && (!('id' in a) || !('id' in b) || a.id === b.id);

/// M-Tresor-wechseln: all items, favorites, shared with me, then the vaults
/// and the folders, each with its count.
export function VaultSwitch({
	open,
	current,
	onClose,
	onChoose,
}: {
	open: boolean;
	current: Scope;
	onClose: () => void;
	onChoose: (scope: Scope) => void;
}) {
	useLocale();
	return (
		<Drawer
			open={open}
			onOpenChange={(next) => !next && onClose()}
			title={t('vault.switch')}
			hideTitle
			closable={false}
		>
			{/* Counted and watched only while the sheet is open. */}
			{open && <Choices current={current} onChoose={onChoose} />}
		</Drawer>
	);
}

function Choices({
	current,
	onChoose,
}: {
	current: Scope;
	onChoose: (scope: Scope) => void;
}) {
	const items = useItemsStore();
	const version = useStoreVersion(items, selectLists);
	// `version` tracks the store.
	const choices = useMemo(() => scopeChoices(items), [version]);
	const row = (
		scope: Scope,
		name: string,
		count: number,
		icon: LucideIcon,
		picture?: string | null
	) => (
		<Choice
			key={'id' in scope ? scope.id : scope.kind}
			icon={icon}
			picture={picture}
			name={name}
			count={count}
			current={same(scope, current)}
			onPress={() => onChoose(scope)}
		/>
	);
	return (
		<ScrollView testID="vault-switch-sheet">
			<View className="gap-0.5">
				{row({ kind: 'all' }, t('vault.all'), choices.all, Layers)}
				{row(
					{ kind: 'favorites' },
					t('vault.favorites'),
					choices.favorites,
					Star
				)}
				{choices.shared > 0 &&
					row(
						{ kind: 'shared' },
						t('vault.shared'),
						choices.shared,
						Users
					)}
				{choices.vaults.length > 0 && (
					<Heading text={t('vault.vaults')} />
				)}
				{choices.vaults.map((c) =>
					row(c.scope, c.name, c.count, Lock, c.icon)
				)}
				{choices.folders.length > 0 && (
					<Heading text={t('vault.folders')} />
				)}
				{choices.folders.map((c) =>
					row(c.scope, c.name, c.count, Folder)
				)}
			</View>
		</ScrollView>
	);
}

function Heading({ text }: { text: string }) {
	return (
		<Text
			role="heading"
			variant="muted"
			className="px-3 pb-1 pt-3 font-sans-semibold text-[13px]"
		>
			{text}
		</Text>
	);
}

function Choice({
	icon: Icon,
	picture,
	name,
	count,
	current,
	onPress,
}: {
	icon: LucideIcon;
	picture?: string | null;
	name: string;
	count: number;
	current: boolean;
	onPress: () => void;
}) {
	const color = useColor('text-fg');
	return (
		<Pressable
			role="button"
			aria-current={current}
			onPress={onPress}
			className={`min-h-12 flex-row items-center gap-3 rounded-xl px-3 ${current ? 'bg-line' : ''}`}
			testID={`scope-${name}`}
		>
			{picture ? (
				<Image
					source={{ uri: picture }}
					className="size-5 rounded"
					alt=""
					aria-hidden
				/>
			) : (
				<Icon size={20} color={color} />
			)}
			<Text
				className={`flex-1 text-base ${current ? 'font-sans-semibold' : ''}`}
			>
				{name}
			</Text>
			<Text variant="muted" className="font-mono text-[13px]">
				{count}
			</Text>
		</Pressable>
	);
}
