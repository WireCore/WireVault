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

// `org`: whose collections, unset for the own ones and everything else.
type Org = { id: string; name: string };
type Group = {
	key: string;
	title?: string;
	sub?: string;
	org?: Org;
	data: ScopeChoice[];
};

// Of the sheet's 70 % of the screen, its borders, header and padding.
const SHEET_FRAME = 58;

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
				org:
					group.orgId === null
						? undefined
						: { id: group.orgId, name: group.name ?? '' },
				data: group.rows,
			})),
		];
		return all.filter((g) => g.data.length);
		// `version` tracks the stores.
	}, [version, locale]);
	const chosen = scopeKey(current);
	return (
		// The sheet scrolls its content itself. The list is never higher than
		// the sheet's inside, so only the list scrolls and it renders only the
		// rows in view; without the context React Native does not warn about
		// the nesting.
		<ScrollView.Context.Provider value={null}>
			<SectionList
				sections={groups}
				keyExtractor={(c) => scopeKey(c.scope)}
				style={{ maxHeight: height * 0.7 - SHEET_FRAME }}
				nestedScrollEnabled
				initialNumToRender={16}
				stickySectionHeadersEnabled={false}
				renderSectionHeader={({ section }) => (
					<>
						{!!section.title && <Heading text={section.title} />}
						{!!section.sub && <Heading text={section.sub} sub />}
					</>
				)}
				renderItem={({ item, section }) => (
					<Choice
						choice={item}
						org={section.org}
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

/// A vault and a collection can have the same name, and so can the
/// collections of two orgs: the kind and the org tell them apart.
function rowLabel({ scope, path, count }: ScopeChoice, org?: Org) {
	const params = { path, count: String(count), org: org?.name ?? '' };
	switch (scope.kind) {
		case 'vault':
			return t('vault.vaultRow', params);
		case 'folder':
			return t('vault.folderRow', params);
		case 'collection':
			return t(
				org ? 'vault.orgCollectionRow' : 'vault.collectionRow',
				params
			);
		default:
			return `${path}, ${count}`;
	}
}

// Deeper levels keep this indent, so their names stay readable; the
// accessible name has the whole path.
const MAX_INDENT = 5;

function Choice({
	choice,
	org,
	current,
	onPress,
}: {
	choice: ScopeChoice;
	org?: Org;
	current: boolean;
	onPress: () => void;
}) {
	const { scope, name, path, level, count, icon } = choice;
	const color = useColor('text-fg');
	const Icon = ICONS[scope.kind];
	return (
		<Pressable
			role="button"
			aria-label={rowLabel(choice, org)}
			aria-current={current}
			onPress={onPress}
			className={`mb-0.5 min-h-12 flex-row items-center gap-3 rounded-xl pr-3 ${current ? 'bg-line' : ''}`}
			style={{ paddingLeft: 12 + 16 * Math.min(level, MAX_INDENT) }}
			testID={
				scope.kind === 'folder' || scope.kind === 'collection'
					? `scope-${scope.kind}-${org ? `${org.id}-` : ''}${path}`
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
