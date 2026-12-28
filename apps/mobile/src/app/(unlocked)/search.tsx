import {
	Button,
	EmptyState,
	IconButton,
	Text,
} from '@wirecore/wirelayer-native';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { router } from 'expo-router';
import { Plus, Search as SearchIcon, SearchX, X } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { FlatList, Pressable, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColor } from '../../components/ui/useColor';
import { CopyButton } from '../../components/vault/CopyButton';
import { ItemRow } from '../../components/vault/ItemRow';
import { t, useLocale } from '../../i18n';
import { compat } from '../../lib/compat';
import { writableVaults } from '../../lib/editing';
import { useStore, useStoreVersion } from '../../lib/storeBridge';
import { builtinTypeName } from '../../lib/typeText';
import { selectLists, vaultLists } from '../../lib/vaultData';
import {
	itemSubtitle,
	passwordOf,
	search,
	searchIndex,
	searchTypes,
} from '../../lib/vaultList';

const selectReadOnly = (c: typeof compat) => c.readOnly;

/// M-Suche and M-Suche-leer: searched in memory over an index built once
/// per change of the items; the type chips narrow it.
export default function SearchScreen() {
	const locale = useLocale();
	const { top, bottom } = useSafeAreaInsets();
	const items = useItemsStore();
	const version = useStoreVersion(items, selectLists);
	const [query, setQuery] = useState('');
	const [type, setType] = useState<string | null>(null);
	const fg = useColor('text-fg');
	const muted = useColor('text-muted');
	const readOnly = useStore(compat, selectReadOnly);
	// M-Suche-leer: "Eintrag anlegen" opens M-Typauswahl.
	const create =
		!readOnly && writableVaults(items.vaults).length > 0 ? (
			<Button
				size="lg"
				variant="secondary"
				leadingIcon={Plus}
				onPress={() => router.replace('/new')}
				testID="search-create"
			>
				{t('vault.create')}
			</Button>
		) : null;

	// `version` tracks the store.
	const index = useMemo(() => searchIndex(vaultLists()), [version]);
	const types = useMemo(() => searchTypes(index), [index]);
	const hits = useMemo(
		() => search(index, query, type),
		[index, query, type]
	);
	const vaultName = (e: DecryptedItem) =>
		items.vaults.find((v) => v.id === e.vaultId)?.name ??
		(items.shared.has(e.id) ? t('vault.shared') : '');

	return (
		<View className="flex-1 bg-bg">
			<View
				className="flex-row items-center gap-1 pb-2 pl-4 pr-2"
				style={{ paddingTop: top + 8 }}
			>
				<View className="h-12 flex-1 flex-row items-center gap-2 rounded-[10px] border border-line-strong bg-bg pl-3 pr-1">
					<SearchIcon size={18} color={muted} />
					<TextInput
						value={query}
						onChangeText={setQuery}
						aria-label={t('search.label')}
						autoFocus
						autoCorrect={false}
						autoCapitalize="none"
						returnKeyType="search"
						className="flex-1 font-sans text-base text-fg"
						style={{ color: fg }}
						testID="search-input"
					/>
					{!!query && (
						<IconButton
							icon={X}
							label={t('search.clear')}
							variant="text"
							onPress={() => setQuery('')}
							testID="search-clear"
						/>
					)}
				</View>
				<Button
					variant="text"
					onPress={() => router.back()}
					testID="search-cancel"
				>
					{t('search.cancel')}
				</Button>
			</View>
			{/* M-Suche-leer has no chips; with a type chosen they stay, so it
			can be undone. */}
			{query.trim() && !hits.length && type === null ? (
				<EmptyState
					className="flex-1 justify-center px-6"
					icon={SearchX}
					title={t('search.emptyTitle')}
					description={t('search.emptyText')}
					actions={create}
					headingLevel={2}
					testID="search-empty"
				/>
			) : (
				<FlatList
					data={hits}
					keyExtractor={(e) => e.id}
					keyboardShouldPersistTaps="handled"
					contentContainerClassName="px-4 pt-2"
					contentContainerStyle={{ paddingBottom: bottom + 20 }}
					ListHeaderComponent={
						<View className="gap-4 pb-2">
							{/* Wrapped, not a horizontal ScrollView: that one swallowed the
							first tap while the keyboard was open. */}
							<View className="flex-row flex-wrap gap-2">
								{[null, ...types].map((value) => (
									<FilterChip
										key={value ?? 'all'}
										selected={type === value}
										onPress={() => setType(value)}
										label={
											value === null
												? t('search.all')
												: value === 'sshKey'
													? t('search.ssh')
													: builtinTypeName(
															value,
															locale
														)
										}
									/>
								))}
							</View>
							{!!query.trim() && (
								<Text
									role="heading"
									variant="muted"
									className="px-1 font-sans-semibold text-[13px]"
									testID="search-count"
								>
									{hits.length === 1
										? t('search.hitsOne')
										: t('search.hits', {
												count: String(hits.length),
											})}
								</Text>
							)}
						</View>
					}
					renderItem={({ item: e, index: i }) => {
						const password = passwordOf(e);
						return (
							<View
								className={`overflow-hidden border-x border-line bg-card ${i === 0 ? 'rounded-t-2xl border-t' : ''} ${i === hits.length - 1 ? 'rounded-b-2xl border-b' : ''}`}
							>
								{i > 0 && (
									<View className="ml-4 h-px bg-line" />
								)}
								<ItemRow
									entry={e}
									subtitle={[itemSubtitle(e), vaultName(e)]
										.filter(Boolean)
										.join(', ')}
									trailing={
										password ? (
											<CopyButton
												value={() => passwordOf(e)}
												entry={e}
												label={t(
													'search.copyPassword',
													{
														title: e.item.title,
													}
												)}
											/>
										) : undefined
									}
								/>
							</View>
						);
					}}
					ListEmptyComponent={
						<EmptyState
							className="px-6 pt-10"
							icon={SearchX}
							title={t('search.emptyTitle')}
							description={t('search.emptyText')}
							actions={create}
							headingLevel={2}
							testID="search-empty"
						/>
					}
					testID="search-list"
				/>
			)}
		</View>
	);
}

/// The board's type filter: a toggle button, filled while chosen.
function FilterChip({
	label,
	selected,
	onPress,
}: {
	label: string;
	selected: boolean;
	onPress: () => void;
}) {
	return (
		<Pressable
			role="button"
			aria-selected={selected}
			onPress={onPress}
			className={`h-11 justify-center rounded-full border px-4 ${selected ? 'border-primary bg-primary' : 'border-line-2 bg-card'}`}
			testID={`filter-${label}`}
		>
			<Text
				className={`font-sans-medium text-sm ${selected ? 'text-on-primary' : ''}`}
			>
				{label}
			</Text>
		</Pressable>
	);
}
