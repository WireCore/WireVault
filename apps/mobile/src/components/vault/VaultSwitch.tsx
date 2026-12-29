import { Drawer, IconButton, Menu, Text } from '@wirecore/wirelayer-native';
import { uuidv7 } from '@wirevault/client/lib/uuid';
import { useItemsStore } from '@wirevault/client/stores/items';
import {
	Ellipsis,
	Folder,
	FolderInput,
	Layers,
	Library,
	Lock,
	Pencil,
	Plus,
	Star,
	Trash2,
	Users,
	type LucideIcon,
} from 'lucide-react-native';
import { isImageData } from '@wirevault/client/lib/imageData';
import { lucideIcon } from '../ui/icons';
import { useMemo, useState } from 'react';
import {
	Image,
	Pressable,
	ScrollView,
	SectionList,
	useWindowDimensions,
	View,
} from 'react-native';
import { t, useLocale } from '../../i18n';
import { compat } from '../../lib/compat';
import { offline } from '../../lib/offline';
import {
	areaKey,
	areasOf,
	nodesOf,
	preset,
	type Area,
	type NodeEdit,
} from '../../lib/places';
import { useStore, useStoreVersion } from '../../lib/storeBridge';
import { selectLists, vaultLists } from '../../lib/vaultData';
import {
	scopeChoices,
	scopeKey,
	type Scope,
	type ScopeChoice,
} from '../../lib/vaultList';
import { useColor } from '../ui/useColor';
import { NameSheet } from './NameSheet';

const selectReadOnly = (c: typeof compat) => c.readOnly;
const selectOffline = (o: typeof offline) => o.on;

/// M-Tresor-wechseln: all items, favorites, shared with me, then the vaults
/// with their folders and the collections, each with its count. Folders and
/// collections are made, renamed, moved and deleted here.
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
	// What the heading's plus creates.
	add?: Area['kind'];
	data: ScopeChoice[];
};
const areaOf = (scope: Scope, org?: Org): Area | null =>
	scope.kind === 'folder'
		? { kind: 'folder', vaultId: scope.vaultId }
		: scope.kind === 'collection'
			? {
					kind: 'collection',
					scope: org
						? { kind: 'org', orgId: org.id }
						: { kind: 'user' },
				}
			: null;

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
	const readOnly = useStore(compat, selectReadOnly);
	const off = useStore(offline, selectOffline);
	const areas = {
		folder: areasOf('folder', readOnly),
		collection: areasOf('collection', readOnly),
	};
	const canAdd = areas.collection.length > 0;
	const [edit, setEdit] = useState<NodeEdit | null>(null);
	// The folder or collection whose "⋯" is open; kept while the menu closes.
	const [actions, setActions] = useState<{ area: Area; id: string } | null>(
		null
	);
	const [menu, setMenu] = useState(false);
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
				add: 'folder',
				data: choices.vaults,
			},
			// The way to the first one.
			...(canAdd && !choices.collections.length
				? [
						{
							key: 'collections',
							title: t('vault.collections'),
							add: 'collection' as const,
							data: [],
						},
					]
				: []),
			...choices.collections.map((group, i) => ({
				key: `collections ${group.orgId}`,
				title: i ? undefined : t('vault.collections'),
				add: i ? undefined : ('collection' as const),
				sub: group.name ?? t('vault.ownCollections'),
				org:
					group.orgId === null
						? undefined
						: { id: group.orgId, name: group.name ?? '' },
				data: group.rows,
			})),
		];
		return all.filter((g) => g.data.length || g.add === 'collection');
		// `version` tracks the stores.
	}, [version, locale, canAdd]);

	const add = (kind: Area['kind']) => {
		const start = preset(areas[kind], current);
		if (start) setEdit({ mode: 'new', ...start, id: uuidv7(), name: '' });
	};
	const open = (mode: NodeEdit['mode']) => {
		const { area, id } = actions!;
		const nodes = nodesOf(area);
		const node = nodes.find((n) => n.id === id);
		// Gone elsewhere while the menu was open.
		if (!node) return;
		if (mode === 'new')
			return setEdit({
				mode,
				area,
				id: uuidv7(),
				name: '',
				parentId: id,
			});
		// An unknown parent counts as the top level.
		const parentId = nodes.find((n) => n.id === node.parentId)?.id ?? null;
		setEdit({ mode, area, id, name: node.name, parentId });
	};
	const kind = actions?.area.kind ?? 'folder';
	const chosen = scopeKey(current);
	return (
		<>
			{/* The sheet scrolls its content itself. The list is never higher
			than the sheet's inside, so only the list scrolls and it renders
			only the rows in view; without the context React Native does not
			warn about the nesting. */}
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
							{!!section.title && (
								<Heading
									text={section.title}
									add={
										section.add && areas[section.add].length
											? section.add
											: undefined
									}
									disabled={off}
									onAdd={add}
								/>
							)}
							{!!section.sub && (
								<Heading text={section.sub} sub />
							)}
						</>
					)}
					ListHeaderComponent={
						off && (areas.folder.length > 0 || canAdd) ? (
							<Text
								variant="muted"
								className="px-3 pb-2 text-[13px]"
								testID="organize-offline"
							>
								{t('organize.offline')}
							</Text>
						) : undefined
					}
					renderItem={({ item, section }) => {
						const { scope } = item;
						const area = areaOf(scope, section.org);
						const own =
							area &&
							areas[area.kind].some(
								(a) => areaKey(a) === areaKey(area)
							);
						return (
							<Choice
								choice={item}
								org={section.org}
								current={scopeKey(scope) === chosen}
								onPress={() => onChoose(scope)}
								disabled={off}
								onMore={
									own && 'id' in scope
										? () => {
												setActions({
													area,
													id: scope.id,
												});
												setMenu(true);
											}
										: undefined
								}
							/>
						);
					}}
					testID="vault-switch-sheet"
				/>
			</ScrollView.Context.Provider>
			<Menu
				open={menu}
				onOpenChange={setMenu}
				title={
					actions
						? nodesOf(actions.area).find((n) => n.id === actions.id)
								?.name
						: undefined
				}
				items={[
					{
						value: 'new',
						label: t(`organize.${kind}Sub`),
						icon: Plus,
					},
					{
						value: 'rename',
						label: t('organize.rename'),
						icon: Pencil,
					},
					{
						value: 'move',
						label: t('organize.move'),
						icon: FolderInput,
					},
					{
						value: 'delete',
						label: t('organize.delete'),
						icon: Trash2,
						danger: true,
					},
				]}
				onSelect={(mode) => open(mode as NodeEdit['mode'])}
			/>
			<NameSheet
				edit={edit}
				areas={edit ? areas[edit.area.kind] : []}
				onClose={() => setEdit(null)}
			/>
		</>
	);
}

function Heading({
	text,
	sub = false,
	add,
	disabled,
	onAdd,
}: {
	text: string;
	sub?: boolean;
	add?: Area['kind'];
	disabled?: boolean;
	onAdd?: (kind: Area['kind']) => void;
}) {
	const heading = (
		<Text
			role="heading"
			variant="muted"
			numberOfLines={1}
			className={`px-3 text-[13px] ${sub ? 'py-1' : 'font-sans-semibold'} ${add ? 'flex-1' : sub ? '' : 'pb-1 pt-3'}`}
		>
			{text}
		</Text>
	);
	if (!add) return heading;
	return (
		<View className="flex-row items-center">
			{heading}
			<IconButton
				icon={Plus}
				label={t(`organize.${add}New`)}
				variant="text"
				size="lg"
				disabled={disabled}
				onPress={() => onAdd?.(add)}
				testID={`${add}-new`}
			/>
		</View>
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
	disabled,
	onPress,
	onMore,
}: {
	choice: ScopeChoice;
	org?: Org;
	current: boolean;
	// Of "⋯"; choosing always works.
	disabled: boolean;
	onPress: () => void;
	onMore?: () => void;
}) {
	const { scope, name, path, level, count, icon } = choice;
	const color = useColor('text-fg');
	const Icon = lucideIcon(icon) ?? ICONS[scope.kind];
	const node = scope.kind === 'folder' || scope.kind === 'collection';
	const id = node ? `${scope.kind}-${org ? `${org.id}-` : ''}${path}` : name;
	return (
		<View
			className={`mb-0.5 flex-row items-center rounded-xl ${current ? 'bg-line' : ''}`}
		>
			<Pressable
				role="button"
				aria-label={rowLabel(choice, org)}
				aria-current={current}
				onPress={onPress}
				className="min-h-12 flex-1 flex-row items-center gap-3 pr-3"
				style={{ paddingLeft: 12 + 16 * Math.min(level, MAX_INDENT) }}
				testID={`scope-${id}`}
			>
				{icon && isImageData(icon) ? (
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
			{node && onMore && (
				<IconButton
					icon={Ellipsis}
					label={t(
						scope.kind === 'folder'
							? 'organize.folderActions'
							: 'organize.collectionActions',
						{ path }
					)}
					variant="text"
					size="lg"
					disabled={disabled}
					onPress={onMore}
					testID={`more-${id}`}
				/>
			)}
		</View>
	);
}
