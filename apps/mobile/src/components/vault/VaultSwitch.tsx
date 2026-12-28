import { Drawer, Text } from '@wirecore/wirelayer-native';
import { useItemsStore } from '@wirevault/client/stores/items';
import {
	Folder,
	Layers,
	Library,
	Lock,
	Star,
	Users,
	type LucideIcon,
} from 'lucide-react-native';
import { useMemo } from 'react';
import {
	Image,
	Pressable,
	ScrollView,
	SectionList,
	useWindowDimensions,
} from 'react-native';
import { t, useLocale } from '../../i18n';
import { useStoreVersion } from '../../lib/storeBridge';
import { selectLists, vaultLists } from '../../lib/vaultData';
import {
	scopeChoices,
	scopeKey,
	type Scope,
	type ScopeChoice,
} from '../../lib/vaultList';
import { useColor } from '../ui/useColor';

/// M-Tresor-wechseln: all items, favorites, shared with me, then the vaults
/// with their folders and the collections, each with its count.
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

type Group = { key: string; title?: string; sub?: string; data: ScopeChoice[] };

const ICONS: Record<Scope['kind'], LucideIcon> = {
	all: Layers,
	favorites: Star,
	shared: Users,
	vault: Lock,
	folder: Folder,
	collection: Library,
};

function Choices({
	current,
	onChoose,
}: {
	current: Scope;
	onChoose: (scope: Scope) => void;
}) {
	const locale = useLocale();
	const { height } = useWindowDimensions();
	const version = useStoreVersion(useItemsStore(), selectLists);
	const groups = useMemo(() => {
		const choices = scopeChoices(vaultLists());
		const text = (
			kind: 'all' | 'favorites' | 'shared',
			name: string
		): ScopeChoice => ({
			scope: { kind },
			name,
			path: name,
			level: 0,
			// eslint-disable-next-line security/detect-object-injection -- the code's own names, never input
			count: choices[kind],
		});
		const all: Group[] = [
			{
				key: 'texts',
				data: [
					text('all', t('vault.all')),
					text('favorites', t('vault.favorites')),
					...(choices.shared
						? [text('shared', t('vault.shared'))]
						: []),
				],
			},
			{
				key: 'vaults',
				title: t('vault.vaults'),
				data: choices.vaults,
			},
			...choices.collections.map((group, i) => ({
				key: `collections ${group.orgId}`,
				title: i ? undefined : t('vault.collections'),
				sub: group.name ?? t('vault.ownCollections'),
				data: group.rows,
			})),
		];
		return all.filter((g) => g.data.length);
		// `version` tracks the stores.
	}, [version, locale]);
	const chosen = scopeKey(current);
	return (
		// The sheet scrolls its content itself. The list has its own height
		// below the sheet's 70 %, so it renders only the rows in view; without
		// the context React Native does not warn about the nesting.
		<ScrollView.Context.Provider value={null}>
			<SectionList
				sections={groups}
				keyExtractor={(c) => scopeKey(c.scope)}
				style={{ maxHeight: height * 0.6 }}
				nestedScrollEnabled
				initialNumToRender={16}
				stickySectionHeadersEnabled={false}
				renderSectionHeader={({ section }) => (
					<>
						{!!section.title && <Heading text={section.title} />}
						{!!section.sub && <Heading text={section.sub} sub />}
					</>
				)}
				renderItem={({ item }) => (
					<Choice
						choice={item}
						current={scopeKey(item.scope) === chosen}
						onPress={() => onChoose(item.scope)}
					/>
				)}
				testID="vault-switch-sheet"
			/>
		</ScrollView.Context.Provider>
	);
}

function Heading({ text, sub = false }: { text: string; sub?: boolean }) {
	return (
		<Text
			role="heading"
			variant="muted"
			numberOfLines={1}
			className={`px-3 pb-1 text-[13px] ${sub ? 'pt-1' : 'pt-3 font-sans-semibold'}`}
		>
			{text}
		</Text>
	);
}

// Deeper levels keep this indent, so their names stay readable; the
// accessible name has the whole path.
const MAX_INDENT = 5;

function Choice({
	choice: { scope, name, path, level, count, icon },
	current,
	onPress,
}: {
	choice: ScopeChoice;
	current: boolean;
	onPress: () => void;
}) {
	const color = useColor('text-fg');
	const Icon = ICONS[scope.kind];
	return (
		<Pressable
			role="button"
			aria-label={`${path}, ${count}`}
			aria-current={current}
			onPress={onPress}
			className={`mb-0.5 min-h-12 flex-row items-center gap-3 rounded-xl pr-3 ${current ? 'bg-line' : ''}`}
			style={{ paddingLeft: 12 + 16 * Math.min(level, MAX_INDENT) }}
			testID={
				scope.kind === 'folder' || scope.kind === 'collection'
					? `scope-${scope.kind}-${path}`
					: `scope-${name}`
			}
		>
			{icon ? (
				<Image
					source={{ uri: icon }}
					className="size-5 rounded"
					alt=""
					aria-hidden
				/>
			) : (
				<Icon size={20} color={color} />
			)}
			<Text
				numberOfLines={1}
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
